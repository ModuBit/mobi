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
 * reducerTimeline 单元测试
 * 测试并行工具执行、tool-result 正确更新等场景
 */

import { describe, expect, it } from 'vitest'
import { reduceTimeline } from '@/domain/chat/reducerTimeline'
import { normalizeAgentRecord } from '@/domain/chat/normalizeAgent'
import type { TracedMessage, NormalizedMessage } from '@/domain/chat/types'
import type { PermissionEntry } from '@/domain/chat/reducerTools'

function createToolCallMessage(
    id: string,
    name: string,
    input: unknown,
    opts?: { createdAt?: number; localId?: string; description?: string }
): TracedMessage {
    return {
        id,
        localId: opts?.localId ?? null,
        createdAt: opts?.createdAt ?? Date.now(),
        role: 'agent',
        isSidechain: false,
        content: [{ type: 'tool-call', id, name, input, description: opts?.description ?? null }],
    }
}

function createToolResultMessage(
    toolUseId: string,
    content: unknown,
    opts?: { createdAt?: number; isError?: boolean }
): TracedMessage {
    return {
        id: `result-${toolUseId}`,
        localId: null,
        createdAt: opts?.createdAt ?? Date.now(),
        role: 'agent',
        isSidechain: false,
        content: [{
            type: 'tool-result',
            tool_use_id: toolUseId,
            content,
            is_error: opts?.isError ?? false,
        }],
    }
}

