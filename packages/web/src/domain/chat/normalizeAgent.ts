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

import type { AgentEvent, AgentMetrics, NormalizedAgentContent, NormalizedMessage, StructuredPatch, ToolResult, ToolResultPermission, MessageMeta } from './types'
import { interpretInformational } from './systemNotice'
import { readAutoDenial, readPermissionDenials } from './autoToolReview'
import { asNumber, asString, classifyError, CROSS_SESSION_DELIVERY_SUBTYPE, getField, isAbortedTerminalReason, isObject, MODEL_CHANGE_EVENT_TYPE, MODEL_CHANGE_SYSTEM_SUBTYPE, parseCrossSessionDeliveryLine, parseGoalStatusAttachment, parseModelChangeLine, parseTaskDurationLine, readNativeSendMessageId, TASK_DURATION_EVENT_TYPE, TASK_DURATION_SYSTEM_SUBTYPE, type ErrorInput, type GoalStatus, type NormalizedErrorEvent, type StopKind } from '@mobi/shared'
import { isClaudeChatVisibleMessage } from '@mobi/shared/messageClassification'
import { readLocalShellStreams } from '@mobi/shared/messages'
import { calcCacheHitRate } from '@/core/lib/cacheHitRate'

// 中断合成消息判定的唯一定义（/simplify 收口：此前 domain 与 TextBlock 各持一份
// 正则且已漂移出语义差）。必须锚定全串——正文**引用**该标记的正常消息（如根因分析
// 引用日志原文）不得命中，否则被误判走弱化纯文本渲染（2026-09-21 事故）
const INTERRUPTED_PATTERN = /^\[Request interrupted by user.*\]$/

/** 整条文本就是 CC 中断标记（含 for-tool-use 变体）才算中断合成消息；渲染兜底共用此判定 */
export function isInterruptedSyntheticText(text: string): boolean {
    return INTERRUPTED_PATTERN.test(text.trim())
}

// ============================================================================
// 工具函数
// ============================================================================

function normalizeToolResultPermissions(value: unknown): ToolResultPermission | undefined {
    if (!isObject(value)) return undefined
    const date = asNumber(value.date)
    const result = value.result
    if (date === null) return undefined
    if (result !== 'approved' && result !== 'denied') return undefined

    const mode = asString(value.mode) ?? undefined
    const allowedTools = Array.isArray(value.allowedTools)
        ? value.allowedTools.filter((tool) => typeof tool === 'string')
        : undefined
    const decision = value.decision
    const normalizedDecision = decision === 'approved' || decision === 'approved_for_session' || decision === 'denied' || decision === 'abort'
        ? decision
        : undefined
    return {
        date,
        result,
        mode,
        allowedTools,
        decision: normalizedDecision
    }
}

function normalizeAgentEvent(value: unknown): AgentEvent | null {
    if (!isObject(value) || typeof value.type !== 'string') return null
    return value as AgentEvent
}

/** 完成态只采纳归到本调用的实际变更；暂存提案、错误和缺失补丁不按入参补画。 */
function extractStructuredPatches(toolUseResult: unknown): StructuredPatch[] | undefined {
    if (!isObject(toolUseResult) || getField(toolUseResult, 'staged') === true) return undefined
    const raw = getField(toolUseResult, 'structuredPatch')
    if (!Array.isArray(raw)) return undefined
    if (raw.length === 0) {
        // 新建 Write 的原生回执没有 hunk，但有实际写入的内容和明确的空 before。
        const content = getField(toolUseResult, 'content')
        if (getField(toolUseResult, 'type') !== 'create' || getField(toolUseResult, 'originalFile') !== null
            || typeof getField(toolUseResult, 'filePath') !== 'string' || typeof content !== 'string' || !content) return undefined
        const lines = content.split('\n')
        const hasFinalNewline = content.endsWith('\n')
        if (hasFinalNewline) lines.pop()
        return [{
            oldStart: 0, oldLines: 0, newStart: 1, newLines: lines.length,
            lines: [...lines.map(line => `+${line}`), ...(!hasFinalNewline ? ['\\ No newline at end of file'] : [])],
        }]
    }

    const patches: StructuredPatch[] = []
    for (const entry of raw) {
        if (!isObject(entry)) return undefined
        const oldStart = asNumber(entry.oldStart)
        const oldLines = asNumber(entry.oldLines)
        const newStart = asNumber(entry.newStart)
        const newLines = asNumber(entry.newLines)
        if (oldStart === null || oldLines === null || newStart === null || newLines === null) return undefined
        if (!Array.isArray(entry.lines) || entry.lines.some((line) => typeof line !== 'string')) return undefined
        patches.push({ oldStart, oldLines, newStart, newLines, lines: entry.lines as string[] })
    }
    return patches
}

function buildToolResultBlock(
    block: Record<string, unknown>,
    uuid: string,
    parentUUID: string | null,
    contentOverride?: unknown,
    permissions?: ToolResultPermission,
    agentMetrics?: AgentMetrics,
    structuredPatch?: StructuredPatch[],
): ToolResult | null {
    if (typeof block.tool_use_id !== 'string') return null
    const isError = Boolean(block.is_error)
    const rawContent = 'content' in block ? (block as Record<string, unknown>).content : undefined
    return {
        type: 'tool-result',
        tool_use_id: block.tool_use_id,
        content: contentOverride ?? rawContent,
        is_error: isError,
        uuid,
        parentUUID,
        ...(permissions && { permissions }),
        ...(agentMetrics && { agentMetrics }),
        ...(structuredPatch && { structuredPatch }),
    }
}

