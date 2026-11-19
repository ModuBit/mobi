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

/**
 * MCP OAuth 授权流服务（mcp-mgmt 票 08）：方案 D（SDK 控制面 API）发起 + daemon
 * 回调喂回 + pending 流生命周期治理 + 方案 C（CLI login paste-back）兜底 + probe
 * 孤儿回收。
 *
 * 链路（spec 决策 6，票 07 实证）：needs-auth 行「授权」→ POST authenticate →
 * daemon spawn 长驻 probe 会话（SDK query，oauthProbeSession.ts）→ 同会话
 * `mcpAuthenticate(name, redirectUri=daemon 回调 URL 含 flow=<id>)` → authUrl 交
 * web 新窗口 → IdP 302 落 daemon 回调路由 → 按 flow 查 pending 表 → **同一 query
 * 实例** `mcpSubmitOAuthCallbackUrl`（code_verifier 在该 CLI 进程内存）→ 杀 probe
 * → 状态重拨。
 *
 * pending 流生命周期（纯内存不持久化——verifier 随进程亡，持久化无意义）：
 * - TTL 10 分钟；expiresAt 为唯一事实源（recurringTask 原语哲学：timer 只做驱动），
 *   惰性判定为主（回调 / 顶替 / 状态轮询各读路径先 reap）+ 单发 timer 及时驱动 +
 *   60s sweep 兜底（票 06 原语）
 * - 同 server 重复发起 → 新流顶替（杀旧 probe + 清条目）；不同视角（global 与各
 *   workspace）同名互不顶替
 * - 迟到回调 flow 未命中 → 失败页语义（不 500）；daemon 重启 = 全部作废
 *
 * probe 孤儿回收：spawn 时 CLI pid 落 pidfile（托管根 $TMPDIR/mobi-probe-oauth-<
 * daemonPid>/）；新 daemon 启动扫 pidfile → owner daemon 已死的目录才处理 →
 * isProcessAlive 且 **ppid==1（已 reparent 才是真孤儿）** → 按 pid 精确杀（防误杀
 * 并存 daemon / pid 复用）。第一道防线是管道断裂自退（spec 实测 ~2s），本层是保险。
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { killProcess, isProcessAlive } from '@mobi/node-core/utils/process'
import { getClaudeExecutablePath } from '@mobi/node-core/claudeSdk/claudeExecutable'
import { recurringTask, type RecurringTaskHandle } from '@mobi/node-core/utils/recurringTask'
import { daemonLogger } from '../logger'
import { configuration } from '../configuration'
import type { McpProbeView } from './mcpProber'
// seam 形状单一声明源在 mcpDeps（票 08）：本层与实现层（oauthProbeSession.ts）各自
// 单向 import 本文件所在层，避免互相引用成环（depcruise no-circular）
import type { McpOAuthDeps, McpOAuthProbeSession, McpCliLoginProcess } from './mcpDeps'
import { spawnCliLoginProcess, spawnOAuthProbeSession } from './oauthProbeSession'

// 兼容 re-export：既有测试与路由从本文件引 seam 类型；仅类型出边，无环
export type { McpOAuthDeps, McpOAuthProbeSession, McpCliLoginProcess, OAuthSessionFactory, LoginSessionFactory } from './mcpDeps'

/** flow TTL：10 分钟（对齐授权码典型有效期，spec 决策 6） */
export const MCP_OAUTH_FLOW_TTL_MS = 600_000
/** sweep 周期：60s（票 06 recurringTask 原语；tick 只做驱动，判定以 expiresAt 为准） */
export const MCP_OAUTH_SWEEP_INTERVAL_MS = 60_000
/** probe 会话 CLI 进程启动等待上限（毫秒） */
export const MCP_OAUTH_INIT_TIMEOUT_MS = 30_000
/** 方案 C 读授权 URL 等待上限（毫秒） */
export const MCP_OAUTH_LOGIN_URL_TIMEOUT_MS = 30_000

// （会话 / 进程 seam 与服务依赖的形状声明已收口 mcpDeps.ts，文件头 re-export 兼容）

/** 回调处理结局：成功 / 喂回失败 / 已过期或不存在（路由按此渲染不同提示页） */
export type McpOAuthCallbackOutcome = 'success' | 'failed' | 'expired-or-unknown'

