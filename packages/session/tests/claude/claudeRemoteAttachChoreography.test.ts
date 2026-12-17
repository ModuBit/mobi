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

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { query, startup, type Query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { PushableAsyncIterable } from '@mobi/node-core/utils/PushableAsyncIterable'
import {
    claudeRemote,
    type RemoteRoundParams,
    type MessageSource,
    type RemoteSessionEvents,
    type RemoteRewindPlan,
} from '@/claude/claudeRemote'
import type { EnhancedMode } from '@/claude/types'
import { claudeCheckSession } from '@/claude/utils/claudeCheckSession'
import { spawnWithTimeout, wrapCommand } from '@/modules/sandbox/sandboxManager'
import { stubSnapshotSender } from './utils/splitRemoteArgs'

/**
 * attach 编舞测试（深化候选④票①）：interface 收窄为「轮次参数 + 消息源 + 事件汇」后，
 * 事件汇 fake + 可控消息源直驱 claudeRemote()——锁 attach 四路径（提前激活 / fallback /
 * rewind 截断 / fork 激活）的对外可观察行为：事件顺序、sink 就绪时点、sdkOptions 装配。
 * 不锁内部实现（双循环结构 / 内部状态）。
 */

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
    query: vi.fn(),
    startup: vi.fn(),
}))
vi.mock('@/claude/utils/claudeCheckSession', () => ({ claudeCheckSession: vi.fn() }))
vi.mock('@/modules/sandbox/sandboxManager', () => ({
    wrapCommand: vi.fn(),
    spawnWithTimeout: vi.fn(),
    cleanupSandbox: vi.fn(),
}))
vi.mock('@mobi/node-core/logger', () => ({
    logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn(), info: vi.fn(), debugLargeJson: vi.fn() },
}))

const mockedQuery = vi.mocked(query)
const mockedStartup = vi.mocked(startup)

const MODE: EnhancedMode = { permissionMode: 'default' }
type TurnMessage = { message: string; mode: EnhancedMode; localIds: string[] }

/** 构造空流 Query（立即完成，无 init/result） */
function emptyQuery() {
    return {
        [Symbol.asyncIterator]() {
            return { next: async () => ({ done: true as const, value: undefined }) }
        },
        close: vi.fn(),
    }
}

function makeWarmRef() {
    const fake = emptyQuery()
    return { query: vi.fn().mockReturnValue(fake), close: vi.fn(), fake }
}

/** 事件汇 fake：全回调记录型 + converter 结构替身 */
function makeEvents() {
    return {
        onSessionFound: vi.fn(),
        onResumeHistoryUnavailable: vi.fn(),
        onRunningChange: vi.fn(),
        onMessage: vi.fn(),
        onSnapshot: vi.fn(),
        registerSnapshotReset: vi.fn(),
        createSnapshotSender: () => stubSnapshotSender() as never,
        onCompletionEvent: vi.fn(),
        onCompactCompleted: vi.fn(),
        onCompactStart: vi.fn(),
        onContextCleared: vi.fn(),
        onConversationReset: vi.fn(),
        onAbortFlush: vi.fn(),
        onSessionReset: vi.fn(),
        onContextUsage: vi.fn(),
        onCompactBoundary: vi.fn(),
        onTurnOutput: vi.fn(),
        onQueryReady: vi.fn(),
        onSteerSinkReady: vi.fn(),
        onAgentMessageSinkReady: vi.fn(),
        onInboundPrompt: vi.fn(),
        onCacheStatus: vi.fn(),
        onMessagesBound: vi.fn(),
        onReady: vi.fn(),
    } satisfies RemoteSessionEvents
}

/** 可控消息源：resolveNext 按序结算挂起的 nextMessage 调用 */
function makeSource(log?: string[]) {
    const waiters: Array<(v: TurnMessage | null) => void> = []
    const nextMessage = vi.fn(() => {
        log?.push('nextMessage')
        return new Promise<TurnMessage | null>((resolve) => waiters.push(resolve))
    })
    const source: MessageSource = { nextMessage }
    return {
        source,
        nextMessage,
        resolveNext: (v: TurnMessage | null) => waiters.shift()?.(v),
    }
}

