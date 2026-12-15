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
 * spawn 编排（架构评审候选⑧票②）的假件驱动测试面：此前 352 行编排主体
 * 缩在 startExecutor 闭包里零直接测试（纯函数都抽出去测了，剩下的恰好是
 * 抽不出的编排）。场景 = 定稿清单：dedup / 目录分支与 errno 文案树 /
 * worktree 三清理时机（child 存活守卫）/ webhook 超时与及时到达。
 * 追踪表用真 module（webhook 由测试手动 applyWebhook 驱动）。
 */

import { describe, it, expect, vi } from 'vitest'
import { spawnSession, describeMkdirError, buildWebhookFailureMessage } from '@/executor/spawnSession'
import { SessionTrackingTable } from '@/executor/sessionTrackingTable'
import type { SpawnSessionDeps, SpawnedCliProcess } from '@/executor/spawnSession'
import type { SpawnSessionOptions } from '@mobi/shared/hostProtocol'

vi.mock('@/configuration', () => ({ configuration: { cliApiToken: 'test-daemon-token' } }))

/** 可控假进程：pid 可塑、exit/error 可手动触发（on 必须单实现分发——
 *  class 里两个同名 on 声明会后者覆盖前者，exit 监听会静默丢失） */
class FakeProcess implements SpawnedCliProcess {
    pid?: number | undefined
    private exitListeners: Array<(code: number | null, signal: NodeJS.Signals | null) => void> = []
    private errorListeners: Array<(error: Error) => void> = []
    stderrData: Buffer | null = null
    get stderr() {
        const self = this
        return {
            on(_event: 'data', listener: (chunk: Buffer) => void) {
                if (self.stderrData) listener(self.stderrData)
            },
        }
    }
    once(_event: 'error', listener: (e: Error) => void) { this.errorListeners.push(listener) }
    removeListener(_event: 'error', _listener: (e: Error) => void) { /* 测试无需精确移除 */ }
    on(event: 'exit' | 'error', listener: (...args: never[]) => void): void {
        if (event === 'exit') this.exitListeners.push(listener as never)
        else this.errorListeners.push(listener as never)
    }
    emitExit(code: number | null, signal: NodeJS.Signals | null = null) { for (const l of this.exitListeners) l(code, signal) }
    emitError(err: Error) { for (const l of this.errorListeners) l(err) }
}

function makeDeps(overrides: Partial<SpawnSessionDeps> = {}) {
    const table = new SessionTrackingTable()
    const spawnFn = vi.fn(() => new FakeProcess())
    const deps: SpawnSessionDeps = {
        trackingTable: table,
        hostPort: 12222,
        reportOutcome: vi.fn(),
        fs: {
            access: vi.fn().mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' })),
            mkdir: vi.fn().mockResolvedValue(undefined),
        },
        spawn: spawnFn,
        createWorktree: vi.fn().mockResolvedValue({ ok: true, info: { worktreePath: '/wt', basePath: '/repo', branch: 'b', name: 'wt', createdAt: 1 } as never }),
        disposeWorktree: vi.fn().mockResolvedValue({ removed: true, branchDeleted: true, state: 'clean', dirtyFileCount: 0 }),
        isProcessAlive: vi.fn().mockReturnValue(false),
        resolveMemoryEnv: vi.fn().mockResolvedValue({}),
        resolveTelemetryEnv: vi.fn().mockResolvedValue({}),
        ...overrides,
    }
    return { deps, table, spawnFn }
}

const simpleOptions = { directory: '/work', sessionType: 'simple' } as unknown as SpawnSessionOptions

