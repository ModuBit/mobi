/*
 * Copyright Maner·Fan
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { Writable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import type { McpServerStatus } from '@anthropic-ai/claude-agent-sdk'
import type { McpServerInfo, McpStatusResponse, McpStatusRow } from '@mobi/shared'
import { openPerProcessProbeArea, openUnmanagedProbeDir, type ProbeArea } from '@mobi/node-core/utils/managedProbeDir'
import { probeClaudeCliVersionCached } from '@mobi/node-core/claudeSdk/claudeVersion'
import { getMobiCliCommand } from '@mobi/node-core/utils/spawnMobiCli'
import { daemonLogger } from '../logger'
import { claudeProjectConfig, defaultMcpScanRoots, scanConfiguredInventory, scanPluginInventory, type McpProbeView, type McpScanRoots } from './mcpScanner'
import { openHeadlessMcpQuery } from './headlessMcpQuery'
import { MCP_PROBE_HANDOFF, MCP_PROBE_HANDOFF_LIMIT, MCP_PROBE_KEEPER_COMMAND, MCP_PROBE_REAP_FAILED, stageProbeFiles } from './mcpProbeKeeper'
import { readMcpSkippedTools, type McpSkippedToolsByServer } from './mcpProbeDiagnostics'
import { prepareProbeExecution, readProbeMachinePolicy, type ProbeExecution } from './mcpProbeLaunch'
import { waitForMcpOperation } from './mcpOperation'

export type { McpProbeView } from './mcpScanner'

type McpProber = (cwd: string) => Promise<McpServerStatus[]>
export type ClaudeVersionProber = () => Promise<string>
type ProbeLaunch = {
    manageDirectory: boolean
    execution?: { root: string; plan: ProbeExecution }
    verifyBeforeSpawn(): void
}
type OpenProbe = (cwd: string, signal: AbortSignal, launch: ProbeLaunch) => Promise<{
    sample(): Promise<McpServerStatus[]>
    readSkippedTools?(): Promise<McpSkippedToolsByServer>
    close(): void | Promise<void>
}>

export interface McpStatusDeps {
    roots?: McpScanRoots
    /** 整轮结果注入（路由测试，不启动子进程）。 */
    prober?: McpProber
    /** 单会话控制通道注入（测试采样、超时和收尾）。 */
    openProbe?: OpenProbe
    versionProber?: ClaudeVersionProber
    probeTimeoutMs?: number
    sampleIntervalMs?: number
    probeArea?: ProbeArea
    /** 缓存年龄的单调时钟，与拨测预算和对外时间戳独立。 */
    cacheNowMs?: () => number
}

/** 缺文件与空文件分别编码，避免存在性变化丢失。 */
export function configFingerprint(contents: readonly (string | null)[]): string {
    const hash = createHash('sha256')
    for (const content of contents) {
        hash.update(`${content === null ? -1 : content.length}:`)
        if (content !== null) hash.update(content)
        hash.update('\u0000')
    }
    return hash.digest('hex')
}

function fingerprintFilePaths(roots: McpScanRoots, view: McpProbeView): string[] {
    const paths = [roots.claudeJsonPath, join(roots.claudeConfigDir, 'settings.json')]
    if (roots.managedSettingsPath) paths.push(roots.managedSettingsPath)
    if (view.kind === 'workspace') {
        paths.push(join(view.path, '.mcp.json'), join(view.path, '.claude', 'settings.json'), join(view.path, '.claude', 'settings.local.json'))
    }
    return paths
}

type ConfigDocument = Record<string, unknown>
type MachinePolicy = Awaited<ReturnType<typeof readProbeMachinePolicy>>

const PROBE_CONFIGURATION_KEYS = new Set([
    'env', 'hasTrustDialogAccepted', 'enabledPlugins', 'pluginConfigs', 'policyHelper',
    'extraKnownMarketplaces', 'strictKnownMarketplaces', 'blockedMarketplaces',
    'strictPluginOnlyCustomization', 'disableAllHooks',
])

/** 保留影响启动与连接的设置；CLI 写 firstStartTime、pluginUsage 等元数据不应换轮。 */
function mcpConfigFragment(doc: ConfigDocument): ConfigDocument {
    return Object.fromEntries(Object.entries(doc).filter(([key]) => /mcp/i.test(key) || PROBE_CONFIGURATION_KEYS.has(key)))
}