// ============================================================================
// 处理器上下文
// ============================================================================

type HandlerContext = {
    messageId: string
    localId: string | null
    createdAt: number
    meta?: MessageMeta
}

type OutputHandler = (data: Record<string, unknown>, ctx: HandlerContext) => NormalizedMessage | null

// ============================================================================
// Output 消息处理器
// ============================================================================

/** 处理 assistant 消息 */
const handleAssistantOutput: OutputHandler = (data, ctx) => {
    const uuid = asString(data.uuid) ?? ctx.messageId
    const parentUUID = asString(getField(data, 'parentUuid')) ?? null
    const isSidechain = Boolean(getField(data, 'isSidechain'))
    const message = isObject(data.message) ? data.message : null
    if (!message) return null

    const modelContent = message.content
    const blocks: NormalizedAgentContent[] = []

    if (typeof modelContent === 'string') {
        blocks.push({ type: 'text', text: modelContent, uuid, parentUUID })
    } else if (Array.isArray(modelContent)) {
        for (const block of modelContent) {
            if (!isObject(block) || typeof block.type !== 'string') continue
            if (block.type === 'text' && typeof block.text === 'string') {
                blocks.push({ type: 'text', text: block.text, uuid, parentUUID })
                continue
            }
            if (block.type === 'thinking' && typeof block.thinking === 'string') {
                // 空思考内容不渲染
                if (block.thinking.trim() === '') continue
                // thinking 耗时/完成标记（仅 remote 打点注入，local/历史消息无 → undefined）
                const durationMs = asNumber(getField(block, 'durationMs'))
                const isDone = getField(block, 'done') === true
                blocks.push({
                    type: 'reasoning',
                    text: block.thinking,
                    uuid,
                    parentUUID,
                    ...(durationMs != null ? { durationMs } : {}),
                    ...(isDone ? { done: true } : {}),
                })
                continue
            }
            if ((block.type === 'tool_use' || block.type === 'server_tool_use') && typeof block.id === 'string') {
                const name = asString(block.name) ?? 'Tool'
                const input = 'input' in block ? (block as Record<string, unknown>).input : undefined
                const description = isObject(input) && typeof input.description === 'string' ? input.description : null
                blocks.push({ type: 'tool-call', id: block.id, name, input, description, uuid, parentUUID })
            }
            // 部分模型在 assistant 消息中返回 tool_result
            if (block.type === 'tool_result') {
                const result = buildToolResultBlock(block as Record<string, unknown>, uuid, parentUUID)
                if (result) blocks.push(result)
            }
        }
    }

    const usage = isObject(message.usage) ? (message.usage as Record<string, unknown>) : null
    const inputTokens = usage ? asNumber(getField(usage, 'input_tokens')) : null
    const outputTokens = usage ? asNumber(getField(usage, 'output_tokens')) : null
    // 官方回戳（票 03）单次取值（review #5）：getField+asString 求值一次存局部
    const userMessageUuid = asString(getField(data, 'user_message_uuid'))
    // assistant 实际使用的模型：turn-result 的模型标注靠它（result.modelUsage 是会话累计，含旧模型）
    const assistantModel = asString(getField(message, 'model'))

    return {
        id: ctx.messageId,
        localId: ctx.localId,
        createdAt: ctx.createdAt,
        role: 'agent',
        isSidechain,
        content: blocks,
        meta: ctx.meta,
        // 真实使用模型（缺省不带，旧格式/无 model 帧由 turn-result 的 modelUsage 兜底）
        ...(assistantModel ? { model: assistantModel } : {}),
        // SDK 顶层 aborted（cli 展开整个 assistantMsg 带入，spec D6）：正文被截断的中性标注信号。
        // 显式构造会丢顶层字段，需在此补读；仅 true 时携带，与 cli 侧落库口径一致（缺省不带）。
        ...(getField(data, 'aborted') === true ? { aborted: true } : {}),
        // 官方回戳（票 03）：assistant 帧 user_message_uuid = 本 turn 回答的那条 user 消息
        // 客户端 uuid（cli 落库行原样携带，sdk.d.ts 0.3.304 契约）。仅 turn 首帧回戳，
        // 配对层负责同轮继承；缺省不带（线性推导兜底）
        ...(userMessageUuid ? { userMessageUuid } : {}),
        usage: inputTokens !== null && outputTokens !== null ? {
            input_tokens: inputTokens,
            output_tokens: outputTokens,
            cache_creation_input_tokens: asNumber(getField(usage ?? {}, 'cache_creation_input_tokens')) ?? undefined,
            cache_read_input_tokens: asNumber(getField(usage ?? {}, 'cache_read_input_tokens')) ?? undefined,
            service_tier: asString(getField(usage ?? {}, 'service_tier')) ?? undefined
        } : undefined
    }
}