describe('spawnSession dedup 与目录分支', () => {
    it('唤醒去重命中 → 幂等返回 already-running，不 spawn', async () => {
        const { deps, spawnFn } = makeDeps()
        deps.trackingTable.registerDaemon({ startedBy: 'daemon', pid: 1, resumeSessionId: 'resume-1' } as never)

        const result = await spawnSession({ ...simpleOptions, resumeSessionId: 'resume-1' } as SpawnSessionOptions, deps)

        expect(result.type).toBe('already-running')
        expect(spawnFn).not.toHaveBeenCalled()
    })

    it.each([
        { namespace: 'other', resumeSessionId: 'native' },
        { namespace: 'default', resumeSessionId: 'native' },
        { namespace: 'other', resumeSessionId: undefined },
    ])('为 $namespace 构造恢复宿主凭据（原生恢复号 $resumeSessionId）', async ({ namespace, resumeSessionId }) => {
        let childInput: { args: string[]; env: Record<string, string | undefined> } | undefined
        const { deps } = makeDeps({ spawn: (args, { env }) => {
            childInput = { args, env }
            return new FakeProcess()
        } })
        await spawnSession({ ...simpleOptions, namespace, sessionId: 'existing', resumeSessionId }, deps)

        expect(childInput?.env.CLI_API_TOKEN).toBe(`test-daemon-token:${namespace}`)
        expect(childInput?.env.MOBI_SESSION_CREATION_TAG).toBeUndefined()
        const args = childInput?.args ?? []
        if (resumeSessionId) {
            const resume = args.indexOf('--resume')
            expect(args.slice(resume, resume + 2)).toEqual(['--resume', resumeSessionId])
        } else {
            expect(args).not.toContain('--resume')
        }
    })

    it.each([
        { bindExistingSession: true, resumeSessionId: 'native', expected: 'mobi-row' },
        { bindExistingSession: true, resumeSessionId: undefined, expected: 'mobi-row' },
        { bindExistingSession: false, resumeSessionId: 'native', expected: undefined },
    ])('只有显式严格绑定才注入原行 id（原生恢复号 $resumeSessionId）', async ({ bindExistingSession, resumeSessionId, expected }) => {
        vi.stubEnv('MOBI_EXISTING_SESSION_ID', 'inherited-wrong-row')
        try {
            let childEnv: Record<string, string | undefined> | undefined
            const { deps } = makeDeps({ spawn: (_args, { env }) => {
                childEnv = env
                return new FakeProcess()
            } })
            await spawnSession({ ...simpleOptions, bindExistingSession, sessionId: 'mobi-row', resumeSessionId }, deps)
            expect(childEnv?.MOBI_EXISTING_SESSION_ID).toBe(expected)
        } finally {
            vi.unstubAllEnvs()
        }
    })

    it('严格绑定缺少原行 id 时不可降级启动', async () => {
        const { deps, spawnFn } = makeDeps()
        expect(await spawnSession({ ...simpleOptions, bindExistingSession: true }, deps)).toMatchObject({ type: 'error' })
        expect(spawnFn.mock.calls.length).toBe(0)
    })

    it('会话在启动准备期间归档：只撤销该原行的预约，准备完成后不得 spawn', async () => {
        const preparing = Promise.withResolvers<void>()
        const prepared = Promise.withResolvers<Record<string, string>>()
        const { deps, table, spawnFn } = makeDeps({
            resolveMemoryEnv: () => {
                preparing.resolve()
                return prepared.promise
            },
        })
        const pending = spawnSession({ ...simpleOptions, sessionId: 'archived-row', resumeSessionId: 'native', bindExistingSession: true }, deps)
        await preparing.promise
        // 同一 native id 上的其他行不应被归档动作撤销。
        table.revokeSessionStartup('unrelated-row')
        expect(table.claimSpawn({ resumeSessionId: 'native' })).toBeNull()
        table.revokeSessionStartup('archived-row')
        prepared.resolve({})

        await expect(pending).resolves.toMatchObject({ type: 'error' })
        expect(spawnFn.mock.calls.length).toBe(0)
        const fresh = table.claimSpawn({ resumeSessionId: 'native', mobiSessionId: 'archived-row' })
        expect(fresh).not.toBeNull()
        fresh?.release()
    })

    it('目录缺省 + 未批准 → requestToApproveDirectoryCreation（不 mkdir）', async () => {
        const { deps } = makeDeps()
        const result = await spawnSession({ ...simpleOptions, approvedNewDirectoryCreation: false } as SpawnSessionOptions, deps)
        expect(result).toEqual({ type: 'requestToApproveDirectoryCreation', directory: '/work' })
        expect(deps.fs.mkdir).not.toHaveBeenCalled()
    })

    it('mkdir EACCES → errno 文案树', async () => {
        const { deps } = makeDeps()
        ;(deps.fs.mkdir as ReturnType<typeof vi.fn>).mockRejectedValue(Object.assign(new Error('denied'), { code: 'EACCES' }))
        const result = await spawnSession(simpleOptions, deps)
        expect(result.type).toBe('error')
        expect((result as { errorMessage: string }).errorMessage).toBe(describeMkdirError('/work', Object.assign(new Error('denied'), { code: 'EACCES' })))
        expect((result as { errorMessage: string }).errorMessage).toContain('Permission denied')
    })

    it('worktree 会话且基目录缺失 → error 透传', async () => {
        const { deps } = makeDeps()
        const result = await spawnSession({ directory: '/repo', sessionType: 'worktree' } as unknown as SpawnSessionOptions, deps)
        expect(result.type).toBe('error')
        expect((result as { errorMessage: string }).errorMessage).toContain('Worktree sessions require an existing Git repository')
    })

    it('worktree 创建失败 → error 原样透传', async () => {
        const { deps } = makeDeps({
            fs: { access: vi.fn().mockResolvedValue(undefined), mkdir: vi.fn() },
            createWorktree: vi.fn().mockResolvedValue({ ok: false, error: 'git blew up' }),
        })
        const result = await spawnSession({ directory: '/repo', sessionType: 'worktree' } as unknown as SpawnSessionOptions, deps)
        expect(result).toEqual({ type: 'error', errorMessage: 'git blew up' })
    })
})