function fileRevision(path: string): string | null {
    try {
        const st = statSync(path, { bigint: true })
        return st.isFile() ? `${st.dev}:${st.ino}:${st.ctimeNs}:${st.mtimeNs}:${st.size}` : null
    } catch {
        return null
    }
}

/** 信任可能沿目录继承，父目录信任变化不得复用该工作区的旧结果。 */
function inheritedTrustRevision(doc: ConfigDocument | null, workspace: string): string {
    const paths = new Set<string>()
    const addAncestors = (start: string) => {
        for (let path = start;; path = dirname(path)) {
            paths.add(path)
            if (dirname(path) === path) break
        }
    }
    addAncestors(resolve(workspace))
    try { addAncestors(realpathSync(workspace)) } catch { /* 保留配置中记录的路径 */ }
    const flags: Array<[string, boolean]> = []
    for (const path of paths) {
        const flag = claudeProjectConfig(doc, path).hasTrustDialogAccepted
        if (typeof flag === 'boolean') flags.push([path, flag])
    }
    return JSON.stringify(flags)
}

function createFingerprintReader() {
    // 热路径轮询不重复同步读取、解析大文件；签名能区分原子替换和保留 mtime 的写入。
    const cache = new Map<string, { sig: string; doc: ConfigDocument; own: string }>()
    function read(path: string) {
        try {
            const sig = fileRevision(path)
            if (sig === null) {
                cache.delete(path)
                return null
            }
            const cached = cache.get(path)
            if (cached?.sig === sig) return cached
            const value: unknown = JSON.parse(readFileSync(path, 'utf-8'))
            if (!value || typeof value !== 'object' || Array.isArray(value)) return null
            const doc = value as ConfigDocument
            const entry = { sig, doc, own: JSON.stringify(mcpConfigFragment(doc)) }
            cache.set(path, entry)
            return entry
        } catch {
            cache.delete(path)
            return null
        }
    }
    return (roots: McpScanRoots, view: McpProbeView): string => {
        const files = fingerprintFilePaths(roots, view).map(read)
        const fragments = files.map(file => file?.own ?? null)
        // 仅记录文件修订，不读取或缓存凭据内容。系统 Keychain 不走此文件。
        fragments.push(fileRevision(join(process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR || roots.claudeConfigDir, '.credentials.json')))
        if (view.kind === 'workspace') {
            const doc = files[0]?.doc ?? null
            fragments.push(JSON.stringify(mcpConfigFragment(claudeProjectConfig(doc, view.path))))
            fragments.push(inheritedTrustRevision(doc, view.path))
        }
        return configFingerprint(fragments)
    }
}

const USE_PROBE_KEEPER = process.platform === 'darwin' || process.platform === 'linux'
class ProbeReapError extends Error {}

const openProbe: OpenProbe = async (cwd, signal, launch) => {
    const { manageDirectory, execution, verifyBeforeSpawn } = launch
    if (!USE_PROBE_KEEPER) {
        const { q, close } = await openHeadlessMcpQuery(cwd, signal, undefined, undefined, verifyBeforeSpawn, execution?.plan.options)
        return { sample: () => q.mcpServerStatus(), close }
    }
    const diagnostics = execution?.plan.skippedToolDiagnostics
    const options = execution && diagnostics ? {
        ...execution.plan.options,
        extraArgs: { ...execution.plan.options.extraArgs, 'debug-file': diagnostics.path },
    } : execution?.plan.options
    const handoff = execution ? JSON.stringify(execution.plan.files) : undefined
    if (handoff && Buffer.byteLength(handoff) > MCP_PROBE_HANDOFF_LIMIT) throw new Error('拨测配置超过大小上限')
    let release: (() => Promise<void>) | undefined
    try {
        const { q, close } = await openHeadlessMcpQuery(cwd, signal, undefined, ({ command, args, env }) => {
            verifyBeforeSpawn()
            const extra = execution ? [MCP_PROBE_HANDOFF, execution.root] : []
            const argv = [manageDirectory ? 'managed' : 'workspace', cwd, ...extra, command, ...args]
            const keeper = getMobiCliCommand([MCP_PROBE_KEEPER_COMMAND, ...argv])
            const child = spawn(keeper.command, keeper.args, { detached: true, env, stdio: ['pipe', 'pipe', 'inherit', 'pipe'] })
            const transfer = child.stdio[3]
            if (transfer instanceof Writable) {
                transfer.on('error', () => child.stdin?.destroy())
                transfer.end(handoff)
            } else if (handoff) {
                child.stdin?.destroy()
            }
            const exited = Promise.withResolvers<boolean>()
            child.once('error', () => exited.resolve(!child.pid))
            child.once('exit', code => exited.resolve(code !== null && code !== MCP_PROBE_REAP_FAILED))
            const relinquish = () => {
                child.stdin?.destroy()
                return true
            }
            release = async () => {
                relinquish()
                const confirmed = await waitForMcpOperation(exited.promise, AbortSignal.timeout(2_000)).catch(() => false)
                if (!confirmed) throw new ProbeReapError('未能确认拨测进程组退出')
            }
            const { pid, stdin, stdout } = child
            if (!pid || !stdin || !stdout) throw new Error('无法启动 MCP 拨测守护进程')
            // SDK 只拥有流，不直接杀 keeper；否则会跳过进程组回收。
            return Object.assign(child, { pid, stdin, stdout, kill: relinquish })
        }, verifyBeforeSpawn, options)
        return {
            sample: () => q.mcpServerStatus(),
            readSkippedTools: diagnostics && (() => readMcpSkippedTools(diagnostics.path, diagnostics.names)),
            close: async () => {
                try { close() } finally { await release?.() }
            },
        }
    } catch (error) {
        await release?.()
        throw error
    }
}

