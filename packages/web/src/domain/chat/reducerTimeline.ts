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

import { errorSeverity, hasCrossSessionOrigin, isAgentToolName, isTimedShellTool, MODEL_CHANGE_EVENT_TYPE, TASK_DURATION_EVENT_TYPE, type CrossSessionDeliveryStatus, type ErrorCategory } from '@mobi/shared'
import type { AgentEvent, AgentEventBlock, ChatBlock, CompactSummaryBlock, CustomBlock, EventDisplay, MessageMeta, SystemNoticeBlock, ToolCallBlock, ToolPermission } from './types'
import type { TracedMessage } from './tracer'
import { createCliOutputBlock, isCliOutputText, mergeCliOutputBlocks, extractStandaloneStdout } from './reducerCliOutput'
import { parseMessageAsEvent } from './reducerEvents'
import { getUserPlainText } from './userContent'
import { ensureToolBlock, extractTitleFromChangeTitleInput, isChangeTitleToolName, isHiddenTool, isPlanModeEnterTool, type PermissionEntry } from './reducerTools'
import { messageBlockKeyPrefix } from './blockId'

// 根据事件类型获取渲染提示
// 对齐语义（2026-11-03 修订）：过程性系统行靠左（align left → bubble-event-align-left）；
// summary（CC 标题/摘要行）与 switch 保持 system 默认居中；/clear（context-cleared）与
// rewind-completed 是 divider 角色分隔线，不经此映射
function getEventDisplay(event: { type: string; [key: string]: unknown }): EventDisplay | undefined {
    switch (event.type) {
        case 'turn-duration': return { align: 'left', padding: false }
        // 模型切换时间线（mobi 合成）：与 turn-duration 同为过程性系统行
        case MODEL_CHANGE_EVENT_TYPE: return { align: 'left', padding: false }
        case 'error': return { color: errorSeverity(event.category as ErrorCategory), align: 'left' }
        // goal 达成(success 绿) vs active(中性灰)，对齐 GoalChip 的颜色语义
        case 'goal-progress': return { color: event.met === true ? 'success' : 'default', align: 'left' }
        case 'turn-result':
        case 'aborted': return { align: 'left' }
        // 恢复缺旧上下文不是阻塞错误，但应比普通流程信息更易读。
        case 'resume-history-unavailable': return { align: 'left', color: 'secondary' }
        // message / plan mode / 对话压缩都是过程提示，靠左
        case 'message':
        case 'plan-mode-entered':
        case 'plan-mode-enter-failed':
        case 'compact':
        case 'microcompact': return { align: 'left' }
        default: return undefined
    }
}

// 创建 agent-event block
function createEventBlock(params: {
    id: string
    createdAt: number
    event: { type: string; [key: string]: unknown }
    meta?: MessageMeta
}): AgentEventBlock {
    return {
        kind: 'agent-event',
        id: params.id,
        createdAt: params.createdAt,
        event: params.event,
        meta: params.meta,
        display: getEventDisplay(params.event),
    }
}

/**
 * informational 回放渲染判据（唯一规则）：阻断继续执行才回放。
 *
 * 为何收窄：informational 承载 CC turn 内全部通知（实测发射点盘点见 spec
 * .scratch/system-informational-banner），其中「会话完成通知 / auto-mode 计费通知」
 * 属噪音、「Context low…」与 mobi 既有的 ContextRing 权威 UI 重复——全量渲染会刷屏。
 * 判据在此单点收口，禁止内联散落。
 *
 * 02 票收窄（2026-09-28 定稿）：informational 是「实时事件通知」而非「会话内容」——
 * warning 级在 SSE 到达时经 messageWindowStore 闸门发布 liveNoticeStore → 页头横幅
 * （纯内存态，刷新即消失），不再回放；本判据只保留阻断继续型
 * prevent_continuation=true（hook 阻断，不显示则 prompt 静默消失、turn 莫名停止——
 * SDK level 四档无 error，这是「必须持久可见」的唯一现实形态）。
 */
export function shouldRenderSystemNotice(preventContinuation?: boolean): boolean {
    return preventContinuation === true
}