/** 处理 user 消息 */
const handleUserOutput: OutputHandler = (data, ctx) => {
    const uuid = asString(data.uuid) ?? ctx.messageId
    const parentUUID = asString(getField(data, 'parentUuid')) ?? null
    const isSidechain = Boolean(getField(data, 'isSidechain'))
    const message = isObject(data.message) ? data.message : null
    if (!message) return null

    const messageContent = message.content

    // Sidechain 消息
    if (isSidechain && typeof messageContent === 'string') {
        return {
            id: ctx.messageId,
            localId: ctx.localId,
            createdAt: ctx.createdAt,
            role: 'agent',
            isSidechain: true,
            // parentUUID 必须保留：tracer 靠它沿链归属 subagent 面板（root 靠 prompt 匹配，
            // 中段消息靠 parentUuid 回溯——丢失会走 tracer 兜底放行主线，泄漏成用户气泡）
            content: [{ type: 'sidechain', uuid, ...(parentUUID ? { parentUUID } : {}), prompt: messageContent }]
        }
    }
    // Sidechain 数组内容（agent prompt 以数组形式发送）
    if (isSidechain && Array.isArray(messageContent)) {
        const hasToolResult = messageContent.some(b => isObject(b) && b.type === 'tool_result')
        if (!hasToolResult) {
            const prompt = messageContent
                .filter((b): b is Record<string, unknown> & { type: string } => isObject(b) && b.type === 'text' && typeof b.text === 'string')
                .map(b => b.text as string)
                .join('\n')
            if (prompt) {
                return {
                    id: ctx.messageId,
                    localId: ctx.localId,
                    createdAt: ctx.createdAt,
                    role: 'agent',
                    isSidechain: true,
                    // 同上：parentUUID 供 tracer 沿链归属（如 MCP 截图反馈等 sidechain 中段消息）
                    content: [{ type: 'sidechain', uuid, ...(parentUUID ? { parentUUID } : {}), prompt }]
                }
            }
        }
    }

    // 简单字符串内容
    if (typeof messageContent === 'string') {
        const isSynthetic = isInterruptedSyntheticText(messageContent)
        return {
            id: ctx.messageId,
            localId: ctx.localId,
            createdAt: ctx.createdAt,
            role: 'user',
            isSidechain: false,
            content: { type: 'text', text: '', blocks: [{ type: 'text', text: messageContent }] },
            meta: ctx.meta,
            isSynthetic
        }
    }

    // 数组内容（tool_result 等）
    const blocks: NormalizedAgentContent[] = []
    let hasInterruptedText = false

    if (Array.isArray(messageContent)) {
        const rawToolUseResult = getField(data, 'tool_use_result')
        const toolResultCount = rawToolUseResult === undefined ? 0 : messageContent.filter(
            (block) => isObject(block) && block.type === 'tool_result',
        ).length
        let toolResultIndex = 0
        for (const block of messageContent) {
            if (!isObject(block) || typeof block.type !== 'string') continue
            if (block.type === 'text' && typeof block.text === 'string') {
                if (isInterruptedSyntheticText(block.text)) {
                    hasInterruptedText = true
                }
                blocks.push({ type: 'text', text: block.text, uuid, parentUUID })
                continue
            }
            if (block.type === 'tool_result') {
                // 合并结果按 tool_result 槽位一一对应；多结果无对应数组时不能把行级 ID 贴给任一调用。
                const index = toolResultIndex++
                const nativeResult = Array.isArray(rawToolUseResult)
                    ? (rawToolUseResult.length === toolResultCount ? rawToolUseResult[index] : undefined)
                    : (toolResultCount === 1 ? rawToolUseResult : undefined)
                const permissions = normalizeToolResultPermissions(block.permissions)

                // 指标、差异和投递信息都只读取对应调用的结构化回执。
                let agentMetrics: AgentMetrics | undefined
                if (isObject(nativeResult)) {
                    const tokens = asNumber(getField(nativeResult, 'totalTokens'))
                    const toolUses = asNumber(getField(nativeResult, 'totalToolUseCount'))
                    const durationMs = asNumber(getField(nativeResult, 'totalDurationMs'))
                    if (tokens || toolUses || durationMs) {
                        agentMetrics = { tokens: tokens ?? 0, toolUses: toolUses ?? 0, durationMs: durationMs ?? 0 }
                    }
                }

                const streams = readLocalShellStreams(nativeResult)
                const result = buildToolResultBlock(
                    block as Record<string, unknown>,
                    uuid,
                    parentUUID,
                    streams && { ...streams, diagnostic: asString(block.content) ?? '' },
                    permissions,
                    agentMetrics,
                    block.is_error ? undefined : extractStructuredPatches(nativeResult),
                )
                if (result) {
                    const sendMessageId = nativeResult && !result.is_error ? readNativeSendMessageId(nativeResult) : undefined
                    const changedFilePath = result.structuredPatch && isObject(nativeResult)
                        ? asString(getField(nativeResult, 'filePath')) || undefined
                        : undefined
                    const metadata = getField(data, 'tool_result_meta')
                    // 入参曾被替换但回执没确认实际路径，不能把差异挂在请求路径下。
                    if (result.structuredPatch && !changedFilePath && Array.isArray(metadata) && metadata.some(entry =>
                        isObject(entry) && entry.id === result.tool_use_id && getField(entry, 'input_changed') === true,
                    )) {
                        delete result.structuredPatch
                    }
                    blocks.push({ ...result, ...(changedFilePath && { changedFilePath }), ...(sendMessageId && { sendMessageId }) })
                }
            }
        }
    }

    return {
        id: ctx.messageId,
        localId: ctx.localId,
        createdAt: ctx.createdAt,
        role: 'agent',
        isSidechain,
        content: blocks,
        meta: ctx.meta,
        isSynthetic: Boolean(data.isSynthetic) || hasInterruptedText
    }
}