function probeName(name: string, plugin: boolean): string {
    return JSON.stringify([name, plugin])
}

function statusRowKey(scope: McpServerInfo['scope'], name: string, pluginInstanceId?: string): string {
    return JSON.stringify([scope, name, pluginInstanceId])
}

function targetKey(target: McpServerInfo): string {
    return statusRowKey(target.scope, target.name, target.plugin?.instanceId)
}

function statusRow(target: McpServerInfo, status: McpStatusRow['status']): McpStatusRow {
    return { name: target.name, scope: target.scope, status, ...(target.plugin ? { pluginInstanceId: target.plugin.instanceId } : {}) }
}

/** 插件只接受明确来源；运行时名无法唯一归因时，不靠遍历顺序猜实例。 */
export function alignStatusRows(probeRows: readonly McpServerStatus[], inventory: readonly McpServerInfo[], explicitOrdinary?: ReadonlySet<string>): McpStatusRow[] {
    const byName = new Map<string, McpServerInfo | null>()
    for (const server of inventory) {
        if (server.scope === 'system' && !server.plugin) continue
        const key = probeName(server.name, !!server.plugin)
        byName.set(key, byName.has(key) ? null : server)
    }
    const rows: McpStatusRow[] = []
    for (const row of probeRows) {
        const plugin = row.source === 'plugin'
        if (!plugin && row.source === undefined && row.name.startsWith('plugin:')) continue
        const info = byName.get(probeName(row.name, plugin))
        if (!info) continue
        const declaredSource = row.source ?? row.scope
        const fromExplicit = row.source === 'dynamic' && row.scope === 'dynamic' && explicitOrdinary?.has(row.name)
        if (!plugin && !fromExplicit && declaredSource !== undefined && declaredSource !== info.scope) continue
        const out = statusRow(info, row.status)
        // 插件连接错误可能携带原始请求地址或命令参数，不跨 Web 边界。
        if (row.error && !plugin) out.error = row.error
        if (row.tools !== undefined) {
            out.tools = row.tools.map(tool => (tool.description !== undefined ? { name: tool.name, description: tool.description } : { name: tool.name }))
        }
        rows.push(out)
    }
    rows.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    return rows
}

const PROBE_DEADLINE = 'mcp-probe-deadline'

