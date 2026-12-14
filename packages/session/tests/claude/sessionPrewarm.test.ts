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

import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Metadata } from '@mobi/node-core/api/types'
import * as sessionFactory from '@/agent/sessionFactory'
import { runClaude } from '@/claude/runClaude'
import { classifyClaimFailure, createPrewarmCallbacks, runSessionPrewarm } from '@/claude/sessionPrewarm'
import type { RemoteSdkCallbacks } from '@/claude/claudeRemote'

const mocks = vi.hoisted(() => ({
    readCommit: vi.fn(),
    getOrCreateSession: vi.fn(),
    getSessionByClaudeSessionId: vi.fn(),
    updateMetadata: vi.fn(),
    unexpectedSdkCall: vi.fn(() => { throw new Error('不应调用真实 SDK') }),
}))
const { readCommit, getOrCreateSession, getSessionByClaudeSessionId, updateMetadata } = mocks
vi.mock('bun:sqlite', () => ({
    Database: class {
        query() { return { get: readCommit } }
        close() { /* noop */ }
    },
}))
vi.mock('@/claude/runClaude', async (actual) => ({ ...await actual<typeof import('@/claude/runClaude')>(), runClaude: vi.fn() }))
vi.mock('@anthropic-ai/claude-agent-sdk', async (actual) => ({
    ...await actual<typeof import('@anthropic-ai/claude-agent-sdk')>(),
    prewarm: mocks.unexpectedSdkCall, startup: mocks.unexpectedSdkCall, query: mocks.unexpectedSdkCall,
}))
vi.mock('@mobi/node-core/api/api', () => ({
    ApiClient: { create: async () => ({ token: 'test-token', getOrCreateSession, getSessionByClaudeSessionId }) },
}))
vi.mock('@/api/apiSession', () => ({ ApiSessionClient: { create: () => ({ updateMetadata }) } }))
vi.mock('@/agent/sessionWebhook', () => ({ notifyRunnerSessionStarted: async () => null }))
vi.mock('@mobi/node-core/configuration', () => ({ configuration: { mobiHomeDir: '/mock-mobi-home' } }))
vi.mock('@mobi/node-core/utils/worktreeEnv', () => ({ readWorktreeEnv: () => null, readGitBranch: () => null }))
vi.mock('@mobi/node-core/logger', () => ({
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), debugLargeJson: vi.fn(), infoDeveloper: vi.fn() },
}))

afterEach(() => {
    vi.restoreAllMocks()
    vi.clearAllMocks()
})

function fakeControl() {
    const command = Promise.withResolvers<string | null>()
    const eof = Promise.withResolvers<void>()
    return {
        command, eof, publish: vi.fn(), releaseInput: vi.fn(),
        firstLine: command.promise, disconnected: eof.promise,
    }
}

describe('待命认领错误', () => {
    it('优先回复结构码，不回传错误正文或配置', () => {
        const error = Object.assign(new Error('cwd_not_found: /secret/path'), { errorClass: 'option_not_applied' })
        expect(classifyClaimFailure(error)).toBe('option_not_applied')
        const native = Object.assign(new Error('native rejection: token=private'), {
            errorClass: 'control_request_failed', errorCode: 'project_settings_not_claimable',
        })
        expect(classifyClaimFailure(native)).toBe('project_settings_not_claimable')
        expect(classifyClaimFailure(new Error('project_settings_not_claimable: token=private'))).toBe('project_settings_not_claimable')
        expect(classifyClaimFailure(new Error('token=private'))).toBe('unknown')
        expect(classifyClaimFailure(Object.assign(new Error('anything'), { code: 'private parameter' }))).toBe('unknown')
    })
})