function makeRound(rewind?: RemoteRewindPlan): RemoteRoundParams {
    return {
        sessionId: null,
        path: '/work/dir',
        rewind,
        allowedTools: [],
        hookSettings: '/tmp/hook.json',
        getSessionConfig: () => MODE,
        canCallTool: vi.fn(),
        onElicitation: vi.fn(),
    }
}

function startupOptions(): Record<string, unknown> {
    const [arg] = mockedStartup.mock.calls[0] as [{ options: Record<string, unknown> }]
    return arg.options
}

beforeEach(() => {
    mockedQuery.mockReset()
    mockedStartup.mockReset()
    vi.mocked(claudeCheckSession).mockReset().mockReturnValue(false)
    vi.mocked(wrapCommand).mockReset().mockResolvedValue('sandboxed')
    vi.mocked(spawnWithTimeout).mockReset()
})

describe('用户发起的 !bash 回执', () => {
    const cases = [
        { code: 7, signal: null, stderr: '', timedOut: false, isError: true, detail: '命令执行失败（退出码 7）' },
        { code: null, signal: 'SIGTERM', stderr: '', timedOut: false, isError: true, detail: '命令因信号 SIGTERM 终止' },
        { code: 0, signal: null, stderr: 'warning', timedOut: false, isError: false, detail: 'warning' },
        { code: null, signal: 'SIGTERM', stderr: '', timedOut: true, isError: true, detail: '命令执行超时' },
    ]

    it.each(cases)('退出状态 $code / $signal（超时：$timedOut）决定回执', async ({ isError, detail, ...result }) => {
        vi.mocked(spawnWithTimeout).mockResolvedValueOnce({ stdout: 'stdout', ...result })
        mockedStartup.mockResolvedValueOnce(makeWarmRef() as never)
        const events = makeEvents()
        const { source, resolveNext } = makeSource()
        const promise = claudeRemote(makeRound(), source, events)
        await vi.waitFor(() => expect(source.nextMessage).toHaveBeenCalledTimes(1))
        resolveNext({ message: '! true', mode: MODE, localIds: ['l1'] })
        await promise
        expect(events.onMessage).toHaveBeenCalledWith(expect.objectContaining({
            type: 'user',
            message: expect.objectContaining({ content: [expect.objectContaining({
                type: 'tool_result', is_error: isError, content: expect.stringContaining(`stdout\n${detail}`),
            })] }),
        }))
    })

    it.each(['! true', '! mobi secrets run --env-file refs -- true && true'])('按普通沙箱路径运行 %s，不连接取值管道', async message => {
        vi.mocked(spawnWithTimeout).mockResolvedValueOnce({ stdout: '', stderr: '', code: 0, signal: null, timedOut: false })
        mockedStartup.mockResolvedValueOnce(makeWarmRef() as never)
        const { source, resolveNext } = makeSource()
        const promise = claudeRemote(makeRound(), source, makeEvents())
        await vi.waitFor(() => expect(source.nextMessage).toHaveBeenCalledTimes(1))
        resolveNext({ message, mode: MODE, localIds: ['l1'] })
        await promise
        expect(wrapCommand).toHaveBeenCalledExactlyOnceWith(message.slice(2))
        expect(spawnWithTimeout).toHaveBeenCalledExactlyOnceWith('sandboxed', { cwd: '/work/dir', timeout: 30000, signal: expect.any(AbortSignal) })
    })

    it('停止发生在沙箱包装期间时不启动命令，并回报停止而不是超时', async () => {
        const wrapping = Promise.withResolvers<string>()
        vi.mocked(wrapCommand).mockReturnValueOnce(wrapping.promise)
        vi.mocked(spawnWithTimeout).mockResolvedValueOnce({ stdout: '', stderr: '', code: 0, signal: null, timedOut: false })
        mockedStartup.mockResolvedValueOnce(makeWarmRef() as never)
        const onLocalShellStopReady = vi.fn((_stop: () => void) => () => {})
        const events = { ...makeEvents(), onLocalShellStopReady }
        const { source, resolveNext } = makeSource()
        const execution = claudeRemote(makeRound(), source, events)
        try {
            await vi.waitFor(() => expect(source.nextMessage).toHaveBeenCalledTimes(1))
            resolveNext({ message: '! mobi secrets run --env-file refs -- true', mode: MODE, localIds: ['l1'] })
            await vi.waitFor(() => expect(wrapCommand).toHaveBeenCalled())
            expect(onLocalShellStopReady).toHaveBeenCalledTimes(1)
            onLocalShellStopReady.mock.calls[0][0]()
        } finally {
            wrapping.resolve('sandboxed')
            await execution
        }
        expect(spawnWithTimeout).not.toHaveBeenCalled()
        expect(events.onMessage).toHaveBeenCalledWith(expect.objectContaining({
            message: expect.objectContaining({ content: [expect.objectContaining({
                type: 'tool_result', is_error: true, content: '命令已停止',
            })] }),
        }))
        expect(events.onRunningChange).toHaveBeenLastCalledWith(false)
    })

    it('只在显式命令完成沙箱包装后连接管道，回执仍显示原始命令与退出状态', async () => {
        const message = '! mobi secrets run --env-file "refs file" -- ./target'
        vi.mocked(spawnWithTimeout).mockResolvedValueOnce({ stdout: 'target output', stderr: 'target stderr', code: 7, signal: null, timedOut: false })
        mockedStartup.mockResolvedValueOnce(makeWarmRef() as never)
        const events = makeEvents()
        const { source, resolveNext } = makeSource()
        const promise = claudeRemote(makeRound(), source, events)
        await vi.waitFor(() => expect(source.nextMessage).toHaveBeenCalledTimes(1))
        resolveNext({ message, mode: MODE, localIds: ['l1'] })
        await promise
        expect(wrapCommand).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("'--internal-secrets-pipe' 'run' '--env-file' 'refs file' '--' './target'"))
        expect(spawnWithTimeout).toHaveBeenCalledExactlyOnceWith('sandboxed', expect.objectContaining({ cwd: '/work/dir', pipeExchange: expect.any(Object) }))
        expect(events.onMessage).toHaveBeenCalledWith(expect.objectContaining({
            message: expect.objectContaining({ content: [expect.objectContaining({ type: 'tool_use', input: { command: message.slice(2) } })] }),
        }))
        expect(events.onMessage).toHaveBeenCalledWith(expect.objectContaining({
            message: expect.objectContaining({ content: [expect.objectContaining({
                type: 'tool_result', is_error: true, content: '命令执行失败（退出码 7）',
            })] }),
            tool_use_result: { kind: 'mobi-local-shell', stdout: 'target output', stderr: 'target stderr' },
        }))
    })

    it.each(['rm', 'r"m"'])('高危目标 %s 不进入沙箱或取值管道', async target => {
        mockedStartup.mockResolvedValueOnce(makeWarmRef() as never)
        const events = makeEvents()
        const { source, resolveNext } = makeSource()
        const promise = claudeRemote(makeRound(), source, events)
        await vi.waitFor(() => expect(source.nextMessage).toHaveBeenCalledTimes(1))
        resolveNext({ message: `! mobi secrets run --env-file refs -- ${target} some-file`, mode: MODE, localIds: ['l1'] })
        await promise
        expect(wrapCommand).not.toHaveBeenCalled()
        expect(spawnWithTimeout).not.toHaveBeenCalled()
        expect(events.onMessage).toHaveBeenCalledWith(expect.objectContaining({
            message: expect.objectContaining({ content: [expect.objectContaining({
                type: 'tool_result', is_error: true, content: expect.stringContaining('命令已拦截'),
            })] }),
        }))
    })

    it.each(['! true', '! mobi secrets run --env-file refs -- true'])('沙箱拒绝 %s 时不启动子进程，回报失败并恢复空闲', async message => {
        vi.mocked(wrapCommand).mockRejectedValueOnce(new Error('沙箱不可用，命令未执行'))
        mockedStartup.mockResolvedValueOnce(makeWarmRef() as never)
        const events = makeEvents()
        const { source, resolveNext } = makeSource()
        const promise = claudeRemote(makeRound(), source, events)
        await vi.waitFor(() => expect(source.nextMessage).toHaveBeenCalledTimes(1))
        resolveNext({ message, mode: MODE, localIds: ['l1'] })
        await promise
        expect(spawnWithTimeout).not.toHaveBeenCalled()
        expect(events.onMessage).toHaveBeenCalledWith(expect.objectContaining({
            type: 'user',
            message: expect.objectContaining({ content: [expect.objectContaining({
                type: 'tool_result', is_error: true, content: '沙箱不可用，命令未执行',
            })] }),
        }))
        expect(events.onRunningChange).toHaveBeenLastCalledWith(false)
    })
})