describe('spawnSession worktree 清理时机', () => {
    function worktreeDeps(spawnImpl: SpawnSessionDeps['spawn']) {
        return makeDeps({
            fs: { access: vi.fn().mockResolvedValue(undefined), mkdir: vi.fn() },
            spawn: spawnImpl,
        })
    }

    it('no-pid（spawn 即失败）→ worktree 清理被调', async () => {
        const dead = new FakeProcess() // pid 未赋值 = no pid
        const { deps } = worktreeDeps(() => dead)
        const result = await spawnSession({ directory: '/repo', sessionType: 'worktree' } as unknown as SpawnSessionOptions, deps)
        expect(result.type).toBe('error')
        expect(deps.disposeWorktree).toHaveBeenCalledTimes(1)
    })

    it('spawn 抛异常（exception 路径）→ worktree 清理被调', async () => {
        const { deps } = worktreeDeps(() => { throw new Error('boom') })
        const result = await spawnSession({ directory: '/repo', sessionType: 'worktree' } as unknown as SpawnSessionOptions, deps)
        expect(result.type).toBe('error')
        expect(deps.disposeWorktree).toHaveBeenCalledTimes(1)
    })

    it('处置判定为脏 → 清理原语保留 worktree，不影响失败返回', async () => {
        const dead = new FakeProcess()
        const { deps } = worktreeDeps(() => dead)
        ;(deps.disposeWorktree as ReturnType<typeof vi.fn>).mockResolvedValue({
            removed: false,
            branchDeleted: false,
            state: 'dirty',
            dirtyFileCount: 2
        })
        const result = await spawnSession({ directory: '/repo', sessionType: 'worktree' } as unknown as SpawnSessionOptions, deps)
        expect(result.type).toBe('error')
        expect(deps.disposeWorktree).toHaveBeenCalledWith({
            repoRoot: '/repo',
            worktreePath: '/wt',
            branch: 'b'
        })
    })

    it('webhook 等待失败且 child 已死（isAlive=false）→ 清理被调', async () => {        const child = new FakeProcess()
        child.pid = 42
        const { deps, table } = worktreeDeps(() => child)
        ;(deps.isProcessAlive as ReturnType<typeof vi.fn>).mockReturnValue(false)

        // exit 先于 webhook → failAwaiter 立即 resolve error
        const pending = spawnSession({ directory: '/repo', sessionType: 'worktree' } as unknown as SpawnSessionOptions, deps)
        await vi.waitFor(() => expect(table.get(42)).toBeDefined())
        // 等编排走到 waitForWebhook（awaiter 已挂）再触发 exit，否则 exit 早于注册被静默吞掉
        await new Promise((r) => setTimeout(r, 10))
        child.emitExit(1)
        const result = await pending

        expect(result.type).toBe('error')
        expect(deps.disposeWorktree).toHaveBeenCalledTimes(1)
    })

    it('webhook 等待失败但 child 存活（isAlive=true）→ 跳过清理', async () => {
        const child = new FakeProcess()
        child.pid = 43
        const { deps, table } = worktreeDeps(() => child)
        ;(deps.isProcessAlive as ReturnType<typeof vi.fn>).mockReturnValue(true)

        const pending = spawnSession({ directory: '/repo', sessionType: 'worktree' } as unknown as SpawnSessionOptions, deps)
        await vi.waitFor(() => expect(table.get(43)).toBeDefined())
        await new Promise((r) => setTimeout(r, 10))
        child.emitExit(1)
        const result = await pending

        expect(result.type).toBe('error')
        expect(deps.disposeWorktree).not.toHaveBeenCalled()
    })

    it('会话事务已提交，宿主来不及 webhook 就退出也不删除 worktree', async () => {
        const child = new FakeProcess()
        child.pid = 45
        const { deps, table } = worktreeDeps((_args, { env }) => {
            expect(env.MOBI_SESSION_CREATION_TAG).toBe('creation-test-tag')
            expect(env.CLI_API_TOKEN).toBe('test-daemon-token:default')
            return child
        })
        let committed = false
        const pending = spawnSession({ directory: '/repo', sessionType: 'worktree',
            creation: { tag: 'creation-test-tag', namespace: 'default', isCommitted: () => committed } }, deps)
        await vi.waitFor(() => expect(table.get(45)).toBeDefined())
        committed = true
        child.emitExit(1)
        expect((await pending).type).toBe('error')
        expect(deps.disposeWorktree).not.toHaveBeenCalled()
    })

    it('webhook 及时到达 → success 且不清理 worktree', async () => {
        const child = new FakeProcess()
        child.pid = 44
        const { deps, table } = worktreeDeps(() => child)

        const pending = spawnSession({ directory: '/repo', sessionType: 'worktree' } as unknown as SpawnSessionOptions, deps)
        await vi.waitFor(() => expect(table.get(44)).toBeDefined())
        table.applyWebhook('sess-ok', { hostPid: 44 } as never)
        const result = await pending

        expect(result).toEqual({ type: 'success', sessionId: 'sess-ok' })
        expect(deps.disposeWorktree).not.toHaveBeenCalled()
        expect(deps.reportOutcome).toHaveBeenCalledWith({ type: 'success' })
    })
})

