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

import { randomUUID } from 'node:crypto'
import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { killProcess, isProcessAlive } from '@mobi/node-core/utils/process'
import { prepareClaudeSpawn } from '@mobi/node-core/claudeSdk/claudeSpawn'
import { openPerProcessProbeArea, openProbeAreaAt, type ManagedProbeDir } from '@mobi/node-core/utils/managedProbeDir'
import { recurringTask } from '@mobi/node-core/utils/recurringTask'
import { MCP_OAUTH_FLOW_TTL_MS, type McpAuthenticateResponse, type McpLoginStartResponse, type McpOAuthFlowStatus } from '@mobi/shared'
import { daemonLogger } from '../logger'
import { configuration } from '../configuration'
import { viewKey } from './mcpProber'
import type { McpConfigView } from './mcpScanner'
import { MCP_OAUTH_CALLBACK_PATH, type McpOAuthDeps, type McpOAuthProbeSession, type McpCliLoginProcess, type McpOAuthProcess } from './mcpDeps'
import { spawnCliLoginProcess, spawnOAuthProbeSession } from './oauthProbeSession'
import { waitForMcpOperation } from './mcpOperation'

const SWEEP_INTERVAL_MS = 60_000
const START_TIMEOUT_MS = 30_000
const WRITE_TIMEOUT_MS = 60_000
const SHUTDOWN_TIMEOUT_MS = 8_000

export type McpOAuthCallbackOutcome = 'success' | 'failed' | 'expired-or-unknown'

export interface McpOAuthService {
    startFlow(serverName: string, view: McpConfigView, signal?: AbortSignal): Promise<McpAuthenticateResponse>
    handleCallbackUrl(url: string, signal?: AbortSignal): Promise<McpOAuthCallbackOutcome>
    startCliLogin(serverName: string, view: McpConfigView, signal?: AbortSignal): Promise<McpLoginStartResponse>
    submitCliLoginPasteback(serverName: string, view: McpConfigView, flowId: string, callbackUrl: string, signal?: AbortSignal): Promise<void>
    getFlowStatus(flowId: string): McpOAuthFlowStatus
    cancelFlow(flowId: string): void
    clearAuth(serverName: string, view: McpConfigView): Promise<void>
    reapExpired(): void
    start(): void
    stop(): Promise<void>
}

/** 孤儿回收判定 seam：只清 owner 已死且已 reparent 的进程，不碰并存 daemon。 */
export interface OrphanSweepSeams {
    isAlive(pid: number): boolean
    readPpid(pid: number): number | null
    kill(pid: number): void
}

function readPpidViaPs(pid: number): number | null {
    try {
        const proc = Bun.spawnSync(['ps', '-o', 'ppid=', '-p', String(pid)])
        const value = Number.parseInt(proc.stdout.toString().trim(), 10)
        return Number.isFinite(value) && value > 0 ? value : null
    } catch {
        return null
    }
}

export async function sweepOrphanProbeSessions(tmpRoot: string, seams: OrphanSweepSeams): Promise<number> {
    let killed = 0
    let entries: import('node:fs').Dirent[]
    try {
        entries = readdirSync(tmpRoot, { withFileTypes: true })
    } catch {
        return 0
    }
    for (const item of entries) {
        if (!item.isDirectory()) continue
        const match = /^mobi-probe-oauth-(\d+)$/.exec(item.name)
        if (!match) continue
        const ownerPid = Number(match[1])
        if (ownerPid === process.pid || seams.isAlive(ownerPid)) continue
        const dir = join(tmpRoot, item.name)
        try {
            for (const file of readdirSync(dir).sort()) {
                if (!file.endsWith('.pid')) continue
                const pid = Number.parseInt(readFileSync(join(dir, file), 'utf-8').trim(), 10)
                if (!Number.isFinite(pid) || pid <= 0 || !seams.isAlive(pid) || seams.readPpid(pid) !== 1) continue
                seams.kill(pid)
                killed += 1
            }
        } catch (error) {
            daemonLogger.warn(`[mcp] 孤儿 pidfile 扫描失败（dir=${dir}）：${error instanceof Error ? error.message : String(error)}`)
        }
        rmSync(dir, { recursive: true, force: true })
    }
    return killed
}

