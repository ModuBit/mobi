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
import { startup } from '@anthropic-ai/claude-agent-sdk'
import { claudeRemote } from '../../src/claude/claudeRemote'
import { splitRemoteArgs } from './utils/splitRemoteArgs'
import { logger } from '@mobi/node-core/logger'

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
    query: vi.fn(),
    startup: vi.fn(),
}))
vi.mock('@mobi/node-core/logger', () => ({
    logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn(), info: vi.fn(), debugLargeJson: vi.fn() },
}))

const mockedStartup = vi.mocked(startup)

/** 构造空流 Query（立即完成） */
function emptyQuery() {
    return {
        [Symbol.asyncIterator]() {
            return { next: async () => ({ done: true as const, value: undefined }) }
        },
        close: vi.fn(),
    }
}

/** 常规轮最小 opts */
function minimalOpts() {
    return {
        sessionId: null as string | null,
        path: '/work/dir',
        allowedTools: [],
        hookSettings: '/tmp/hook.json',
        getSessionConfig: () => ({ permissionMode: 'default' as const }),
        canCallTool: vi.fn(),
        // 提前激活后主流程在「等首条消息」处挂起，须 resolve null 走 `if (!msg) return`
        // 干净退出（永不 resolve 会令 claudeRemote 挂起、测试超时）
        nextMessage: vi.fn().mockResolvedValue(null),
        onMessagesBound: vi.fn(),
        onReady: vi.fn(),
        onSessionFound: vi.fn(),
        onMessage: vi.fn(),
        onSnapshot: vi.fn(),
        getConverter: () => ({ convertSnapshot: vi.fn() }) as never,
        onRunningChange: vi.fn(),
        onQueryReady: vi.fn(),
    }
}

describe('SDK 运行时诊断', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        mockedStartup.mockReset()
    })

    it('sdkOptions 携带 stderr callback，调用时落 debug 日志', async () => {
        const warmRef = { query: vi.fn().mockReturnValue(emptyQuery()), close: vi.fn() }
        mockedStartup.mockImplementation(async ({ options }) => {
            // 模拟 claude 进程启动阶段输出 stderr（如启动卡死的诊断线索）
            options?.stderr?.('[claude] boot warning: something odd')
            return warmRef as never
        })

        await claudeRemote(...splitRemoteArgs(minimalOpts()))

        expect(logger.debug).toHaveBeenCalledWith('[claude stderr]', '[claude] boot warning: something odd')
    })

    it('超长 stderr chunk 被截断到 4096 + truncated 标记', async () => {
        const warmRef = { query: vi.fn().mockReturnValue(emptyQuery()), close: vi.fn() }
        const bigChunk = 'x'.repeat(5000)
        mockedStartup.mockImplementation(async ({ options }) => {
            options?.stderr?.(bigChunk)
            return warmRef as never
        })

        await claudeRemote(...splitRemoteArgs(minimalOpts()))

        expect(logger.debug).toHaveBeenCalledWith(
            '[claude stderr]',
            `${'x'.repeat(4096)}…[truncated]`,
        )
    })

    it('普通 Shell 取执行完成回调的耗时，转后台占位结果不计时', async () => {
        const report = vi.fn()
        const warmRef = { query: vi.fn().mockReturnValue(emptyQuery()), close: vi.fn() }
        mockedStartup.mockResolvedValue(warmRef as never)
        await claudeRemote(...splitRemoteArgs({ ...minimalOpts(), onForegroundShellDuration: report }))

        const hooks = mockedStartup.mock.calls[0]?.[0].options?.hooks
        const after = hooks?.PostToolUse?.[0]?.hooks[0]
        const failure = hooks?.PostToolUseFailure?.[0]?.hooks[0]
        expect(after).toBeDefined()
        expect(failure).toBeDefined()
        const info = { session_id: 'fixture-session', transcript_path: '/tmp/fixture', cwd: '/tmp/work', tool_name: 'Bash', tool_input: {} }
        const options = { signal: new AbortController().signal }
        await after?.({ ...info, hook_event_name: 'PostToolUse', tool_use_id: 'fg', duration_ms: 323, tool_response: { stdout: 'ok' } }, undefined, options)
        await after?.({ ...info, hook_event_name: 'PostToolUse', tool_use_id: 'bg', duration_ms: 60, tool_response: { backgroundTaskId: 'task-1' } }, undefined, options)
        await after?.({ ...info, hook_event_name: 'PostToolUse', tool_name: 'Read', tool_use_id: 'read', duration_ms: 20, tool_response: {} }, undefined, options)
        await failure?.({ ...info, hook_event_name: 'PostToolUseFailure', tool_use_id: 'failed', duration_ms: 312, error: 'Exit code 7' }, undefined, options)
        expect(report.mock.calls).toEqual([[{ toolUseId: 'fg', durationMs: 323 }], [{ toolUseId: 'failed', durationMs: 312 }]])
    })

    it.each([
        [{ source: 'user', reason: 'stop', via: 'client' }, 'source=user reason=stop via=client'],
        [{ source: 'system', reason: 'permission_denied' }, 'source=system reason=permission_denied'],
    ] as const)('Interrupt 只记录归因字段，不改变会话状态：%o', async (attribution, fields) => {
        const opts = minimalOpts()
        const warmRef = { query: vi.fn().mockReturnValue(emptyQuery()), close: vi.fn() }
        mockedStartup.mockResolvedValue(warmRef as never)

        await claudeRemote(...splitRemoteArgs(opts))

        const callbacks = mockedStartup.mock.calls[0]?.[0].options?.hooks?.Interrupt?.flatMap(m => m.hooks)
        expect(callbacks).toHaveLength(1)
        const replies = await Promise.all((callbacks ?? []).map(callback => callback({
            hook_event_name: 'Interrupt',
            session_id: 'fixture-session',
            transcript_path: '/private/fixture-transcript.jsonl',
            cwd: '/private/fixture-cwd',
            ...attribution,
        }, undefined, { signal: new AbortController().signal })))

        expect(replies).toEqual([{}])
        expect(vi.mocked(logger.info).mock.calls.filter(([message]) => message.startsWith('[interrupt]')))
            .toEqual([[`[interrupt] claude-code.observed ${fields}`]])
        expect(opts.onMessage).not.toHaveBeenCalled()
    })
})