describe('spawnSession webhook 等待与上报', () => {
    it('webhook 超时 → timeout 文案 + error outcome 上报（含 pid）', async () => {
        vi.useFakeTimers()
        try {
            const child = new FakeProcess()
            child.pid = 50
            const { deps } = makeDeps({ spawn: () => child })

            const pending = spawnSession(simpleOptions, deps)
            // 排干 mock resolved 微任务链，让编排走到 waitForWebhook（15s timer 已挂）
            for (let i = 0; i < 20; i++) await Promise.resolve()
            vi.advanceTimersByTime(15_001)
            const result = await pending

            expect(result.type).toBe('error')
            expect((result as { errorMessage: string }).errorMessage).toContain('Session webhook timeout for PID 50')
            expect(deps.reportOutcome).toHaveBeenCalledWith(expect.objectContaining({
                type: 'error',
                details: expect.objectContaining({ pid: 50 }),
            }))
        } finally {
            vi.useRealTimers()
        }
    })

    it('exit-before-webhook → 文案含 exit code 与 stderr tail', async () => {
        const child = new FakeProcess()
        child.pid = 51
        child.stderrData = Buffer.from('boom\nstack trace')
        const { deps, table } = makeDeps({ spawn: () => child })

        const pending = spawnSession(simpleOptions, deps)
        await vi.waitFor(() => expect(table.get(51)).toBeDefined())
        await new Promise((r) => setTimeout(r, 10))
        child.emitExit(3)
        const result = await pending

        expect((result as { errorMessage: string }).errorMessage).toBe(
            buildWebhookFailureMessage('exit-before-webhook', 51, { exitCode: 3, exitSignal: null }, 'boom\nstack trace'))
    })
})