interface ManagedArtifacts {
    dir: ManagedProbeDir
    pidfilePath: string
}

type FlowResource = { kind: 'sdk'; process: McpOAuthProbeSession } | { kind: 'cli'; process: McpCliLoginProcess; loginState: string | null }
type FlowStatus = McpOAuthFlowStatus['status']
type TerminalStatus = Exclude<FlowStatus, 'pending'>
interface Flow {
    id: string
    key: string
    name: string
    view: McpConfigView
    controller: AbortController
    expiresAt: number
    timer: ReturnType<typeof setTimeout>
    managed?: ManagedArtifacts
    process?: McpOAuthProcess
    /** starting 无链接；waiting 仅可消费一次；writing 仍归流程所有，直到结束。 */
    phase: 'starting' | 'waiting' | 'writing'
    resource?: FlowResource
}

const targetKey = (view: McpConfigView, name: string) => JSON.stringify([viewKey(view), name])
const settled = (promise: Promise<unknown>) => promise.then(() => {}, () => {})

function parseHttpUrl(raw: string): URL {
    // C 会把原字符串写入 PTY，换行或控制字符不能作为多条 stdin 命令透传。
    // eslint-disable-next-line no-control-regex -- 明确拒绝控制字符
    if (/[\x00-\x1f\x7f]/.test(raw)) throw new Error('无效的授权 URL')
    const url = new URL(raw)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('无效的授权 URL')
    return url
}