/** 处理 summary 消息 */
const handleSummaryOutput: OutputHandler = (data, ctx) => {
    if (typeof data.summary !== 'string') return null
    return {
        id: ctx.messageId,
        localId: ctx.localId,
        createdAt: ctx.createdAt,
        role: 'agent',
        isSidechain: false,
        content: [{ type: 'summary', summary: data.summary }],
        meta: ctx.meta
    }
}

/** 创建 event 消息的辅助函数 */
function createEventMessage(ctx: HandlerContext, content: AgentEvent, permissionDenials?: Extract<NormalizedMessage, { role: 'event' }>['permissionDenials']): NormalizedMessage {
    return {
        id: ctx.messageId,
        localId: ctx.localId,
        createdAt: ctx.createdAt,
        role: 'event',
        content,
        ...(permissionDenials?.length ? { permissionDenials } : {}),
        isSidechain: false,
        meta: ctx.meta
    }
}

/** 从嵌套错误对象里取面向用户的文本：formatted 优先，其次逐层 message */
function pickErrorText(error: unknown): string {
    if (typeof error === 'string') return error
    if (!isObject(error)) return ''
    const formatted = asString(error.formatted)
    if (formatted) return formatted
    const message = asString(error.message)
    if (message) return message
    return error.error ? pickErrorText(error.error) : ''
}

/** 逐层取错误类型 / 供应商码（CLI 的 error 对象可嵌 2-3 层） */
function pickErrorField(error: unknown, field: 'type' | 'code'): string | undefined {
    if (!isObject(error)) return undefined
    const direct = asString(error[field])
    if (direct) return direct
    return error.error ? pickErrorField(error.error, field) : undefined
}

/**
 * 归一化错误事件：分类结果随事件一起产出（渲染端不再重判）。
 * api_error / 历史 api_retry / result 错误走同一条路径。
 */
function buildNormalizedError(params: {
    input: ErrorInput
    attempt: number
    maxRetries: number
    retryInMs?: number
    source?: string
    raw: unknown
}): NormalizedErrorEvent {
    const { category, evidence } = classifyError(params.input)
    return {
        attempt: params.attempt,
        maxRetries: params.maxRetries,
        ...(params.input.status != null && { status: params.input.status }),
        ...(params.input.code && { code: params.input.code }),
        ...(params.input.errorType && { errorType: params.input.errorType }),
        message: params.input.message ?? '',
        isNetworkDown: params.input.isNetworkDown === true,
        ...(params.source && { source: params.source }),
        ...(params.retryInMs != null && { retryInMs: params.retryInMs }),
        category,
        evidence,
        raw: params.raw,
    }
}

/** 处理 system:api_retry 消息（历史载荷，归一成统一 error 事件） */
const handleApiRetryOutput: OutputHandler = (data, ctx) => {
    const status = asNumber(getField(data, 'errorStatus')) ?? undefined
    const message = asString(getField(data, 'error')) ?? ''
    const attempt = asNumber(getField(data, 'attempt'))
    const maxRetries = asNumber(getField(data, 'maxRetries'))
    const retryDelayMs = asNumber(getField(data, 'retryDelayMs'))
    return createEventMessage(ctx, {
        type: 'error',
        ...buildNormalizedError({
            input: { status: status ?? null, message },
            attempt: attempt ?? 0,
            maxRetries: maxRetries ?? 0,
            retryInMs: retryDelayMs ?? undefined,
            source: 'request_retry',
            raw: { attempt, maxRetries, retryDelayMs, errorStatus: status ?? null, error: message },
        }),
    })
}

/** 处理 system:api_error 消息 */
const handleApiErrorOutput: OutputHandler = (data, ctx) => {
    const error = data.error
    const status = isObject(error) ? (asNumber(error.status) ?? undefined) : undefined
    const message = pickErrorText(error)
    const input: ErrorInput = {
        status: status ?? null,
        code: pickErrorField(error, 'code') ?? null,
        errorType: pickErrorField(error, 'type') ?? null,
        message,
        isNetworkDown: isObject(error) && error.isNetworkDown === true,
    }
    return createEventMessage(ctx, {
        type: 'error',
        ...buildNormalizedError({
            input,
            attempt: asNumber(getField(data, 'retryAttempt')) ?? asNumber(getField(data, 'attempt')) ?? 0,
            maxRetries: asNumber(getField(data, 'maxRetries')) ?? 0,
            retryInMs: asNumber(getField(data, 'retryInMs')) ?? undefined,
            source: asString(getField(data, 'source')) ?? undefined,
            raw: error ?? data,
        }),
    })
}