describe('spawnSession 记忆 env 注入（agent-memory 票 02）', () => {
    it('active 时记忆 env 并入 spawn env（覆盖继承值，按 workspace 目录求值）', async () => {
        const child = new FakeProcess()
        child.pid = 60
        const resolveMemoryEnv = vi.fn().mockResolvedValue({
            MOBI_MEMORY_ENGINE: 'hindsight',
            HINDSIGHT_API_URL: 'https://api.hindsight.vectorize.io',
            HINDSIGHT_CONFIG: '/managed/hindsight/coding-agent.json',
        })
        const spawnFn = vi.fn((..._params: Parameters<SpawnSessionDeps['spawn']>) => child)
        const { deps, table } = makeDeps({ spawn: spawnFn, resolveMemoryEnv })

        const pending = spawnSession({ ...simpleOptions, directory: '/work/my-repo' }, deps)
        await vi.waitFor(() => expect(table.get(60)).toBeDefined())
        table.applyWebhook('sess-mem', { hostPid: 60 } as never)
        const result = await pending

        expect(result).toEqual({ type: 'success', sessionId: 'sess-mem' })
        // 按 workspace 目录（非 worktree 目录）求值；workspaceId 缺省（裸目录 spawn）透传 undefined
        expect(resolveMemoryEnv).toHaveBeenCalledWith('/work/my-repo', undefined)
        const spawnEnv = (spawnFn.mock.calls[0] as unknown as [unknown, { env: Record<string, string> }])[1].env
        expect(spawnEnv.MOBI_MEMORY_ENGINE).toBe('hindsight')
        expect(spawnEnv.HINDSIGHT_API_URL).toBe('https://api.hindsight.vectorize.io')
        expect(spawnEnv.MOBI_API_URL).toContain('12222')
    })

    it('entrypoint 豁免常量注入（session-retention 票 09）：每次 spawn 携带 claude-desktop-3p', async () => {
        const child = new FakeProcess()
        child.pid = 63
        const spawnFn = vi.fn((..._params: Parameters<SpawnSessionDeps['spawn']>) => child)
        const { deps, table } = makeDeps({ spawn: spawnFn })

        const pending = spawnSession(simpleOptions, deps)
        await vi.waitFor(() => expect(table.get(63)).toBeDefined())
        table.applyWebhook('sess-ep', { hostPid: 63 } as never)
        await pending

        const spawnEnv = (spawnFn.mock.calls[0] as unknown as [unknown, { env: Record<string, string> }])[1].env
        expect(spawnEnv.CLAUDE_CODE_ENTRYPOINT).toBe('claude-desktop-3p')
    })

    it('降级（空对象）时 spawn env 不含记忆键；env 求值异常不阻断 spawn', async () => {
        // 隔离开发者 shell 可能导出的真实信号（spawn env 继承 process.env，
        // hindsight 部署机器带 MOBI_MEMORY_ENGINE 会让「不含记忆键」断言对环境敏感）
        vi.stubEnv('MOBI_MEMORY_ENGINE', undefined)
        try {
        for (const resolveMemoryEnv of [
            vi.fn().mockResolvedValue({}),
            vi.fn().mockRejectedValue(new Error('settings read failed')),
        ]) {
            const child = new FakeProcess()
            child.pid = 61
            const spawnFn = vi.fn((..._params: Parameters<SpawnSessionDeps['spawn']>) => child)
            const { deps, table } = makeDeps({ spawn: spawnFn, resolveMemoryEnv })

            const pending = spawnSession(simpleOptions, deps)
            await vi.waitFor(() => expect(table.get(61)).toBeDefined())
            table.applyWebhook('sess-mem-2', { hostPid: 61 } as never)
            const result = await pending

            expect(result).toEqual({ type: 'success', sessionId: 'sess-mem-2' })
            const spawnEnv = (spawnFn.mock.calls[0] as unknown as [unknown, { env: Record<string, string> }])[1].env
            expect(spawnEnv.MOBI_MEMORY_ENGINE).toBeUndefined()
        }
        } finally {
            vi.unstubAllEnvs()
        }
    })
})