describe('attach 编舞：预热成功 → 提前激活（spec 2026-08-28 ①）', () => {
    it('onQueryReady 与跨会话 sink 先于首条消息就绪；消息 push 后上报绑定', async () => {
        const warm = makeWarmRef()
        mockedStartup.mockResolvedValue(warm as never)
        const events = makeEvents()
        const { source, resolveNext } = makeSource()

        const p = claudeRemote(makeRound(), source, events)

        // 提前激活：不等首条消息即 attach + 启动输出循环
        await vi.waitFor(() => expect(events.onQueryReady).toHaveBeenCalledTimes(1))
        // 跨会话 sink 与 attach 同机接通（新建会话「建完即可发消息」的地基）
        expect(events.onAgentMessageSinkReady).toHaveBeenCalledTimes(1)
        expect(typeof (events.onAgentMessageSinkReady.mock.calls[0] as unknown[])[0]).toBe('function')
        expect(events.onMessagesBound).not.toHaveBeenCalled()

        await vi.waitFor(() => expect(source.nextMessage).toHaveBeenCalledTimes(1))
        resolveNext({ message: 'hello', mode: MODE, localIds: ['l1'] })
        // 空流输出循环随即结束，race 胜出 → finally 中止输入循环并收尾（无需第二拉）
        await p

        // push 预设 uuid 并上报 localIds → nativeId 绑定
        expect(events.onMessagesBound).toHaveBeenCalledWith(
            [{ localId: 'l1', nativeId: expect.any(String) }],
            undefined,
        )
        // 提前激活复用预热进程，不冷启动
        expect(mockedQuery).not.toHaveBeenCalled()
    })
})