describe('待命时不改变 Claude 原生回调的执行顺序', () => {
    const args = [{ hook_event_name: 'SessionStart', session_id: 'native', source: 'startup' }, undefined, { signal: new AbortController().signal }] as Parameters<RemoteSdkCallbacks['sessionStart']>

    function observers() {
        return {
            canUseTool: vi.fn(), onElicitation: vi.fn(),
            sessionStart: vi.fn().mockResolvedValue({ continue: true }),
            userPromptSubmit: vi.fn().mockResolvedValue({ continue: true }),
            foregroundShellDuration: vi.fn().mockResolvedValue({}),
        } satisfies RemoteSdkCallbacks
    }

    it('不等待 Mobi 保存就确认继续；正式绑定后补记已经发生的观察事件', async () => {
        const binding = createPrewarmCallbacks()
        const callbacks = observers()
        const observed: string[] = []
        callbacks.sessionStart.mockImplementation(async () => { observed.push('start') })
        callbacks.userPromptSubmit.mockImplementation(async () => { observed.push('prompt') })
        callbacks.foregroundShellDuration.mockImplementation(async () => { observed.push('duration') })
        await expect(binding.callbacks.sessionStart(...args)).resolves.toEqual({ continue: true })
        await expect(binding.callbacks.userPromptSubmit(...args)).resolves.toEqual({ continue: true })
        await expect(binding.callbacks.foregroundShellDuration(...args)).resolves.toEqual({})
        expect(observed).toEqual([])
        binding.bind(callbacks)
        await vi.waitFor(() => expect(observed).toEqual(['start', 'prompt', 'duration']))
        expect(callbacks.sessionStart).toHaveBeenCalledExactlyOnceWith(...args)
        expect(callbacks.userPromptSubmit).toHaveBeenCalledExactlyOnceWith(...args)
    }, 500)

    it('未保存就回收时只丢弃 Mobi 观察记录，不返回阻止 Claude 继续的结果', async () => {
        const binding = createPrewarmCallbacks()
        const callbacks = observers()
        const prompt = binding.callbacks.userPromptSubmit(...args)
        binding.cancel()
        binding.bind(callbacks)
        await expect(prompt).resolves.toEqual({ continue: true })
        expect(callbacks.userPromptSubmit).not.toHaveBeenCalled()
    })
})

