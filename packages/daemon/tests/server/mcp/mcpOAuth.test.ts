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
 * MCP OAuth 流服务单测（mcp-mgmt 票 08）。
 *
 * probe 会话 / CLI login 进程全部注入 fake，fake timers 驱动 TTL：
 * - 发起链路：redirectUri 携带 flow 键、cwd 规则（global → 托管目录 / workspace → 自身）、
 *   pidfile 落盘、发起失败不留残留
 * - pending 流生命周期：TTL 过期惰性判定（回调 / 顶替读路径）、同 server
 *   顶替（杀旧 probe + 清条目）、迟到回调未命中、单发 timer 及时驱动、sweep 兜底、
 *   daemon 重启（新实例）全部作废
 * - 统一到期注册表不变量（expiring registry）：到期恰一次 dispose（惰性回收后残响
 *   timer 不再杀）、顶替竞态（旧 timer 触发不误伤新流——身份守卫内建）、方案 C
 *   单发 timer 驱动
 * - 回调链路：同一 fake session 实例喂回完整回调 URL、成功后杀 probe + 状态重拨、
 *   喂回失败如实报 failed
 * - 方案 C：CLI login 进程登记 / pasteback 回填 / 顶替 / 无流程报错
 * - 清除授权：短命 probe 会话 mcpClearAuth + 状态重拨
 * - 启动清孤儿：owner daemon 已死的 pidfile → 活着且 ppid==1 才杀（防误杀并存 daemon）
 * 真 SDK probe 会话与真 CLI login 进程不进单测——归真机全链路验证。
 */
import { describe, test, expect, vi, afterEach } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { McpAuthenticateResult } from '@mobi/node-core/claudeSdk/types'
import type { McpProbeView } from '../../../src/mcp/mcpProber'
import { createMcpOAuthService, sweepOrphanProbeSessions } from '../../../src/mcp/mcpOAuth'
import type { McpCliLoginProcess, McpOAuthProbeSession, LoginSessionFactory, OAuthSessionFactory } from '../../../src/mcp/mcpDeps'

/** 标准授权响应（票 07 实证形状） */
const AUTH_RESULT: McpAuthenticateResult = {
    authUrl: 'https://idp.test/authorize?client_id=abc',
    requiresUserAction: true,
    callbackExpected: true,
    redirectScheme: 'custom',
    state: 'st-1',
}

/** fake probe 会话：调用面全记录 */
interface FakeSession extends McpOAuthProbeSession {
    calls: string[]
    redirectUris: string[]
    submittedUrls: string[]
    authenticateError?: Error
    submitError?: Error
}

function makeFakeSession(overrides: { authenticateError?: Error; submitError?: Error } = {}): FakeSession {
    const calls: string[] = []
    const redirectUris: string[] = []
    const submittedUrls: string[] = []
    return {
        pid: 4242,
        calls,
        redirectUris,
        submittedUrls,
        authenticateError: overrides.authenticateError,
        submitError: overrides.submitError,
        async authenticate(serverName, redirectUri) {
            calls.push(`authenticate:${serverName}`)
            redirectUris.push(redirectUri)
            if (overrides.authenticateError) throw overrides.authenticateError
            return AUTH_RESULT
        },
        async submitCallbackUrl(_serverName, callbackUrl) {
            calls.push('submitCallbackUrl')
            submittedUrls.push(callbackUrl)
            if (overrides.submitError) throw overrides.submitError
            return {}
        },
        async clearAuth(serverName) {
            calls.push(`clearAuth:${serverName}`)
            return {}
        },
        kill() {
            calls.push('kill')
        },
    }
}

/** fake probe 会话工厂：cwd / onPid 观测 + 会话实例收集 */
function makeSessionFactory(opts: {
    overrides?: { authenticateError?: Error; submitError?: Error }
    onCwd?: (cwd: string) => void
    pid?: number
} = {}) {
    const sessions: FakeSession[] = []
    const factory: OAuthSessionFactory = async (cwd, onPid) => {
        opts.onCwd?.(cwd)
        const session = makeFakeSession(opts.overrides)
        const pid = opts.pid ?? 4242 + sessions.length
        sessions.push(session)
        onPid(pid)
        return session
    }
    return { sessions, factory }
}

