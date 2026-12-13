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
import { realpathSync } from 'node:fs'
import { runClaude } from '@/claude/runClaude'
import { classifyClaimFailure, createPrewarmCallbacks, runSessionPrewarm } from '@/claude/sessionPrewarm'
import type { RemoteSdkCallbacks } from '@/claude/claudeRemote'

const readCommit = vi.hoisted(() => vi.fn())
vi.mock('bun:sqlite', () => ({
    Database: class {
        query() { return { get: readCommit } }
        close() { /* noop */ }
    },
}))
vi.mock('@/claude/runClaude', async (actual) => ({ ...await actual<typeof import('@/claude/runClaude')>(), runClaude: vi.fn() }))
vi.mock('@mobi/node-core/logger', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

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
    function fakeSpare() {
        const cwd = process.cwd()
        vi.spyOn(process, 'chdir').mockImplementation(() => {})
        const binding = createPrewarmCallbacks()
        const exited = Promise.withResolvers<void>()
        const claim = vi.fn().mockReturnValue({})
        const close = vi.fn(() => exited.resolve())
        const prepared = {
            binding, bridgeListener: null, bindMcpSession: vi.fn(),
            spare: { claim, close, exited: exited.promise, claimed: Promise.resolve({ cwd: realpathSync(cwd), sessionId: 'native' }) },
        }
        const prepare = vi.fn().mockResolvedValue(prepared)
        const sendClaim = (control: ReturnType<typeof fakeControl>) => {
            control.command.resolve(JSON.stringify({ type: 'claim', id: 'intent', cwd, additionalDirectories: [], model: 'auto', effort: 'high', fastMode: false, outputStyle: 'Concise' }))
        }
        return { prepare, close, claim, sendClaim }
    }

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
            const result = await handoff?.registerSession?.(register)
            if (result) handoff?.onSessionRegistered?.(result.id)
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

    it('提交回执丢失或 stdout 已断不影响进入正式会话', async () => {
        const control = fakeControl()
        const { prepare, close, sendClaim } = fakeSpare()
        control.publish.mockImplementation((event: { type: string }) => {
            if (event.type === 'committed') throw Object.assign(new Error('pipe closed'), { code: 'EPIPE' })
        })
        const running = Promise.withResolvers<void>()
        const attached = vi.fn()
        vi.mocked(runClaude).mockImplementation(async (_options, handoff) => {
            const result = await handoff?.registerSession?.(async () => ({ id: 'mobi-id', metadata: { hostPid: process.pid } } as never))
            if (result) handoff?.onSessionRegistered?.(result.id)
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