describe('待命移交 → 同一 Query', () => {
    it('沿用已认领 Query 与消息流，且仍从现有队列一直等到首条消息', async () => {
        const events = makeEvents()
        const { source, resolveNext } = makeSource()
        const messages = new PushableAsyncIterable<SDKUserMessage>()
        const claimedQuery = emptyQuery() as unknown as Query
        const nativeSessionId = '18580cf5-fe58-4c60-8620-334063764a25'
        const bindCallbacks = vi.fn()
        const p = claudeRemote({ ...makeRound(), claimed: { query: claimedQuery, messages, nativeSessionId, bindCallbacks } }, source, events)

        await vi.waitFor(() => expect(source.nextMessage).toHaveBeenCalledTimes(1))
        expect(events.onQueryReady).toHaveBeenCalledExactlyOnceWith(claimedQuery, { isResume: false })
        expect(events.onSessionFound).toHaveBeenCalledExactlyOnceWith(nativeSessionId)
        expect(events.onMessagesBound).not.toHaveBeenCalled()
        resolveNext({ message: 'claimed hello', mode: MODE, localIds: ['l1'] })
        await p
        expect((await messages[Symbol.asyncIterator]().next()).value?.message.content).toBe('claimed hello')
        expect(events.onMessagesBound).toHaveBeenCalledTimes(1)
        expect(mockedStartup).not.toHaveBeenCalled()
        expect(mockedQuery).not.toHaveBeenCalled()
    })
})

describe('attach 编舞：预热失败 → fallback 冷启动', () => {
    it('onQueryReady 晚于首条消息（不提前激活）；冷启动 query 的 prompt 是消息流', async () => {
        mockedStartup.mockRejectedValue(new Error('warm spawn failed'))
        mockedQuery.mockReturnValue(emptyQuery() as never)
        const events = makeEvents()
        const { source, resolveNext } = makeSource()

        const p = claudeRemote(makeRound(), source, events)

        await vi.waitFor(() => expect(source.nextMessage).toHaveBeenCalledTimes(1))
        // 首条消息未到不 attach（fallback 语义）
        expect(events.onQueryReady).not.toHaveBeenCalled()

        resolveNext({ message: 'hello', mode: MODE, localIds: ['l1'] })
        await vi.waitFor(() => expect(events.onQueryReady).toHaveBeenCalledTimes(1))
        await p

        const [arg] = mockedQuery.mock.calls[0] as [{ prompt: unknown }]
        expect(typeof arg.prompt).not.toBe('string')
    })
})