/** fake CLI login 进程（方案 C）：URL 可配置，pasteback 记录 */
interface FakeLoginProcess extends McpCliLoginProcess {
    calls: string[]
    pastedUrl: string | null
    readLoginUrlError?: Error
    pastebackError?: Error
}

function makeLoginSessionFactory(opts: { loginUrl?: string; readLoginUrlError?: Error; pastebackError?: Error } = {}) {
    const processes: FakeLoginProcess[] = []
    const seenArgs: Array<{ exe: string; args: string[]; cwd: string | undefined }> = []
    const factory: LoginSessionFactory = async (exe, args, cwd) => {
        seenArgs.push({ exe, args, cwd })
        const calls: string[] = []
        const proc: FakeLoginProcess = {
            pid: 5000 + processes.length,
            calls,
            pastedUrl: null,
            readLoginUrlError: opts.readLoginUrlError,
            pastebackError: opts.pastebackError,
            async readLoginUrl() {
                calls.push('readLoginUrl')
                if (opts.readLoginUrlError) throw opts.readLoginUrlError
                return opts.loginUrl ?? 'https://idp.test/authorize?client_id=xyz'
            },
            async pasteback(callbackUrl) {
                calls.push('pasteback')
                proc.pastedUrl = callbackUrl
                if (opts.pastebackError) throw opts.pastebackError
            },
            kill() {
                calls.push('kill')
            },
        }
        processes.push(proc)
        return proc
    }
    return { processes, seenArgs, factory }
}

/** 服务测试共用夹具：fake 时钟 + 托管根 fixture + 依赖组装 */
interface ServiceHarness {
    fakeNow: number
    probeRoot: string
    refreshViews: McpProbeView[]
    makeService(opts?: {
        spawnSession?: OAuthSessionFactory
        loginSpawn?: LoginSessionFactory
        ttlMs?: number
        sweepIntervalMs?: number
    }): ReturnType<typeof createMcpOAuthService>
    cleanup(): void
}

function makeHarness(): ServiceHarness {
    const fakeNowBox = { value: 1_000_000 }
    const fixtureRoot = mkdtempSync(join(tmpdir(), 'mobi-mcp-oauth-fx-'))
    const probeRoot = join(fixtureRoot, 'probe-root')
    mkdirSync(probeRoot, { recursive: true })
    const refreshViews: McpProbeView[] = []
    const cleanupFns: Array<() => void> = []

    const harness: ServiceHarness = {
        get fakeNow() { return fakeNowBox.value },
        set fakeNow(v: number) { fakeNowBox.value = v },
        probeRoot,
        refreshViews,
        makeService(opts = {}) {
            const defaults = opts.spawnSession ? {} : { spawnSession: makeSessionFactory().factory }
            const service = createMcpOAuthService({
                ...defaults,
                spawnSession: opts.spawnSession,
                loginSpawn: opts.loginSpawn,
                callbackBaseUrl: 'http://daemon.test',
                refreshStatus: view => refreshViews.push(view),
                // fake 时钟注入（bun fake timers 不 patch Date.now，时钟与 timers 双轨推进）
                now: () => fakeNowBox.value,
                probeRoot,
                // 孤儿清扫移至显式 start()（生产装配层接线）——测试不调 start，构造纯函数
            })
            cleanupFns.push(() => service.stop())
            return service
        },
        cleanup() {
            for (const fn of cleanupFns) fn()
            rmSync(fixtureRoot, { recursive: true, force: true })
        },
    }
    return harness
}

/** 推进 fake 时钟与 timers：先推时钟（过期判定的事实源），再推 fake timers（驱动方） */
async function advance(harness: ServiceHarness, ms: number): Promise<void> {
    harness.fakeNow += ms
    // bun:test 的 vi 兼容层无 async 变体：退回同步推进 + 微任务冲刷（过期动作均为同步面）
    const anyVi = vi as unknown as { advanceTimersByTimeAsync?: (ms: number) => Promise<unknown> }
    if (typeof anyVi.advanceTimersByTimeAsync === 'function') {
        await anyVi.advanceTimersByTimeAsync(ms)
        return
    }
    vi.advanceTimersByTime(ms)
    for (let i = 0; i < 4; i++) await Promise.resolve()
}

