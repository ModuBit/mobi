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

import { describe, it, expect, vi } from 'vitest'
import { normalizeAgentRecord, isSkippableAgentContent } from '../../../src/domain/chat/normalizeAgent'

describe('normalizeAgentRecord', () => {
    const baseParams = {
        messageId: 'test-msg-id',
        localId: null,
        createdAt: Date.now(),
    }

    it('should return null for invalid content', () => {
        expect(normalizeAgentRecord('test', null, Date.now(), null)).toBeNull()
        expect(normalizeAgentRecord('test', null, Date.now(), {})).toBeNull()
        expect(normalizeAgentRecord('test', null, Date.now(), { type: 'unknown' })).toBeNull()
    })

    it('历史落库的 command_lifecycle 静默跳过且不触发 console.warn', () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
        try {
            // SDK 0.3.206 的排队生命周期回执（控制帧），早期版本被当 persistent 落库
            const result = normalizeAgentRecord(
                baseParams.messageId,
                baseParams.localId,
                baseParams.createdAt,
                {
                    type: 'output',
                    data: {
                        type: 'command_lifecycle',
                        command_uuid: 'bb3531f2-b131-4d81-95b4-6e700d85b38a',
                        state: 'completed',
                    },
                }
            )

            expect(result).toBeNull()
            expect(warnSpy).not.toHaveBeenCalled()
        } finally {
            warnSpy.mockRestore()
        }
    })

    it('should handle assistant output', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId,
            baseParams.localId,
            baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'assistant',
                    message: {
                        content: 'Hello, world!',
                    },
                },
            }
        )

        expect(result).not.toBeNull()
        expect(result?.role).toBe('agent')
        expect(result?.content).toEqual([
            { type: 'text', text: 'Hello, world!', uuid: baseParams.messageId, parentUUID: null }
        ])
    })

    it('should skip empty thinking content', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId,
            baseParams.localId,
            baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'assistant',
                    message: {
                        content: [
                            { type: 'thinking', thinking: '', signature: '' },
                        ],
                    },
                },
            }
        )

        expect(result).not.toBeNull()
        expect(result?.content).toEqual([])
    })

    it('should skip whitespace-only thinking content', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId,
            baseParams.localId,
            baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'assistant',
                    message: {
                        content: [
                            { type: 'thinking', thinking: '   \n\t  ', signature: '' },
                        ],
                    },
                },
            }
        )

        expect(result).not.toBeNull()
        expect(result?.content).toEqual([])
    })

    it('阻断执行的原生通知归一为通用聊天提示', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId,
            baseParams.localId,
            baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'system',
                    subtype: 'informational',
                    content: 'Model fallback engaged: quota exceeded',
                    level: 'warning',
                    prevent_continuation: true,
                    uuid: 'u-info-1',
                    session_id: 's-1',
                },
            }
        )

        expect(result).not.toBeNull()
        expect(result?.role).toBe('event')
        expect(result?.content).toEqual({
            type: 'system-notice',
            notice: { tone: 'blocked', lines: [['Model fallback engaged: quota exceeded']] },
        })
    })

    it.each(['warning', 'notice', 'catastrophic'])('未阻断执行的普通原生通知不进入历史归一化（%s）', (level) => {
        const result = normalizeAgentRecord(
            baseParams.messageId,
            baseParams.localId,
            baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'system',
                    subtype: 'informational',
                    content: 'Session completed successfully',
                    level,
                },
            }
        )

        expect(result).toBeNull()
    })

    it('isSkippableAgentContent 不再丢弃 informational（可见性白名单已放行）', () => {
        expect(isSkippableAgentContent({
            type: 'output',
            data: { type: 'system', subtype: 'informational', content: 'x', level: 'notice' },
        })).toBe(false)
    })

    it('should preserve non-empty thinking content', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId,
            baseParams.localId,
            baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'assistant',
                    message: {
                        content: [
                            { type: 'thinking', thinking: 'Let me analyze this...', signature: '' },
                        ],
                    },
                },
            }
        )

        expect(result).not.toBeNull()
        expect(result?.content).toEqual([
            { type: 'reasoning', text: 'Let me analyze this...', uuid: baseParams.messageId, parentUUID: null }
        ])
    })
    it('should preserve thinking durationMs/done (remote 打点注入)', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId,
            baseParams.localId,
            baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'assistant',
                    message: {
                        content: [
                            { type: 'thinking', thinking: '想完了', signature: 'sig', durationMs: 2345, done: true },
                        ],
                    },
                },
            }
        )

        expect(result?.content).toEqual([
            { type: 'reasoning', text: '想完了', uuid: baseParams.messageId, parentUUID: null, durationMs: 2345, done: true },
        ])
    })

    it('thinking 无 durationMs/done（local/历史）→ reasoning 不带这两个字段', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId,
            baseParams.localId,
            baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'assistant',
                    message: {
                        content: [
                            { type: 'thinking', thinking: '本地落盘', signature: 'sig' },
                        ],
                    },
                },
            }
        )

        expect(result?.content).toEqual([
            { type: 'reasoning', text: '本地落盘', uuid: baseParams.messageId, parentUUID: null },
        ])
    })

    it('should handle user output', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId,
            baseParams.localId,
            baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'user',
                    message: {
                        content: 'User message',
                    },
                },
            }
        )

        expect(result).not.toBeNull()
        expect(result?.role).toBe('user')
    })

    it('should use block.content as tool-result content, not tool_use_result object', () => {
        // 回归：tool_use_result 是结构化元数据（stdout/stderr），不应覆盖 block.content
        const result = normalizeAgentRecord(
            baseParams.messageId,
            baseParams.localId,
            baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'user',
                    message: {
                        role: 'user',
                        content: [
                            {
                                tool_use_id: 'call_abc123',
                                type: 'tool_result',
                                content: '/Users/manerfan/workspace/demo',
                                is_error: false,
                            },
                        ],
                    },
                    tool_use_result: {
                        stdout: '/Users/manerfan/workspace/demo',
                        stderr: '',
                        interrupted: false,
                        isImage: false,
                        noOutputExpected: false,
                    },
                },
            }
        )

        expect(result).not.toBeNull()
        expect(result?.role).toBe('agent')
        if (result && result.role === 'agent') {
            expect(result.content).toHaveLength(1)
            const block = result.content[0]
            expect(block.type).toBe('tool-result')
            // content 应该是字符串，而不是 tool_use_result 对象
            expect(block.content).toBe('/Users/manerfan/workspace/demo')
        }
    })

    it('本机敏感命令的两条流和执行诊断各自保留', () => {
        const streams = { kind: 'mobi-local-shell', stdout: 'fixture stdout', stderr: 'fixture stderr' }
        const result = normalizeAgentRecord(baseParams.messageId, baseParams.localId, baseParams.createdAt, {
            type: 'output',
            data: {
                type: 'user',
                message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: '!bash_fixture', content: 'execution stopped', is_error: true }] },
                tool_use_result: streams,
            },
        })
        expect(result).toMatchObject({ role: 'agent', content: [{ type: 'tool-result', content: { ...streams, diagnostic: 'execution stopped' }, is_error: true }] })
    })

    it('tool_use_result.structuredPatch 提取到 tool-result block（Edit 原生 diff 行号）', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId,
            baseParams.localId,
            baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'user',
                    message: {
                        role: 'user',
                        content: [
                            { tool_use_id: 'call_edit1', type: 'tool_result', content: 'The file /actual.ts has been updated.', is_error: false },
                        ],
                    },
                    tool_result_meta: [{ id: 'call_edit1', input_changed: true }],
                    tool_use_result: {
                        filePath: '/actual.ts',
                        oldString: 'old',
                        newString: 'new',
                        originalFile: null,
                        structuredPatch: [{
                            oldStart: 193,
                            oldLines: 4,
                            newStart: 193,
                            newLines: 4,
                            lines: ['     ctx', '-    old', '+    new'],
                        }],
                        userModified: false,
                    },
                },
            }
        )

        expect(result).not.toBeNull()
        if (result && result.role === 'agent') {
            const block = result.content[0]
            expect(block.type).toBe('tool-result')
            if (block.type === 'tool-result') {
                expect(block.changedFilePath).toBe('/actual.ts')
                expect(block.structuredPatch).toEqual([{
                    oldStart: 193,
                    oldLines: 4,
                    newStart: 193,
                    newLines: 4,
                    lines: ['     ctx', '-    old', '+    new'],
                }])
            }
        }
    })

    it('合并帧按结果槽位关联差异，不把未归属的对象重复用到多个结果', () => {
        const hunk = { oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] }
        const results = [{ type: 'tool_result', tool_use_id: 'first' }, { type: 'text', text: '说明' }, { type: 'tool_result', tool_use_id: 'second' }]
        const normalize = (native: unknown, metadata?: unknown) => {
            const result = normalizeAgentRecord(baseParams.messageId, baseParams.localId, baseParams.createdAt, {
                type: 'output', data: { type: 'user', message: { role: 'user', content: results }, tool_use_result: native, tool_result_meta: metadata },
            })
            expect(result?.role).toBe('agent')
            return result?.role === 'agent' ? result.content.flatMap(block => block.type === 'tool-result' ? [block.structuredPatch] : []) : []
        }
        expect(normalize([null, { structuredPatch: [hunk] }])).toEqual([undefined, [hunk]])
        expect(normalize({ structuredPatch: [hunk] })).toEqual([undefined, undefined])
        // 只对被改参且未确认实际路径的调用放弃差异。
        expect(normalize([{ structuredPatch: [hunk] }, { structuredPatch: [hunk] }], [{ id: 'second', input_changed: true }])).toEqual([[hunk], undefined])
    })

    it('Write 新建只用原生已落盘内容补准确差异，未落盘的暂存结果不采纳', () => {
        const normalize = (extra: Record<string, unknown>) => normalizeAgentRecord(baseParams.messageId, baseParams.localId, baseParams.createdAt, {
            type: 'output', data: { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'created', content: '完成' }] },
                tool_use_result: { type: 'create', filePath: '/a.txt', content: 'first\nsecond\n', originalFile: null, structuredPatch: [], ...extra },
            },
        })
        expect(normalize({})).toMatchObject({ role: 'agent', content: [{ structuredPatch: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 2, lines: ['+first', '+second'] }] }] })
        const staged = normalize({ staged: true })
        expect(staged?.role === 'agent' && staged.content.some(block => block.type === 'tool-result' && block.structuredPatch !== undefined)).toBe(false)
    })

    it('structuredPatch 形态不合法（lines 含非字符串）时不提供可信差异', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId,
            baseParams.localId,
            baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'user',
                    message: {
                        role: 'user',
                        content: [
                            { tool_use_id: 'call_edit2', type: 'tool_result', content: 'done', is_error: false },
                        ],
                    },
                    tool_use_result: {
                        structuredPatch: [{
                            oldStart: 1,
                            oldLines: 1,
                            newStart: 1,
                            newLines: 1,
                            lines: ['not-a-structured-patch-line', 42],
                        }],
                    },
                },
            }
        )

        expect(result).not.toBeNull()
        if (result && result.role === 'agent') {
            const block = result.content[0]
            if (block.type === 'tool-result') {
                expect(block.structuredPatch).toBeUndefined()
            }
        }
    })

    it('tool_use_result 无 structuredPatch（如 Bash）时不产生该字段', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId,
            baseParams.localId,
            baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'user',
                    message: {
                        role: 'user',
                        content: [
                            { tool_use_id: 'call_bash', type: 'tool_result', content: 'ok', is_error: false },
                        ],
                    },
                    tool_use_result: { stdout: 'ok', stderr: '', interrupted: false },
                },
            }
        )

        expect(result).not.toBeNull()
        if (result && result.role === 'agent') {
            const block = result.content[0]
            if (block.type === 'tool-result') {
                expect(block.structuredPatch).toBeUndefined()
            }
        }
    })

    it('system:model_change → model-change 事件（模型切换时间线）', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId,
            baseParams.localId,
            baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'system',
                    subtype: 'model_change',
                    model: 'opus',
                },
            },
        )

        expect(result).not.toBeNull()
        expect(result?.role).toBe('event')
        if (result && 'type' in result.content) {
            expect(result.content).toMatchObject({ type: 'model-change', model: 'opus' })
        }
    })

    it('should handle system:compact_boundary with snake_case metadata', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId,
            baseParams.localId,
            baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'system',
                    subtype: 'compact_boundary',
                    compact_metadata: {
                        trigger: 'manual',
                        pre_tokens: 10000,
                        post_tokens: 2000,
                        duration_ms: 1500,
                    },
                },
            }
        )

        expect(result).not.toBeNull()
        expect(result?.role).toBe('event')
        if (result && 'type' in result.content) {
            expect(result.content.type).toBe('compact')
            expect(result.content).toMatchObject({
                type: 'compact',
                trigger: 'manual',
                preTokens: 10000,
                postTokens: 2000,
                durationMs: 1500,
            })
        }
    })

    it('should handle system:compact_boundary with camelCase metadata', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId,
            baseParams.localId,
            baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'system',
                    subtype: 'compact_boundary',
                    compactMetadata: {
                        trigger: 'auto',
                        preTokens: 5000,
                        postTokens: 1000,
                        durationMs: 800,
                    },
                },
            }
        )

        expect(result).not.toBeNull()
        expect(result?.role).toBe('event')
        if (result && 'type' in result.content) {
            expect(result.content.type).toBe('compact')
            expect(result.content).toMatchObject({
                preTokens: 5000,
                postTokens: 1000,
                durationMs: 800,
            })
        }
    })

    describe('handleGoalProgressOutput (goal_progress)', () => {
        it('should include all optional fields when met:true with full payload', () => {
            const result = normalizeAgentRecord(
                baseParams.messageId,
                baseParams.localId,
                baseParams.createdAt,
                {
                    type: 'output',
                    data: {
                        type: 'goal_progress',
                        met: true,
                        condition: 'All tests must pass',
                        reason: 'Goal achieved',
                        iterations: 3,
                        durationMs: 1500,
                        tokens: 1024,
                    },
                }
            )

            expect(result).not.toBeNull()
            expect(result?.role).toBe('event')
            if (result && 'type' in result.content) {
                expect(result.content).toMatchObject({
                    type: 'goal-progress',
                    met: true,
                    condition: 'All tests must pass',
                    reason: 'Goal achieved',
                    iterations: 3,
                    durationMs: 1500,
                    tokens: 1024,
                })
            }
        })

        it('should coerce met to false when met is a falsy value (0)', () => {
            const result = normalizeAgentRecord(
                baseParams.messageId,
                baseParams.localId,
                baseParams.createdAt,
                {
                    type: 'output',
                    data: {
                        type: 'goal_progress',
                        met: 0,
                        condition: 'Some condition',
                    },
                }
            )

            expect(result).not.toBeNull()
            expect(result?.role).toBe('event')
            if (result && 'type' in result.content) {
                expect(result.content.type).toBe('goal-progress')
                // 严格 === true 语义，0 应被强制为 false
                expect(result.content.met).toBe(false)
            }
        })

        it('should coerce met to false when met is missing', () => {
            const result = normalizeAgentRecord(
                baseParams.messageId,
                baseParams.localId,
                baseParams.createdAt,
                {
                    type: 'output',
                    data: {
                        type: 'goal_progress',
                        condition: 'Condition without met',
                    },
                }
            )

            expect(result).not.toBeNull()
            expect(result?.role).toBe('event')
            if (result && 'type' in result.content) {
                expect(result.content.type).toBe('goal-progress')
                expect(result.content.met).toBe(false)
            }
        })

        it('should produce minimal payload with only condition when no optional fields', () => {
            const result = normalizeAgentRecord(
                baseParams.messageId,
                baseParams.localId,
                baseParams.createdAt,
                {
                    type: 'output',
                    data: {
                        type: 'goal_progress',
                        condition: 'Minimal condition',
                    },
                }
            )

            expect(result).not.toBeNull()
            expect(result?.role).toBe('event')
            if (result && 'type' in result.content) {
                expect(result.content.type).toBe('goal-progress')
                expect(result.content.met).toBe(false)
                expect(result.content.condition).toBe('Minimal condition')
                // 无可选字段时均不应存在
                expect(result.content).not.toHaveProperty('reason')
                expect(result.content).not.toHaveProperty('iterations')
                expect(result.content).not.toHaveProperty('durationMs')
                expect(result.content).not.toHaveProperty('tokens')
            }
        })

        it('should omit reason when reason is null', () => {
            const result = normalizeAgentRecord(
                baseParams.messageId,
                baseParams.localId,
                baseParams.createdAt,
                {
                    type: 'output',
                    data: {
                        type: 'goal_progress',
                        met: true,
                        condition: 'Condition with null reason',
                        reason: null,
                    },
                }
            )

            expect(result).not.toBeNull()
            expect(result?.role).toBe('event')
            if (result && 'type' in result.content) {
                expect(result.content.type).toBe('goal-progress')
                expect(result.content.met).toBe(true)
                // !== undefined && !== null 守卫：null reason 应被省略
                expect(result.content).not.toHaveProperty('reason')
            }
        })
    })

    describe('handleAttachmentOutput (attachment.goal_status 原始行, mods-goal-channel 票 04)', () => {
        it('goal_status 原始行 → 与旧合成消息同一 goal-progress event（含可选字段与 sentinel strip）', () => {
            const result = normalizeAgentRecord(
                baseParams.messageId,
                baseParams.localId,
                baseParams.createdAt,
                {
                    type: 'output',
                    data: {
                        type: 'attachment',
                        uuid: 'g-1',
                        attachment: {
                            type: 'goal_status',
                            met: true,
                            condition: 'All tests must pass',
                            reason: 'Goal achieved',
                            iterations: 3,
                            sentinel: true,
                        },
                    },
                }
            )

            expect(result).not.toBeNull()
            expect(result?.role).toBe('event')
            if (result && 'type' in result.content) {
                expect(result.content).toMatchObject({
                    type: 'goal-progress',
                    met: true,
                    condition: 'All tests must pass',
                    reason: 'Goal achieved',
                    iterations: 3,
                })
                // sentinel 是 transcript 行专属字段，不进渲染 event
                expect(result.content).not.toHaveProperty('sentinel')
            }
        })

        it('sentinel 设定行（met:false）同样产出标注 event', () => {
            const result = normalizeAgentRecord(
                baseParams.messageId,
                baseParams.localId,
                baseParams.createdAt,
                {
                    type: 'output',
                    data: {
                        type: 'attachment',
                        uuid: 'g-2',
                        attachment: { type: 'goal_status', met: false, condition: '未达成', sentinel: true },
                    },
                }
            )

            expect(result).not.toBeNull()
            if (result && 'type' in result.content) {
                expect(result.content).toMatchObject({ type: 'goal-progress', met: false, condition: '未达成' })
            }
        })

        it('未知 name 的 attachment 行不渲染（返回 null）', () => {
            const result = normalizeAgentRecord(
                baseParams.messageId,
                baseParams.localId,
                baseParams.createdAt,
                {
                    type: 'output',
                    data: {
                        type: 'attachment',
                        uuid: 'g-3',
                        attachment: { type: 'future_attachment', foo: 'bar' },
                    },
                }
            )
            expect(result).toBeNull()
        })

        it('attachment 缺失载荷不崩（返回 null）', () => {
            const result = normalizeAgentRecord(
                baseParams.messageId,
                baseParams.localId,
                baseParams.createdAt,
                { type: 'output', data: { type: 'attachment', uuid: 'g-4' } }
            )
            expect(result).toBeNull()
        })
    })

    it('should handle system:api_retry', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId,
            baseParams.localId,
            baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'system',
                    subtype: 'api_retry',
                    attempt: 2,
                    max_retries: 3,
                    retry_delay_ms: 1000,
                    error_status: 429,
                    error: 'Rate limited',
                },
            }
        )

        expect(result).not.toBeNull()
        expect(result?.role).toBe('event')
        if (result && 'type' in result.content) {
            expect(result.content.type).toBe('error')
        }
    })

    it('should handle result with aborted_streaming', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId,
            baseParams.localId,
            baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'result',
                    terminal_reason: 'aborted_streaming',
                    num_turns: 5,
                },
            }
        )

        expect(result).not.toBeNull()
        expect(result?.role).toBe('event')
        if (result && 'type' in result.content) {
            expect(result.content.type).toBe('aborted')
        }
    })

    it('aborted result 未带停止对账字段时事件不含 stopKind/stillQueuedCount（null 哨兵不落档，旧格式渲染不变）', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId,
            baseParams.localId,
            baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'result',
                    terminal_reason: 'aborted_tools',
                    num_turns: 2,
                },
            }
        )

        const content = result?.content
        expect(content).toMatchObject({ type: 'aborted' })
        expect('stopKind' in (content as object)).toBe(false)
        // 缺字段不得以 null 值落档（asNumber 缺字段返回 null，须判 null 而非 !== undefined）
        expect('stillQueuedCount' in (content as object)).toBe(false)
    })

    it('aborted result 带停止对账字段（snake/camel 双格式）时照常透传', () => {
        const snake = normalizeAgentRecord(
            baseParams.messageId, baseParams.localId, baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'result',
                    terminal_reason: 'aborted_streaming',
                    stop_kind: 'turn-queue',
                    still_queued_count: 3,
                },
            }
        )
        expect(snake?.content).toMatchObject({ type: 'aborted', stopKind: 'turn-queue', stillQueuedCount: 3 })

        const camel = normalizeAgentRecord(
            baseParams.messageId, baseParams.localId, baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'result',
                    terminal_reason: 'aborted_streaming',
                    stopKind: 'turn',
                    stillQueuedCount: 0,
                },
            }
        )
        // 0 是合法计数（清队列档后仍队列 0 条），不得被吞
        expect(camel?.content).toMatchObject({ type: 'aborted', stopKind: 'turn', stillQueuedCount: 0 })
    })

    it('turn-result：本轮中途切模型（modelUsage 多 key）→ 模型取最后一个（本轮结束时生效）', () => {
        // SDK 按首次使用顺序累积 modelUsage；中途 /model 切换后两模型都在。
        // 取第一个会把「刚切到新模型」的轮次仍标成旧模型（2026-11-14 用户截图实锤）
        const result = normalizeAgentRecord(
            baseParams.messageId,
            baseParams.localId,
            baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'result',
                    subtype: 'success',
                    duration_ms: 65000,
                    num_turns: 15,
                    is_error: false,
                    stop_reason: null,
                    modelUsage: {
                        'ccs-claude-zhipu--glm-5.3-flash[1m]': { inputTokens: 477403 },
                        'ccs-claude-deepseek--deepseek-flash[1m]': { inputTokens: 9000 },
                    },
                },
            }
        )

        expect(result).not.toBeNull()
        if (result && 'type' in result.content) {
            expect(result.content).toMatchObject({
                type: 'turn-result',
                model: 'ccs-claude-deepseek--deepseek-flash[1m]',
            })
        }
    })

    it('should handle result with success and return turn-result event', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId,
            baseParams.localId,
            baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'result',
                    subtype: 'success',
                    duration_ms: 134000,
                    num_turns: 5,
                    total_cost_usd: 0.05,
                    usage: {
                        input_tokens: 12300,
                        output_tokens: 4500,
                        cache_creation_input_tokens: null,
                        cache_read_input_tokens: null,
                    },
                    is_error: false,
                    stop_reason: null,
                },
            }
        )

        expect(result).not.toBeNull()
        expect(result?.role).toBe('event')
        if (result && 'type' in result.content) {
            expect(result.content.type).toBe('turn-result')
            expect(result.content.durationMs).toBe(134000)
            expect(result.content.tokens).toBe(16800) // 12300 + 4500
            expect(result.content.error).toBeUndefined()
            // cache 字段为 null（渠道不报缓存数据）→ 命中率不可知，不得算成 0%
            expect(result.content.cacheHitRate).toBeUndefined()
            expect(result.content.totalInputTokens).toBe(12300)
        }
    })

    it.each([
        ['refusal', 'model_refusal'],
        ['max_tokens', 'output_token_limit'],
    ])('最终停止原因 %s 不被 success 外壳掩盖', (stopReason, category) => {
        const result = normalizeAgentRecord(baseParams.messageId, baseParams.localId, baseParams.createdAt, {
            type: 'output',
            data: { type: 'result', subtype: 'success', is_error: false, stop_reason: stopReason, result: '已生成的正文' },
        })
        expect(result?.content).toMatchObject({
            type: 'turn-result',
            errorDetail: { category, message: stopReason, evidence: { matchedBy: 'stopReason', value: stopReason } },
        })
    })

    it('用户中断优先于模型停止原因，不显示模型拒绝卡', () => {
        const result = normalizeAgentRecord(baseParams.messageId, baseParams.localId, baseParams.createdAt, {
            type: 'output',
            data: { type: 'result', subtype: 'success', terminal_reason: 'aborted_streaming', stop_reason: 'refusal' },
        })
        expect(result?.content).toMatchObject({ type: 'aborted' })
        expect(result?.content).not.toHaveProperty('errorDetail')
    })

    it('turn-result：cache_read 为真实数值时算命中率（91 回归口径）', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId, baseParams.localId, baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'result', subtype: 'success', duration_ms: 1000, num_turns: 1,
                    total_cost_usd: 0.01, is_error: false, stop_reason: null,
                    usage: { input_tokens: 5, output_tokens: 4, cache_creation_input_tokens: 4, cache_read_input_tokens: 91 },
                },
            },
        )
        expect(result && 'type' in result.content ? result.content.cacheHitRate : null).toBe(91)
        expect(result && 'type' in result.content ? result.content.totalInputTokens : null).toBe(100)
    })

    it('turn-result：命中率保留一位小数（99.7 不被整数舍入吞成 100）', () => {
        // 实测场景：input 2k + cacheRead 726k + cacheWrite 0 → 真实 ~99.73%，
        // 整数四舍五入曾误显 ⚡100%，失真
        const result = normalizeAgentRecord(
            baseParams.messageId, baseParams.localId, baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'result', subtype: 'success', duration_ms: 1000, num_turns: 1,
                    total_cost_usd: 0.01, is_error: false, stop_reason: null,
                    usage: { input_tokens: 2000, output_tokens: 4, cache_creation_input_tokens: 0, cache_read_input_tokens: 726000 },
                },
            },
        )
        expect(result && 'type' in result.content ? result.content.cacheHitRate : null).toBe(99.7)
    })

    it('should handle result with error and return turn-result event with error', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId,
            baseParams.localId,
            baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'result',
                    subtype: 'error_max_turns',
                    duration_ms: 45200,
                    num_turns: 10,
                    total_cost_usd: 0.1,
                    usage: {
                        input_tokens: 8100,
                        output_tokens: 2200,
                    },
                    is_error: true,
                    stop_reason: null,
                    errors: ['reached maximum turns (15)'],
                },
            }
        )

        expect(result).not.toBeNull()
        expect(result?.role).toBe('event')
        if (result && 'type' in result.content) {
            expect(result.content.type).toBe('turn-result')
            expect(result.content.durationMs).toBe(45200)
            expect(result.content.tokens).toBe(10300) // 8100 + 2200
            expect(result.content.error).toBe('reached maximum turns (15)')
        }
    })

    it('should handle event type content', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId,
            baseParams.localId,
            baseParams.createdAt,
            {
                type: 'event',
                data: {
                    type: 'ready',
                },
            }
        )

        expect(result).not.toBeNull()
        expect(result?.role).toBe('event')
    })

    it('should handle result with error but empty errors array', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId,
            baseParams.localId,
            baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'result',
                    subtype: 'error_during_execution',
                    duration_ms: 5000,
                    usage: { input_tokens: 500, output_tokens: 200 },
                    is_error: true,
                    errors: [],
                },
            }
        )

        expect(result).not.toBeNull()
        expect(result?.role).toBe('event')
        if (result && 'type' in result.content) {
            expect(result.content.type).toBe('turn-result')
            expect(result.content.durationMs).toBe(5000)
            expect(result.content.tokens).toBe(700)
            expect(result.content.error).toBe('error_during_execution') // fallback to subtype
        }
    })

    it('should handle result with error but no errors field', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId,
            baseParams.localId,
            baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'result',
                    is_error: true,
                },
            }
        )

        expect(result).not.toBeNull()
        expect(result?.role).toBe('event')
        if (result && 'type' in result.content) {
            expect(result.content.type).toBe('turn-result')
            expect(result.content.durationMs).toBe(0) // default when missing
            expect(result.content.tokens).toBe(0) // default when missing
            expect(result.content.error).toBe('unknown error') // final fallback
        }
    })

    it('should take error text from result when subtype is success (real 429 quota payload)', () => {
        const message =
            'API Error: Request rejected (429) · [1310][您已达到每周/每月使用上限，您的限额将在 2026-10-21 10:02:11 重置。]'
        const result = normalizeAgentRecord(
            baseParams.messageId,
            baseParams.localId,
            baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'result',
                    subtype: 'success',
                    is_error: true,
                    api_error_status: 429,
                    result: message,
                },
            }
        )

        expect(result).not.toBeNull()
        expect(result?.role).toBe('event')
        if (result && 'type' in result.content) {
            expect(result.content.type).toBe('turn-result')
            expect(result.content.error).toBe(message)
            expect(result.content.errorDetail?.category).toBe('quota_exhausted')
            expect(result.content.errorDetail?.status).toBe(429)
        }
    })

    it('should handle system:task_started', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId, baseParams.localId, baseParams.createdAt,
            { type: 'output', data: { type: 'system', subtype: 'task_started', task_id: 'bg-1', description: 'npm test', uuid: 'u1', session_id: 's1' } }
        )
        expect(result?.role).toBe('event')
        if (result && 'type' in result.content) {
            expect(result.content.type).toBe('bg-task-started')
            if ('taskId' in result.content) expect(result.content.taskId).toBe('bg-1')
        }
    })

    it('should handle system:task_updated', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId, baseParams.localId, baseParams.createdAt,
            { type: 'output', data: { type: 'system', subtype: 'task_updated', task_id: 'bg-1', patch: { status: 'running' }, uuid: 'u1', session_id: 's1' } }
        )
        expect(result?.role).toBe('event')
        if (result && 'type' in result.content) {
            expect(result.content.type).toBe('bg-task-updated')
            if ('taskId' in result.content) expect(result.content.taskId).toBe('bg-1')
        }
    })

    it('should extract summary from task_progress', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId, baseParams.localId, baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'system',
                    subtype: 'task_progress',
                    tool_use_id: 'tool-123',
                    usage: { total_tokens: 100, tool_uses: 5, duration_ms: 2000 },
                    summary: 'Analyzing codebase structure',
                },
            }
        )

        expect(result?.role).toBe('event')
        if (result && 'type' in result.content) {
            expect(result.content.type).toBe('agent-progress')
            expect((result.content as any).summary).toBe('Analyzing codebase structure')
        }
    })

    it('should handle task_progress without summary', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId, baseParams.localId, baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'system',
                    subtype: 'task_progress',
                    tool_use_id: 'tool-456',
                    usage: { total_tokens: 50, tool_uses: 2, duration_ms: 1000 },
                },
            }
        )

        expect(result?.role).toBe('event')
        if (result && 'type' in result.content) {
            expect(result.content.type).toBe('agent-progress')
            expect((result.content as any).summary).toBeUndefined()
        }
    })

    it('持久化任务耗时只归一为原调用的完成耗时，不变成新的聊天行', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId, baseParams.localId, baseParams.createdAt,
            { type: 'output', data: { type: 'system', subtype: 'mobi_task_duration', toolUseId: 'tool-1', durationMs: 69691 } },
        )
        expect(result?.content).toEqual({ type: 'task-duration', toolUseId: 'tool-1', durationMs: 69691 })
    })

    it('tool_progress 产出 tool-progress 事件（toolUseId 取自 parent_tool_use_id）', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId, baseParams.localId, baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'tool_progress',
                    parent_tool_use_id: 'call_abc',
                    tool_use_id: 'call_abc-heartbeat-0',
                    tool_name: 'Bash',
                    elapsed_time_seconds: 30,
                    heartbeat: true,
                },
            }
        )
        expect(result?.role).toBe('event')
        if (result && 'type' in result.content) {
            expect(result.content.type).toBe('tool-progress')
            expect((result.content as any).toolUseId).toBe('call_abc')
            expect((result.content as any).elapsedSeconds).toBe(30)
            expect((result.content as any).toolName).toBe('Bash')
        }
    })

    it('tool_progress sidechain 跳过（主线程不挂，留待 Phase 2 子视图）', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId, baseParams.localId, baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'tool_progress',
                    parent_tool_use_id: 'call_abc',
                    elapsed_time_seconds: 30,
                    isSidechain: true,
                },
            }
        )
        expect(result).toBeNull()
    })

    it('tool_progress 缺 parent_tool_use_id 跳过', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId, baseParams.localId, baseParams.createdAt,
            { type: 'output', data: { type: 'tool_progress', elapsed_time_seconds: 30 } }
        )
        expect(result).toBeNull()
    })

    it('tool_use_summary 产出 tool-use-summary 事件', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId, baseParams.localId, baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'tool_use_summary',
                    summary: 'Ran tests and fixed 2 failures',
                    preceding_tool_use_ids: ['call_a', 'call_b'],
                },
            }
        )
        expect(result?.role).toBe('event')
        if (result && 'type' in result.content) {
            expect(result.content.type).toBe('tool-use-summary')
            expect((result.content as any).summary).toBe('Ran tests and fixed 2 failures')
            expect((result.content as any).toolUseIds).toEqual(['call_a', 'call_b'])
        }
    })

    it('tool_use_summary 空 preceding_tool_use_ids 跳过', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId, baseParams.localId, baseParams.createdAt,
            { type: 'output', data: { type: 'tool_use_summary', summary: 'x', preceding_tool_use_ids: [] } }
        )
        expect(result).toBeNull()
    })

    it('tool_progress 兼容 camelCase 字段（parentToolUseId / elapsedTimeSeconds / toolName）', () => {
        // SDK 字段下划线/驼峰两种格式都可能下发，handler 走 getField 兼容（web/CLAUDE.md 规范）
        const result = normalizeAgentRecord(
            baseParams.messageId, baseParams.localId, baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'tool_progress',
                    parentToolUseId: 'call_abc',
                    elapsedTimeSeconds: 25,
                    toolName: 'Bash',
                },
            }
        )
        expect(result?.role).toBe('event')
        if (result && 'type' in result.content) {
            expect(result.content.type).toBe('tool-progress')
            expect((result.content as any).toolUseId).toBe('call_abc')
            expect((result.content as any).elapsedSeconds).toBe(25)
            expect((result.content as any).toolName).toBe('Bash')
        }
    })

    it('tool_use_summary 兼容 camelCase 字段（precedingToolUseIds）', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId, baseParams.localId, baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'tool_use_summary',
                    summary: 'Ran tests',
                    precedingToolUseIds: ['call_a', 'call_b'],
                },
            }
        )
        expect(result?.role).toBe('event')
        if (result && 'type' in result.content) {
            expect(result.content.type).toBe('tool-use-summary')
            expect((result.content as any).toolUseIds).toEqual(['call_a', 'call_b'])
        }
    })
})