/** 同进程取样并逐行公布；SDK 快照可能暂时缺行或尚未附上工具。 */
async function sampleTargets(
    cwd: string,
    targets: McpServerInfo[],
    signal: AbortSignal,
    deps: McpStatusDeps,
    publish: (servers: McpStatusRow[]) => void,
    launch: ProbeLaunch,
): Promise<McpStatusRow[]> {
    const latest = new Map<string, McpStatusRow>()
    const snapshot = (unobserved: 'pending' | 'undetermined') => targets.map(target => {
        const row = latest.get(targetKey(target))
        return row && row.status !== 'pending' ? row : statusRow(target, unobserved)
    })
    async function collect(sample: McpServerStatus[], readSkippedTools?: () => Promise<McpSkippedToolsByServer>) {
        const rows = alignStatusRows(sample, targets, launch.execution?.plan.explicitOrdinary)
        const skipped = readSkippedTools && rows.some(row => !row.pluginInstanceId && row.status === 'connected' && row.tools)
            ? await waitForMcpOperation(readSkippedTools(), signal).catch(() => undefined) : undefined
        for (const row of rows) {
            const key = statusRowKey(row.scope, row.name, row.pluginInstanceId)
            const previous = latest.get(key)
            if (row.status === 'connected') {
                // 新清单权威；缺清单的连接快照才保留同轮已有数据。
                if (row.tools === undefined && previous?.status === 'connected') {
                    row.tools = previous.tools
                    row.skippedTools = previous.skippedTools
                } else if (row.tools && !row.pluginInstanceId) {
                    const declared = skipped?.get(row.name)
                    if (declared?.length) {
                        const available = new Set(row.tools.map(tool => tool.name))
                        const missing = declared.filter(tool => !available.has(tool.name))
                        if (missing.length) row.skippedTools = missing
                    }
                }
            }
            latest.set(key, row)
        }
        publish(snapshot('pending'))
    }
    let opening: ReturnType<OpenProbe> | undefined
    try {
        publish(snapshot('pending'))
        signal.throwIfAborted()
        if (deps.prober) {
            await collect(await waitForMcpOperation(deps.prober(cwd), signal))
        } else {
            opening = (deps.openProbe ?? openProbe)(cwd, signal, launch)
            const session = await waitForMcpOperation(opening, signal)
            for (;;) {
                signal.throwIfAborted()
                await collect(await waitForMcpOperation(session.sample(), signal), session.readSkippedTools)
                if (targets.every(target => {
                    const row = latest.get(targetKey(target))
                    return row && row.status !== 'pending' && (row.status !== 'connected' || row.tools !== undefined)
                })) break
                await delay(deps.sampleIntervalMs ?? 1_000, undefined, { signal })
            }
        }
    } catch (error) {
        if (signal.reason !== PROBE_DEADLINE) throw error
    } finally {
        // 取消可先于 SDK 工厂完成；后续轮次仍须等迟到资源的关闭结果。
        const session = await opening?.catch(error => {
            if (error instanceof ProbeReapError) throw error
            return undefined
        })
        await session?.close()
    }
    return snapshot('undetermined')
}

export interface McpStatusService {
    getStatus(view: McpProbeView, opts?: { refresh?: boolean }): Promise<McpStatusResponse>
    invalidate(view: McpProbeView): void
    stop(): Promise<void>
}

export function viewKey(view: McpProbeView): string {
    return view.kind === 'workspace' ? `ws:${view.path}` : view.kind
}

const STATUS_TTL_MS = 60_000

type ProbeRound = {
    key: string
    abort: AbortController
    response: McpStatusResponse
    finishedAt?: number
}