const GLOBAL_VIEW: McpProbeView = { kind: 'global' }
const WS_VIEW = (path: string): McpProbeView => ({ kind: 'workspace', path })

/** 会话 / CLI 进程的被杀次数（「到期恰一次 dispose」不变量断言用） */
function killCount(target: { calls: string[] }): number {
    return target.calls.filter(c => c === 'kill').length
}

// fake timers 用完即还：本文件与 mcp 域其余测试共用 bun test 进程，泄漏 fake timers
// 会让后续文件的真实定时器（settle 等）永久挂起（同进程运行实测踩过）
afterEach(() => {
    vi.useRealTimers()
})

describe('createMcpOAuthService — 发起链路（startFlow）', () => {
    let harness: ServiceHarness
    afterEach(() => harness?.cleanup())

    test('成功发起：authUrl 返回、redirectUri 携带 flow 键、条目登记（回调可命中）', async () => {
        vi.useFakeTimers()
        harness = makeHarness()
        const { sessions, factory } = makeSessionFactory()
        const service = harness.makeService({ spawnSession: factory })

        const { authUrl } = await service.startFlow('linear', GLOBAL_VIEW)
        expect(authUrl).toBe(AUTH_RESULT.authUrl)

        // redirectUri = daemon 回调基址 + flow 键（daemon 关联回调的凭据）
        expect(sessions).toHaveLength(1)
        const redirectUri = sessions[0]!.redirectUris[0]!
        expect(redirectUri.startsWith('http://daemon.test/api/mcp/oauth/callback?flow=')).toBe(true)
        const flowId = new URL(redirectUri).searchParams.get('flow')!
        expect(flowId.length).toBeGreaterThan(0)

        // 回调按 flow 命中同一 session 实例
        const outcome = await service.handleCallbackUrl(`${redirectUri}&code=abc&state=st-1`)
        expect(outcome).toBe('success')
        expect(sessions[0]!.calls).toContain('submitCallbackUrl')
        expect(sessions[0]!.submittedUrls[0]).toContain('code=abc')
    })

    test('cwd 规则：global → 托管目录（probeRoot 子目录 + pidfile 落盘）；workspace → 自身目录', async () => {
        vi.useFakeTimers()
        harness = makeHarness()
        const wsDir = join(harness.probeRoot, '..', 'ws')
        mkdirSync(wsDir, { recursive: true })
        const globalSeen: string[] = []
        const wsSeen: string[] = []
        const globalFactory = makeSessionFactory({ onCwd: cwd => globalSeen.push(cwd) })
        const wsFactory = makeSessionFactory({ onCwd: cwd => wsSeen.push(cwd) })
        const service = harness.makeService({ spawnSession: globalFactory.factory })
        const wsService = harness.makeService({ spawnSession: wsFactory.factory })

        await service.startFlow('linear', GLOBAL_VIEW)
        expect(globalSeen).toHaveLength(1)
        // global cwd = probeRoot 下的按 flow 托管目录（票 02 目录语义：进程隔离 + 用完即删）
        expect(globalSeen[0]!.startsWith(harness.probeRoot)).toBe(true)
        expect(globalSeen[0]!).not.toBe(harness.probeRoot)
        // pidfile 落在托管根（内容 = onPid 上报的 CLI pid）
        const pidfiles = readdirSync(harness.probeRoot).filter(f => f.endsWith('.pid'))
        expect(pidfiles).toHaveLength(1)
        expect(readFileSync(join(harness.probeRoot, pidfiles[0]!), 'utf-8')).toBe('4242')

        await wsService.startFlow('linear', WS_VIEW(wsDir))
        expect(wsSeen).toEqual([wsDir])
        // workspace 视角 pidfile 同样落托管根（用户目录绝不落文件）
        expect(readdirSync(harness.probeRoot).filter(f => f.endsWith('.pid'))).toHaveLength(2)
    })

    test('发起失败（authenticate reject）→ 抛错 + 无条目残留 + 托管目录与 pidfile 清理', async () => {
        vi.useFakeTimers()
        harness = makeHarness()
        const { sessions, factory } = makeSessionFactory({ overrides: { authenticateError: new Error('Server not found: nope') } })
        const service = harness.makeService({ spawnSession: factory })

        await expect(service.startFlow('nope', GLOBAL_VIEW)).rejects.toThrow('Server not found')
        // 杀掉半成品会话，不留 pending 条目（迟到回调打不中）
        expect(sessions[0]!.calls).toContain('kill')
        expect(readdirSync(harness.probeRoot).filter(f => f.endsWith('.pid'))).toHaveLength(0)
        expect(readdirSync(harness.probeRoot).filter(f => f !== 'probe-root' && !f.endsWith('.pid'))).toHaveLength(0)
    })
})