/** 在 blocks 数组中找到指定 ID 的块并替换，使用索引 Map 实现 O(1) 查找 */
function replaceBlockById(
    blocks: ChatBlock[],
    blockIndexById: Map<string, number>,
    id: string,
    newBlock: ChatBlock
): void {
    const index = blockIndexById.get(id)
    if (index !== undefined) {
        blocks[index] = newBlock
    }
}

/** 任务通知走会话流、调用可能在子代理时间线；按工具 ID 建一次索引，子时间线复用。 */
function collectExecutionDurations(messages: readonly TracedMessage[]): Map<string, number> {
    const durations = new Map<string, number>()
    for (const msg of messages) {
        if (msg.role !== 'event' || msg.content.type !== TASK_DURATION_EVENT_TYPE) continue
        const { toolUseId, durationMs } = msg.content as Extract<AgentEvent, { type: typeof TASK_DURATION_EVENT_TYPE }>
        durations.set(toolUseId, durationMs)
    }
    return durations
}

/** 回执按会话窗口中的持久行重建；终态不被迟到或重放的待放行通知覆盖。 */
function collectCrossSessionDeliveryStatuses(messages: readonly TracedMessage[]): Map<string, CrossSessionDeliveryStatus> {
    const statuses = new Map<string, CrossSessionDeliveryStatus>()
    for (const message of messages) {
        if (message.role !== 'cross-session-delivery') continue
        const { messageId, status } = message.content
        const previous = statuses.get(messageId)
        if (previous === undefined || previous === 'held') statuses.set(messageId, status)
    }
    return statuses
}

/**
 * 归约时间线
 * 将追踪后的消息转换为聊天块
 */