/** 每个视角一轮；进行中复用，终态仅在再次读取或手动刷新时判定是否换轮。 */
export function createMcpStatusService(deps: McpStatusDeps = {}): McpStatusService {
    const roots = (): McpScanRoots => deps.roots ?? defaultMcpScanRoots()
    const versionProber = deps.versionProber ?? probeClaudeCliVersionCached
    const area = deps.probeArea ?? openPerProcessProbeArea('mobi-probe-mcp')
    const readFingerprint = createFingerprintReader()
    const cacheNowMs = deps.cacheNowMs ?? (() => performance.now())
    const rounds = new Map<string, ProbeRound>()
    // 缓存失效不代表进程已退出；执行闩独立于结果表。
    const running = new Map<string, Promise<void>>()
    const unconfirmed = new Set<string>()
    const shutdown = new AbortController()
    let stopping: Promise<void> | undefined

    function invalidate(view?: McpProbeView): void {
        if (view?.kind === 'workspace') {
            const key = viewKey(view)
            const current = rounds.get(key)
            rounds.delete(key)
            current?.abort.abort()
        } else {
            for (const round of rounds.values()) round.abort.abort()
            rounds.clear()
        }
    }

    function readInventoryKey(roots: McpScanRoots, view: McpProbeView, plugins: ReturnType<typeof scanPluginInventory>): string {
        return configFingerprint([readFingerprint(roots, view), plugins.revision])
    }

    function isCurrent(vk: string, round: ProbeRound, view: McpProbeView, r: McpScanRoots, fingerprint: string): boolean {
        if (rounds.get(vk) !== round) return false
        if (readInventoryKey(r, view, scanPluginInventory(r, view)) === fingerprint) return true
        rounds.delete(vk)
        round.abort.abort()
        return false
    }

    function publish(vk: string, round: ProbeRound, view: McpProbeView, r: McpScanRoots, fingerprint: string, response: McpStatusResponse): void {
        if (!isCurrent(vk, round, view, r, fingerprint)) return
        const previous = round.response.phase === 'pending' ? round.response.previousServers : undefined
        round.response = response
        if (response.phase !== 'pending') {
            round.finishedAt = cacheNowMs()
        } else if (previous) {
            // 每行第一次得到本轮结果后永久淘汰其历史，即使它后来重新等待。
            const updated = new Set(response.servers.filter(row => row.status !== 'pending')
                .map(row => statusRowKey(row.scope, row.name, row.pluginInstanceId)))
            const previousServers = previous.filter(row => !updated.has(statusRowKey(row.scope, row.name, row.pluginInstanceId)))
            if (previousServers.length) round.response = { ...response, previousServers }
        }
    }

    async function run(vk: string, round: ProbeRound, view: McpProbeView, r: McpScanRoots, fingerprint: string, plugins: ReturnType<typeof scanPluginInventory>, remainingMs: number, version: string, machinePolicy?: MachinePolicy): Promise<void> {
        const timer = setTimeout(() => round.abort.abort(PROBE_DEADLINE), remainingMs)
        timer.unref?.()
        let cwd: ReturnType<ProbeArea['createDir']> | ReturnType<typeof openUnmanagedProbeDir> | undefined
        let staged: ReturnType<ProbeArea['createDir']> | undefined
        const publishCurrent = (response: McpStatusResponse) => publish(vk, round, view, r, fingerprint, response)
        try {
            const targets = scanConfiguredInventory(r, view).filter(server => server.scope !== 'system')
            const skipped: McpStatusRow[] = []
            const ambiguous = new Set(plugins.ambiguous)
            for (const server of plugins.rows) {
                if (server.plugin?.enabled === false) skipped.push(statusRow(server, 'disabled'))
                else if (server.plugin?.enabled !== true || ambiguous.has(server.name)) skipped.push(statusRow(server, 'undetermined'))
                else targets.push(server)
            }
            let servers: McpStatusRow[] = []
            if (targets.length) {
                const tag = randomUUID()
                const privateRoot = join(area.root, tag)
                const production = !deps.prober && !deps.openProbe
                let execution: ProbeLaunch['execution']
                if (production && machinePolicy) {
                    const candidates = USE_PROBE_KEEPER ? targets : targets.filter(row => !row.plugin)
                    const plan = prepareProbeExecution({ roots: r, view, snapshot: plugins.snapshot, candidates, privateRoot, version, machinePolicy })
                    const permitted = new Set(plan.targets.map(targetKey))
                    for (const row of targets) if (!permitted.has(targetKey(row))) skipped.push(statusRow(row, 'undetermined'))
                    targets.splice(0, targets.length, ...plan.targets)
                    execution = { root: privateRoot, plan }
                    if (!USE_PROBE_KEEPER && targets.length) {
                        staged = area.createDir(tag)
                        stageProbeFiles(staged.path, JSON.stringify(plan.files))
                    }
                }
                const manageDirectory = USE_PROBE_KEEPER && view.kind !== 'workspace' && production
                if (targets.length) {
                    // 生产路径由 keeper 亲自创建托管目录；测试目录由测试宿主拥有。
                    cwd = view.kind === 'workspace' ? openUnmanagedProbeDir(view.path)
                        : manageDirectory ? openUnmanagedProbeDir(privateRoot) : staged ?? area.createDir(tag)
                    const verifyBeforeSpawn = () => {
                        round.abort.signal.throwIfAborted()
                        if (!isCurrent(vk, round, view, r, fingerprint)) throw new Error('拨测配置已失效')
                    }
                    servers = await sampleTargets(cwd.path, targets, round.abort.signal, deps, partial => {
                        publishCurrent({ phase: 'pending', servers: [...partial, ...skipped] })
                    }, { manageDirectory, execution, verifyBeforeSpawn })
                }
            }
            publishCurrent({ phase: 'resolved', probedAt: Date.now(), servers: [...servers, ...skipped] })
        } catch (error) {
            if (error instanceof ProbeReapError) {
                unconfirmed.add(vk)
                daemonLogger.warn(`[mcp] 无法确认旧轮退出，停止该视角拨测（view=${vk}）`)
            }
            if (rounds.get(vk) !== round) return
            const message = error instanceof Error ? error.message : String(error)
            daemonLogger.warn(`[mcp] 拨测失败（view=${vk}）：${message}`)
            const known = round.response.servers?.filter(row => row.status !== 'pending')
            publishCurrent({ phase: 'error', error: message, ...(known?.length ? { servers: known } : {}) })
        } finally {
            clearTimeout(timer)
            try {
                if (cwd?.kind === 'managed') cwd.dispose()
                if (staged && staged !== cwd) staged.dispose()
            } catch (error) {
                daemonLogger.warn(`[mcp] 无法清理拨测目录：${String(error)}`)
            }
        }
    }

    function stop(): Promise<void> {
        if (stopping) return stopping
        shutdown.abort()
        invalidate()
        stopping = waitForMcpOperation(Promise.all(running.values()), AbortSignal.timeout(2_500)).then(
            () => undefined,
            () => { daemonLogger.warn('[mcp] 关停时未能确认全部拨测进程退出') },
        )
        return stopping
    }

    return {
        invalidate,
        stop,
        async getStatus(view, opts) {
            shutdown.signal.throwIfAborted()
            const r = roots()
            const vk = viewKey(view)
            const timeoutMs = deps.probeTimeoutMs ?? 60_000
            const deadline = performance.now() + timeoutMs
            const versionSignal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(timeoutMs)])
            const version = await waitForMcpOperation(versionProber(), versionSignal)
            const machinePolicy = !deps.prober && !deps.openProbe
                ? await waitForMcpOperation(readProbeMachinePolicy(), versionSignal) : undefined
            shutdown.signal.throwIfAborted()
            const plugins = scanPluginInventory(r, view)
            const fingerprint = readInventoryKey(r, view, plugins)
            const policyRevision = machinePolicy && configFingerprint([
                JSON.stringify(machinePolicy.machinePolicy),
                ...machinePolicy.sources.filter(layer => layer.source === 'managed').map(layer => JSON.stringify(mcpConfigFragment(layer.settings))),
            ])
            const key = `${version}|${fingerprint}|${policyRevision ?? ''}`
            const current = rounds.get(vk)
            const sameConfig = current?.key === key ? current : undefined
            if (sameConfig && (sameConfig.finishedAt === undefined
                || (!opts?.refresh && cacheNowMs() - sameConfig.finishedAt < STATUS_TTL_MS))) {
                return sameConfig.response
            }
            // 换配置或显式失效后绝不沿用历史；未确认的行也不算上次结果。
            // 同配置可暂留连接/工具快照，但跳过原因只属于产生它的那一轮。
            const previousServers = sameConfig?.response.servers
                ?.filter(row => row.status !== 'pending' && row.status !== 'undetermined')
                .map(({ skippedTools: _oldDiagnostics, ...row }) => row)
            const initial: McpStatusResponse = {
                phase: 'pending', servers: [],
                ...(previousServers?.length && { previousServers }),
            }
            const round: ProbeRound = { key, abort: new AbortController(), response: initial }
            rounds.set(vk, round)
            current?.abort.abort()
            const previous = running.get(vk)
            const expireWaiting = () => {
                publish(vk, round, view, r, fingerprint, { phase: 'error', error: '等待拨测启动超时' })
                round.abort.abort(PROBE_DEADLINE)
            }
            // 等待旧进程退出时也必须按时告知客户端；执行闩仍保留到旧轮真正退出。
            const waiting = previous ? setTimeout(expireWaiting, Math.max(0, deadline - performance.now())) : undefined
            waiting?.unref?.()
            const stopWaiting = () => clearTimeout(waiting)
            round.abort.signal.addEventListener('abort', stopWaiting, { once: true })
            const start = () => {
                stopWaiting()
                round.abort.signal.removeEventListener('abort', stopWaiting)
                if (round.abort.signal.aborted) return
                if (unconfirmed.has(vk)) {
                    publish(vk, round, view, r, fingerprint, { phase: 'error', error: '上一轮拨测进程退出未确认' })
                    return
                }
                const remaining = deadline - performance.now()
                if (remaining <= 0) return expireWaiting()
                return run(vk, round, view, r, fingerprint, plugins, remaining, version, machinePolicy)
            }
            const done = (previous ? previous.then(start) : Promise.resolve(start())).finally(() => {
                stopWaiting()
                round.abort.signal.removeEventListener('abort', stopWaiting)
                if (running.get(vk) === done) running.delete(vk)
            })
            running.set(vk, done)
            void done.catch(error => daemonLogger.warn(`[mcp] 拨测轮次收尾异常（view=${vk}）：${String(error)}`))
            return initial
        },
    }
}