export function createMcpOAuthService(deps: McpOAuthDeps = {}): McpOAuthService {
    const ttlMs = deps.ttlMs ?? MCP_OAUTH_FLOW_TTL_MS
    const startMs = deps.initTimeoutMs ?? START_TIMEOUT_MS
    const loginMs = deps.loginUrlTimeoutMs ?? START_TIMEOUT_MS
    const writeMs = deps.writeTimeoutMs ?? WRITE_TIMEOUT_MS
    const now = deps.now ?? Date.now
    const spawnSession = deps.spawnSession ?? ((cwd, onPid, signal) => spawnOAuthProbeSession(cwd, { signal, onPid }))
    const loginSpawn = deps.loginSpawn ?? ((exe, args, cwd, signal) => spawnCliLoginProcess(exe, args, cwd, { signal }))
    const area = deps.probeRoot ? openProbeAreaAt(deps.probeRoot) : openPerProcessProbeArea('mobi-probe-oauth')
    const shutdown = new AbortController()
    const current = new Map<string, Flow>()
    const active = new Map<string, Flow>()
    const results = new Map<string, { status: TerminalStatus; forgetAt: number }>()
    const writes = new Map<string, Promise<void>>()
    const closing = new Set<Promise<void>>()
    const runningClears = new Set<Promise<void>>()
    let stopping: Promise<void> | undefined

    function createArtifacts(id: string): ManagedArtifacts {
        return { dir: area.createDir(id), pidfilePath: join(area.root, `${id}.pid`) }
    }

    function recordPid(managed: ManagedArtifacts, pid: number): void {
        try { writeFileSync(managed.pidfilePath, String(pid)) }
        catch { daemonLogger.warn('[mcp] OAuth 进程 pidfile 落盘失败') }
    }

    function disposeArtifacts(managed?: ManagedArtifacts): void {
        if (!managed) return
        try {
            managed.dir.dispose()
            rmSync(managed.pidfilePath, { force: true })
        } catch { daemonLogger.warn('[mcp] OAuth 托管文件清理失败') }
    }

    function closeProcess(proc?: McpOAuthProcess, managed?: ManagedArtifacts): void {
        try { proc?.kill() }
        catch { daemonLogger.warn('[mcp] OAuth 进程关闭失败') }
        if (proc?.exited) {
            // 进程退出前保留 pidfile，daemon 此时异常退出仍可在下次启动时找回。
            const barrier = proc.exited.then(
                () => disposeArtifacts(managed),
                () => { daemonLogger.warn('[mcp] 无法确认 OAuth 进程已退出') },
            )
            closing.add(barrier)
            void barrier.then(() => closing.delete(barrier))
        } else disposeArtifacts(managed)
    }

    /** 异步工厂可能晚于取消才返回；此时只回收，不能登记进程或 pidfile。 */
    function acquire<T extends McpOAuthProcess>(work: Promise<T>, signal: AbortSignal, own: (proc: T) => void): Promise<T> {
        return waitForMcpOperation(work.then(proc => {
            if (signal.aborted) {
                closeProcess(proc)
                signal.throwIfAborted()
            }
            own(proc)
            return proc
        }), signal)
    }

    /** 仅当前持有者能释放索引。完成记录只保存结果，不保留授权链接、码或进程。 */
    function finish(flow: Flow, status: TerminalStatus): void {
        if (active.get(flow.id) !== flow) return
        active.delete(flow.id)
        if (current.get(flow.key) === flow) current.delete(flow.key)
        clearTimeout(flow.timer)
        results.set(flow.id, { status, forgetAt: Math.max(now(), flow.expiresAt) + SWEEP_INTERVAL_MS })
        flow.controller.abort(new Error(`OAuth flow ${status}`))
        closeProcess(flow.process, flow.managed)
    }

    function reapExpired(): void {
        const time = now()
        for (const flow of active.values()) {
            if (time >= flow.expiresAt) finish(flow, 'expired')
        }
        for (const [id, result] of results) {
            if (time >= result.forgetAt) results.delete(id)
        }
    }

    const sweep = recurringTask({ name: 'mcp-oauth-flow-sweep', intervalMs: deps.sweepIntervalMs ?? SWEEP_INTERVAL_MS, tick: reapExpired })

    function reserve(name: string, view: McpConfigView): Flow {
        shutdown.signal.throwIfAborted()
        reapExpired()
        const key = targetKey(view, name)
        const previous = current.get(key)
        if (previous) finish(previous, 'cancelled')
        const id = randomUUID()
        const timer = setTimeout(() => {
            const flow = active.get(id)
            if (flow && now() >= flow.expiresAt) finish(flow, 'expired')
        }, ttlMs)
        timer.unref?.()
        const flow: Flow = { id, key, name, view, controller: new AbortController(), expiresAt: now() + ttlMs, timer, phase: 'starting' }
        current.set(key, flow)
        active.set(id, flow)
        return flow
    }

    function begin(name: string, view: McpConfigView, budget: number, requestSignal?: AbortSignal) {
        requestSignal?.throwIfAborted()
        const flow = reserve(name, view)
        const signal = AbortSignal.any([flow.controller.signal, AbortSignal.timeout(budget), ...(requestSignal ? [requestSignal] : [])])
        return { flow, signal }
    }

    async function prepareFlow(flow: Flow, signal: AbortSignal): Promise<{ cwd: string; managed: ManagedArtifacts }> {
        const previousWrite = writes.get(flow.key)
        if (previousWrite) await waitForMcpOperation(previousWrite, signal)
        signal.throwIfAborted()
        const managed = flow.managed = createArtifacts(flow.id)
        return { managed, cwd: flow.view.kind === 'global' ? managed.dir.path : flow.view.path }
    }

    async function startFlow(name: string, view: McpConfigView, requestSignal?: AbortSignal): Promise<McpAuthenticateResponse> {
        const { flow, signal } = begin(name, view, startMs, requestSignal)
        try {
            const { cwd, managed } = await prepareFlow(flow, signal)
            signal.throwIfAborted()
            const session = await acquire(spawnSession(cwd, pid => {
                if (!signal.aborted) recordPid(managed, pid)
            }, signal), signal, proc => { flow.process = proc })
            signal.throwIfAborted()
            const raw = typeof deps.callbackBaseUrl === 'function' ? deps.callbackBaseUrl() : deps.callbackBaseUrl ?? configuration.publicUrl
            const redirect = `${raw.replace(/\/+$/, '')}${MCP_OAUTH_CALLBACK_PATH}?flow=${encodeURIComponent(flow.id)}`
            const result = await waitForMcpOperation(session.authenticate(name, redirect), signal)
            signal.throwIfAborted()
            if (!result.callbackExpected) throw new Error('SDK 授权通道未提供可回填的回调')
            parseHttpUrl(result.authUrl)
            flow.resource = { kind: 'sdk', process: session }
            flow.phase = 'waiting'
            return { authUrl: result.authUrl, flowId: flow.id }
        } catch (error) {
            finish(flow, requestSignal?.aborted ? 'cancelled' : 'failed')
            throw error
        }
    }

    async function startCliLogin(name: string, view: McpConfigView, requestSignal?: AbortSignal): Promise<McpLoginStartResponse> {
        const { flow, signal } = begin(name, view, loginMs, requestSignal)
        try {
            const { cwd, managed } = await prepareFlow(flow, signal)
            const executable = await waitForMcpOperation((async () =>
                (await deps.claudeExecutablePath?.()) ?? (await prepareClaudeSpawn()).executablePath)(), signal)
            signal.throwIfAborted()
            const proc = await acquire(loginSpawn(executable, ['mcp', 'login', name, '--no-browser'], cwd, signal), signal, child => {
                flow.process = child
                recordPid(managed, child.pid)
            })
            signal.throwIfAborted()
            const loginUrl = await waitForMcpOperation(proc.readLoginUrl(), signal)
            signal.throwIfAborted()
            flow.resource = { kind: 'cli', process: proc, loginState: parseHttpUrl(loginUrl).searchParams.get('state') }
            flow.phase = 'waiting'
            return { loginUrl, flowId: flow.id }
        } catch (error) {
            finish(flow, requestSignal?.aborted ? 'cancelled' : 'failed')
            throw error
        }
    }

    /** 控制请求的 reject 可能早于进程退出，不能据此释放真实凭据写锁。 */
    function writeBarrier(work: Promise<unknown>, proc: McpOAuthProcess): Promise<void> {
        return proc.exited ?? settled(work)
    }

    function trackWrite(key: string, barrier: Promise<void>): void {
        writes.set(key, barrier)
        void barrier.then(() => { if (writes.get(key) === barrier) writes.delete(key) })
    }

    function refresh(view: McpConfigView): void {
        try { deps.refreshStatus?.(view) }
        catch { daemonLogger.warn('[mcp] 更新授权后连接状态失败') }
    }

    async function completeFlow(flow: Flow, proc: McpOAuthProcess, work: (signal: AbortSignal) => Promise<unknown>, requestSignal?: AbortSignal): Promise<void> {
        // 在任何 await 之前先消费；但保留 current/active，允许 clear/stop 使本次回填失效。
        flow.phase = 'writing'
        const signal = AbortSignal.any([flow.controller.signal, AbortSignal.timeout(writeMs), ...(requestSignal ? [requestSignal] : [])])
        try {
            signal.throwIfAborted()
            const operation = work(signal)
            trackWrite(flow.key, writeBarrier(operation, proc))
            await waitForMcpOperation(operation, signal)
            signal.throwIfAborted()
            finish(flow, 'success')
            refresh(flow.view)
        } catch (error) {
            finish(flow, requestSignal?.aborted ? 'cancelled' : 'failed')
            throw error
        }
    }

    async function handleCallbackUrl(url: string, requestSignal?: AbortSignal): Promise<McpOAuthCallbackOutcome> {
        reapExpired()
        let flowId: string | null
        try { flowId = new URL(url).searchParams.get('flow') }
        catch { return 'expired-or-unknown' }
        const flow = flowId ? active.get(flowId) : undefined
        if (!flow || flow.phase !== 'waiting' || flow.resource?.kind !== 'sdk') return 'expired-or-unknown'
        const { process: session } = flow.resource
        try {
            await completeFlow(flow, session, () => session.submitCallbackUrl(flow.name, url), requestSignal)
            return 'success'
        } catch {
            return getFlowStatus(flow.id).status === 'failed' ? 'failed' : 'expired-or-unknown'
        }
    }

    async function submitCliLoginPasteback(name: string, view: McpConfigView, id: string, callbackUrl: string, requestSignal?: AbortSignal): Promise<void> {
        reapExpired()
        const flow = active.get(id)
        if (!flow || flow.key !== targetKey(view, name) || flow.phase !== 'waiting' || flow.resource?.kind !== 'cli') {
            throw new Error('无进行中的手动授权流程，请重新发起')
        }
        const { process: proc, loginState } = flow.resource
        await completeFlow(flow, proc, signal => {
            const parsed = parseHttpUrl(callbackUrl)
            if (loginState && parsed.searchParams.get('state') !== loginState) throw new Error('回调地址不属于本次授权，请重新发起')
            return proc.pasteback(callbackUrl, signal)
        }, requestSignal)
    }

    function getFlowStatus(id: string): McpOAuthFlowStatus {
        reapExpired()
        return { status: active.has(id) ? 'pending' : results.get(id)?.status ?? 'expired' }
    }

    function cancelFlow(id: string): void {
        const flow = active.get(id)
        if (flow) finish(flow, 'cancelled')
    }

    function clearAuth(name: string, view: McpConfigView): Promise<void> {
        const run = runClearAuth(name, view)
        const done = settled(run)
        runningClears.add(done)
        void done.then(() => runningClears.delete(done))
        return run
    }

    async function runClearAuth(name: string, view: McpConfigView): Promise<void> {
        shutdown.signal.throwIfAborted()
        const key = targetKey(view, name)
        const flow = current.get(key)
        if (flow) finish(flow, 'cancelled')
        const previous = writes.get(key) ?? Promise.resolve()
        const done = Promise.withResolvers<void>()
        trackWrite(key, previous.then(() => done.promise))
        const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(writeMs)])
        let managed: ManagedArtifacts | undefined
        let session: McpOAuthProbeSession | undefined
        let clearing: Promise<void> | undefined
        try {
            await waitForMcpOperation(previous, signal)
            signal.throwIfAborted()
            const dir = managed = createArtifacts(`clear-${randomUUID()}`)
            const cwd = view.kind === 'global' ? dir.dir.path : view.path
            session = await acquire(spawnSession(cwd, pid => {
                if (!signal.aborted) recordPid(dir, pid)
            }, signal), signal, proc => { session = proc })
            signal.throwIfAborted()
            const operation = session.clearAuth(name)
            clearing = writeBarrier(operation, session)
            await waitForMcpOperation(operation, signal)
            signal.throwIfAborted()
            refresh(view)
        } finally {
            closeProcess(session, managed)
            if (clearing) void clearing.then(done.resolve)
            else done.resolve()
        }
    }

    function start(): void {
        void Promise.resolve().then(() => sweepOrphanProbeSessions(tmpdir(), {
            isAlive: isProcessAlive,
            readPpid: readPpidViaPs,
            kill: pid => { void killProcess(pid).catch(() => {}) },
        })).catch(() => daemonLogger.warn('[mcp] OAuth 启动孤儿清扫失败'))
    }

    function stop(): Promise<void> {
        if (stopping) return stopping
        shutdown.abort(new Error('OAuth 服务已关闭'))
        sweep.stop()
        for (const flow of active.values()) finish(flow, 'cancelled')
        stopping = (async () => {
            // 清除操作不在授权表里；先等它的取消收尾，确保 closeProcess 已登记。
            const until = AbortSignal.timeout(SHUTDOWN_TIMEOUT_MS)
            try {
                await waitForMcpOperation(Promise.all(runningClears), until)
                await waitForMcpOperation(Promise.all(closing), until)
            } catch {
                daemonLogger.warn('[mcp] OAuth 进程关闭等待超时')
            }
        })()
        return stopping
    }

    return { startFlow, handleCallbackUrl, startCliLogin, submitCliLoginPasteback, getFlowStatus, cancelFlow, clearAuth, reapExpired, start, stop }
}