describe('spawnSession 遥测 env 注入（OpenTelemetry 设置票）', () => {
    it('enabled 时 OTEL env 并入 spawn env（覆盖继承值）', async () => {
        const child = new FakeProcess()
        child.pid = 62
        const resolveTelemetryEnv = vi.fn().mockResolvedValue({
            CLAUDE_CODE_ENABLE_TELEMETRY: '1',
            CLAUDE_CODE_ENHANCED_TELEMETRY_BETA: '1',
            OTEL_TRACES_EXPORTER: 'otlp',
            OTEL_EXPORTER_OTLP_PROTOCOL: 'http/protobuf',
            OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:4318',
        })
        const spawnFn = vi.fn((..._params: Parameters<SpawnSessionDeps['spawn']>) => child)
        const { deps, table } = makeDeps({ spawn: spawnFn, resolveTelemetryEnv })

        const pending = spawnSession(simpleOptions, deps)
        await vi.waitFor(() => expect(table.get(62)).toBeDefined())
        table.applyWebhook('sess-otel', { hostPid: 62 } as never)
        const result = await pending

        expect(result).toEqual({ type: 'success', sessionId: 'sess-otel' })
        // 遥测不按 workspace 区分：无参调用
        expect(resolveTelemetryEnv).toHaveBeenCalledWith()
        const spawnEnv = (spawnFn.mock.calls[0] as unknown as [unknown, { env: Record<string, string> }])[1].env
        expect(spawnEnv.OTEL_EXPORTER_OTLP_ENDPOINT).toBe('http://127.0.0.1:4318')
        expect(spawnEnv.OTEL_TRACES_EXPORTER).toBe('otlp')
    })

    it('off/未配置（空对象）与求值异常都不阻断 spawn、env 不含遥测键', async () => {
        vi.stubEnv('CLAUDE_CODE_ENABLE_TELEMETRY', undefined)
        try {
            for (const resolveTelemetryEnv of [
                vi.fn().mockResolvedValue({}),
                vi.fn().mockRejectedValue(new Error('settings read failed')),
            ]) {
                const child = new FakeProcess()
                child.pid = 63
                const spawnFn = vi.fn((..._params: Parameters<SpawnSessionDeps['spawn']>) => child)
                const { deps, table } = makeDeps({ spawn: spawnFn, resolveTelemetryEnv })

                const pending = spawnSession(simpleOptions, deps)
                await vi.waitFor(() => expect(table.get(63)).toBeDefined())
                table.applyWebhook('sess-otel-2', { hostPid: 63 } as never)
                const result = await pending

                expect(result).toEqual({ type: 'success', sessionId: 'sess-otel-2' })
                const spawnEnv = (spawnFn.mock.calls[0] as unknown as [unknown, { env: Record<string, string> }])[1].env
                expect(spawnEnv.OTEL_EXPORTER_OTLP_ENDPOINT).toBeUndefined()
            }
        } finally {
            vi.unstubAllEnvs()
        }
    })

})

describe('错误文案树纯函数', () => {
    it('四个 errno 各给行动建议、未知错误透传系统 message', () => {
        expect(describeMkdirError('/d', Object.assign(new Error('x'), { code: 'EACCES' }))).toContain('Permission denied')
        expect(describeMkdirError('/d', Object.assign(new Error('x'), { code: 'ENOTDIR' }))).toContain('A file already exists')
        expect(describeMkdirError('/d', Object.assign(new Error('x'), { code: 'ENOSPC' }))).toContain('No space left')
        expect(describeMkdirError('/d', Object.assign(new Error('x'), { code: 'EROFS' }))).toContain('read-only')
        expect(describeMkdirError('/d', Object.assign(new Error('weird errno'), { code: 'EXXX' }))).toContain('System error: weird errno')
    })

    it('stderr tail 超 800 字符取尾部并压空白', () => {
        const long = 'a'.repeat(900)
        const msg = buildWebhookFailureMessage('timeout', 1, { exitCode: null, exitSignal: null }, long)
        expect(msg).toContain(`stderr: ${'a'.repeat(800)}`)
    })
})

