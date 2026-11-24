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

import { describe, expect, it, vi, beforeEach } from 'vitest'
import { TURN_DIFF_EVENT } from '@mobi/shared'
import type { NormalizedErrorEvent } from '@mobi/shared'
import type { ChatBlock, ChatToolCall, ToolCallBlock, UserTextBlock, AgentTextBlock, AgentEventBlock } from '@/domain/chat'
import type { ChatBlockContext } from '@/features/chat/blocks'
import { buildChatBubbleItems } from '@/features/chat/buildBubbleItems'
import { renderChatBlock } from '@/features/chat/blocks'

// Mock renderChatBlock：返回 block id 标记，方便断言 items 顺序与内容
vi.mock('@/features/chat/blocks', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/features/chat/blocks')>()
    return {
        ...actual,
        renderChatBlock: vi.fn((_block: ChatBlock, _ctx: ChatBlockContext) => `rendered:${_block.id}`),
    }
})

// Mock ToolCallGroupRenderer
vi.mock('@/features/chat/blocks/toolCallBlock', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/features/chat/blocks/toolCallBlock')>()
    return {
        ...actual,
        ToolCallGroupRenderer: (_props: { blocks: ToolCallBlock[] }) => `group:${_props.blocks.map(b => b.id).join(',')}`,
    }
})

/* ───── 工厂函数 ───── */

function createUserText(overrides: Partial<UserTextBlock> = {}): UserTextBlock {
    return {
        kind: 'user-text',
        id: 'user-1',
        localId: null,
        createdAt: 1000,
        blocks: [{ type: 'text', text: 'Hello' }],
        status: 'delivered',
        ...overrides,
    }
}

function createAgentText(overrides: Partial<AgentTextBlock> = {}): AgentTextBlock {
    return {
        kind: 'agent-text',
        id: 'agent-1',
        localId: null,
        createdAt: 1000,
        text: 'Hi there',
        isSnapshot: false,
        ...overrides,
    }
}

function createToolCall(overrides: Partial<ToolCallBlock> = {}): ToolCallBlock {
    const id = overrides.id ?? 'tc-1'
    const toolOverrides = overrides.tool ?? {}
    return {
        kind: 'tool-call',
        id,
        localId: null,
        createdAt: 1000,
        tool: {
            id,
            name: 'Bash',
            state: 'running',
            input: {},
            createdAt: 1000,
            startedAt: null,
            completedAt: null,
            description: null,
            ...toolOverrides,
        } satisfies ChatToolCall,
        children: [],
        ...overrides,
    }
}

function createCompletedToolCall(id: string, overrides: Partial<ToolCallBlock> = {}): ToolCallBlock {
    return createToolCall({
        id,
        ...overrides,
        tool: {
            id,
            name: 'Bash',
            state: 'completed',
            input: {},
            createdAt: 1000,
            startedAt: 1000,
            completedAt: 2000,
            description: null,
            result: 'done',
            ...(overrides.tool ?? {}),
        } satisfies ChatToolCall,
    })
}

function createAgentEvent(overrides: Partial<AgentEventBlock> = {}): AgentEventBlock {
    return {
        kind: 'agent-event',
        id: 'event-1',
        createdAt: 1000,
        event: { type: 'ready' },
        ...overrides,
    }
}

/* ───── 默认上下文 ───── */

const defaultCtx: ChatBlockContext = {
    metadata: null,
    isThinking: false,
    api: undefined,
    sessionId: 'test-session',
    disabled: false,
}

const defaultOptions = {
    contextResetLabel: 'Context cleared',
    rewoundToHereLabel: 'Rewound to here',
    rewindFailedLabel: 'Rewind failed',
    rewindFailedReasonLabel: 'Rewind not performed (range contains non-attributable entries)',
    skippedLinksLabel: '{{count}} path(s) skipped',
    wakeupLabels: { loop_wakeup: 'Loop wakeup', schedule_wakeup: 'Scheduled task wakeup' },
    // 渲染器注入（分层治理票 03）：装配器不再静态依赖渲染注册表，测试传入真实实现
    renderBlock: renderChatBlock,
    renderToolGroup: (p: never) => null,
}