describe('普通会话恢复', () => {
    const oldId = '11111111-1111-4111-8111-111111111111'
    const missingHistoryError = () => Object.assign(new Error('startup failed'), {
        errorClass: 'error_result', startupFailureReason: 'resume_target_not_found',
    })

    it.each(['precheck', 'sdk'] as const)('旧记录缺失（%s）：只通知一次，首条消息只绑定并交给新 Query 一次', async (path) => {
        vi.mocked(claudeCheckSession).mockReturnValue(path === 'sdk')
        if (path === 'sdk') mockedStartup.mockRejectedValueOnce(missingHistoryError())
        const warm = makeWarmRef()
        mockedStartup.mockResolvedValueOnce(warm as never)
        mockedQuery.mockReturnValue(emptyQuery() as never)
        const events = makeEvents()
        const { source, resolveNext } = makeSource()
        const p = claudeRemote({ ...makeRound(), sessionId: oldId }, source, events)

        await vi.waitFor(() => expect(source.nextMessage).toHaveBeenCalledTimes(1))
        resolveNext({ message: 'hello', mode: MODE, localIds: ['l1'] })
        await p

        const starts = mockedStartup.mock.calls.map(([arg]) => arg.options)
        expect(starts.map(opts => opts?.resume)).toEqual(path === 'sdk' ? [oldId, undefined] : [undefined])
        expect(events.onResumeHistoryUnavailable).toHaveBeenCalledTimes(1)
        expect(events.onContextCleared).not.toHaveBeenCalled()
        expect(events.onSessionFound).toHaveBeenCalledExactlyOnceWith(expect.any(String))
        const newId = events.onSessionFound.mock.calls[0][0]
        expect(newId).not.toBe(oldId)
        expect(starts.at(-1)?.sessionId).toBe(newId)
        expect(mockedQuery).not.toHaveBeenCalled()
        expect(warm.query).toHaveBeenCalledTimes(1)
        expect(events.onQueryReady).toHaveBeenCalledExactlyOnceWith(warm.fake, { isResume: false })
        expect(events.onMessagesBound).toHaveBeenCalledTimes(1)
        const [[prompt]] = warm.query.mock.calls
        expect((await prompt[Symbol.asyncIterator]().next()).value?.message.content).toBe('hello')
    })

    it('仍有可用的 --resume 备选时恢复旧对话，不提示历史缺失', async () => {
        const fallbackId = '22222222-2222-4222-8222-222222222222'
        vi.mocked(claudeCheckSession).mockImplementation(id => id === fallbackId)
        const warm = makeWarmRef()
        mockedStartup.mockResolvedValueOnce(warm as never)
        const events = makeEvents()
        const { source, resolveNext } = makeSource()
        const p = claudeRemote({ ...makeRound(), sessionId: oldId, claudeArgs: ['--resume', fallbackId] }, source, events)
        await vi.waitFor(() => expect(source.nextMessage).toHaveBeenCalledTimes(1))
        resolveNext(null)
        await p

        expect(startupOptions().resume).toBe(fallbackId)
        expect(events.onQueryReady).toHaveBeenCalledExactlyOnceWith(warm.fake, { isResume: true })
        expect(events.onResumeHistoryUnavailable).not.toHaveBeenCalled()
        expect(events.onSessionFound).not.toHaveBeenCalled()
    })

    it('rewind 的原记录缺失时仍由 SDK 拒绝截断，不新开原生会话', async () => {
        const failure = missingHistoryError()
        mockedStartup.mockRejectedValueOnce(failure)
        const events = makeEvents()
        const { source } = makeSource()
        const round = makeRound({ resumeAt: 'anchor-a1', onTruncated: vi.fn() })
        await expect(claudeRemote({ ...round, sessionId: oldId }, source, events)).rejects.toBe(failure)
        expect(startupOptions().resume).toBe(oldId)
        expect(mockedStartup).toHaveBeenCalledTimes(1)
        expect(source.nextMessage).not.toHaveBeenCalled()
        expect(events.onSessionFound).not.toHaveBeenCalled()
        expect(events.onResumeHistoryUnavailable).not.toHaveBeenCalled()
    })

    it('SDK 拒绝 fork 恢复时仍只尝试原 fork，不宣布新开', async () => {
        mockedStartup.mockRejectedValueOnce(missingHistoryError())
        mockedQuery.mockReturnValue(emptyQuery() as never)
        const events = makeEvents()
        const { source, resolveNext } = makeSource()
        const p = claudeRemote({
            ...makeRound(), forkActivation: { parentNativeId: oldId, anchorNativeId: 'anchor-a1', forkNativeId: 'fork-f1' },
        }, source, events)
        await vi.waitFor(() => expect(source.nextMessage).toHaveBeenCalledTimes(1))
        resolveNext({ message: 'hello', mode: MODE, localIds: ['l1'] })
        await p

        expect(mockedStartup).toHaveBeenCalledTimes(1)
        expect(mockedQuery.mock.calls[0]?.[0].options).toMatchObject({ resume: oldId, forkSession: true, sessionId: 'fork-f1' })
        expect(events.onSessionFound).not.toHaveBeenCalled()
        expect(events.onResumeHistoryUnavailable).not.toHaveBeenCalled()
    })
})