describe('createMcpOAuthService — pending 流生命周期', () => {
    let harness: ServiceHarness
    afterEach(() => harness?.cleanup())

    test('同 server 重复发起 → 新流顶替：杀旧 probe + 清旧条目（旧 flow 回调打不中）', async () => {
        vi.useFakeTimers()
        harness = makeHarness()
        const { sessions, factory } = makeSessionFactory()
        const service = harness.makeService({ spawnSession: factory })

        await service.startFlow('linear', GLOBAL_VIEW)
        await service.startFlow('linear', GLOBAL_VIEW)
        expect(sessions).toHaveLength(2)
        expect(sessions[0]!.calls).toContain('kill')

        // 旧 flow 已被清：回调打不中；新 flow 仍命中
        const firstFlowId = new URL(sessions[0]!.redirectUris[0]!).searchParams.get('flow')!
        expect(await service.handleCallbackUrl(`http://daemon.test/api/mcp/oauth/callback?flow=${firstFlowId}&code=x`)).toBe('expired-or-unknown')
        const secondFlowId = new URL(sessions[1]!.redirectUris[0]!).searchParams.get('flow')!
        expect(await service.handleCallbackUrl(`http://daemon.test/api/mcp/oauth/callback?flow=${secondFlowId}&code=x`)).toBe('success')
    })

    test('TTL 过期惰性判定（迟到回调）：时钟越过 TTL 而单发 timer 未触发 → 回调打不中 + probe 已被杀', async () => {
        vi.useFakeTimers()
        harness = makeHarness()
        const { sessions, factory } = makeSessionFactory()
        const service = harness.makeService({ spawnSession: factory, ttlMs: 600_000 })

        await service.startFlow('linear', GLOBAL_VIEW)
        const flowId = new URL(sessions[0]!.redirectUris[0]!).searchParams.get('flow')!

        // 只推时钟不推 timers：单发 timer（10 分钟）尚未触发，惰性判定必须兜住
        harness.fakeNow += 601_000
        const outcome = await service.handleCallbackUrl(`http://daemon.test/api/mcp/oauth/callback?flow=${flowId}&code=late`)
        expect(outcome).toBe('expired-or-unknown')
        // 过期流被惰性回收：probe 已杀、条目已清
        expect(sessions[0]!.calls).toContain('kill')
    })

    test('单发 timer 及时驱动：时钟与 timers 一同推过 TTL → probe 被杀 + 条目清', async () => {
        vi.useFakeTimers()
        harness = makeHarness()
        const { sessions, factory } = makeSessionFactory()
        // sweep 拉长到测试窗外：kill 归属单发 timer 而非 sweep
        const service = harness.makeService({ spawnSession: factory, ttlMs: 600_000, sweepIntervalMs: 3_600_000 })

        await service.startFlow('linear', GLOBAL_VIEW)
        expect(sessions[0]!.calls).not.toContain('kill')
        await advance(harness, 600_000)
        expect(sessions[0]!.calls).toContain('kill')
        const flowId = new URL(sessions[0]!.redirectUris[0]!).searchParams.get('flow')!
        expect(await service.handleCallbackUrl(`http://daemon.test/api/mcp/oauth/callback?flow=${flowId}&code=x`)).toBe('expired-or-unknown')
    })

    test('sweep 兜底：时钟已越过 TTL 而单发 timer 未到 → sweep 按时钟判定回收（timer 只做驱动）', async () => {
        vi.useFakeTimers()
        harness = makeHarness()
        const { sessions, factory } = makeSessionFactory()
        const service = harness.makeService({ spawnSession: factory, ttlMs: 600_000, sweepIntervalMs: 60_000 })

        await service.startFlow('linear', GLOBAL_VIEW)
        // 推 90s（sweep 走了一拍半）但 TTL 10 分钟未到 → 不回收
        await advance(harness, 90_000)
        expect(sessions[0]!.calls).not.toContain('kill')
        // 时钟越过 TTL（单发 timer 才走到 90s，不触发）→ 下一拍 sweep 惰性判定回收
        harness.fakeNow += 520_000
        await advance(harness, 30_000)
        expect(sessions[0]!.calls).toContain('kill')
    })

    test('reapExpired 惰性回收清过期流（回调 / 顶替读路径先判与 sweep tick 的同一实现）', async () => {
        vi.useFakeTimers()
        harness = makeHarness()
        const { sessions, factory } = makeSessionFactory()
        const service = harness.makeService({ spawnSession: factory, ttlMs: 600_000 })

        await service.startFlow('linear', GLOBAL_VIEW)
        harness.fakeNow += 601_000
        service.reapExpired()
        expect(sessions[0]!.calls).toContain('kill')
        const flowId = new URL(sessions[0]!.redirectUris[0]!).searchParams.get('flow')!
        expect(await service.handleCallbackUrl(`http://daemon.test/api/mcp/oauth/callback?flow=${flowId}&code=x`)).toBe('expired-or-unknown')
    })

    test('回调成功 → 杀 probe + 清条目 + 状态重拨（refreshStatus 收到视角）', async () => {
        vi.useFakeTimers()
        harness = makeHarness()
        const wsDir = join(harness.probeRoot, '..', 'ws')
        mkdirSync(wsDir, { recursive: true })
        const { sessions, factory } = makeSessionFactory()
        const service = harness.makeService({ spawnSession: factory })

        await service.startFlow('linear', WS_VIEW(wsDir))
        const redirectUri = sessions[0]!.redirectUris[0]!
        expect(await service.handleCallbackUrl(`${redirectUri}&code=ok&state=st-1`)).toBe('success')

        expect(sessions[0]!.calls.indexOf('kill')).toBeGreaterThan(sessions[0]!.calls.indexOf('submitCallbackUrl'))
        expect(harness.refreshViews).toEqual([WS_VIEW(wsDir)])
        // 托管产物清理：pidfile / 托管目录均不再存在
        expect(readdirSync(harness.probeRoot).filter(f => f.endsWith('.pid'))).toHaveLength(0)
        expect(readdirSync(harness.probeRoot)).toHaveLength(0)
    })

    test('喂回失败（submitCallbackUrl reject）→ 如实报 failed + 杀 probe + 不触发状态重拨', async () => {
        vi.useFakeTimers()
        harness = makeHarness()
        const { sessions, factory } = makeSessionFactory({ overrides: { submitError: new Error('state mismatch') } })
        const service = harness.makeService({ spawnSession: factory })

        await service.startFlow('linear', GLOBAL_VIEW)
        const redirectUri = sessions[0]!.redirectUris[0]!
        expect(await service.handleCallbackUrl(`${redirectUri}&code=bad`)).toBe('failed')
        expect(sessions[0]!.calls).toContain('kill')
        expect(harness.refreshViews).toHaveLength(0)
    })

    test('daemon 重启（新实例）→ 旧 flow 全部作废（纯内存不持久化）', async () => {
        vi.useFakeTimers()
        harness = makeHarness()
        const { sessions, factory } = makeSessionFactory()
        const service = harness.makeService({ spawnSession: factory })
        await service.startFlow('linear', GLOBAL_VIEW)
        service.stop()

        const reborn = harness.makeService({ spawnSession: makeSessionFactory().factory })
        const flowId = new URL(sessions[0]!.redirectUris[0]!).searchParams.get('flow')!
        expect(await reborn.handleCallbackUrl(`http://daemon.test/api/mcp/oauth/callback?flow=${flowId}&code=x`)).toBe('expired-or-unknown')
    })

    test('不同视角同名 server 互不顶替（global 与 workspace 各自独立流）', async () => {
        vi.useFakeTimers()
        harness = makeHarness()
        const wsDir = join(harness.probeRoot, '..', 'ws2')
        mkdirSync(wsDir, { recursive: true })
        const { sessions, factory } = makeSessionFactory()
        const service = harness.makeService({ spawnSession: factory })

        await service.startFlow('linear', GLOBAL_VIEW)
        await service.startFlow('linear', WS_VIEW(wsDir))
        expect(sessions).toHaveLength(2)
        expect(sessions.every(s => !s.calls.includes('kill'))).toBe(true)
    })
})