describe('reduceTimeline', () => {
    describe('并行工具执行', () => {
        it('应正确处理并行执行的多个工具', () => {
            // 模拟并行执行：多个 tool-call 后跟多个 tool-result
            const messages: TracedMessage[] = [
                createToolCallMessage('tool-1', 'Read', { file_path: '/a.ts' }, { createdAt: 1000 }),
                createToolCallMessage('tool-2', 'Read', { file_path: '/b.ts' }, { createdAt: 1001 }),
                createToolCallMessage('tool-3', 'Read', { file_path: '/c.ts' }, { createdAt: 1002 }),
                // tool-1 的结果
                createToolResultMessage('tool-1', 'content of a.ts', { createdAt: 2000 }),
                // tool-2 的结果
                createToolResultMessage('tool-2', 'content of b.ts', { createdAt: 2001 }),
                // tool-3 的结果
                createToolResultMessage('tool-3', 'content of c.ts', { createdAt: 2002 }),
            ]

            const context = {
                permissionsById: new Map<string, PermissionEntry>(),
                groups: new Map<string, TracedMessage[]>(),
                consumedGroupIds: new Set<string>(),
                titleChangesByToolUseId: new Map<string, string>(),
                emittedTitleChangeToolUseIds: new Set<string>(),
                hiddenToolUseIds: new Set<string>(),
            }

            const { blocks, toolBlocksById } = reduceTimeline(messages, context)

            // 验证：应该有 3 个工具块
            expect(blocks).toHaveLength(3)

            // 验证：每个块都应该是 completed 状态
            for (const block of blocks) {
                expect(block.kind).toBe('tool-call')
                if (block.kind === 'tool-call') {
                    expect(block.tool.state).toBe('completed')
                    expect(block.tool.result).toBeDefined()
                }
            }

            // 验证：toolBlocksById 中的所有工具都应该是 completed
            expect(toolBlocksById.size).toBe(3)
            for (const [id, block] of toolBlocksById) {
                expect(block.tool.state).toBe('completed')
            }

            // 验证：blocks 数组中的 ID 应该是唯一的
            const blockIds = blocks.map(b => b.id)
            const uniqueIds = new Set(blockIds)
            expect(uniqueIds.size).toBe(3)
        })

        it('tool-result 携带 structuredPatch 时挂载到 tool 块（Edit 原生 diff 行号）', () => {
            const messages: TracedMessage[] = [
                createToolCallMessage('tool-edit', 'Edit', { file_path: '/a.ts' }, { createdAt: 1000 }),
                {
                    ...createToolResultMessage('tool-edit', 'The file has been updated.', { createdAt: 2000 }),
                    content: [{
                        type: 'tool-result' as const,
                        tool_use_id: 'tool-edit',
                        content: 'The file has been updated.',
                        is_error: false,
                        uuid: 'u1',
                        parentUUID: null,
                        structuredPatch: [{
                            oldStart: 193,
                            oldLines: 4,
                            newStart: 193,
                            newLines: 4,
                            lines: ['     ctx', '-    old', '+    new'],
                        }],
                    }],
                },
            ]

            const context = {
                permissionsById: new Map<string, PermissionEntry>(),
                groups: new Map<string, TracedMessage[]>(),
                consumedGroupIds: new Set<string>(),
                titleChangesByToolUseId: new Map<string, string>(),
                emittedTitleChangeToolUseIds: new Set<string>(),
                hiddenToolUseIds: new Set<string>(),
            }

            const { blocks } = reduceTimeline(messages, context)

            expect(blocks).toHaveLength(1)
            const block = blocks[0]
            expect(block.kind).toBe('tool-call')
            if (block.kind === 'tool-call') {
                expect(block.tool.structuredPatch).toEqual([{
                    oldStart: 193,
                    oldLines: 4,
                    newStart: 193,
                    newLines: 4,
                    lines: ['     ctx', '-    old', '+    new'],
                }])
            }
        })

        it('应正确处理乱序到达的 tool-result', () => {
            // 模拟 tool-result 乱序到达
            const messages: TracedMessage[] = [
                createToolCallMessage('tool-a', 'Read', { file_path: '/a.ts' }, { createdAt: 1000 }),
                createToolCallMessage('tool-b', 'Read', { file_path: '/b.ts' }, { createdAt: 1001 }),
                createToolCallMessage('tool-c', 'Read', { file_path: '/c.ts' }, { createdAt: 1002 }),
                // tool-c 的结果先到
                createToolResultMessage('tool-c', 'content of c.ts', { createdAt: 2000 }),
                // tool-a 的结果
                createToolResultMessage('tool-a', 'content of a.ts', { createdAt: 2001 }),
                // tool-b 的结果
                createToolResultMessage('tool-b', 'content of b.ts', { createdAt: 2002 }),
            ]

            const context = {
                permissionsById: new Map<string, PermissionEntry>(),
                groups: new Map<string, TracedMessage[]>(),
                consumedGroupIds: new Set<string>(),
                titleChangesByToolUseId: new Map<string, string>(),
                emittedTitleChangeToolUseIds: new Set<string>(),
                hiddenToolUseIds: new Set<string>(),
            }

            const { blocks, toolBlocksById } = reduceTimeline(messages, context)

            // 验证：所有工具都应该正确完成
            expect(blocks).toHaveLength(3)
            for (const block of blocks) {
                expect(block.kind).toBe('tool-call')
                if (block.kind === 'tool-call') {
                    expect(block.tool.state).toBe('completed')
                }
            }
        })
    })

    describe('审批通过后工具恢复 running（修复 tool_use 等待 tool_result 才渲染）', () => {
        it('snapshot tool-call 建 pending → 审批通过（requests 移除，permission 无）→ 重跑翻 running，不等 tool_result', () => {
            // 场景：thinking+text+tool_use，工具需要审批。
            // 1) 第一次 reduce：snapshot 的 tool-call 到达，permissionsById 有 pending → 建 pending block
            const snapMsg: TracedMessage = {
                id: 'snap-1', localId: 'snap-1', createdAt: 1000, isSidechain: false, role: 'agent',
                content: [
                    { type: 'reasoning', text: '思考', uuid: 'u1', parentUUID: null },
                    { type: 'tool-call', id: 'tool-1', name: 'Read', input: { file_path: '/a.ts' }, description: null, uuid: 'u2', parentUUID: null },
                ],
                snapshot: true, messageId: 'msgX',
            } as unknown as TracedMessage

            const pendingPermission = { id: 'tool-1', status: 'pending' as const }
            const ctx1 = {
                permissionsById: new Map<string, PermissionEntry>([['tool-1', { toolName: 'Read', input: { file_path: '/a.ts' }, permission: pendingPermission }]]),
                groups: new Map<string, TracedMessage[]>(),
                consumedGroupIds: new Set<string>(),
                titleChangesByToolUseId: new Map<string, string>(),
                emittedTitleChangeToolUseIds: new Set<string>(),
                hiddenToolUseIds: new Map<string, string>(),
            }

            const { blocks: blocks1, toolBlocksById: byId1 } = reduceTimeline([snapMsg, {
                id: 'evt-before-approval', localId: null, createdAt: 31000, isSidechain: false, role: 'event',
                content: { type: 'tool-progress', toolUseId: 'tool-1', toolName: 'Read', elapsedSeconds: 30, description: '正在读取' },
            }], ctx1)
            const pendingBlock = byId1.get('tool-1')
            expect(pendingBlock?.tool.state).toBe('pending')
            expect(pendingBlock?.tool.permission?.status).toBe('pending')
            expect(pendingBlock?.tool.runningDescription).toBeUndefined()

            // 2) 审批通过：agentState.requests 移除该请求，permissionsById 不再含 tool-1。
            //    full message 到达（assistant full，无 permission）→ 重跑 reducer → 应翻 running
            const fullMsg: TracedMessage = {
                id: 'full-1', localId: 'full-1', createdAt: 1001, isSidechain: false, role: 'agent',
                content: [
                    { type: 'reasoning', text: '思考', uuid: 'u1', parentUUID: null },
                    { type: 'tool-call', id: 'tool-1', name: 'Read', input: { file_path: '/a.ts' }, description: null, uuid: 'u2', parentUUID: null },
                ],
                snapshot: false, messageId: 'msgX',
            } as unknown as TracedMessage

            const ctx2 = {
                permissionsById: new Map<string, PermissionEntry>(),  // 审批通过，无 pending
                groups: new Map<string, TracedMessage[]>(),
                consumedGroupIds: new Set<string>(),
                titleChangesByToolUseId: new Map<string, string>(),
                emittedTitleChangeToolUseIds: new Set<string>(),
                hiddenToolUseIds: new Map<string, string>(),
            }

            const { blocks, toolBlocksById } = reduceTimeline([snapMsg, fullMsg], ctx2)
            const runningBlock = toolBlocksById.get('tool-1')
            // 审批通过后应立即 running（可见工具执行窗口），而非等 tool_result
            expect(runningBlock?.tool.state).toBe('running')
            expect(runningBlock?.tool.permission).toBeUndefined()
            expect(blocks.some(b => b.kind === 'tool-call' && b.id === 'tool-1')).toBe(true)
        })
    })

    describe('snapshot → full 的 block id 稳定性', () => {
        // 真实数据里 snapshot 行的 localId 是 message_start 的 stream uuid，full 行是
        // .jsonl uuid（两者不同）；共享的是 Anthropic message.id。用 localId 作块 id 会让
        // thinking/text 在 full 到达时换 key → 整块重 mount（思考完成后再闪一下的根因）。
        const baseCtx = () => ({
            permissionsById: new Map<string, PermissionEntry>(),
            groups: new Map<string, TracedMessage[]>(),
            consumedGroupIds: new Set<string>(),
            titleChangesByToolUseId: new Map<string, string>(),
            emittedTitleChangeToolUseIds: new Set<string>(),
            hiddenToolUseIds: new Map<string, string>(),
        })
        const content = [
            { type: 'reasoning' as const, text: '思考', uuid: 'u1', parentUUID: null },
            { type: 'text' as const, text: '正文', uuid: 'u2', parentUUID: null },
        ]

        it('localId 不同、messageId 相同时 reasoning / text 块 id 不变', () => {
            const snapMsg = {
                id: 'stream-uuid', localId: 'stream-uuid', createdAt: 1000, isSidechain: false, role: 'agent',
                content, snapshot: true, messageId: 'msg-1',
            } as unknown as TracedMessage
            const fullMsg = {
                id: 'jsonl-uuid', localId: 'jsonl-uuid', createdAt: 1000, isSidechain: false, role: 'agent',
                content, snapshot: false, messageId: 'msg-1',
            } as unknown as TracedMessage

            const snap = reduceTimeline([snapMsg], baseCtx()).blocks
            const full = reduceTimeline([fullMsg], baseCtx()).blocks
            const idsOf = (blocks: typeof snap) => blocks.filter(
                b => b.kind === 'agent-reasoning' || b.kind === 'agent-text',
            ).map(b => b.id)
            expect(idsOf(snap)).toEqual(idsOf(full))
        })

        it('缺 messageId 的历史/本地消息回退 localId，行为不变', () => {
            const msg = {
                id: 'row-1', localId: 'row-1', createdAt: 1000, isSidechain: false, role: 'agent',
                content, snapshot: false,
            } as unknown as TracedMessage
            const blocks = reduceTimeline([msg], baseCtx()).blocks
            const reasoning = blocks.find(b => b.kind === 'agent-reasoning')
            expect(reasoning?.id).toBe('row-1:reasoning#0')
        })
    })

    describe('tool-result 更新正确的块', () => {
        it('应更新对应 tool_use_id 的块，而不是最后一个块', () => {
            const messages: TracedMessage[] = [
                createToolCallMessage('tool-first', 'Read', { file_path: '/first.ts' }),
                createToolCallMessage('tool-second', 'Read', { file_path: '/second.ts' }),
                // 第一个工具的结果
                createToolResultMessage('tool-first', 'first content'),
            ]

            const context = {
                permissionsById: new Map<string, PermissionEntry>(),
                groups: new Map<string, TracedMessage[]>(),
                consumedGroupIds: new Set<string>(),
                titleChangesByToolUseId: new Map<string, string>(),
                emittedTitleChangeToolUseIds: new Set<string>(),
                hiddenToolUseIds: new Set<string>(),
            }

            const { blocks, toolBlocksById } = reduceTimeline(messages, context)

            // 验证：第一个工具应该是 completed
            const firstBlock = toolBlocksById.get('tool-first')
            expect(firstBlock).toBeDefined()
            expect(firstBlock?.tool.state).toBe('completed')
            expect(firstBlock?.tool.result).toBe('first content')

            // 验证：第二个工具应该是 running（没有结果）
            const secondBlock = toolBlocksById.get('tool-second')
            expect(secondBlock).toBeDefined()
            expect(secondBlock?.tool.state).toBe('running')
            expect(secondBlock?.tool.result).toBeUndefined()

            // 验证：blocks 数组中的顺序正确
            expect(blocks).toHaveLength(2)
            expect(blocks[0].id).toBe('tool-first')
            expect(blocks[1].id).toBe('tool-second')
        })
    })

    describe('agent-progress agentSummary', () => {
        it('agent-progress 事件更新 ToolCallBlock 的 agentSummary', () => {
            const toolCall = createToolCallMessage('tool-1', 'Agent', {
                subagent_type: 'Explore',
                description: '探索工作区',
                prompt: 'Explore the codebase',
            })
            const progressEvent: TracedMessage = {
                id: 'evt-1',
                localId: null,
                createdAt: Date.now(),
                role: 'event',
                isSidechain: false,
                content: {
                    type: 'agent-progress',
                    toolUseId: 'tool-1',
                    metrics: { tokens: 100, toolUses: 5, durationMs: 3000 },
                    summary: 'Analyzing codebase structure',
                },
            }
            const result = reduceTimeline([toolCall, progressEvent], {
                permissionsById: new Map(),
                groups: new Map(),
                consumedGroupIds: new Set(),
                titleChangesByToolUseId: new Map(),
                emittedTitleChangeToolUseIds: new Set(),
                hiddenToolUseIds: new Map(),
            })
            const toolBlock = result.blocks.find(b => b.kind === 'tool-call') as Extract<import('@/domain/chat/types').ChatBlock, { kind: 'tool-call' }> | undefined
            expect(toolBlock).toBeDefined()
            expect(toolBlock!.tool.agentSummary).toBe('Analyzing codebase structure')
        })

        it('agent-progress 无 summary 时保留上次 agentSummary', () => {
            const toolCall = createToolCallMessage('tool-1', 'Agent', {
                subagent_type: 'Explore',
                prompt: 'Explore',
            })
            const progress1: TracedMessage = {
                id: 'evt-1',
                localId: null,
                createdAt: Date.now(),
                role: 'event',
                isSidechain: false,
                content: {
                    type: 'agent-progress',
                    toolUseId: 'tool-1',
                    metrics: { tokens: 100, toolUses: 5, durationMs: 3000 },
                    summary: 'First summary',
                },
            }
            const progress2: TracedMessage = {
                id: 'evt-2',
                localId: null,
                createdAt: Date.now(),
                role: 'event',
                isSidechain: false,
                content: {
                    type: 'agent-progress',
                    toolUseId: 'tool-1',
                    metrics: { tokens: 200, toolUses: 10, durationMs: 6000 },
                },
            }
            const result = reduceTimeline([toolCall, progress1, progress2], {
                permissionsById: new Map(),
                groups: new Map(),
                consumedGroupIds: new Set(),
                titleChangesByToolUseId: new Map(),
                emittedTitleChangeToolUseIds: new Set(),
                hiddenToolUseIds: new Map(),
            })
            const toolBlock = result.blocks.find(b => b.kind === 'tool-call') as Extract<import('@/domain/chat/types').ChatBlock, { kind: 'tool-call' }> | undefined
            expect(toolBlock!.tool.agentSummary).toBe('First summary')
        })
    })

    describe('tool-progress 心跳校准 startedAt', () => {
        it('心跳校准开始时间并保留单独的运行描述，不改原描述', () => {
            const toolCall = createToolCallMessage('tool-run', 'Bash', { command: 'bun test', description: '运行测试' }, { createdAt: 500, description: '运行测试' })
            // 心跳在 createdAt=31000，elapsed=30 → startedAt 从 500 校准为 1000
            const progress: TracedMessage = {
                id: 'evt-progress',
                localId: null,
                createdAt: 31000,
                role: 'event',
                isSidechain: false,
                content: {
                    type: 'tool-progress',
                    toolUseId: 'tool-run',
                    elapsedSeconds: 30,
                    toolName: 'Bash',
                    description: '等待剩余进程结束',
                },
            }
            const result = reduceTimeline([toolCall, progress], {
                permissionsById: new Map(),
                groups: new Map(),
                consumedGroupIds: new Set(),
                titleChangesByToolUseId: new Map(),
                emittedTitleChangeToolUseIds: new Set(),
                hiddenToolUseIds: new Map(),
            })
            const block = result.toolBlocksById.get('tool-run')
            expect(block?.tool.state).toBe('running')
            expect(block?.tool.startedAt).toBe(1000)
            expect(block?.tool.description).toBe('运行测试')
            expect(block?.tool.runningDescription).toBe('等待剩余进程结束')

            const settled = reduceTimeline([
                toolCall,
                createToolResultMessage('tool-run', 'done', { createdAt: 2000 }),
                progress,
            ], {
                permissionsById: new Map(),
                groups: new Map(),
                consumedGroupIds: new Set(),
                titleChangesByToolUseId: new Map(),
                emittedTitleChangeToolUseIds: new Set(),
                hiddenToolUseIds: new Map(),
            }).toolBlocksById.get('tool-run')
            expect(settled?.tool.state).toBe('completed')
            expect(settled?.tool.runningDescription).toBeUndefined()
        })

        it('心跳未命中 block（tool_use 尚未到达）无副作用', () => {
            const progress: TracedMessage = {
                id: 'evt-progress',
                localId: null,
                createdAt: 5000,
                role: 'event',
                isSidechain: false,
                content: {
                    type: 'tool-progress',
                    toolUseId: 'not-exist',
                    elapsedSeconds: 5,
                    toolName: 'Bash',
                },
            }
            const result = reduceTimeline([progress], {
                permissionsById: new Map(),
                groups: new Map(),
                consumedGroupIds: new Set(),
                titleChangesByToolUseId: new Map(),
                emittedTitleChangeToolUseIds: new Set(),
                hiddenToolUseIds: new Map(),
            })
            expect(result.blocks.find(b => b.kind === 'tool-call')).toBeUndefined()
        })
    })

    it.each(['Bash', 'Agent'])('%s 最终耗时挂到原卡，早于工具结果到达也保留', (name) => {
        const outcome: TracedMessage = {
            id: 'timing', localId: null, createdAt: 2000, role: 'event', isSidechain: false,
            content: { type: 'task-duration', toolUseId: 'finished-id', durationMs: 4392 },
        }
        const result = reduceTimeline([
            createToolCallMessage('finished-id', name, {}, { createdAt: 1000 }),
            createToolCallMessage('other-id', name, {}, { createdAt: 1100 }),
            outcome,
            createToolResultMessage('finished-id', 'done', { createdAt: 9000 }),
        ], {
            permissionsById: new Map(), groups: new Map(), consumedGroupIds: new Set(),
            titleChangesByToolUseId: new Map(), emittedTitleChangeToolUseIds: new Set(), hiddenToolUseIds: new Map(),
        })
        expect(result.blocks.map(block => block.kind)).toEqual(['tool-call', 'tool-call'])
        expect(result.toolBlocksById.get('finished-id')?.tool.executionDurationMs).toBe(4392)
        expect(result.toolBlocksById.get('other-id')?.tool.executionDurationMs).toBeUndefined()
        expect(result.toolBlocksById.get('finished-id')?.tool.state).toBe('completed')
    })

    it('子代理里的 Shell 可以消费会话时间线上的最终耗时，不串到父 Agent', () => {
        const agent = createToolCallMessage('agent', 'Agent', {}, { createdAt: 1000 })
        const shell = createToolCallMessage('child-shell', 'Bash', {}, { createdAt: 1200 })
        const outcome: TracedMessage = {
            id: 'child-timing', localId: null, createdAt: 2000, role: 'event', isSidechain: false,
            content: { type: 'task-duration', toolUseId: 'child-shell', durationMs: 455 },
        }
        const { toolBlocksById } = reduceTimeline([agent, outcome], {
            permissionsById: new Map(), consumedGroupIds: new Set(), titleChangesByToolUseId: new Map(),
            emittedTitleChangeToolUseIds: new Set(), hiddenToolUseIds: new Map(),
            groups: new Map([[agent.id, [shell, createToolResultMessage('child-shell', 'done', { createdAt: 1700 })]]]),
        })
        const parent = toolBlocksById.get('agent')
        expect(parent?.tool.executionDurationMs).toBeUndefined()
        expect(parent?.children[0]).toMatchObject({ id: 'child-shell', tool: { executionDurationMs: 455 } })
    })

    describe('tool-use-summary 挂载', () => {
        it('挂到 preceding_tool_use_ids 最后一个 block 的 summary', () => {
            const toolCallA = createToolCallMessage('tool-a', 'Read', { file_path: 'a.ts' }, { createdAt: 1000 })
            const toolCallB = createToolCallMessage('tool-b', 'Bash', { command: 'bun test' }, { createdAt: 2000 })
            const summary: TracedMessage = {
                id: 'evt-summary',
                localId: null,
                createdAt: 3000,
                role: 'event',
                isSidechain: false,
                content: {
                    type: 'tool-use-summary',
                    summary: 'Ran tests and fixed 2 failures',
                    toolUseIds: ['tool-a', 'tool-b'],
                },
            }
            const result = reduceTimeline([toolCallA, toolCallB, summary], {
                permissionsById: new Map(),
                groups: new Map(),
                consumedGroupIds: new Set(),
                titleChangesByToolUseId: new Map(),
                emittedTitleChangeToolUseIds: new Set(),
                hiddenToolUseIds: new Map(),
            })
            expect(result.toolBlocksById.get('tool-b')?.tool.summary).toBe('Ran tests and fixed 2 failures')
            expect(result.toolBlocksById.get('tool-a')?.tool.summary).toBeUndefined()
        })

        it('多次到达 summary 后覆盖前', () => {
            const toolCall = createToolCallMessage('tool-x', 'Bash', { command: 'bun test' }, { createdAt: 1000 })
            const ctx = {
                permissionsById: new Map(), groups: new Map(), consumedGroupIds: new Set(),
                titleChangesByToolUseId: new Map(), emittedTitleChangeToolUseIds: new Set(), hiddenToolUseIds: new Map(),
            }
            const summary1: TracedMessage = {
                id: 'evt-s1', localId: null, createdAt: 2000, role: 'event', isSidechain: false,
                content: { type: 'tool-use-summary', summary: 'first', toolUseIds: ['tool-x'] },
            }
            const summary2: TracedMessage = {
                id: 'evt-s2', localId: null, createdAt: 3000, role: 'event', isSidechain: false,
                content: { type: 'tool-use-summary', summary: 'second', toolUseIds: ['tool-x'] },
            }
            const result = reduceTimeline([toolCall, summary1, summary2], ctx)
            expect(result.toolBlocksById.get('tool-x')?.tool.summary).toBe('second')
        })

        it('lastId 不在 toolBlocksById（隐藏工具）时回退挂到前一个存在的 block', () => {
            // hiddenToolUseIds 里的工具（如 change_title）不进 toolBlocksById；
            // preceding 末尾命中此类工具时，应逐个回退而非整条丢弃
            const toolCallA = createToolCallMessage('tool-a', 'Read', { file_path: 'a.ts' }, { createdAt: 1000 })
            const summary: TracedMessage = {
                id: 'evt-summary', localId: null, createdAt: 3000, role: 'event', isSidechain: false,
                content: {
                    type: 'tool-use-summary',
                    summary: 'Ran tests and fixed 2 failures',
                    toolUseIds: ['tool-a', 'tool-hidden'],
                },
            }
            const result = reduceTimeline([toolCallA, summary], {
                permissionsById: new Map(),
                groups: new Map(),
                consumedGroupIds: new Set(),
                titleChangesByToolUseId: new Map(),
                emittedTitleChangeToolUseIds: new Set(),
                hiddenToolUseIds: new Map(),
            })
            expect(result.toolBlocksById.get('tool-a')?.tool.summary).toBe('Ran tests and fixed 2 failures')
        })
    })

    describe('纯信号事件不产出时间线块', () => {
        // SDK 对所有 Bash/Agent 任务都 emit task_started（前后台都发），live SSE 每个工具轮都会
        // 夹带一条；若落成 agent-event 块会打断 groupCollapsibleToolCalls 的连续可折叠 zone，
        // 导致流式期间工具卡片全部散落（历史加载过滤 ephemeral 后又恢复，呈现「刷新就好了」）。
        // 后台任务 UI 的唯一数据源是 runtimeState.backgroundTasks（hub 从原始流派生），
        // 与 blocks 时间线无关——bg-task-started / bg-task-updated 与 agent-progress 同类，消费后丢弃。
        const context = () => ({
            permissionsById: new Map<string, PermissionEntry>(),
            groups: new Map<string, TracedMessage[]>(),
            consumedGroupIds: new Set<string>(),
            titleChangesByToolUseId: new Map<string, string>(),
            emittedTitleChangeToolUseIds: new Set<string>(),
            hiddenToolUseIds: new Map<string, string>(),
        })

        const bgTaskStarted = (taskId: string, createdAt: number): TracedMessage => ({
            id: `evt-${taskId}`, localId: null, createdAt, role: 'event', isSidechain: false,
            content: { type: 'bg-task-started', taskId, toolUseId: null, toolName: 'Bash', description: 'Background task' },
        })

        it('bg-task-started / bg-task-updated 不产出事件块，不打断工具折叠组', () => {
            const messages: TracedMessage[] = [
                createToolCallMessage('tool-1', 'Bash', { command: 'bun test' }, { createdAt: 1000 }),
                bgTaskStarted('task-1', 1001),
                {
                    id: 'evt-updated-1', localId: null, createdAt: 1002, role: 'event', isSidechain: false,
                    content: { type: 'bg-task-updated', taskId: 'task-1', patch: { status: 'running' } },
                },
                createToolCallMessage('tool-2', 'Bash', { command: 'bun lint' }, { createdAt: 1003 }),
                bgTaskStarted('task-2', 1004),
                createToolCallMessage('tool-3', 'Bash', { command: 'bun lint:deps' }, { createdAt: 1005 }),
            ]

            const { blocks } = reduceTimeline(messages, context())

            // 事件块不落时间线：只剩 3 个连续 tool-call 块
            expect(blocks.map(b => b.kind)).toEqual(['tool-call', 'tool-call', 'tool-call'])
            expect(blocks.map(b => (b as { id: string }).id)).toEqual(['tool-1', 'tool-2', 'tool-3'])
        })

        it('对应消息经 groupCollapsibleToolCalls 能成组（回归：流式期间散落）', async () => {
            const { groupCollapsibleToolCalls } = await import('@/domain/chat/groupToolCalls')
            const messages: TracedMessage[] = [
                createToolCallMessage('tool-1', 'Bash', { command: 'a' }, { createdAt: 1000 }),
                bgTaskStarted('task-1', 1001),
                createToolCallMessage('tool-2', 'Bash', { command: 'b' }, { createdAt: 1002 }),
                bgTaskStarted('task-2', 1003),
                createToolCallMessage('tool-3', 'Bash', { command: 'c' }, { createdAt: 1004 }),
            ]
            const { blocks } = reduceTimeline(messages, context())
            const grouped = groupCollapsibleToolCalls(blocks)
            expect(grouped).toHaveLength(1)
            expect(grouped[0].kind).toBe('tool-call-group')
        })
    })

    describe('turn-result 模型标注（本轮最后主链 assistant 的 model）', () => {
        const ctx = () => ({
            permissionsById: new Map<string, PermissionEntry>(),
            groups: new Map<string, TracedMessage[]>(),
            consumedGroupIds: new Set<string>(),
            titleChangesByToolUseId: new Map<string, string>(),
            emittedTitleChangeToolUseIds: new Set<string>(),
            hiddenToolUseIds: new Map<string, string>(),
        })

        const userMsg = (id: string, createdAt: number): TracedMessage => ({
            id, localId: null, createdAt, role: 'user', isSidechain: false,
            content: { type: 'text', text: 'hi', blocks: [] },
        })

        const assistantMsg = (id: string, model: string, createdAt: number, isSidechain = false): TracedMessage => ({
            id, localId: null, createdAt, role: 'agent', isSidechain, model,
            content: [{ type: 'text', text: 'ok', uuid: id, parentUUID: null }],
        })

        // result 的 modelUsage 是会话累计统计：切模型后旧模型条目仍在（数值冻结），
        // normalizeAgent 推导的 event.model 可能是旧模型——reducer 须用本轮 assistant 的 model 覆盖
        const resultMsg = (id: string, createdAt: number, fallbackModel?: string): TracedMessage => ({
            id, localId: null, createdAt, role: 'event', isSidechain: false,
            content: {
                type: 'turn-result', durationMs: 1000, tokens: 10, numTurns: 1,
                ...(fallbackModel !== undefined ? { model: fallbackModel } : {}),
            },
        })

        const turnResultModel = (blocks: ReturnType<typeof reduceTimeline>['blocks']): string | undefined => {
            const block = blocks.find((b) => b.kind === 'agent-event' && b.event.type === 'turn-result')
            return block && block.kind === 'agent-event' && block.event.type === 'turn-result'
                ? block.event.model
                : undefined
        }

        it('assistant 的 model 覆盖 modelUsage 推导出的旧模型', () => {
            const messages: TracedMessage[] = [
                userMsg('u1', 1000),
                assistantMsg('a1', 'deepseek-flash', 1100),
                resultMsg('r1', 1200, 'ccs-claude-zhipu--glm-5.3-flash[1m]'),
            ]
            const { blocks } = reduceTimeline(messages, ctx())
            expect(turnResultModel(blocks)).toBe('deepseek-flash')
        })

        it('每轮独立：切回旧模型后的新一轮显示旧模型', () => {
            const messages: TracedMessage[] = [
                userMsg('u1', 1000),
                assistantMsg('a1', 'deepseek-flash', 1100),
                resultMsg('r1', 1200),
                userMsg('u2', 2000),
                assistantMsg('a2', 'glm-5.3-flash', 2100),
                resultMsg('r2', 2200),
            ]
            const { blocks } = reduceTimeline(messages, ctx())
            const models = blocks
                .filter((b) => b.kind === 'agent-event' && b.event.type === 'turn-result')
                .map((b) => (b.kind === 'agent-event' && b.event.type === 'turn-result' ? b.event.model : undefined))
            expect(models).toEqual(['deepseek-flash', 'glm-5.3-flash'])
        })

        it('sidechain（子代理）assistant 的 model 不参与本轮标注', () => {
            const messages: TracedMessage[] = [
                userMsg('u1', 1000),
                assistantMsg('a1', 'deepseek-flash', 1100),
                assistantMsg('a2', 'haiku', 1150, true),
                resultMsg('r1', 1200),
            ]
            const { blocks } = reduceTimeline(messages, ctx())
            expect(turnResultModel(blocks)).toBe('deepseek-flash')
        })

        it('本轮无 assistant 时保留 normalizeAgent 推导的 fallback', () => {
            const messages: TracedMessage[] = [
                userMsg('u1', 1000),
                resultMsg('r1', 1200, 'glm-5.3-flash'),
            ]
            const { blocks } = reduceTimeline(messages, ctx())
            expect(turnResultModel(blocks)).toBe('glm-5.3-flash')
        })
    })

    describe('错误处理', () => {
        it('应正确标记错误的 tool-result', () => {
            const messages: TracedMessage[] = [
                createToolCallMessage('tool-error', 'Bash', { command: 'exit 1' }),
                createToolResultMessage('tool-error', 'Command failed', { isError: true }),
            ]

            const context = {
                permissionsById: new Map<string, PermissionEntry>(),
                groups: new Map<string, TracedMessage[]>(),
                consumedGroupIds: new Set<string>(),
                titleChangesByToolUseId: new Map<string, string>(),
                emittedTitleChangeToolUseIds: new Set<string>(),
                hiddenToolUseIds: new Set<string>(),
            }

            const { blocks, toolBlocksById } = reduceTimeline(messages, context)

            const block = toolBlocksById.get('tool-error')
            expect(block).toBeDefined()
            expect(block?.tool.state).toBe('error')
            expect(block?.tool.result).toBe('Command failed')
        })
    })
})