/** 处理 system:turn_duration 消息 */
const handleTurnDurationOutput: OutputHandler = (data, ctx) => {
    return createEventMessage(ctx, {
        type: 'turn-duration',
        durationMs: asNumber(data.durationMs) ?? 0
    })
}

/** 处理 system:model_change 消息（mobi 合成的模型切换时间线事件；形状契约见 shared/modelChangeLine） */
const handleModelChangeOutput: OutputHandler = (data, ctx) => {
    const line = parseModelChangeLine(data)
    if (!line) return null
    return createEventMessage(ctx, { type: MODEL_CHANGE_EVENT_TYPE, model: line.model })
}

/** 处理 system:microcompact_boundary 消息 */
const handleMicrocompactBoundaryOutput: OutputHandler = (data, ctx) => {
    const metadata = isObject(data.microcompactMetadata) ? data.microcompactMetadata : null
    return createEventMessage(ctx, {
        type: 'microcompact',
        trigger: asString(metadata?.trigger) ?? 'auto',
        preTokens: asNumber(metadata?.preTokens) ?? 0,
        tokensSaved: asNumber(metadata?.tokensSaved) ?? 0
    })
}

/** 处理 system:compact_boundary 消息 */
const handleCompactBoundaryOutput: OutputHandler = (data, ctx) => {
    const metadata = isObject(data.compact_metadata) ? data.compact_metadata
        : isObject(data.compactMetadata) ? data.compactMetadata
        : null
    return createEventMessage(ctx, {
        type: 'compact',
        trigger: asString(metadata?.trigger) ?? 'auto',
        preTokens: asNumber(metadata?.pre_tokens) ?? asNumber(metadata?.preTokens) ?? 0,
        postTokens: asNumber(metadata?.post_tokens) ?? asNumber(metadata?.postTokens) ?? 0,
        durationMs: asNumber(metadata?.duration_ms) ?? asNumber(metadata?.durationMs) ?? 0
    })
}

const handleInformationalOutput: OutputHandler = (data, ctx) => {
    const presentation = interpretInformational(data)
    return presentation.placement === 'timeline'
        ? createEventMessage(ctx, { type: 'system-notice', notice: presentation.notice })
        : null
}

/** goal 状态 → goal-progress event（渲染零差异）。字段口径 shared 单源
 *  （GoalStatusSchema / parseGoalStatusAttachment），daemon 投影同口径。 */
const toGoalProgressEvent = (goal: GoalStatus, ctx: Parameters<OutputHandler>[1]) => {
    return createEventMessage(ctx, {
        type: 'goal-progress',
        met: goal.met,
        condition: goal.condition,
        ...(goal.reason !== undefined && { reason: goal.reason }),
        ...(goal.iterations !== undefined && { iterations: goal.iterations }),
        ...(goal.durationMs !== undefined && { durationMs: goal.durationMs }),
        ...(goal.tokens !== undefined && { tokens: goal.tokens }),
    })
}

/** 处理 goal_progress 消息（旧链路 CLI 自产合成消息，历史库存兼容）：
 *  字段在顶层且可能缺省，宽松归一（met 非 true 即 false / condition 缺省空串）后
 *  共用同一出口。冻结语义——存量随历史会话老化，不随 schema 演进加字段，消化完可整块删 */
const handleGoalProgressOutput: OutputHandler = (data, ctx) => {
    const reason = asString(data.reason)
    return toGoalProgressEvent({
        met: data.met === true,
        condition: asString(data.condition) ?? '',
        ...(reason !== null && { reason }),
        ...(typeof data.iterations === 'number' && { iterations: data.iterations }),
        ...(typeof data.durationMs === 'number' && { durationMs: data.durationMs }),
        ...(typeof data.tokens === 'number' && { tokens: data.tokens }),
    }, ctx)
}

/** 处理 attachment 行（transcript 原始行透传，mods-goal-channel 票 04）：
 *  goal_status 走 shared 严格解析（上游管道已按注册 schema 校验过一遍，此处失败
 *  即坏行，返回 null 不渲染）；未知 name 的 attachment 不渲染 */
const handleAttachmentOutput: OutputHandler = (data, ctx) => {
    const attachment = isObject(data.attachment) ? data.attachment : null
    if (!attachment || attachment.type !== 'goal_status') return null
    const goal = parseGoalStatusAttachment(attachment)
    return goal ? toGoalProgressEvent(goal, ctx) : null
}

/** 处理 system:task_progress 消息 */
const handleTaskProgressOutput: OutputHandler = (data, ctx) => {
    const toolUseId = asString(data.tool_use_id)
    if (!toolUseId) return null

    const usage = isObject(data.usage) ? data.usage : null
    // summary 仅在 agentProgressSummaries 开启时有值，否则用 description 兜底
    const summary = asString(data.summary) || asString(data.description) || undefined
    return createEventMessage(ctx, {
        type: 'agent-progress',
        toolUseId,
        metrics: {
            tokens: asNumber(getField(usage ?? {}, 'totalTokens')) ?? 0,
            toolUses: asNumber(getField(usage ?? {}, 'totalToolUseCount')) ?? 0,
            durationMs: asNumber(getField(usage ?? {}, 'totalDurationMs')) ?? 0,
        },
        ...(summary && { summary }),
    })
}