describe('统一到期注册表不变量（expiring registry）', () => {
    let harness: ServiceHarness
    afterEach(() => harness?.cleanup())

    test('方案 D 到期恰一次 dispose：惰性 reap 杀一次后，残响单发 timer 触发不再杀（身份守卫内建）', async () => {
        vi.useFakeTimers()
        harness = makeHarness()
        const { sessions, factory } = makeSessionFactory()
        const service = harness.makeService({ spawnSession: factory, ttlMs: 600_000, sweepIntervalMs: 3_600_000 })

        await service.startFlow('linear', GLOBAL_VIEW)
        // 只推时钟：惰性 reap 回收（杀 + 摘条目 + 清 timer）
        harness.fakeNow += 601_000
        service.reapExpired()
        expect(killCount(sessions[0]!)).toBe(1)
        // 再推 timers 越过原 TTL：残响 timer 已随摘除清掉 / 即便触发也被身份守卫挡下
        await advance(harness, 600_000)
        expect(killCount(sessions[0]!)).toBe(1)
    })

    test('方案 D 顶替竞态：旧流被顶替后残响 timer 触发不误伤新流（顶替索引不被旧 timer 破坏）', async () => {
        vi.useFakeTimers()
        harness = makeHarness()
        const { sessions, factory } = makeSessionFactory()
        const service = harness.makeService({ spawnSession: factory, ttlMs: 600_000, sweepIntervalMs: 3_600_000 })

        await service.startFlow('linear', GLOBAL_VIEW) // A
        await service.startFlow('linear', GLOBAL_VIEW) // B 顶替 A
        expect(killCount(sessions[0]!)).toBe(1) // A 被顶替杀

        // 推过 TTL：B 的单发 timer 到期杀 B（恰一次）；A 的残响 timer 被身份守卫挡下
        await advance(harness, 600_000)
        expect(killCount(sessions[0]!)).toBe(1)
        expect(killCount(sessions[1]!)).toBe(1)
        // 两个 flow 的回调都打不中（条目均已清，B 的顶替索引未被 A 的残响 timer 清掉）
        const flowA = new URL(sessions[0]!.redirectUris[0]!).searchParams.get('flow')!
        const flowB = new URL(sessions[1]!.redirectUris[0]!).searchParams.get('flow')!
        expect(await service.handleCallbackUrl(`http://daemon.test/api/mcp/oauth/callback?flow=${flowA}&code=x`)).toBe('expired-or-unknown')
        expect(await service.handleCallbackUrl(`http://daemon.test/api/mcp/oauth/callback?flow=${flowB}&code=x`)).toBe('expired-or-unknown')
    })

    test('方案 C TTL：时钟与 timers 一同推过 TTL → 进程被杀恰一次（单发 timer 驱动）', async () => {
        vi.useFakeTimers()
        harness = makeHarness()
        const login = makeLoginSessionFactory()
        const service = harness.makeService({ loginSpawn: login.factory, ttlMs: 600_000, sweepIntervalMs: 3_600_000 })

        await service.startCliLogin('linear', GLOBAL_VIEW)
        expect(login.processes[0]!.calls).not.toContain('kill')
        await advance(harness, 600_000)
        expect(killCount(login.processes[0]!)).toBe(1)
        // 残响不再杀：再推一轮（sweep 也在窗外）仍恰一次
        await advance(harness, 600_000)
        expect(killCount(login.processes[0]!)).toBe(1)
    })

    test('方案 C 到期恰一次 dispose：惰性 reap 杀一次后，残响单发 timer 触发不再杀', async () => {
        vi.useFakeTimers()
        harness = makeHarness()
        const login = makeLoginSessionFactory()
        const service = harness.makeService({ loginSpawn: login.factory, ttlMs: 600_000, sweepIntervalMs: 3_600_000 })

        await service.startCliLogin('linear', GLOBAL_VIEW)
        harness.fakeNow += 601_000
        service.reapExpired()
        expect(killCount(login.processes[0]!)).toBe(1)
        await advance(harness, 600_000)
        expect(killCount(login.processes[0]!)).toBe(1)
    })
})