/** 流服务公开面（mcp-mgmt 票 08 路由的唯一业务入口） */
export interface McpOAuthService {
    /** 发起授权：spawn probe + mcpAuthenticate → authUrl（失败 reject，路由转 502） */
    startFlow(serverName: string, view: McpProbeView): Promise<{ authUrl: string }>
    /** 喂回 IdP 回调完整 URL：按 flow 查表 → 同实例 submit → 杀 probe → 状态重拨 */
    handleCallbackUrl(url: string): Promise<McpOAuthCallbackOutcome>
    /** 方案 C 发起：spawn `claude mcp login --no-browser` → 授权 URL */
    startCliLogin(serverName: string, view: McpProbeView): Promise<{ loginUrl: string }>
    /** 方案 C 回填：粘贴的回调 URL 写 CLI stdin（paste-back）→ 状态重拨 */
    submitCliLoginPasteback(serverName: string, view: McpProbeView, callbackUrl: string): Promise<void>
    /** 清除授权：短命 probe 会话 mcpClearAuth（logout 语义）→ 状态重拨 */
    clearAuth(serverName: string, view: McpProbeView): Promise<void>
    /** 过期流惰性回收（回调 / 顶替 / 状态轮询读路径先判） */
    reapExpired(): void
    /** 停 sweep + 杀全部在途流（测试收尾；未来 daemon stop 接线） */
    stop(): void
}

// ── 启动清孤儿 ──

/** 孤儿回收判定 seam（测试注入；生产 = isProcessAlive / ps / killProcess） */
export interface OrphanSweepSeams {
    isAlive(pid: number): boolean
    readPpid(pid: number): number | null
    kill(pid: number): void
}

/** 生产 ppid 读取：`ps -o ppid= -p <pid>`（macOS 无 /proc；进程已死返回 null） */
function readPpidViaPs(pid: number): number | null {
    try {
        const proc = Bun.spawnSync(['ps', '-o', 'ppid=', '-p', String(pid)])
        const value = Number.parseInt(proc.stdout.toString().trim(), 10)
        return Number.isFinite(value) && value > 0 ? value : null
    } catch {
        return null
    }
}

/** 生产杀口：SIGTERM → SIGKILL 升级（killProcess），fire-and-forget */
function killViaProcess(pid: number): void {
    void killProcess(pid).catch(() => {})
}

/**
 * 启动清孤儿：扫 tmpRoot 下的 `mobi-probe-oauth-<ownerPid>` 托管根。规则：
 * - owner = 当前进程 → 跳过（本轮正在用）
 * - owner 还活着（同机并存 daemon，E2E/生产双活）→ 整目录跳过（它自己管自己的产物）
 * - owner 已死 → 目录内每个 pidfile：活着且 ppid==1（已 reparent 才是真孤儿）→ 按
 *   pid 精确杀；随后整个目录清理（死 daemon 的陈旧产物）
 *
 * 返回被杀孤儿数（可观测性）。生产 seams 见文件内函数；测试注入录制 seams。
 */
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
        if (ownerPid === process.pid) continue // 自己的托管根：本轮正在用
        if (seams.isAlive(ownerPid)) continue // 并存 daemon 活着：绝不动它的目录
        const dir = join(tmpRoot, item.name)
        try {
            for (const file of readdirSync(dir).sort()) {
                if (!file.endsWith('.pid')) continue
                const pid = Number.parseInt(readFileSync(join(dir, file), 'utf-8').trim(), 10)
                if (!Number.isFinite(pid) || pid <= 0) continue
                if (!seams.isAlive(pid)) continue // 已自退（管道断裂第一道防线生效）
                if (seams.readPpid(pid) !== 1) continue // 未 reparent = 父仍在，不是真孤儿
                seams.kill(pid) // 按 pid 精确杀（防误杀并存 daemon 的活 probe / 复用 pid）
                killed += 1
            }
        } catch (error) {
            daemonLogger.warn(`[mcp] 孤儿 pidfile 扫描失败（dir=${dir}）：${error instanceof Error ? error.message : String(error)}`)
        }
        rmSync(dir, { recursive: true, force: true })
    }
    return killed
}

// ── 服务 ──

/** 托管产物：flow 目录（global 视角 probe 的 cwd）+ pidfile（孤儿回收凭据），创建时即定形 */
interface ManagedArtifacts {
    dir: string
    pidfilePath: string
}