describe('attach 编舞：rewind 截断轮', () => {
    it('onTruncated 先于 nextMessage（回报死锁防线）；不提前激活；sdkOptions 配对传参', async () => {
        const warm = makeWarmRef()
        mockedStartup.mockResolvedValue(warm as never)
        const events = makeEvents()
        const log: string[] = []
        const { source, resolveNext } = makeSource(log)
        const onTruncated = vi.fn(async () => { log.push('onTruncated') })
        const onRefusal = vi.fn()

        const p = claudeRemote(
            makeRound({ resumeAt: 'anchor-a1', dropsTurn: 'user-u1', onTruncated, onRefusal }),
            source,
            events,
        )

        // 截断完成回报先于等用户消息（用户消息依赖 Web 回填、回填依赖回报，反序会死锁）
        await vi.waitFor(() => expect(onTruncated).toHaveBeenCalledTimes(1))
        expect(log.indexOf('onTruncated')).toBeLessThan(log.indexOf('nextMessage'))
        // 截断轮不提前激活：回报后等首条消息，未 attach
        expect(events.onQueryReady).not.toHaveBeenCalled()

        resolveNext({ message: 'hello', mode: MODE, localIds: ['l1'] })
        await vi.waitFor(() => expect(events.onQueryReady).toHaveBeenCalledTimes(1))
        await p

        const options = startupOptions()
        expect(options.resumeSessionAt).toBe('anchor-a1')
        expect(options.resumeDropsTurn).toBe('user-u1')
        expect(options.enableFileCheckpointing).toBe(true)
    })
})

describe('attach 编舞：fork 激活轮 sdkOptions 三件套', () => {
    it('forkSession/resumeSessionAt/sessionId 按 fork-session spec §5.2 装配；bypass 意图声明恒携带', async () => {
        const warm = makeWarmRef()
        mockedStartup.mockResolvedValue(warm as never)
        const events = makeEvents()
        const { source, resolveNext } = makeSource()

        const round = makeRound()
        round.forkActivation = {
            parentNativeId: 'parent-p1',
            anchorNativeId: 'anchor-a1',
            forkNativeId: 'fork-f1',
        } as never

        const p = claudeRemote(round, source, events)
        await vi.waitFor(() => expect(source.nextMessage).toHaveBeenCalledTimes(1))
        resolveNext({ message: 'hello', mode: MODE, localIds: ['l1'] })
        await p

        const options = startupOptions()
        expect(options.forkSession).toBe(true)
        expect(options.resumeSessionAt).toBe('anchor-a1')
        expect(options.sessionId).toBe('fork-f1')
        expect(options.resume).toBe('parent-p1')
        // bypass 意图声明（CC 2.1.283 起强制配套，缺省即掉回 default 弹审批）
        expect(options.allowDangerouslySkipPermissions).toBe(true)
        expect(options.includePartialMessages).toBe(true)
    })
})

describe('attach 编舞：轮次收尾清理', () => {
    it('无消息可投（nextMessage null）→ 干净返回：query.close 被调、不 reject', async () => {
        const warm = makeWarmRef()
        mockedStartup.mockResolvedValue(warm as never)
        const events = makeEvents()
        const { source, resolveNext } = makeSource()

        const p = claudeRemote(makeRound(), source, events)
        await vi.waitFor(() => expect(events.onQueryReady).toHaveBeenCalledTimes(1))
        resolveNext(null)
        await expect(p).resolves.toBeUndefined()

        expect(warm.fake.close).toHaveBeenCalledTimes(1)
        // warm 已消费，finally 不重复关 warm
        expect(warm.close).not.toHaveBeenCalled()
    })
})