// ============ informational 横幅（system-notice）——spec .scratch/system-informational-banner ============

describe('informational 消息（system-notice 判据矩阵 / 产出 / 忽略 / 时序）', () => {
    function makeCtx() {
        return {
            permissionsById: new Map<string, PermissionEntry>(),
            groups: new Map<string, TracedMessage[]>(),
            consumedGroupIds: new Set<string>(),
            titleChangesByToolUseId: new Map<string, string>(),
            emittedTitleChangeToolUseIds: new Set<string>(),
            hiddenToolUseIds: new Map<string, string>(),
        }
    }

    const fallbackText = 'Model fallback engaged: quota exceeded'
    const noticeEvents = (data: Record<string, unknown>, createdAt = 2000): TracedMessage[] => {
        const event = normalizeAgentRecord('evt-info', null, createdAt, {
            type: 'output',
            data: { type: 'system', subtype: 'informational', content: fallbackText, ...data },
        })
        return event ? [event] : []
    }

    it.each<[string, boolean, boolean]>([
        ['info', false, false],
        ['notice', false, false],
        ['suggestion', false, false],
        ['warning', false, false],
        ['unknown-level', false, false],
        ['info', true, true],
        ['notice', true, true],
        ['suggestion', true, true],
        ['warning', true, true],
        ['unknown-level', true, true],
    ])('未知标签服从通用规则：level=%s preventContinuation=%s → 是否进历史=%s', (level, preventContinuation, expected) => {
        const events = noticeEvents({ level, prevent_continuation: preventContinuation, tag: 'unrecognized_tag' })
        // 非时间线通知也不能掉进 agent-event 通用渲染。
        expect(reduceTimeline(events, makeCtx()).blocks).toHaveLength(expected ? 1 : 0)
    })

    it('阻断通知将原文、样式与时间传给系统提示行，不传 SDK 级别', () => {
        const { blocks } = reduceTimeline(noticeEvents({ level: 'info', prevent_continuation: true }, 3456), makeCtx())
        expect(blocks).toHaveLength(1)
        expect(blocks[0]).toMatchObject({
            kind: 'system-notice',
            tone: 'blocked',
            lines: [[fallbackText]],
            createdAt: 3456,
        })
        expect(blocks[0]).not.toHaveProperty('level')
    })

    const ruleSettingsPath = '/workspace/Project With Spaces/.claude/settings.local.json'
    const ruleFailureText = `Couldn't save this change to ${ruleSettingsPath}, so it may stop applying when settings change or Claude Code restarts. Check that the file holds valid JSON and that you can write to it and its folder, then restart Claude Code and make the change again.`
    const ruleWarning = (content: string, tag?: string, blocked = false) => noticeEvents({
        content, tag, level: 'warning', prevent_continuation: blocked,
    }, 1001)
    const failureMessage = { key: 'chat.systemNotice.permissionRuleNotSaved.message' }

    it('规则没写盘的原生警告在工具之后、回复之前独立显示，不标记执行已停止', () => {
        const { blocks } = reduceTimeline([
            createToolCallMessage('tool-1', 'Bash', { command: 'fixture' }, { createdAt: 1000 }),
            ...ruleWarning(ruleFailureText, 'permission_rule_not_saved'),
            createToolResultMessage('tool-1', '成功', { createdAt: 1002 }),
            { id: 'reply', localId: null, createdAt: 1003, role: 'agent', isSidechain: false,
                content: [{ type: 'text', text: '正文回复' }] },
        ], makeCtx())
        expect(blocks.map(b => b.kind)).toEqual(['tool-call', 'system-notice', 'agent-text'])
        expect(blocks[1]).toMatchObject({
            tone: 'notice',
            lines: [[failureMessage], [{ key: 'chat.systemNotice.permissionRuleNotSaved.settingsPath' }, ' ', { code: ruleSettingsPath }]],
        })
    })

    it('只按原生标签识别：英文一样但没标签不进历史；文案变了仍显示失败，不猜文件', () => {
        expect(reduceTimeline(ruleWarning(ruleFailureText), makeCtx()).blocks).toEqual([])
        const { blocks } = reduceTimeline(ruleWarning('New warning text', 'permission_rule_not_saved'), makeCtx())
        expect(blocks).toHaveLength(1)
        expect(blocks[0]).toMatchObject({ kind: 'system-notice', tone: 'notice', lines: [[failureMessage]] })
    })

    it('原生帧明确阻断时，已知标签仍保留阻断语义', () => {
        const { blocks } = reduceTimeline(ruleWarning('New warning text', 'permission_rule_not_saved', true), makeCtx())
        expect(blocks[0]).toMatchObject({ kind: 'system-notice', tone: 'blocked', lines: [[failureMessage]] })
    })

    it('时序：informational 是 turn 流中的一条，按消息时序插入不重排', () => {
        const messages: TracedMessage[] = [
            createToolCallMessage('tool-1', 'Bash', { command: 'bun test' }, { createdAt: 1000 }),
            ...noticeEvents({ level: 'notice', prevent_continuation: true }, 1001),
            {
                id: 'msg-text', localId: 'msg-text', createdAt: 1002, role: 'agent', isSidechain: false,
                content: [{ type: 'text', text: '正文回复' }],
            },
        ]
        const { blocks } = reduceTimeline(messages, makeCtx())
        expect(blocks.map(b => b.kind)).toEqual(['tool-call', 'system-notice', 'agent-text'])
    })
})