/** 处理 system:task_notification 消息 */
const handleTaskNotificationOutput: OutputHandler = (data, ctx) => {
    const toolUseId = asString(data.tool_use_id)
    if (!toolUseId) return null

    const usage = isObject(data.usage) ? data.usage : null
    const summary = asString(data.summary) || undefined
    return createEventMessage(ctx, {
        type: 'agent-progress',
        toolUseId,
        metrics: {
            tokens: asNumber(getField(usage ?? {}, 'totalTokens')) ?? 0,
            toolUses: asNumber(getField(usage ?? {}, 'totalToolUseCount')) ?? 0,
            durationMs: asNumber(getField(usage ?? {}, 'totalDurationMs')) ?? 0,
        },
        ...(summary && { summary }),
    })
}

/** 处理 system:task_started 消息（后台任务启动） */
const handleBgTaskStartedOutput: OutputHandler = (data, ctx) => {
    const taskId = asString(data.task_id)
    if (!taskId) return null
    return createEventMessage(ctx, {
        type: 'bg-task-started',
        taskId,
        toolUseId: asString(data.tool_use_id) ?? null,
        toolName: asString(data.subagent_type) ? 'Agent' : 'Bash',
        description: asString(data.description) ?? 'Background task',
        subagentType: asString(data.subagent_type) ?? undefined,
    })
}

/** 处理 system:task_updated 消息（后台任务状态更新） */
const handleBgTaskUpdatedOutput: OutputHandler = (data, ctx) => {
    const taskId = asString(data.task_id)
    if (!taskId) return null
    return createEventMessage(ctx, {
        type: 'bg-task-updated',
        taskId,
        patch: isObject(data.patch) ? data.patch as Record<string, unknown> : {},
    })
}

/** 配置损坏发生在执行轮次之前，独立成错误卡，不生成轮次概要。 */
function createInvalidConfigFileEvent(data: Record<string, unknown>, ctx: HandlerContext): NormalizedMessage {
    const details = getField(data, 'invalid_config_file')
    const file = isObject(details) ? details : {}
    const path = asString(file.path)
    const isGlobal = getField(file, 'is_global')
    const backupSearched = getField(file, 'backup_searched')
    const backupPath = asString(getField(file, 'backup_path'))
    const invalidConfigFile = {
        ...(path?.trim() && { path }),
        ...(typeof isGlobal === 'boolean' && { isGlobal }),
        ...(typeof backupSearched === 'boolean' && { backupSearched }),
        ...(backupPath?.trim() && { backupPath }),
    }
    const error = buildNormalizedError({
        input: { startupFailureReason: 'config_file_invalid' },
        attempt: 0,
        maxRetries: 0,
        // 原始错误可能含覆盖文件的命令。详情也只展示结构化诊断，不展示或生成命令。
        raw: { startup_failure_reason: 'config_file_invalid', invalid_config_file: invalidConfigFile },
    })
    return createEventMessage(ctx, { type: 'error', ...error, invalidConfigFile })
}