// ============ 预算闸接线（票 2.1）：dedup 之后 acquire，结果落定必 release ============

describe('spawnSession 预算闸', () => {
    function makeGovernorSpy(yieldAll = false) {
        let released = false
        const release = vi.fn(() => { released = true })
        const acquireSlot = vi.fn(() => (yieldAll
            ? { granted: false as const }
            : { granted: true as const, release }))
        return { governor: { acquireSlot }, release, acquireSlot, isReleased: () => released }
    }

    it('yield → 返回 governor-yielded，不 mkdir 不 spawn（user 路径已不产生，防御位）', async () => {
        const { governor, acquireSlot } = makeGovernorSpy(true)
        const { deps, spawnFn } = makeDeps({ governor })
        const result = await spawnSession(simpleOptions, deps)
        expect(result).toEqual({ type: 'governor-yielded' })
        expect(spawnFn).not.toHaveBeenCalled()
        expect(deps.fs.mkdir).not.toHaveBeenCalled()
        // reason 缺省 user（永不拒绝裁决：user 路径到顶走降级链不 yield，
        // 此返回只剩 warm 内层防御位可达）
        expect(acquireSlot).toHaveBeenCalledWith('user')
    })

    it('acquireReason 穿透：warm-on-open 的内层 spawn 以 warm 语义过闸', async () => {
        const { governor, acquireSlot } = makeGovernorSpy()
        const { deps } = makeDeps({ governor })
        await spawnSession({ ...simpleOptions, acquireReason: 'warm' } as SpawnSessionOptions, deps)
        expect(acquireSlot).toHaveBeenCalledWith('warm')
    })

    it('dedup 命中（already-running）不 acquire——幂等返回不占名额', async () => {
        const { governor, acquireSlot } = makeGovernorSpy()
        const { deps } = makeDeps({ governor })
        deps.trackingTable.registerDaemon({ startedBy: 'daemon', pid: 1, MobiSessionId: 's-1' } as never)
        ;(deps.isProcessAlive as ReturnType<typeof vi.fn>).mockReturnValue(true)

        const result = await spawnSession({ ...simpleOptions, sessionId: 's-1' } as SpawnSessionOptions, deps)
        expect(result).toEqual({ type: 'already-running' })
        expect(acquireSlot).not.toHaveBeenCalled()
    })

    it('授予 + 失败路径（mkdir 失败）→ finally 兜底 release', async () => {
        const { governor, release } = makeGovernorSpy()
        const { deps } = makeDeps({
            governor,
            fs: {
                access: vi.fn().mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' })),
                mkdir: vi.fn().mockRejectedValue(Object.assign(new Error('denied'), { code: 'EACCES' })),
            },
        })
        const result = await spawnSession(simpleOptions, deps)
        expect((result as { type: string }).type).toBe('error')
        expect(release).toHaveBeenCalledTimes(1)
    })

    it('授予 + 成功（webhook 到达）→ 名额在登记处接棒', async () => {
        const { governor, isReleased } = makeGovernorSpy()
        const child = new FakeProcess()
        child.pid = 44
        const { deps, table } = makeDeps({ governor, spawn: () => child })
        const promise = spawnSession(simpleOptions, deps)
        await vi.waitFor(() => expect(table.get(44)).toBeDefined())
        // 接棒点：追踪表登记后立即交还 inFlight，不等 waitForWebhook（此前重复计一次）
        expect(isReleased()).toBe(true)
        table.applyWebhook('s-9', { hostPid: 44 } as never)
        const result = await promise
        expect(result).toEqual({ type: 'success', sessionId: 's-9' })
    })
})