// ============ 截断标注（spec D6）——code-review R1 补强 ============

describe('aborted 截断标注（挂在最后一个渲染为 agent-text 的块）', () => {
    function makeCtx() {
        return {
            permissionsById: new Map<string, PermissionEntry>(),
            groups: new Map<string, TracedMessage[]>(),
            consumedGroupIds: new Set<string>(),
            titleChangesByToolUseId: new Map<string, string>(),
            emittedTitleChangeToolUseIds: new Set<string>(),
            hiddenToolUseIds: new Map<string, string>(),
        }
    }

    it('最后一个 text 块被分流为 cli-output 时，标注落到此前的 agent-text 块（而非丢失）', () => {
        const msg: TracedMessage = {
            id: 'msg-abort-cli',
            localId: 'local-abort-cli',
            createdAt: Date.now(),
            role: 'agent',
            isSidechain: false,
            aborted: true,
            content: [
                { type: 'text', text: '半截正文' },
                { type: 'text', text: '<local-command-stdout>done</local-command-stdout>' },
            ],
        }

        const { blocks } = reduceTimeline([msg], makeCtx())

        const agentTexts = blocks.filter(b => b.kind === 'agent-text')
        expect(agentTexts).toHaveLength(1)
        // 截断标志必须存在：不能因末尾 text 分流成 cli-output 而静默丢失
        expect((agentTexts[0] as { aborted?: boolean }).aborted).toBe(true)
    })

    it('末块就是 agent-text 时标注落在末块（既有行为不回归）', () => {
        const msg: TracedMessage = {
            id: 'msg-abort-plain',
            localId: 'local-abort-plain',
            createdAt: Date.now(),
            role: 'agent',
            isSidechain: false,
            aborted: true,
            content: [
                { type: 'text', text: '前文' },
                { type: 'text', text: '被截断的尾段' },
            ],
        }

        const { blocks } = reduceTimeline([msg], makeCtx())

        const agentTexts = blocks.filter(b => b.kind === 'agent-text')
        expect(agentTexts).toHaveLength(2)
        expect((agentTexts[0] as { aborted?: boolean }).aborted).toBeUndefined()
        expect((agentTexts[1] as { aborted?: boolean }).aborted).toBe(true)
    })
})