/** 处理 result 消息 */
const handleResultOutput: OutputHandler = (data, ctx) => {
    if (getField(data, 'startup_failure_reason') === 'config_file_invalid') {
        return createInvalidConfigFileEvent(data, ctx)
    }
    const subtype = asString(data.subtype)
    const terminalReason = asString(data.terminal_reason) ?? asString(data.terminalReason)
    const isError = Boolean(data.is_error)
    const numTurns = asNumber(data.num_turns) ?? asNumber(data.numTurns) ?? null
    const permissionDenials = readPermissionDenials(data)

    // 中断（aborted_* 判别跨端单源 @mobi/shared.isAbortedTerminalReason）
    const isAborted = isAbortedTerminalReason(terminalReason)

    // 提取耗时和 token 细分（result 消息携带完整 usage，CLI 已透传，无需额外采集）
    const durationMs = asNumber(data.duration_ms) ?? asNumber(data.durationMs) ?? 0
    const usage = isObject(data.usage) ? data.usage : null
    const inputTokens = usage ? (asNumber(getField(usage, 'input_tokens')) ?? 0) : 0
    const outputTokens = usage ? (asNumber(getField(usage, 'output_tokens')) ?? 0) : 0
    const cacheReadTokens = usage ? (asNumber(getField(usage, 'cache_read_input_tokens')) ?? undefined) : undefined
    const cacheCreationTokens = usage ? (asNumber(getField(usage, 'cache_creation_input_tokens')) ?? undefined) : undefined
    const tokens = inputTokens + outputTokens

    // 总输入（含缓存复用）与缓存命中率：口径单源在 core/lib/cacheHitRate（turn 概要与圆环
    // Popover 共用）。命中率仅在渠道确实上报了 cache 字段时才有意义，分母 0（本地命令）→ 不展示
    const totalInput = inputTokens + (cacheCreationTokens ?? 0) + (cacheReadTokens ?? 0)
    const cacheHitRate = calcCacheHitRate({ inputTokens, cacheCreationTokens, cacheReadTokens })

    // 成本 / 首 token / 模型（result 独有，assistant 无）
    const costUsd = asNumber(getField(data, 'total_cost_usd')) ?? undefined
    const ttftMs = asNumber(getField(data, 'ttft_ms')) ?? undefined
    const modelUsage = isObject(data.modelUsage) ? data.modelUsage : null
    // 取最后一个 key：modelUsage 按首次使用顺序累积，本轮中途切模型时含多个模型——
    // 最后加入的才是本轮结束时生效的模型。取第一个会把「刚切到新模型」的轮次仍标成旧模型
    const modelKeys = modelUsage ? Object.keys(modelUsage) : []
    const model = modelKeys.length > 0 ? modelKeys[modelKeys.length - 1] : undefined

    if (isAborted) {
        // CLI 批在中断 result 上附带的停止对账字段（stopKind/stillQueuedCount，下划线/驼峰双格式
        // 经 getField 兼容，对齐 terminal_reason 既有先例）；缺省不带——旧格式渲染与现状一致（spec §4.3）。
        // stillQueuedCount 须判 null（asNumber 缺字段返回 null 而非 undefined）：0 是合法计数，null 才是不带
        const stopKind = asString(getField(data, 'stop_kind'))
        const stillQueuedCount = asNumber(getField(data, 'still_queued_count'))
        return createEventMessage(ctx, {
            type: 'aborted', numTurns, durationMs, tokens,
            ...(stopKind ? { stopKind: stopKind as StopKind } : {}),
            ...(stillQueuedCount != null ? { stillQueuedCount } : {}),
        }, permissionDenials)
    }

    // SDK 的 result subtype 与模型停止原因是两个独立字段。
    const stopReason = asString(getField(data, 'stop_reason'))
    const stoppedWithoutCompleting = stopReason === 'refusal' || stopReason === 'max_tokens'
    let error: string | undefined
    let errorDetail: NormalizedErrorEvent | undefined
    if (stoppedWithoutCompleting || isError || subtype === 'error_during_execution' || subtype === 'error_max_turns') {
        const errors = Array.isArray(data.errors)
            ? (data.errors as unknown[]).filter((e): e is string => typeof e === 'string')
            : []
        // 拒绝或截断时 result 可能仍是已生成的正文，不把正文当诊断；其他错误保留原文（如 429）。
        const diagnostic = stoppedWithoutCompleting
            ? stopReason
            : asString(data.result) ?? (subtype && subtype !== 'success' ? subtype : 'unknown error')
        error = errors.length > 0 ? errors.join(', ') : diagnostic
        // result 错误与 api_error 同一条分类/卡片路径（票 05）
        errorDetail = buildNormalizedError({
            input: {
                resultSubtype: subtype,
                status: asNumber(getField(data, 'api_error_status')),
                message: error,
                stopReason,
            },
            attempt: 0,
            maxRetries: 0,
            raw: data,
        })
    }

    return createEventMessage(ctx, {
        type: 'turn-result',
        durationMs,
        tokens,
        numTurns,
        ...(ttftMs !== undefined && { ttftMs }),
        ...(costUsd !== undefined && { costUsd }),
        ...(inputTokens > 0 && { inputTokens, outputTokens }),
        ...(cacheReadTokens !== undefined && { cacheReadTokens }),
        ...(cacheCreationTokens !== undefined && { cacheCreationTokens }),
        ...(model !== undefined && { model }),
        ...(totalInput > 0 && { totalInputTokens: totalInput }),
        ...(cacheHitRate !== undefined && { cacheHitRate }),
        ...(error && { error }),
        ...(errorDetail && { errorDetail }),
    }, permissionDenials)
}

// ============================================================================
// 工具进度 / 摘要消息处理器
// ============================================================================

/**
 * 工具心跳的 parent_tool_use_id 指向被观测的调用，旧宿主可能误标为子链。
 * 心跳只更新当前时间线里已存在的匹配工具；hook 也可能引用该工具，但仍不消费。
 */
const handleToolProgressOutput: OutputHandler = (data, ctx) => {
    if (asString(getField(data, 'tool_use_id'))?.startsWith('hook-')) return null
    if (getField(data, 'heartbeat') !== true && getField(data, 'isSidechain')) return null
    const toolUseId = asString(getField(data, 'parent_tool_use_id'))
    if (!toolUseId) return null
    const elapsedSeconds = asNumber(getField(data, 'elapsed_time_seconds')) ?? 0
    const toolName = asString(getField(data, 'tool_name')) ?? 'Tool'
    const description = asString(getField(data, 'description'))?.trim()
    return createEventMessage(ctx, {
        type: 'tool-progress', toolUseId, elapsedSeconds, toolName,
        ...(description && { description }),
    })
}

/**
 * 处理 tool_use_summary 消息。
 * SDK 对一组工具的执行结果生成人话摘要，preceding_tool_use_ids 指向被总结的工具。
 * reducer 将 summary 挂到 preceding 列表最后一个工具卡片（视线落点）。
 * 字段一律走 getField，兼容 SDK snake_case / camelCase 两种下发格式（见 web/CLAUDE.md）。
 */