describe('createMcpOAuthService — 方案 C（CLI login paste-back）', () => {
    let harness: ServiceHarness
    afterEach(() => harness?.cleanup())

    test('startCliLogin：CLI 参数与 cwd 正确（user scope 无 cwd；workspace 落目录）、返回授权 URL、条目登记', async () => {
        vi.useFakeTimers()
        harness = makeHarness()
        const wsDir = join(harness.probeRoot, '..', 'ws3')
        mkdirSync(wsDir, { recursive: true })
        const login = makeLoginSessionFactory({ loginUrl: 'https://idp.test/authorize?x=1' })
        const service = harness.makeService({ loginSpawn: login.factory })

        const global = await service.startCliLogin('linear', GLOBAL_VIEW)
        expect(global.loginUrl).toBe('https://idp.test/authorize?x=1')
        expect(login.seenArgs[0]!.args).toEqual(['mcp', 'login', 'linear', '--no-browser'])
        expect(login.seenArgs[0]!.cwd).toBeUndefined()

        await service.startCliLogin('local-srv', WS_VIEW(wsDir))
        expect(login.seenArgs[1]!.cwd).toBe(wsDir)
    })

    test('pasteback：回调 URL 喂给 CLI 进程 → 成功后清条目 + 状态重拨', async () => {
        vi.useFakeTimers()
        harness = makeHarness()
        const login = makeLoginSessionFactory()
        const service = harness.makeService({ loginSpawn: login.factory })

        await service.startCliLogin('linear', GLOBAL_VIEW)
        await service.submitCliLoginPasteback('linear', GLOBAL_VIEW, 'http://daemon.test/api/mcp/oauth/callback?code=pasted')
        expect(login.processes[0]!.pastedUrl).toBe('http://daemon.test/api/mcp/oauth/callback?code=pasted')
        expect(harness.refreshViews).toEqual([GLOBAL_VIEW])
        // 条目已清：再次 pasteback 报无流程
        await expect(service.submitCliLoginPasteback('linear', GLOBAL_VIEW, 'http://x')).rejects.toThrow()
    })

    test('同 server 重复发起 → 旧 login 进程被杀；pasteback 无流程 → 报错不静默', async () => {
        vi.useFakeTimers()
        harness = makeHarness()
        const login = makeLoginSessionFactory()
        const service = harness.makeService({ loginSpawn: login.factory })

        await service.startCliLogin('linear', GLOBAL_VIEW)
        await service.startCliLogin('linear', GLOBAL_VIEW)
        expect(login.processes[0]!.calls).toContain('kill')

        await expect(service.submitCliLoginPasteback('nope', GLOBAL_VIEW, 'http://x')).rejects.toThrow()
    })

    test('CLI login 失败（读不到授权 URL）→ 抛错 + 无条目残留', async () => {
        vi.useFakeTimers()
        harness = makeHarness()
        const login = makeLoginSessionFactory({ readLoginUrlError: new Error('claude mcp login exited 1: server not found') })
        const service = harness.makeService({ loginSpawn: login.factory })

        await expect(service.startCliLogin('nope', GLOBAL_VIEW)).rejects.toThrow()
        expect(login.processes[0]!.calls).toContain('kill')
        await expect(service.submitCliLoginPasteback('nope', GLOBAL_VIEW, 'http://x')).rejects.toThrow()
    })
})