describe('isSkippableAgentContent', () => {
    it('should return false for non-object content', () => {
        expect(isSkippableAgentContent(null)).toBe(false)
        expect(isSkippableAgentContent('string')).toBe(false)
        expect(isSkippableAgentContent(123)).toBe(false)
    })

    it('should return false for non-output type', () => {
        expect(isSkippableAgentContent({ type: 'event' })).toBe(false)
    })

    it('should return true for isMeta content', () => {
        expect(isSkippableAgentContent({
            type: 'output',
            data: { type: 'assistant', isMeta: true },
        })).toBe(true)
    })

    it('should return true for isCompactSummary content', () => {
        expect(isSkippableAgentContent({
            type: 'output',
            data: { type: 'user', isCompactSummary: true },
        })).toBe(true)
    })

    it('tool_progress 已接入 handler，isSkippable 返回 false', () => {
        expect(isSkippableAgentContent({
            type: 'output',
            data: { type: 'tool_progress', heartbeat: true, tool_name: 'Bash' },
        })).toBe(false)
        expect(isSkippableAgentContent({
            type: 'output',
            data: { type: 'tool_progress' },
        })).toBe(false)
    })

    it('tool_use_summary 已接入 handler，isSkippable 返回 false', () => {
        expect(isSkippableAgentContent({
            type: 'output',
            data: { type: 'tool_use_summary' },
        })).toBe(false)
    })
})

describe('assistant aborted 保留（批次 C，spec D6）', () => {
    const baseParams = {
        messageId: 'abort-msg-id',
        localId: null,
        createdAt: Date.now(),
    }

    it('aborted === true 的 assistant 消息 normalized 后带 aborted', () => {
        // cli 侧 sdkToLogConverter 展开 ...assistantMsg，aborted 落在 output data 顶层
        const result = normalizeAgentRecord(
            baseParams.messageId,
            baseParams.localId,
            baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'assistant',
                    aborted: true,
                    message: { content: '半截回复' },
                },
            }
        )

        expect(result).not.toBeNull()
        expect(result?.aborted).toBe(true)
    })

    it('无 aborted 字段的消息 normalized 后不含该字段', () => {
        const result = normalizeAgentRecord(
            baseParams.messageId,
            baseParams.localId,
            baseParams.createdAt,
            {
                type: 'output',
                data: {
                    type: 'assistant',
                    message: { content: '完整回复' },
                },
            }
        )

        expect(result).not.toBeNull()
        expect(result?.aborted).toBeUndefined()
    })
})