describe('待命与控制管道的归属', () => {
    function fakeSpare(cwd = process.cwd()) {
        vi.spyOn(process, 'chdir').mockImplementation(() => {})
        const binding = createPrewarmCallbacks()
        const exited = Promise.withResolvers<void>()
        const claim = vi.fn().mockReturnValue({})
        const close = vi.fn(() => exited.resolve())
        const bindMcpSession = vi.fn()
        const prepared = {
            binding, bridgeListener: null, bindMcpSession,
            spare: { claim, close, exited: exited.promise, claimed: Promise.resolve({ cwd: realpathSync(cwd), sessionId: 'native' }) },
        }
        const prepare = vi.fn().mockResolvedValue(prepared)
        const sendClaim = (control: ReturnType<typeof fakeControl>, additionalDirectories: string[] = [], workspaceId?: string) => {
            control.command.resolve(JSON.stringify({ type: 'claim', id: 'intent', cwd, additionalDirectories, workspaceId, model: 'auto', effort: 'high', fastMode: false, outputStyle: 'Concise' }))
        }
        return { prepare, close, claim, sendClaim, bindMcpSession }
    }

    it.each(['保留目录', '冻结空列表', '游离不冻结'] as const)('认领和恢复使用同一次目录选择：%s', async (scenario) => {
        const root = mkdtempSync(join(tmpdir(), 'mobi-claim-dirs-'))
        try {
            const cwd = join(root, 'cwd')
            const kept = join(root, 'kept')
            const relative = join(realpathSync(root), 'cwd', 'relative')
            const missing = join(root, 'missing')
            const later = join(root, 'later')
            mkdirSync(cwd)
            mkdirSync(kept)
            mkdirSync(relative)
            mkdirSync(later)

            const bound = scenario !== '游离不冻结'
            const workspace = { folders: [{ path: cwd, primary: true }, { path: later, primary: false }] }
            const selected = scenario === '保留目录' ? [kept, relative] : []
            const candidates = bound ? [`${cwd}/.`, '.', missing, ...(selected.length ? [kept, 'relative'] : [])] : []
            const control = fakeControl()
            const { prepare, claim, sendClaim, bindMcpSession } = fakeSpare(cwd)
            // 真实 runClaude 跑完真实 bootstrapSession，在进入正式会话的 RPC 和运行循环前停止。
            bindMcpSession.mockImplementation(() => { throw new Error('测试到此为止') })
            const bootstrap = vi.spyOn(sessionFactory, 'bootstrapSession')
            const actual = await vi.importActual<typeof import('@/claude/runClaude')>('@/claude/runClaude')
            vi.mocked(runClaude).mockImplementationOnce(actual.runClaude)
            getOrCreateSession.mockImplementationOnce(async ({ tag, metadata }: { tag: string; metadata: Metadata }) => ({
                id: 'mobi-id', tag, metadata, workspace: bound ? workspace : null,
            }))

            const run = runSessionPrewarm(control, prepare)
            sendClaim(control, candidates, bound ? 'workspace' : undefined)
            await run

            expect(control.publish).toHaveBeenLastCalledWith({ type: 'committed', id: 'intent', sessionId: 'mobi-id' })
            expect(bindMcpSession).toHaveBeenCalledTimes(1)
            const started = await bootstrap.mock.results[0]?.value
            expect({
                claimed: claim.mock.calls[0]?.[0].options.additionalDirectories,
                frozen: getOrCreateSession.mock.calls[0]?.[0].metadata.additionalDirectories,
                active: started?.additionalDirectories,
            }).toEqual({ claimed: [join(cwd, '.mobi'), ...selected], frozen: bound ? selected : undefined, active: selected })
            expect(updateMetadata).not.toHaveBeenCalled()

            // 恢复前目录消失，工作区快照也已变更；已冻结列表不重新读取文件系统或工作区。
            rmSync(kept, { recursive: true })
            const registered = await getOrCreateSession.mock.results[0]?.value
            getSessionByClaudeSessionId.mockResolvedValueOnce({ ...registered, active: false })
            getOrCreateSession.mockImplementationOnce(async ({ metadata }: { metadata: Metadata }) => ({
                ...registered, workspace, metadata: { ...registered.metadata, ...metadata },
            }))
            const resumed = await sessionFactory.bootstrapSession({ flavor: 'claude', workingDirectory: cwd, claudeArgs: ['--resume', 'native'] })
            expect(getOrCreateSession).toHaveBeenNthCalledWith(2, expect.objectContaining({ tag: 'intent' }))
            expect(resumed.additionalDirectories).toEqual(bound ? selected : [later])
            expect(updateMetadata).toHaveBeenCalledTimes(bound ? 0 : 1)
            expect(mocks.unexpectedSdkCall).not.toHaveBeenCalled()
        } finally {
            rmSync(root, { recursive: true, force: true })
        }
    })

    it('认领后未提交即 EOF：原 Query 主动关闭，不等注册回执，也不发 committed', async () => {
        const control = fakeControl()
        const { prepare, close, claim, sendClaim } = fakeSpare()
        readCommit.mockReturnValue(null)
        const register = vi.fn(() => new Promise<never>(() => {}))
        vi.mocked(runClaude).mockImplementation(async (_options, handoff) => { await handoff?.registerSession?.(register) })
        const run = runSessionPrewarm(control, prepare)
        sendClaim(control)
        await vi.waitFor(() => expect(register).toHaveBeenCalled())
        expect(claim).toHaveBeenCalledExactlyOnceWith({ prompt: expect.anything(), options: expect.objectContaining({
            model: 'default', settings: { effortLevel: 'high', fastMode: false, outputStyle: 'Concise' },
        }) })
        expect(control.publish.mock.calls.map(([event]) => event)).toEqual([
            { type: 'ready' }, { type: 'claim_result', id: 'intent', ok: true },
        ])
        control.eof.resolve()
        await run
        expect(close).toHaveBeenCalled()
        expect(control.publish).toHaveBeenCalledTimes(2)
    })

    it.each(['owned', 'unknown'] as const)('回执丢失且归属为 %s：保留原 Query，重取同一注册后继续', async (fact) => {
        const control = fakeControl()
        const { prepare, close, claim, sendClaim } = fakeSpare()
        readCommit.mockImplementation(() => {
            if (fact === 'unknown') throw Error('temporary storage error')
            return { hostPid: process.pid }
        })
        const registration = Promise.withResolvers<never>()
        const register = vi.fn().mockImplementationOnce(() => registration.promise)
            .mockResolvedValue({ id: 'mobi-id', metadata: { hostPid: process.pid } })
        const running = Promise.withResolvers<void>()
        vi.mocked(runClaude).mockImplementation(async (_options, handoff) => {
            await handoff?.registerSession?.(register)
            await running.promise
        })
        const run = runSessionPrewarm(control, prepare)
        sendClaim(control)
        try {
            await vi.waitFor(() => expect(register).toHaveBeenCalledTimes(1))
            control.eof.resolve()
            await vi.waitFor(() => expect(readCommit).toHaveBeenCalled())
            expect(close).not.toHaveBeenCalled()
            registration.reject(Error('connection gone after submission'))
            await vi.waitFor(() => expect(control.publish).toHaveBeenLastCalledWith({
                type: 'committed', id: 'intent', sessionId: 'mobi-id',
            }), { timeout: 2500 })
            expect(register).toHaveBeenCalledTimes(2)
            expect(claim).toHaveBeenCalledTimes(1)
            expect(close).not.toHaveBeenCalled()
        } finally {
            running.resolve()
            await run
        }
    })

    it.each([
        { status: 409, data: { code: 'session_creation_revoked' }, stored: 'unreadable', revoked: true },
        { status: 409, data: { code: 'session_creation_revoked' }, stored: 'owned', revoked: false },
        { status: 409, data: { error: 'Session creation is no longer pending' }, stored: 'absent', revoked: false },
        { status: 404, data: { code: 'session_creation_revoked' }, stored: 'unreadable', revoked: false },
    ])('权威撤销才退出且不得覆盖本宿主的提交：$status $data $stored', async ({ status, data, stored, revoked }) => {
        const control = fakeControl()
        const { prepare, close, sendClaim } = fakeSpare()
        readCommit.mockImplementation(() => {
            if (stored === 'unreadable') throw Error('temporary storage error')
            return stored === 'owned' ? { hostPid: process.pid } : null
        })
        const error = Object.assign(new Error('registration refused'), { isAxiosError: true, response: { status, data } })
        const register = vi.fn().mockRejectedValueOnce(error)
            .mockResolvedValue({ id: 'mobi-id', metadata: { hostPid: process.pid } })
        vi.mocked(runClaude).mockImplementation(async (_options, handoff) => {
            await handoff?.registerSession?.(register)
        })
        const run = runSessionPrewarm(control, prepare)
        sendClaim(control)
        await run
        expect(register).toHaveBeenCalledTimes(revoked ? 1 : 2)
        expect(close).toHaveBeenCalled()
        expect(control.publish.mock.calls.some(([event]) => event.type === 'committed')).toBe(!revoked)
    })

    it('提交回执丢失或 stdout 已断不影响进入正式会话', async () => {
        const control = fakeControl()
        const { prepare, close, sendClaim } = fakeSpare()
        control.publish.mockImplementation((event: { type: string }) => {
            if (event.type === 'committed') throw Object.assign(new Error('pipe closed'), { code: 'EPIPE' })
        })
        const running = Promise.withResolvers<void>()
        const attached = vi.fn()
        vi.mocked(runClaude).mockImplementation(async (_options, handoff) => {
            await handoff?.registerSession?.(async () => ({ id: 'mobi-id', metadata: { hostPid: process.pid } } as never))
            attached()
            await running.promise
        })
        const run = runSessionPrewarm(control, prepare)
        sendClaim(control)
        try {
            await vi.waitFor(() => expect(attached).toHaveBeenCalledTimes(1))
            control.eof.resolve()
            await Promise.resolve()
            expect(readCommit).not.toHaveBeenCalled()
            expect(close).not.toHaveBeenCalled()
            expect(control.releaseInput).toHaveBeenCalled()
        } finally {
            running.resolve()
            await run
        }
    })

    it('就绪未被认领时 EOF 主动关掉备用进程，并等待原进程确实退出', async () => {
        const control = fakeControl()
        const exited = Promise.withResolvers<void>()
        const close = vi.fn()
        const prepare = vi.fn().mockResolvedValue({
            binding: createPrewarmCallbacks(), bridgeListener: null,
            spare: { close, exited: exited.promise },
        })
        const finished = vi.fn()
        const run = runSessionPrewarm(control, prepare).then(finished)
        await vi.waitFor(() => expect(control.publish).toHaveBeenCalledWith({ type: 'ready' }))
        control.eof.resolve()
        await vi.waitFor(() => expect(close).toHaveBeenCalled())
        expect(finished).not.toHaveBeenCalled()
        exited.resolve()
        await run
        expect(finished).toHaveBeenCalled()
    })

    it('预热进行中收到 EOF，立即通知 SDK 取消；不会报告就绪', async () => {
        const control = fakeControl()
        const warm = Promise.withResolvers<never>()
        const prepare = vi.fn((signal: AbortSignal) => {
            signal.addEventListener('abort', () => warm.reject(signal.reason), { once: true })
            return warm.promise
        })
        const run = runSessionPrewarm(control, prepare)
        await vi.waitFor(() => expect(prepare).toHaveBeenCalled())
        control.eof.resolve()
        await run
        expect(control.publish).not.toHaveBeenCalled()
        expect(control.releaseInput).toHaveBeenCalled()
    })
})