describe('createMcpOAuthService — 清除授权（mcpClearAuth）', () => {
    let harness: ServiceHarness
    afterEach(() => harness?.cleanup())

    test('短命 probe 会话执行 clearAuth 后杀会话 + 状态重拨；global 视角托管目录用完即删', async () => {
        vi.useFakeTimers()
        harness = makeHarness()
        const seenCwds: string[] = []
        const { sessions, factory } = makeSessionFactory({ onCwd: cwd => seenCwds.push(cwd) })
        const service = harness.makeService({ spawnSession: factory })

        await service.clearAuth('linear', GLOBAL_VIEW)
        expect(sessions).toHaveLength(1)
        expect(sessions[0]!.calls).toContain('clearAuth:linear')
        expect(sessions[0]!.calls).toContain('kill')
        expect(seenCwds[0]!.startsWith(harness.probeRoot)).toBe(true)
        expect(harness.refreshViews).toEqual([GLOBAL_VIEW])
        // 短命会话托管产物不残留
        expect(readdirSync(harness.probeRoot)).toHaveLength(0)
    })
})

describe('sweepOrphanProbeSessions — 启动清孤儿', () => {
    function makeSweepSeams(live: Map<number, number>) {
        const killed: number[] = []
        return {
            killed,
            seams: {
                isAlive: (pid: number) => live.has(pid),
                readPpid: (pid: number) => live.get(pid) ?? null,
                kill: (pid: number) => { killed.push(pid) },
            },
        }
    }

    function writePidDir(tmpRoot: string, ownerPid: number, pids: number[]): string {
        const dir = join(tmpRoot, `mobi-probe-oauth-${ownerPid}`)
        mkdirSync(dir, { recursive: true })
        for (const pid of pids) writeFileSync(join(dir, `${pid}.pid`), String(pid))
        return dir
    }

    test('owner daemon 已死：活 pid 且 ppid==1（已 reparent）→ 按 pid 精确杀 + 目录清理', async () => {
        const tmpRoot = mkdtempSync(join(tmpdir(), 'mobi-mcp-oauth-orphan-'))
        try {
            writePidDir(tmpRoot, 111, [4242, 4243])
            const { seams, killed } = makeSweepSeams(new Map([[4242, 1], [4243, 1]]))
            const n = await sweepOrphanProbeSessions(tmpRoot, seams)
            expect(n).toBe(2)
            expect(killed).toEqual([4242, 4243])
            // 目录清干净
            expect(readdirSync(tmpRoot)).toHaveLength(0)
        } finally {
            rmSync(tmpRoot, { recursive: true, force: true })
        }
    })

    test('pid 已死（自退了）→ 不杀只清目录；ppid!=1（父仍在）→ 不杀（防误杀复用 pid 的无辜进程）', async () => {
        const tmpRoot = mkdtempSync(join(tmpdir(), 'mobi-mcp-oauth-orphan-'))
        try {
            writePidDir(tmpRoot, 222, [5001, 5002])
            // owner 222 已死；5001 已自退；5002 活着但父是 333（pid 复用的无辜进程）
            const { seams, killed } = makeSweepSeams(new Map([[5002, 333]]))
            const n = await sweepOrphanProbeSessions(tmpRoot, seams)
            expect(n).toBe(0)
            expect(killed).toHaveLength(0)
            // owner 已死 → 目录照常清理（5002 的 pidfile 属于死 daemon 的陈旧产物）
            expect(readdirSync(tmpRoot)).toHaveLength(0)
        } finally {
            rmSync(tmpRoot, { recursive: true, force: true })
        }
    })

    test('owner daemon 还活着（并存 daemon）→ 整个目录跳过不碰', async () => {
        const tmpRoot = mkdtempSync(join(tmpdir(), 'mobi-mcp-oauth-orphan-'))
        try {
            writePidDir(tmpRoot, 333, [6001])
            const { seams, killed } = makeSweepSeams(new Map([[6001, 1], [333, 888]]))
            const n = await sweepOrphanProbeSessions(tmpRoot, seams)
            expect(n).toBe(0)
            expect(killed).toHaveLength(0)
            expect(readdirSync(tmpRoot)).toHaveLength(1)
        } finally {
            rmSync(tmpRoot, { recursive: true, force: true })
        }
    })
})