// 事件行对齐映射（2026-11-03 定稿）：CC 标题/摘要行（summary）保持 system 默认居中，
// 对话压缩类事件行（compact）与 CLI 本地命令回显（message）靠左
describe('事件行对齐映射（display.align）', () => {
    function makeCtx() {
        return {
            permissionsById: new Map<string, PermissionEntry>(),
            groups: new Map<string, TracedMessage[]>(),
            consumedGroupIds: new Set<string>(),
            titleChangesByToolUseId: new Map<string, string>(),
            emittedTitleChangeToolUseIds: new Set<string>(),
            hiddenToolUseIds: new Map<string, string>(),
        }
    }

    it('summary 行（CC 标题/摘要）无 align 覆盖 → 保持 system 默认居中', () => {
        const msg: TracedMessage = {
            id: 'summary-title',
            localId: null,
            createdAt: 1000,
            role: 'agent',
            isSidechain: false,
            content: [{ type: 'summary', summary: '思考等级切换 UI 回跳逻辑排查' }],
        }

        const { blocks } = reduceTimeline([msg], makeCtx())

        const eventBlock = blocks.find(b => b.kind === 'agent-event')
        expect(eventBlock).toBeDefined()
        expect((eventBlock as { display?: { align?: string } }).display?.align).toBeUndefined()
    })

    it('compact 事件行靠左', () => {
        const msg: TracedMessage = {
            id: 'compact-1',
            localId: null,
            createdAt: 1000,
            role: 'event',
            isSidechain: false,
            content: { type: 'compact', trigger: 'auto', preTokens: 100, postTokens: 50, durationMs: 1000 },
        } as unknown as TracedMessage

        const { blocks } = reduceTimeline([msg], makeCtx())

        const eventBlock = blocks.find(b => b.kind === 'agent-event')
        expect(eventBlock).toBeDefined()
        expect((eventBlock as { display?: { align?: string } }).display?.align).toBe('left')
    })

    it('message 事件行（CLI 本地命令回显）仍靠左', () => {
        const msg: TracedMessage = {
            id: 'msg-echo',
            localId: null,
            createdAt: 1000,
            role: 'user',
            isSidechain: false,
            meta: { sentFrom: 'cli' },
            content: { blocks: [{ type: 'text', text: '<local-command-stdout>模型已切换</local-command-stdout>' }] },
        } as unknown as TracedMessage

        const { blocks } = reduceTimeline([msg], makeCtx())

        const eventBlock = blocks.find(b => b.kind === 'agent-event')
        expect(eventBlock).toBeDefined()
        expect((eventBlock as { display?: { align?: string } }).display?.align).toBe('left')
    })
})