export function reduceTimeline(
    messages: TracedMessage[],
    context: {
        permissionsById: Map<string, PermissionEntry>
        groups: Map<string, TracedMessage[]>
        consumedGroupIds: Set<string>
        titleChangesByToolUseId: Map<string, string>
        emittedTitleChangeToolUseIds: Set<string>
        hiddenToolUseIds: Map<string, string>
    },
    executionDurations = collectExecutionDurations(messages),
    deliveryStatuses = collectCrossSessionDeliveryStatuses(messages),
): { blocks: ChatBlock[]; toolBlocksById: Map<string, ToolCallBlock>; hasReadyEvent: boolean } {
    const blocks: ChatBlock[] = []
    const toolBlocksById = new Map<string, ToolCallBlock>()
    const blockIndexById = new Map<string, number>()
    const nativeSendCalls = new Set<string>()
    const sendMessageIdsByToolUseId = new Map<string, string>()
    let hasReadyEvent = false

    // 追踪 compact 事件，用于识别下一条 compact 总结消息
    let pendingCompactMetadata: { preTokens: number; postTokens: number; durationMs: number } | null = null

    // 本轮最后一条主链 assistant 实际使用的模型：result.modelUsage 是**会话累计**统计
    // （切模型后旧模型条目仍在、数值冻结），无法回答「本轮用了什么」——turn-result 的模型
    // 标注以本轮 assistant 的 message.model 为准。user 消息标志新一轮开始，重置
    let lastAssistantModel: string | undefined

    for (const msg of messages) {
        if (msg.role === 'cross-session-delivery') continue
        if (msg.role === 'event') {
            if (msg.content.type === TASK_DURATION_EVENT_TYPE) continue
            if (msg.content.type === 'ready') {
                hasReadyEvent = true
                continue
            }
            // agent-progress 事件：更新对应 ToolCallBlock 的指标
            if (msg.content.type === 'agent-progress') {
                const { toolUseId, metrics, summary } = msg.content as Extract<AgentEvent, { type: 'agent-progress' }>
                const existingBlock = toolBlocksById.get(toolUseId)
                if (existingBlock) {
                    const updatedBlock = {
                        ...existingBlock,
                        tool: {
                            ...existingBlock.tool,
                            agentMetrics: metrics,
                            ...(summary !== undefined && { agentSummary: summary }),
                        }
                    }
                    replaceBlockById(blocks, blockIndexById, toolUseId, updatedBlock)
                    toolBlocksById.set(toolUseId, updatedBlock)
                }
                continue
            }
            // 心跳只更新已有的运行中工具；不改原始描述或创建卡片。
            // startedAt = 心跳时间 - 已运行时长（纯函数，用消息自身 timestamp；不依赖 Date.now）
            if (msg.content.type === 'tool-progress') {
                const { toolUseId, elapsedSeconds, description } = msg.content as Extract<AgentEvent, { type: 'tool-progress' }>
                const existingBlock = toolBlocksById.get(toolUseId)
                if (existingBlock && existingBlock.tool.state === 'running') {
                    const updatedBlock = {
                        ...existingBlock,
                        tool: {
                            ...existingBlock.tool,
                            startedAt: Math.max(0, msg.createdAt - elapsedSeconds * 1000),
                            ...(description !== undefined && { runningDescription: description }),
                        }
                    }
                    replaceBlockById(blocks, blockIndexById, toolUseId, updatedBlock)
                    toolBlocksById.set(toolUseId, updatedBlock)
                }
                continue
            }
            // tool-use-summary：挂到 preceding 列表最后一个工具卡片（视线落点）
            // 从末尾向前找第一个已存在 block：lastId 可能是隐藏工具（hiddenToolUseIds，
            // 不进 toolBlocksById）或未进窗口的工具，逐个回退避免整条 summary 被丢弃
            if (msg.content.type === 'tool-use-summary') {
                const { summary, toolUseIds } = msg.content as Extract<AgentEvent, { type: 'tool-use-summary' }>
                for (let i = toolUseIds.length - 1; i >= 0; i--) {
                    const id = toolUseIds[i]
                    const existingBlock = toolBlocksById.get(id)
                    if (existingBlock) {
                        const updatedBlock = {
                            ...existingBlock,
                            tool: { ...existingBlock.tool, summary }
                        }
                        replaceBlockById(blocks, blockIndexById, id, updatedBlock)
                        toolBlocksById.set(id, updatedBlock)
                        break
                    }
                }
                continue
            }
            // bg-task-started / bg-task-updated：纯状态信号，消费后丢弃、不产出时间线块。
            // SDK 对所有 Bash/Agent 任务都 emit task_started（前后台都发），live 每个工具轮都夹带
            // 一条；落成块会打断 groupCollapsibleToolCalls 的连续可折叠 zone（流式期间工具卡片
            // 全散落、历史加载过滤 ephemeral 后又恢复）。后台任务 UI 的唯一数据源是
            // runtimeState.backgroundTasks（daemon 从原始流派生），与 blocks 时间线无关。
            if (msg.content.type === 'bg-task-started' || msg.content.type === 'bg-task-updated') {
                continue
            }
            // informational（CC warnings/notices）：命中收窄判据才产出横幅块，其余维持忽略。
            // 不命中必须 continue——落到下方通用事件渲染会把 info/notice 级噪音泄进时间线
            if (msg.content.type === 'informational') {
                const info = msg.content as Extract<AgentEvent, { type: 'informational' }>
                if (shouldRenderSystemNotice(info.preventContinuation)) {
                    const noticeBlock: SystemNoticeBlock = {
                        kind: 'system-notice',
                        id: msg.id,
                        createdAt: msg.createdAt,
                        content: info.content,
                        level: info.level,
                        ...(info.preventContinuation ? { preventContinuation: true } : {}),
                        meta: msg.meta,
                    }
                    blocks.push(noticeBlock)
                }
                continue
            }
            // 检测 compact 事件，记录 metadata 用于下一条 user 消息
            if (msg.content.type === 'compact') {
                // AgentEvent 是联合类型，需要提取 compact 特有字段
                const { preTokens, postTokens, durationMs } = msg.content as Extract<AgentEvent, { type: 'compact' }>
                pendingCompactMetadata = { preTokens, postTokens, durationMs }
            }
            blocks.push(createEventBlock({
                id: msg.id,
                createdAt: msg.createdAt,
                // turn-result 的模型以本轮主链 assistant 的实际使用为准；无 assistant 时
                // 保留 normalizeAgent 从 modelUsage 推导的值（旧格式/空轮兜底）
                event: msg.content.type === 'turn-result' && lastAssistantModel
                    ? { ...msg.content, model: lastAssistantModel }
                    : msg.content,
                meta: msg.meta
            }))
            continue
        }

        const event = parseMessageAsEvent(msg)
        if (event) {
            blocks.push(createEventBlock({
                id: msg.id,
                createdAt: msg.createdAt,
                event,
                meta: msg.meta
            }))
            continue
        }

        if (msg.role === 'custom') {
            // 自定义消息（ADR 0002，如 fork 溯源）：block 数组已在归一层剔除 unknown，
            // 此处透传成单块，由渲染层注册表按 block.type + ref.targetType 分发
            const customBlock: CustomBlock = {
                kind: 'custom',
                id: msg.id,
                localId: msg.localId,
                createdAt: msg.createdAt,
                blocks: msg.content,
                meta: msg.meta
            }
            blocks.push(customBlock)
            continue
        }

        if (msg.role === 'user') {
            // 新一轮开始：本轮模型标注从零累计
            lastAssistantModel = undefined
            // 【过渡】blocks 化后纯文本经 getUserPlainText 提取（多 block 消息取首个非空 text）
            const plainText = getUserPlainText(msg.content.blocks)
            // 检测 compact 总结消息：来自 CLI 且之前有 compact 事件。
            // 跨会话入站消息 sentFrom 也是 'cli'，紧随 compact 事件到达时会被误判，需排除。
            // 判据走 shared 的来源 concept（问「这条带不带跨会话标注」，而不是裸读 meta 真值），
            // 与来源标签、重投守卫用的是同一个读取入口
            if (pendingCompactMetadata && msg.meta?.sentFrom === 'cli' && !hasCrossSessionOrigin(msg.meta)) {
                const compactBlock: CompactSummaryBlock = {
                    kind: 'compact-summary',
                    id: msg.id,
                    localId: msg.localId,
                    createdAt: msg.createdAt,
                    text: plainText,
                    preTokens: pendingCompactMetadata.preTokens,
                    postTokens: pendingCompactMetadata.postTokens,
                    durationMs: pendingCompactMetadata.durationMs,
                    meta: msg.meta
                }
                blocks.push(compactBlock)
                pendingCompactMetadata = null
                continue
            }

            if (isCliOutputText(plainText, msg.meta)) {
                // 纯 local-command-stdout（如 setModel 确认）→ 系统事件消息
                const standaloneText = extractStandaloneStdout(plainText)
                if (standaloneText !== null) {
                    blocks.push(createEventBlock({
                        id: msg.id,
                        createdAt: msg.createdAt,
                        event: { type: 'message', message: standaloneText },
                        meta: msg.meta
                    }))
                    continue
                }
                blocks.push(createCliOutputBlock({
                    id: msg.id,
                    localId: msg.localId,
                    createdAt: msg.createdAt,
                    text: plainText,
                    source: 'user',
                    meta: msg.meta
                }))
                continue
            }
            blocks.push({
                kind: 'user-text',
                id: msg.id,
                localId: msg.localId,
                createdAt: msg.createdAt,
                blocks: msg.content.blocks,
                status: msg.status,
                originalText: msg.originalText,
                meta: msg.meta,
                isSynthetic: msg.isSynthetic,
                // 官方发送 uuid（票 03）：批注配对 uuid 命中键
                ...(msg.nativeId ? { nativeId: msg.nativeId } : {}),
            })
            continue
        }

        if (msg.role === 'agent') {
            const isSnapshot = msg.snapshot === true
            // 本轮模型标注只认主链（子代理的模型与本轮无关）
            if (!msg.isSidechain && msg.model) lastAssistantModel = msg.model
            // 截断标注（spec D6）挂在消息最后一个渲染为 agent-text 的块上（气泡尾部）：
            // 正文被截断的诚实呈现。末尾 text 可能被分流为 cli-output / synthetic 而非 agent-text，
            // 预计算索引会指到不接收标志的块——改为循环内跟踪实际渲染的最后一个 agent-text，
            // 循环后统一打标；无 agent-text 块（仅 tool_use 被截断）不标——截断语义只接管
            // 「正文被当完整消息渲染」这一处
            let lastAgentTextBlock: { aborted?: boolean } | null = null
            // agent block 的稳定 id（口径见 blockId.ts）：snapshot 与 full 行共享
            // Anthropic message.id，拿不稳定的行级 localId 作 key 会整块重 mount。
            // 后缀用「类型 + 同类型序号」而非数组下标：snapshot 去重会删掉被 full 覆盖的块，
            // 保留下来的块下标前移，与 full 的块撞 id（thinking 与 text 都变成 `msg:0`）。
            // 同类型序号在两条路径上按原顺序累计，去重只删整类，剩余类型的序号不受影响。
            const blockOrdinals = new Map<string, number>()
            const blockId = (c: { type: string }) => {
                const ordinal = blockOrdinals.get(c.type) ?? 0
                blockOrdinals.set(c.type, ordinal + 1)
                return `${messageBlockKeyPrefix(msg)}:${c.type}#${ordinal}`
            }
            for (let idx = 0; idx < msg.content.length; idx += 1) {
                const c = msg.content[idx]
                if (c.type === 'text') {
                    // isSynthetic text 是 SDK/CLI 内部产生的消息（如 Skill 加载内容），
                    // 不应展示为独立对话气泡。若未来有需要展示的 synthetic text 类型，
                    // 需在此处按 content 特征做更细粒度的过滤
                    if (msg.isSynthetic) continue

                    if (isCliOutputText(c.text, msg.meta)) {
                        blocks.push(createCliOutputBlock({
                            id: blockId(c),
                            localId: msg.localId,
                            createdAt: msg.createdAt,
                            text: c.text,
                            source: 'assistant',
                            meta: msg.meta
                        }))
                        continue
                    }
                    blocks.push({
                        kind: 'agent-text',
                        id: blockId(c),
                        localId: msg.localId,
                        createdAt: msg.createdAt,
                        text: c.text,
                        meta: msg.meta,
                        isSynthetic: msg.isSynthetic,
                        isSnapshot,
                        // 官方回戳（票 03）：批注配对 uuid 命中优先
                        ...(msg.userMessageUuid ? { userMessageUuid: msg.userMessageUuid } : {}),
                    })
                    lastAgentTextBlock = blocks[blocks.length - 1] as { aborted?: boolean }
                    continue
                }

                if (c.type === 'reasoning') {
                    blocks.push({
                        kind: 'agent-reasoning',
                        id: blockId(c),
                        localId: msg.localId,
                        createdAt: msg.createdAt,
                        text: c.text,
                        meta: msg.meta,
                        isSnapshot,
                        // thinking 耗时/完成标记（仅 remote 有，照搬 isSnapshot 透传路径）
                        ...(c.durationMs != null ? { durationMs: c.durationMs } : {}),
                        ...(c.done ? { done: true } : {}),
                        // 官方回戳（票 03）：turn 首帧常是 thinking-only，配对继承以此为源
                        ...(msg.userMessageUuid ? { userMessageUuid: msg.userMessageUuid } : {}),
                    })
                    continue
                }

                // summary 消息转换为事件显示
                if (c.type === 'summary') {
                    blocks.push(createEventBlock({
                        id: blockId(c),
                        createdAt: msg.createdAt,
                        event: { type: 'summary', message: c.summary },
                        meta: msg.meta
                    }))
                    continue
                }

                if (c.type === 'tool-call') {
                    if (isHiddenTool(c.name)) {
                        if (isChangeTitleToolName(c.name)) {
                            const title = context.titleChangesByToolUseId.get(c.id) ?? extractTitleFromChangeTitleInput(c.input)
                            if (title && !context.emittedTitleChangeToolUseIds.has(c.id)) {
                                context.emittedTitleChangeToolUseIds.add(c.id)
                                blocks.push(createEventBlock({
                                    id: blockId(c),
                                    createdAt: msg.createdAt,
                                    event: { type: 'title-changed', title },
                                    meta: msg.meta
                                }))
                            }
                        }
                        continue
                    }

                    const permission = context.permissionsById.get(c.id)?.permission
                    if (c.name === 'SendMessage') nativeSendCalls.add(c.id)

                    let block = ensureToolBlock(blocks, toolBlocksById, c.id, {
                        createdAt: msg.createdAt,
                        localId: msg.localId,
                        meta: msg.meta,
                        name: c.name,
                        input: c.input,
                        description: c.description,
                        permission
                    }, blockIndexById)

                    if (block.tool.state === 'pending' && block.tool.permission?.status !== 'pending') {
                        block = { ...block, tool: { ...block.tool } }
                        block.tool.state = 'running'
                        block.tool.startedAt = msg.createdAt
                        replaceBlockById(blocks, blockIndexById, c.id, block)
                        toolBlocksById.set(c.id, block)
                    }

                    if ((c.name === 'Task' || c.name === 'Agent') && !context.consumedGroupIds.has(msg.id)) {
                        const sidechain = context.groups.get(msg.id) ?? null
                        if (sidechain && sidechain.length > 0) {
                            context.consumedGroupIds.add(msg.id)
                            const child = reduceTimeline(sidechain, context, executionDurations, deliveryStatuses)
                            hasReadyEvent = hasReadyEvent || child.hasReadyEvent
                            const taskBlock = { ...block, children: child.blocks }
                            replaceBlockById(blocks, blockIndexById, c.id, taskBlock)
                            toolBlocksById.set(c.id, taskBlock)
                        }
                    }
                    continue
                }

                if (c.type === 'tool-result') {
                    if (context.hiddenToolUseIds.has(c.tool_use_id)) {
                        const hiddenToolName = context.hiddenToolUseIds.get(c.tool_use_id)
                        if (hiddenToolName && isPlanModeEnterTool(hiddenToolName)) {
                            blocks.push(createEventBlock({
                                id: blockId(c),
                                createdAt: msg.createdAt,
                                event: c.is_error
                                    ? { type: 'plan-mode-enter-failed' }
                                    : { type: 'plan-mode-entered' },
                                meta: msg.meta
                            }))
                        }
                        continue
                    }
                    {
                        const permEntry = context.permissionsById.get(c.tool_use_id)
                        if (permEntry && isHiddenTool(permEntry.toolName)) {
                            if (isPlanModeEnterTool(permEntry.toolName)) {
                                blocks.push(createEventBlock({
                                    id: blockId(c),
                                    createdAt: msg.createdAt,
                                    event: c.is_error
                                        ? { type: 'plan-mode-enter-failed' }
                                        : { type: 'plan-mode-entered' },
                                    meta: msg.meta
                                }))
                            }
                            continue
                        }
                    }
                    const title = context.titleChangesByToolUseId.get(c.tool_use_id) ?? null
                    if (title) {
                        if (!context.emittedTitleChangeToolUseIds.has(c.tool_use_id)) {
                            context.emittedTitleChangeToolUseIds.add(c.tool_use_id)
                            blocks.push(createEventBlock({
                                id: blockId(c),
                                createdAt: msg.createdAt,
                                event: { type: 'title-changed', title },
                                meta: msg.meta
                            }))
                        }
                        continue
                    }

                    const permissionEntry = context.permissionsById.get(c.tool_use_id)
                    const permissionFromResult = c.permissions ? ({
                        id: c.tool_use_id,
                        status: c.permissions.result === 'approved' ? 'approved' : 'denied',
                        date: c.permissions.date,
                        mode: c.permissions.mode,
                        allowedTools: c.permissions.allowedTools,
                        decision: c.permissions.decision,
                        // 保留 pending 时的 suggestions，供 approved 分支按 destination 显示档位文案
                        suggestions: permissionEntry?.permission.suggestions
                    } satisfies ToolPermission) : undefined

                    const permission = permissionFromResult ?? permissionEntry?.permission

                    const block = ensureToolBlock(blocks, toolBlocksById, c.tool_use_id, {
                        createdAt: msg.createdAt,
                        localId: msg.localId,
                        meta: msg.meta,
                        name: permissionEntry?.toolName ?? 'Tool',
                        input: permissionEntry?.input ?? null,
                        description: null,
                        permission
                    }, blockIndexById)

                    const completedBlock = { ...block, tool: { ...block.tool } }
                    // Skill 工具完成后将 "Launching" 替换为 "Launched"
                    completedBlock.tool.result = block.tool.name === 'Skill' && typeof c.content === 'string'
                        ? c.content.replace(/^Launching/, 'Launched')
                        : c.content
                    completedBlock.tool.completedAt = msg.createdAt
                    completedBlock.tool.state = c.is_error ? 'error' : 'completed'
                    if (c.sendMessageId && !c.is_error && !msg.snapshot) sendMessageIdsByToolUseId.set(c.tool_use_id, c.sendMessageId)
                    else if (sendMessageIdsByToolUseId.size > 0) sendMessageIdsByToolUseId.delete(c.tool_use_id)
                    // tool-result 携带的 Agent 完成指标
                    if (c.agentMetrics) {
                        completedBlock.tool.agentMetrics = c.agentMetrics
                        if (c.agentMetrics.durationMs > 0) completedBlock.tool.executionDurationMs = c.agentMetrics.durationMs
                    }
                    // tool-result 携带的原生 diff patch（Edit/MultiEdit/Write，真实文件行号）
                    if (c.structuredPatch) {
                        completedBlock.tool.structuredPatch = c.structuredPatch
                    }
                    replaceBlockById(blocks, blockIndexById, c.tool_use_id, completedBlock)
                    toolBlocksById.set(c.tool_use_id, completedBlock)
                    continue
                }

                if (c.type === 'sidechain') {
                    blocks.push({
                        kind: 'user-text',
                        id: blockId(c),
                        localId: null,
                        createdAt: msg.createdAt,
                        blocks: [{ type: 'text', text: c.prompt }],
                        // 合成消息（非用户主动输入）：渲染走柔和样式；批注配对不把它当
                        // turn 边界——重置回戳继承/引用窗口会让工具轮+子代理后的正文帧
                        // 双落空（code-review #2，e32acfef 同类场景）
                        isSynthetic: true,
                    })
                }
            }

            // 截断标注统一打标（spec D6）：落到实际渲染的最后一个 agent-text 块
            if (msg.aborted === true && lastAgentTextBlock) {
                lastAgentTextBlock.aborted = true
            }
        }
    }

    // SDK 完成通知可能晚于异步交接，也可能先于 tool_result。耗时只附着已落定的原工具卡。
    for (const [toolUseId, block] of toolBlocksById) {
        const durationMs = executionDurations.get(toolUseId)
        if (durationMs === undefined || block.tool.state === 'pending' || block.tool.state === 'running') continue
        if (!isTimedShellTool(block.tool.name) && !isAgentToolName(block.tool.name)) continue
        if (block.tool.executionDurationMs !== undefined) continue // 前台 Agent 的工具结果优先
        const updated = { ...block, tool: { ...block.tool, executionDurationMs: durationMs } }
        replaceBlockById(blocks, blockIndexById, toolUseId, updated)
        toolBlocksById.set(toolUseId, updated)
    }
    // 先按调用 ID 核对确有同名原生 tool_use，再按消息 ID 挂回执；不依赖到达顺序或审批提示。
    for (const [toolUseId, messageId] of sendMessageIdsByToolUseId) {
        if (!nativeSendCalls.has(toolUseId)) continue
        const block = toolBlocksById.get(toolUseId)
        if (block?.tool.name !== 'SendMessage' || block.tool.state !== 'completed') continue
        const updated: ToolCallBlock = {
            ...block,
            tool: { ...block.tool, crossSessionDeliveryStatus: deliveryStatuses.get(messageId) ?? 'inbox' },
        }
        replaceBlockById(blocks, blockIndexById, toolUseId, updated)
        toolBlocksById.set(toolUseId, updated)
    }
    return { blocks: mergeCliOutputBlocks(blocks), toolBlocksById, hasReadyEvent }
}