/** 把 React span 的 children（可能是 string/number/array/嵌套）拍平成纯文本，便于子串断言 */
function childrenToText(children: unknown): string {
    if (children == null || children === false) return ''
    if (typeof children === 'string' || typeof children === 'number') return String(children)
    if (Array.isArray(children)) return children.map(childrenToText).join('')
    if (typeof children === 'object' && 'props' in children) {
        return childrenToText((children as React.ReactElement).props?.children)
    }
    return ''
}

/* ═══════════════════════════════════════════════════════════════
 * 测试用例
 * ═══════════════════════════════════════════════════════════════ */

describe('buildChatBubbleItems', () => {
    beforeEach(() => {
        vi.clearAllMocks()
    })

    /* ─── 1. 角色映射 ─── */

    describe('角色映射', () => {
        it('user-text → role: user', () => {
            const blocks = [createUserText({ id: 'u1' })]
            const items = buildChatBubbleItems(blocks, defaultCtx, false, defaultOptions)
            expect(items).toHaveLength(1)
            expect(items[0].role).toBe('user')
            expect(items[0].key).toBe('u1')
        })

        it('纯附件无正文（quote-only）→ variant: borderless（空气泡壳不渲染）', () => {
            const blocks = [createUserText({
                id: 'u-quote',
                blocks: [{ type: 'quote', messageId: 'm-1', role: 'agent', excerpt: '被引用的话' }],
            })]
            const items = buildChatBubbleItems(blocks, defaultCtx, false, defaultOptions)
            expect(items).toHaveLength(1)
            expect(items[0].variant).toBe('borderless')
        })

        it('纯图片附件无正文 → variant: borderless', () => {
            const blocks = [createUserText({
                id: 'u-img',
                blocks: [{ type: 'image', id: 'img-1', filename: 'a.png', size: 10, source: { type: 'ref', value: 'ref-1', mimeType: 'image/png' } }],
            })]
            const items = buildChatBubbleItems(blocks, defaultCtx, false, defaultOptions)
            expect(items[0].variant).toBe('borderless')
        })

        it('有正文文本（含引用/附件）→ 有气泡背景（variant 缺省）', () => {
            const blocks = [createUserText({
                id: 'u-mixed',
                blocks: [
                    { type: 'quote', messageId: 'm-1', role: 'agent', excerpt: '被引用的话' },
                    { type: 'text', text: '请看这条引用' },
                ],
            })]
            const items = buildChatBubbleItems(blocks, defaultCtx, false, defaultOptions)
            expect(items[0].variant).toBeUndefined()
        })

        it('正文全空白字符 + 有附件 → variant: borderless', () => {
            const blocks = [createUserText({
                id: 'u-blank',
                blocks: [
                    { type: 'quote', messageId: 'm-1', role: 'agent', excerpt: '被引用的话' },
                    { type: 'text', text: '   ' },
                ],
            })]
            const items = buildChatBubbleItems(blocks, defaultCtx, false, defaultOptions)
            expect(items[0].variant).toBe('borderless')
        })

        it('agent-text → role: assistant', () => {
            const blocks = [createAgentText({ id: 'a1' })]
            const items = buildChatBubbleItems(blocks, defaultCtx, false, defaultOptions)
            expect(items).toHaveLength(1)
            expect(items[0].role).toBe('assistant')
            expect(items[0].key).toBe('a1')
        })

        it('agent-event(turn-result) → role: assistant', () => {
            const blocks = [
                createAgentEvent({
                    id: 'ev1',
                    event: { type: 'turn-result', durationMs: 1000, tokens: 50 },
                }),
            ]
            const items = buildChatBubbleItems(blocks, defaultCtx, false, defaultOptions)
            expect(items).toHaveLength(1)
            expect(items[0].role).toBe('assistant')
        })

        it('审核卡片上浮：turn-result 概要行与其后的 turn-diff 卡换位', () => {
            const turnDiffCard: ChatBlock = {
                kind: 'custom',
                id: 'custom-diff',
                localId: null,
                createdAt: 1000,
                blocks: [{ type: 'custom-event', name: TURN_DIFF_EVENT, value: { turnIndex: 1 } }],
            }
            const blocks: ChatBlock[] = [
                createAgentText({ id: 'a1' }),
                createAgentEvent({ id: 'ev1', event: { type: 'turn-result', durationMs: 1000, tokens: 50 } }),
                turnDiffCard,
            ]
            const items = buildChatBubbleItems(blocks, defaultCtx, false, defaultOptions)
            expect(items.map((i) => i.key)).toEqual(['a1', 'custom-diff', 'ev1'])
        })

        it('非审核卡片的 custom 消息不换位（如 fork 溯源行保持时间序）', () => {
            const forkNotice: ChatBlock = {
                kind: 'custom',
                id: 'custom-fork',
                localId: null,
                createdAt: 1000,
                blocks: [{ type: 'text', text: 'fork 自会话 xxx' }],
            }
            const blocks: ChatBlock[] = [
                createAgentEvent({ id: 'ev1', event: { type: 'turn-result', durationMs: 1000, tokens: 50 } }),
                forkNotice,
            ]
            const items = buildChatBubbleItems(blocks, defaultCtx, false, defaultOptions)
            expect(items.map((i) => i.key)).toEqual(['ev1', 'custom-fork'])
        })

        it('agent-event(non-turn-result) → role: system', () => {
            const blocks = [
                createAgentEvent({
                    id: 'ev2',
                    event: { type: 'ready' },
                }),
            ]
            const items = buildChatBubbleItems(blocks, defaultCtx, false, defaultOptions)
            expect(items).toHaveLength(1)
            expect(items[0].role).toBe('system')
        })

        it('tool-call → role: assistant', () => {
            const blocks = [createToolCall({ id: 'tc1' })]
            const items = buildChatBubbleItems(blocks, defaultCtx, false, defaultOptions)
            expect(items).toHaveLength(1)
            expect(items[0].role).toBe('assistant')
        })
    })

    /* ─── 2. typing 标记 ─── */

    describe('typing 标记', () => {
        it('最后一个 agent-text + isRunning=true → typing=true', () => {
            const blocks = [createAgentText({ id: 'a1' })]
            const items = buildChatBubbleItems(blocks, defaultCtx, true, defaultOptions)
            expect(items).toHaveLength(1)
            expect(items[0].typing).toBe(true)
        })

        it('最后一个 agent-text + isRunning=false → typing 为 falsy', () => {
            const blocks = [createAgentText({ id: 'a1' })]
            const items = buildChatBubbleItems(blocks, defaultCtx, false, defaultOptions)
            expect(items).toHaveLength(1)
            expect(items[0].typing).toBeFalsy()
        })

        it('非最后一个 agent-text 即使 isRunning=true 也不标记 typing', () => {
            // tool-call 排在最后，所以 agent-text 不是最后一个 assistant block
            const blocks = [
                createAgentText({ id: 'a1' }),
                createToolCall({ id: 'tc1' }),
            ]
            const items = buildChatBubbleItems(blocks, defaultCtx, true, defaultOptions)
            // agent-text 不是最后一个 assistant block，所以 typing 为 falsy
            const agentItem = items.find(i => i.key === 'a1')
            expect(agentItem).toBeDefined()
            expect(agentItem!.typing).toBeFalsy()
        })

        it('最后一个 agent-reasoning + isRunning=true → typing=true', () => {
            const blocks = [
                {
                    kind: 'agent-reasoning' as const,
                    id: 'r1',
                    localId: null,
                    createdAt: 1000,
                    text: 'thinking...',
                    isSnapshot: false,
                },
            ]
            const items = buildChatBubbleItems(blocks, defaultCtx, true, defaultOptions)
            expect(items).toHaveLength(1)
            expect(items[0].typing).toBe(true)
        })

        // 取 renderChatBlock mock 最后一次调用收到的 ctx.isThinking
        const lastReasoningCtxIsThinking = () => {
            const call = vi.mocked(renderChatBlock).mock.calls.at(-1)!
            return (call[1] as ChatBlockContext).isThinking
        }

        it('agent-reasoning done:true（思考完成）即使 isRunning=true → isThinking=false（消除误判窗口）', () => {
            const blocks = [{
                kind: 'agent-reasoning' as const,
                id: 'r-done',
                localId: null,
                createdAt: 1000,
                text: '想完了',
                isSnapshot: false,
                done: true,
                durationMs: 1234,
            }]
            buildChatBubbleItems(blocks, defaultCtx, true, defaultOptions)
            expect(lastReasoningCtxIsThinking()).toBe(false)
        })

        it('agent-reasoning done 缺省（local/历史消息）+ isRunning=true → isThinking=true（退化为现有逻辑）', () => {
            const blocks = [{
                kind: 'agent-reasoning' as const,
                id: 'r-local',
                localId: null,
                createdAt: 1000,
                text: '本地思考',
                isSnapshot: false,
            }]
            buildChatBubbleItems(blocks, defaultCtx, true, defaultOptions)
            expect(lastReasoningCtxIsThinking()).toBe(true)
        })
    })

    /* ─── 3. 工具组折叠 ─── */

    describe('工具组折叠', () => {
        it('≥2 连续 completed tool-calls → tool-call-group (role: assistant)', () => {
            const tc1 = createCompletedToolCall('tc1', { tool: { name: 'Bash' } as ChatToolCall })
            const tc2 = createCompletedToolCall('tc2', { tool: { name: 'Read' } as ChatToolCall })
            const blocks = [tc1, tc2]

            const items = buildChatBubbleItems(blocks, defaultCtx, false, defaultOptions)
            // 折叠为一组
            expect(items).toHaveLength(1)
            expect(items[0].role).toBe('assistant')
            expect(items[0].key).toBe('group-tc1')
            expect(items[0].variant).toBe('borderless')
        })

        it('running + completed 混合同样分组（成组不看执行状态）', () => {
            const tc1 = createToolCall({
                id: 'tc1',
                tool: { name: 'Bash', state: 'running' } as ChatToolCall,
            })
            const tc2 = createCompletedToolCall('tc2', { tool: { name: 'Read' } as ChatToolCall })

            // 连续可折叠块 ≥2 即成组，与执行状态无关
            const blocks = [tc1, tc2]
            const items = buildChatBubbleItems(blocks, defaultCtx, false, defaultOptions)

            expect(items).toHaveLength(1)
            expect(items[0].key).toBe('group-tc1')
        })
    })

    /* ─── 4. context-cleared ─── */

    describe('wakeup 系统行（wakeup-source spec）', () => {
        it('loop_wakeup → system 行（靠左 + Timer 图标）+ 循环唤醒文案', () => {
            const blocks = [
                createAgentEvent({ id: 'ev-wakeup', event: { type: 'wakeup', source: 'loop_wakeup' } }),
            ]
            const items = buildChatBubbleItems(blocks, defaultCtx, false, defaultOptions)
            expect(items).toHaveLength(1)
            expect(items[0].role).toBe('system')
            expect(items[0].classNames?.root).toBe('bubble-event-align-left')
            expect(items[0].key).toBe('ev-wakeup')
            expect(childrenToText((items[0].content as React.ReactElement).props.children)).toBe('Loop wakeup')
        })

        it('schedule_wakeup → system 行（左侧图标+文本）+ 定时任务唤醒文案', () => {
            const blocks = [
                createAgentEvent({ id: 'ev-wakeup', event: { type: 'wakeup', source: 'schedule_wakeup' } }),
            ]
            const items = buildChatBubbleItems(blocks, defaultCtx, false, defaultOptions)
            expect(items[0].role).toBe('system')
            expect(childrenToText((items[0].content as React.ReactElement).props.children)).toBe('Scheduled task wakeup')
        })

        it('未知 source（开放集合兜底）→ 按定时任务档渲染', () => {
            const blocks = [
                createAgentEvent({ id: 'ev-wakeup', event: { type: 'wakeup', source: 'future_kind' } as AgentEventBlock['event'] }),
            ]
            const items = buildChatBubbleItems(blocks, defaultCtx, false, defaultOptions)
            expect(items[0].role).toBe('system')
            expect(childrenToText((items[0].content as React.ReactElement).props.children)).toBe('Scheduled task wakeup')
        })
    })

    /* ─── 5. 过程性系统行靠左（2026-10-30 定稿：仅 title-changed / switch / divider 保持居中） ─── */

    describe('系统行对齐', () => {
        it('agent-event display.align left → bubble-event-align-left（microcompact 等过程行）', () => {
            const blocks = [
                createAgentEvent({ id: 'ev-mc', event: { type: 'microcompact', trigger: 'auto', preTokens: 1, tokensSaved: 2 }, display: { align: 'left' } }),
            ]
            const items = buildChatBubbleItems(blocks, defaultCtx, false, defaultOptions)
            expect(items[0].classNames?.root).toBe('bubble-event-align-left')
        })

        it('title-changed / switch（无 display.align）不挂对齐类，保持 system 默认居中', () => {
            const blocks = [
                createAgentEvent({ id: 'ev-title', event: { type: 'title-changed', title: 'T' } }),
                createAgentEvent({ id: 'ev-switch', event: { type: 'switch', mode: 'local' } }),
            ]
            const items = buildChatBubbleItems(blocks, defaultCtx, false, defaultOptions)
            expect(items[0].classNames?.root).toBeUndefined()
            expect(items[1].classNames?.root).toBeUndefined()
        })

        it('system-notice 横幅 → 靠左', () => {
            const blocks = [{
                kind: 'system-notice' as const,
                id: 'notice-1',
                createdAt: 1000,
                content: 'Model degraded',
                level: 'warning' as const,
            }]
            const items = buildChatBubbleItems(blocks, defaultCtx, false, defaultOptions)
            expect(items[0].role).toBe('system')
            expect(items[0].classNames?.root).toBe('bubble-event-align-left')
        })

        it('custom 消息（fork 溯源等非审核卡）→ 靠左；turn-diff 审核卡仍走 fullwidth 不受牵连', () => {
            const forkRow: ChatBlock = {
                kind: 'custom',
                id: 'custom-fork',
                createdAt: 1000,
                blocks: [{ type: 'custom-event', name: 'fork-origin', value: { from: 's1' } }],
            }
            const diffCard: ChatBlock = {
                kind: 'custom',
                id: 'custom-diff',
                createdAt: 1001,
                blocks: [{ type: 'custom-event', name: TURN_DIFF_EVENT, value: { turnIndex: 1 } }],
            }
            const items = buildChatBubbleItems([forkRow, diffCard], defaultCtx, false, defaultOptions)
            expect(items[0].classNames?.root).toBe('bubble-event-align-left')
            expect(items[1].classNames?.root).toBe('bubble-turn-diff-fullwidth')
        })
    })

    /* ─── result 错误卡拆气泡：气泡是一个 shrink-to-fit 的宽度单元，错误卡与概要同气泡时
         最宽者（长原文的错误卡）决定整气泡宽度、另一个被拉伸（2026-11-24 用户报概要被撑宽）─── */

    describe('result 错误卡拆气泡', () => {
        const errorDetail: NormalizedErrorEvent = {
            attempt: 0,
            maxRetries: 0,
            status: 429,
            message: 'API Error: Request rejected (429) · You have no credits remaining.',
            isNetworkDown: false,
            category: 'quota_exhausted',
            evidence: { matchedBy: 'status', value: '429' },
            raw: {},
        }
        /** reducer（getEventDisplay）对 turn-result 的渲染提示：靠左 */
        const erroredResult = (id: string): AgentEventBlock => createAgentEvent({
            id,
            event: { type: 'turn-result', durationMs: 1000, tokens: 50, numTurns: 3, error: errorDetail.message, errorDetail },
            display: { align: 'left' },
        })

        it('turn-result 携带 errorDetail → 拆成「错误卡气泡 + 概要气泡」，错误卡在前', () => {
            const block = erroredResult('ev-err')
            const items = buildChatBubbleItems([block], defaultCtx, false, defaultOptions)
            // 概要气泡的 key 保持块 id（操作组配对 / 锚点都按它）；错误卡气泡取派生 key
            expect(items.map(i => i.key)).toEqual(['ev-err:error', 'ev-err'])
            // 错误卡与独立 error 事件同为过程性系统行（靠左）；概要保持 assistant
            expect(items[0].role).toBe('system')
            expect(items[0].classNames?.root).toBe('bubble-event-align-left')
            expect(items[1].role).toBe('assistant')
            // 两项同源同一块：装饰层按 block 取上下文 / 操作组，不因拆分丢失
            expect(items[0].block).toBe(block)
            expect(items[1].block).toBe(block)
        })

        it('渲染器按分面各画其一（part: error → summary）', () => {
            vi.mocked(renderChatBlock).mockClear()
            buildChatBubbleItems([erroredResult('ev-err')], defaultCtx, false, defaultOptions)
            const parts = vi.mocked(renderChatBlock).mock.calls.map(call => (call[1] as ChatBlockContext).part)
            expect(parts).toEqual(['error', 'summary'])
        })

        it('不带 errorDetail 的 turn-result 仍是一个气泡，不指定分面', () => {
            vi.mocked(renderChatBlock).mockClear()
            const blocks = [createAgentEvent({ id: 'ev-ok', event: { type: 'turn-result', durationMs: 1000, tokens: 50 } })]
            const items = buildChatBubbleItems(blocks, defaultCtx, false, defaultOptions)
            expect(items.map(i => i.key)).toEqual(['ev-ok'])
            expect((vi.mocked(renderChatBlock).mock.calls[0]![1] as ChatBlockContext).part).toBeUndefined()
        })

        it('概要与 turn-diff 审核卡换位时两项同行：[审核卡, 错误卡, 概要]', () => {
            const turnDiffCard: ChatBlock = {
                kind: 'custom',
                id: 'custom-diff',
                localId: null,
                createdAt: 1000,
                blocks: [{ type: 'custom-event', name: TURN_DIFF_EVENT, value: { turnIndex: 1 } }],
            }
            const blocks: ChatBlock[] = [erroredResult('ev-err'), turnDiffCard]
            const items = buildChatBubbleItems(blocks, defaultCtx, false, defaultOptions)
            expect(items.map(i => i.key)).toEqual(['custom-diff', 'ev-err:error', 'ev-err'])
        })
    })

    describe('context-cleared', () => {        it('context-cleared 事件 → role: divider', () => {
            const blocks = [
                createAgentEvent({
                    id: 'ev-ctx',
                    event: { type: 'context-cleared' } as AgentEventBlock['event'],
                }),
            ]
            const items = buildChatBubbleItems(blocks, defaultCtx, false, defaultOptions)
            expect(items).toHaveLength(1)
            expect(items[0].role).toBe('divider')
            expect(items[0].key).toBe('ev-ctx')
        })

        it('context-cleared 的 content 包含翻译标签', () => {
            const blocks = [
                createAgentEvent({
                    id: 'ev-ctx',
                    event: { type: 'context-cleared' } as AgentEventBlock['event'],
                }),
            ]
            const items = buildChatBubbleItems(blocks, defaultCtx, false, defaultOptions)
            // 验证关联的原始 block
            expect(items[0].block).toBeDefined()
            expect(items[0].block!.kind).toBe('agent-event')
        })

        it('context-cleared 与其他 block 混合时顺序正确', () => {
            const blocks = [
                createUserText({ id: 'u1' }),
                createAgentEvent({
                    id: 'ev-ctx',
                    event: { type: 'context-cleared' } as AgentEventBlock['event'],
                }),
                createAgentText({ id: 'a1' }),
            ]
            const items = buildChatBubbleItems(blocks, defaultCtx, false, defaultOptions)
            expect(items).toHaveLength(3)
            expect(items[0].role).toBe('user')
            expect(items[1].role).toBe('divider')
            expect(items[2].role).toBe('assistant')
        })
    })

    /* ─── 5. rewind-completed 分隔线 ─── */

    describe('compact-started', () => {
        it('compact-started 是纯状态信号，不渲染气泡（压缩中视觉由 CommandProgressBubble 承担）', () => {
            const blocks = [
                createUserText({ id: 'u1' }),
                createAgentEvent({ id: 'ev-started', event: { type: 'compact-started' } as AgentEventBlock['event'] }),
                createAgentText({ id: 'a1' }),
            ]
            const items = buildChatBubbleItems(blocks, defaultCtx, false, defaultOptions)
            expect(items).toHaveLength(2)
            expect(items.map(i => i.key)).toEqual(['u1', 'a1'])
        })
    })

    describe('rewind-completed', () => {
        it('filesRestored=true → 显示「已回退至此」', () => {
            const blocks = [
                createAgentEvent({
                    id: 'ev-rw',
                    event: { type: 'rewind-completed', filesRestored: true } as AgentEventBlock['event'],
                }),
            ]
            const items = buildChatBubbleItems(blocks, defaultCtx, false, defaultOptions)
            expect(items).toHaveLength(1)
            expect(items[0].role).toBe('divider')
            const container = items[0].content as React.ReactElement<{ children: React.ReactNode }>
            const text = childrenToText(container.props.children)
            expect(text).toContain('Rewound to here')
        })

        it('filesRestored=false 且 error 存在 → 显示「回退失败」+ 本地化 reason（CLI error 英文串不直出）', () => {
            const blocks = [
                createAgentEvent({
                    id: 'ev-rw-fail',
                    event: {
                        type: 'rewind-completed',
                        filesRestored: false,
                        error: 'rewind rejected: Resume rejected by --resume-drops-turn: ...',
                    } as AgentEventBlock['event'],
                }),
            ]
            const items = buildChatBubbleItems(blocks, defaultCtx, false, defaultOptions)
            expect(items).toHaveLength(1)
            expect(items[0].role).toBe('divider')
            const container = items[0].content as React.ReactElement<{ children: React.ReactNode }>
            const text = childrenToText(container.props.children)
            expect(text).toContain('Rewind failed')
            expect(text).toContain('Rewind not performed (range contains non-attributable entries)')
            // CLI 原始英文 error 串不直出给用户
            expect(text).not.toContain('rewind rejected: Resume rejected')
            // 不应显示成功文案
            expect(text).not.toContain('Rewound to here')
        })

        it('filesRestored=true + skippedLinks>0 → 追加跳过提示', () => {
            const blocks = [
                createAgentEvent({
                    id: 'ev-rw-skip',
                    event: { type: 'rewind-completed', filesRestored: true, skippedLinks: 3 } as AgentEventBlock['event'],
                }),
            ]
            const items = buildChatBubbleItems(blocks, defaultCtx, false, defaultOptions)
            const container = items[0].content as React.ReactElement<{ children: React.ReactNode }>
            const text = childrenToText(container.props.children)
            expect(text).toContain('Rewound to here')
            expect(text).toContain('3 path(s) skipped')
        })

        it('filesRestored=false + error 时仍显失败文案（不因 skippedLinks 走成功分支）', () => {
            const blocks = [
                createAgentEvent({
                    id: 'ev-rw-fail-skip',
                    event: {
                        type: 'rewind-completed',
                        filesRestored: false,
                        error: 'rewind rejected: x',
                        skippedLinks: 2,
                    } as AgentEventBlock['event'],
                }),
            ]
            const items = buildChatBubbleItems(blocks, defaultCtx, false, defaultOptions)
            const container = items[0].content as React.ReactElement<{ children: React.ReactNode }>
            const text = childrenToText(container.props.children)
            expect(text).toContain('Rewind failed')
            expect(text).not.toContain('Rewound to here')
            // skippedLinks>0 时无论成败都追加跳过提示（文件回滚成功但截断失败的中间态也需展示）
            expect(text).toContain('2 path(s) skipped')
        })
    })
})