const handleToolUseSummaryOutput: OutputHandler = (data, ctx) => {
    const isSidechain = Boolean(getField(data, 'isSidechain'))
    if (isSidechain) return null
    const summary = asString(getField(data, 'summary'))
    if (!summary) return null
    const rawIds = getField(data, 'preceding_tool_use_ids')
    const toolUseIds = Array.isArray(rawIds)
        ? rawIds.filter((id): id is string => typeof id === 'string')
        : []
    if (toolUseIds.length === 0) return null
    return createEventMessage(ctx, { type: 'tool-use-summary', summary, toolUseIds })
}

// ============================================================================
// 处理器注册表
// ============================================================================

/** Output 消息处理器注册表，key 格式为 "type" 或 "type:subtype" */
const outputHandlers = new Map<string, OutputHandler>([
    ['assistant', handleAssistantOutput],
    ['user', handleUserOutput],
    ['summary', handleSummaryOutput],
    ['system:api_retry', handleApiRetryOutput],
    ['system:api_error', handleApiErrorOutput],
    ['system:turn_duration', handleTurnDurationOutput],
    [`system:${MODEL_CHANGE_SYSTEM_SUBTYPE}`, handleModelChangeOutput],
    ['system:microcompact_boundary', handleMicrocompactBoundaryOutput],
    ['system:compact_boundary', handleCompactBoundaryOutput],
    ['system:informational', handleInformationalOutput],
    ['system:permission_denied', (data, ctx) => {
        const toolUseId = readAutoDenial(data)
        return toolUseId ? {
            id: ctx.messageId,
            localId: ctx.localId,
            createdAt: ctx.createdAt,
            isSidechain: false,
            role: 'auto-review-denied',
            content: { toolUseId },
        } : null
    }],
    ['goal_progress', handleGoalProgressOutput],
    ['attachment', handleAttachmentOutput],
    ['system:task_progress', handleTaskProgressOutput],
    ['system:task_notification', handleTaskNotificationOutput],
    [`system:${TASK_DURATION_SYSTEM_SUBTYPE}`, (data, ctx) => {
        const timing = parseTaskDurationLine(data)
        return timing ? createEventMessage(ctx, { type: TASK_DURATION_EVENT_TYPE, ...timing }) : null
    }],
    [`system:${CROSS_SESSION_DELIVERY_SUBTYPE}`, (data, ctx) => {
        const receipt = parseCrossSessionDeliveryLine(data)
        return receipt ? {
            id: ctx.messageId,
            localId: ctx.localId,
            createdAt: ctx.createdAt,
            role: 'cross-session-delivery',
            isSidechain: false,
            content: receipt,
        } : null
    }],
    ['system:task_started', handleBgTaskStartedOutput],
    ['system:task_updated', handleBgTaskUpdatedOutput],
    ['tool_progress', handleToolProgressOutput],
    ['tool_use_summary', handleToolUseSummaryOutput],
    ['result', handleResultOutput],
])

// ============================================================================
// 导出函数
// ============================================================================

/**
 * SDK 打在 output 消息上的「非对话内容」合成标记：isMeta（meta 帧）与
 * isCompactSummary（compact 摘要帧）。过滤判据必须单点收口——
 * isSkippableAgentContent（预检）与 normalizeAgentRecord（normalize 主路径）
 * 都依赖它，各自手写一份会出现口径漂移。
 */
function hasSyntheticMarker(data: Record<string, unknown>): boolean {
    return Boolean(data.isMeta) || Boolean(data.isCompactSummary)
}

export function isSkippableAgentContent(content: unknown): boolean {
    if (!isObject(content) || content.type !== 'output') return false
    const data = isObject(content.data) ? content.data : null
    if (!data) return false
    if (hasSyntheticMarker(data)) return true
    return !isClaudeChatVisibleMessage({ type: data.type, subtype: data.subtype })
}

export function normalizeAgentRecord(
    messageId: string,
    localId: string | null,
    createdAt: number,
    content: unknown,
    meta?: MessageMeta
): NormalizedMessage | null {
    if (!isObject(content) || typeof content.type !== 'string') return null

    const ctx: HandlerContext = { messageId, localId, createdAt, meta }

    // 处理 output 类型消息
    if (content.type === 'output') {
        const data = isObject(content.data) ? content.data : null
        if (!data || typeof data.type !== 'string') return null

        // 跳过 meta/compact-summary 消息（判据单点见 hasSyntheticMarker）
        if (hasSyntheticMarker(data)) return null
        if (!isClaudeChatVisibleMessage({ type: data.type, subtype: data.subtype })) return null

        // 构建注册表 key，优先精确匹配 type:subtype，回退到 type
        const key = data.subtype ? `${data.type}:${data.subtype}` : data.type
        let handler = outputHandlers.get(key)

        // 如果精确匹配失败，尝试只用 type
        if (!handler && data.subtype) {
            handler = outputHandlers.get(data.type)
        }

        if (handler) {
            return handler(data as Record<string, unknown>, ctx)
        }

        // 未识别的消息类型
        console.warn('[normalizeAgent] 未识别的 output 消息类型:', key, { messageId, data })
        return null
    }

    // 处理 event 类型消息
    if (content.type === 'event') {
        const event = normalizeAgentEvent(content.data)
        if (!event) return null
        return createEventMessage(ctx, event)
    }

    return null
}