/** 方案 D pending 流条目 */
interface SdkFlowEntry {
    flowId: string
    serverName: string
    view: McpProbeView
    session: McpOAuthProbeSession
    expiresAt: number
    timer: ReturnType<typeof setTimeout>
    managed: ManagedArtifacts
}

/** 方案 C CLI login 条目 */
interface CliLoginEntry {
    proc: McpCliLoginProcess
    expiresAt: number
    timer: ReturnType<typeof setTimeout>
}

/** 视角 + server 名 → 顶替键（global 与各 workspace 同名互不顶替） */
function serverKey(view: McpProbeView, serverName: string): string {
    return `${view.kind === 'global' ? 'global' : `ws:${view.path}`}|${serverName}`
}

export function createMcpOAuthService(deps: McpOAuthDeps = {}): McpOAuthService {
    const ttlMs = deps.ttlMs ?? MCP_OAUTH_FLOW_TTL_MS
    const sweepIntervalMs = deps.sweepIntervalMs ?? MCP_OAUTH_SWEEP_INTERVAL_MS
    const initTimeoutMs = deps.initTimeoutMs ?? MCP_OAUTH_INIT_TIMEOUT_MS
    const loginUrlTimeoutMs = deps.loginUrlTimeoutMs ?? MCP_OAUTH_LOGIN_URL_TIMEOUT_MS
    const now = deps.now ?? Date.now
    const spawnSession = deps.spawnSession ?? ((cwd, onPid) => spawnOAuthProbeSession(cwd, { initTimeoutMs, onPid }))
    const loginSpawn = deps.loginSpawn ?? ((exe, args, cwd) => spawnCliLoginProcess(exe, args, cwd, { loginUrlTimeoutMs }))
    const resolveClaudeExe = async (): Promise<string> =>
        (await deps.claudeExecutablePath?.()) ?? (await getClaudeExecutablePath()) ?? 'claude'
    const callbackBaseUrl = (): string =>
        typeof deps.callbackBaseUrl === 'function' ? deps.callbackBaseUrl() : deps.callbackBaseUrl ?? configuration.publicUrl
    const refreshStatus = deps.refreshStatus ?? (() => {})
    const probeRoot = deps.probeRoot ?? join(tmpdir(), `mobi-probe-oauth-${process.pid}`)

    const flows = new Map<string, SdkFlowEntry>() // flowId → 条目
    const flowsByServer = new Map<string, string>() // serverKey → flowId（顶替索引）
    const cliLogins = new Map<string, CliLoginEntry>() // serverKey → 条目

    // ── 托管产物 ──

    function createManagedArtifacts(tag: string): ManagedArtifacts {
        mkdirSync(probeRoot, { recursive: true })
        const pidfilePath = join(probeRoot, `${tag}.pid`)
        const dir = join(probeRoot, tag)
        mkdirSync(dir, { recursive: true })
        return { dir, pidfilePath }
    }

    function writePidfile(managed: ManagedArtifacts, pid: number): void {
        try {
            writeFileSync(managed.pidfilePath, String(pid))
        } catch (error) {
            // pidfile 落盘失败不致命：第一道防线（管道断裂自退）仍在，孤儿保险退化
            daemonLogger.warn(`[mcp] OAuth probe pidfile 落盘失败（${managed.pidfilePath}）：${error instanceof Error ? error.message : String(error)}`)
        }
    }

    function cleanupArtifacts(managed: ManagedArtifacts | null | undefined): void {
        if (!managed) return
        rmSync(managed.dir, { recursive: true, force: true })
        rmSync(managed.pidfilePath, { force: true })
    }

    // ── 生命周期原语 ──

    function detachSdkEntry(entry: SdkFlowEntry): void {
        clearTimeout(entry.timer)
        flows.delete(entry.flowId)
        flowsByServer.delete(serverKey(entry.view, entry.serverName))
    }

    function killSdkEntry(entry: SdkFlowEntry): void {
        detachSdkEntry(entry)
        try {
            entry.session.kill()
        } catch { /* 已终止 */ }
        cleanupArtifacts(entry.managed)
    }

    /** 到期判定：expiresAt 是唯一事实源，timer 只做驱动（recurringTask 原语哲学） */
    function expireIfPast(entry: SdkFlowEntry): boolean {
        if (now() < entry.expiresAt) return false
        killSdkEntry(entry)
        return true
    }

    function expireCliIfPast(key: string, entry: CliLoginEntry): boolean {
        if (now() < entry.expiresAt) return false
        clearTimeout(entry.timer)
        entry.proc.kill()
        cliLogins.delete(key)
        return true
    }

    function reapExpired(): void {
        for (const entry of [...flows.values()]) expireIfPast(entry)
        for (const [key, entry] of [...cliLogins]) expireCliIfPast(key, entry)
    }

    // sweep 兜底：60s 一拍，按时钟判定回收（票 06 原语；tick 抛错已隔离）
    const sweepHandle: RecurringTaskHandle = recurringTask({
        name: 'mcp-oauth-flow-sweep',
        intervalMs: sweepIntervalMs,
        now,
        tick: () => reapExpired(),
    })

    // ── 方案 D：发起 + 喂回 ──

    async function startFlow(serverName: string, view: McpProbeView): Promise<{ authUrl: string }> {
        const key = serverKey(view, serverName)
        reapExpired() // 顶替读路径先判过期

        // 同 server 顶替：杀旧 probe + 清条目（授权码 verifier 随旧进程亡，状态回 needs-auth）
        const oldId = flowsByServer.get(key)
        if (oldId) {
            const old = flows.get(oldId)
            if (old) {
                daemonLogger.info(`[mcp] OAuth 重发顶替旧流：${serverName}（flow=${old.flowId}）`)
                killSdkEntry(old)
            }
        }

        const flowId = randomUUID()
        const managed = createManagedArtifacts(flowId)
        // cwd 规则：user scope → 托管目录（token 落 Keychain 按 endpoint 全局共享，cwd
        // 只影响可见性）；local/project → 该 workspace cwd（用户目录绝不创建/清理文件）
        const cwd = view.kind === 'global' ? managed.dir : view.path
        let session: McpOAuthProbeSession | null = null
        try {
            session = await spawnSession(cwd, pid => writePidfile(managed, pid))
            const redirectUri = `${callbackBaseUrl()}/api/mcp/oauth/callback?flow=${encodeURIComponent(flowId)}`
            const result = await session.authenticate(serverName, redirectUri)

            // 登记 pending 流：TTL 单发 timer 及时驱动（到期判定仍走 expiresAt）
            const entry: SdkFlowEntry = {
                flowId,
                serverName,
                view,
                session,
                expiresAt: now() + ttlMs,
                timer: null as unknown as ReturnType<typeof setTimeout>,
                managed,
            }
            entry.timer = setTimeout(() => {
                if (now() >= entry.expiresAt) killSdkEntry(entry)
            }, ttlMs)
            entry.timer.unref?.()
            flows.set(flowId, entry)
            flowsByServer.set(key, flowId)
            daemonLogger.info(`[mcp] OAuth 发起：${serverName}（flow=${flowId}，view=${view.kind}）`)
            return { authUrl: result.authUrl }
        } catch (error) {
            // 半成品清理：杀会话（若已建）+ 托管产物；错误上抛由路由转 502（web 降级方案 C）
            session?.kill()
            cleanupArtifacts(managed)
            const message = error instanceof Error ? error.message : String(error)
            daemonLogger.warn(`[mcp] OAuth 发起失败：${serverName}：${message}`)
            throw error
        }
    }

    async function handleCallbackUrl(rawUrl: string): Promise<McpOAuthCallbackOutcome> {
        reapExpired() // 回调读路径先判过期
        let flowId: string | null
        try {
            flowId = new URL(rawUrl).searchParams.get('flow')
        } catch {
            flowId = null
        }
        const entry = flowId ? flows.get(flowId) : undefined
        if (!entry) {
            daemonLogger.warn(`[mcp] OAuth 回调未命中（flow=${flowId ?? '∅'}）——已过期或不存在`)
            return 'expired-or-unknown'
        }

        // 先摘条目（幂等防双回调双喂回）；喂回需要会话活着，喂完再杀
        detachSdkEntry(entry)
        try {
            await entry.session.submitCallbackUrl(entry.serverName, rawUrl)
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            daemonLogger.warn(`[mcp] OAuth 回调喂回失败：${entry.serverName}：${message}`)
            entry.session.kill()
            cleanupArtifacts(entry.managed)
            return 'failed'
        }
        entry.session.kill()
        cleanupArtifacts(entry.managed)
        daemonLogger.info(`[mcp] OAuth 回调喂回成功：${entry.serverName}（flow=${entry.flowId}）→ 状态重拨`)
        refreshStatus(entry.view)
        return 'success'
    }

    // ── 方案 C 兜底：CLI login paste-back ──

    async function startCliLogin(serverName: string, view: McpProbeView): Promise<{ loginUrl: string }> {
        const key = serverKey(view, serverName)
        reapExpired()

        const old = cliLogins.get(key)
        if (old) {
            clearTimeout(old.timer)
            old.proc.kill()
            cliLogins.delete(key)
        }

        const exe = await resolveClaudeExe()
        const proc = await loginSpawn(exe, ['mcp', 'login', serverName, '--no-browser'], view.kind === 'workspace' ? view.path : undefined)
        try {
            const loginUrl = await proc.readLoginUrl()
            const entry: CliLoginEntry = { proc, expiresAt: now() + ttlMs, timer: null as unknown as ReturnType<typeof setTimeout> }
            entry.timer = setTimeout(() => {
                // 到期判定走 expiresAt（事实源），timer 只做驱动；条目可能已被 pasteback/顶替清走
                const current = cliLogins.get(key)
                if (current === entry && now() >= entry.expiresAt) {
                    clearTimeout(entry.timer)
                    entry.proc.kill()
                    cliLogins.delete(key)
                }
            }, ttlMs)
            entry.timer.unref?.()
            cliLogins.set(key, entry)
            daemonLogger.info(`[mcp] 方案 C CLI login 发起：${serverName}（view=${view.kind}）`)
            return { loginUrl }
        } catch (error) {
            proc.kill()
            const message = error instanceof Error ? error.message : String(error)
            daemonLogger.warn(`[mcp] 方案 C CLI login 失败：${serverName}：${message}`)
            throw error
        }
    }

    async function submitCliLoginPasteback(serverName: string, view: McpProbeView, callbackUrl: string): Promise<void> {
        const key = serverKey(view, serverName)
        const entry = cliLogins.get(key)
        if (!entry) throw new Error('无进行中的手动授权流程（可能已超时或 daemon 重启），请重新发起')
        clearTimeout(entry.timer)
        cliLogins.delete(key)
        try {
            await entry.proc.pasteback(callbackUrl)
        } finally {
            entry.proc.kill()
        }
        daemonLogger.info(`[mcp] 方案 C pasteback 成功：${serverName} → 状态重拨`)
        refreshStatus(view)
    }

    // ── 清除授权（logout 语义） ──

    async function clearAuth(serverName: string, view: McpProbeView): Promise<void> {
        const managed = createManagedArtifacts(`clear-${randomUUID()}`)
        const cwd = view.kind === 'global' ? managed.dir : view.path
        let session: McpOAuthProbeSession | null = null
        try {
            session = await spawnSession(cwd, () => {})
            await session.clearAuth(serverName)
        } finally {
            session?.kill()
            cleanupArtifacts(managed)
        }
        daemonLogger.info(`[mcp] 已清除 OAuth 授权：${serverName}（view=${view.kind}）→ 状态重拨`)
        refreshStatus(view)
    }

    function stop(): void {
        sweepHandle.stop()
        for (const entry of [...flows.values()]) killSdkEntry(entry)
        for (const [key, entry] of [...cliLogins]) {
            clearTimeout(entry.timer)
            entry.proc.kill()
            cliLogins.delete(key)
        }
    }

    // 启动清孤儿（保险层）：扫上一任 daemon 的托管根，真孤儿按 pid 精确杀。fire-and-forget，
    // 失败只记日志（孤儿还有管道断裂自退兜着）
    if (deps.sweepOrphansOnStart !== false) {
        void sweepOrphanProbeSessions(tmpdir(), {
            isAlive: pid => isProcessAlive(pid),
            readPpid: pid => readPpidViaPs(pid),
            kill: pid => killViaProcess(pid),
        })
            .then(count => {
                if (count > 0) daemonLogger.info(`[mcp] 启动清孤儿：回收 ${count} 个 OAuth probe 孤儿进程`)
            })
            .catch(error => {
                daemonLogger.warn(`[mcp] 启动清孤儿失败（忽略）：${error instanceof Error ? error.message : String(error)}`)
            })
    }

    return {
        startFlow,
        handleCallbackUrl,
        startCliLogin,
        submitCliLoginPasteback,
        clearAuth,
        reapExpired,
        stop,
    }
}
