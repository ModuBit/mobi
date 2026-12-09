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
 * WITHOUT WARRANTIES OR conditions of any kind, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import type { MessageStatus } from '@/core/data/api/types'
import { MODEL_CHANGE_EVENT_TYPE, TASK_DURATION_EVENT_TYPE } from '@mobi/shared'
import type { BackgroundTaskItem, CrossSessionDelivery, CrossSessionDeliveryStatus, CrossSessionMeta, TurnOrigin, WakeupSource, PermissionUpdate, StopKind, UserContentBlock, ContentBlock, NormalizedErrorEvent } from '@mobi/shared'

/** 消息元数据。
 *
 *  **跨会话来源**与**入站 turn 来源**两个维度是有类型的——形状单源在 shared 的
 *  `inboundOrigin.ts`。此前它们只活在 index signature 里，消费方只能 `as` 强转，连
 *  「这条是谁投的」都问不出类型。读取仍要走 `readCrossSessionOrigin` / `readTurnOrigin`
 *  （由它们做形状收窄），这里的字段是给类型检查用的声明，不替代那两个入口。 */
export type MessageMeta = {
    sentFrom?: string
    crossSession?: CrossSessionMeta['crossSession']
    fromSessionId?: CrossSessionMeta['fromSessionId']
    turnOrigin?: TurnOrigin
    [key: string]: unknown
}

export type UsageData = {
    input_tokens: number
    output_tokens: number
    cache_creation_input_tokens?: number
    cache_read_input_tokens?: number
    service_tier?: string
}

/** 待翻译文案：领域层只提供键和参数。 */
export interface I18nText {
    key: string
    params?: Record<string, unknown>
}

/** 聊天提示的通用内容，不携带原生通知类型或级别。 */
export type SystemNoticeContent = {
    tone: 'notice' | 'blocked'
    lines: readonly (readonly (string | I18nText | { code: string })[])[]
}

export type AgentEvent =
    | { type: 'switch'; mode: 'local' | 'remote' }
    | { type: 'message'; message: string }
    | { type: 'summary'; message: string }
    | { type: 'title-changed'; title: string }
    | { type: 'limit-reached'; endsAt: number }
    | { type: 'ready' }
    // 旧记录无法加载，在同一 Mobi 会话中转入新上下文；不同于用户主动 /clear。
    | { type: 'resume-history-unavailable' }
    // 统一错误事件：api_error / 历史 api_retry / result 错误都归一到这里（error-presentation 票 01）
    | ({ type: 'error' } & NormalizedErrorEvent)
    | { type: 'turn-duration'; durationMs: number }
    // 模型切换时间线（共享事件族契约见 shared/modelChangeLine）：model 为切换后的模型标识
    | { type: typeof MODEL_CHANGE_EVENT_TYPE; model: string }
    | { type: 'microcompact'; trigger: string; preTokens: number; tokensSaved: number }
    | { type: 'compact'; trigger: string; preTokens: number; postTokens: number; durationMs: number }
    // 压缩开始（手动 /compact 与自动压缩统一 started 信号，CLI 幂等收口后发出）
    | { type: 'compact-started' }
    | { type: 'compact-completed' }
    // CC 内建定时任务/循环自醒（wakeup-source spec）：CLI UserPromptSubmit hook 甄别后发出
    | { type: 'wakeup'; source: WakeupSource }
    // goal_progress：CLI 扫描 SDK ToolResult 原始 JSON 行提取的目标达成状态
    | { type: 'goal-progress'; met: boolean; condition: string; reason?: string; iterations?: number; durationMs?: number; tokens?: number }
    // aborted：CLI 批注入停止对账字段（缺省 = 旧格式，渲染与现状一致，spec §4.3）
    | { type: 'aborted'; numTurns: number | null; durationMs?: number; tokens?: number;
        stopKind?: StopKind; stillQueuedCount?: number }
    | { type: 'turn-result'; durationMs: number; tokens: number; error?: string;
        /** result 错误的分类结果（有 error 时必带）——渲染端直接画卡片，不重判 */
        errorDetail?: NormalizedErrorEvent;
        numTurns: number | null; ttftMs?: number; costUsd?: number;
        inputTokens?: number; outputTokens?: number;
        cacheReadTokens?: number; cacheCreationTokens?: number; model?: string;
        totalInputTokens?: number; cacheHitRate?: number }
    | { type: 'agent-progress'; toolUseId: string; metrics: AgentMetrics; summary?: string }
    | { type: typeof TASK_DURATION_EVENT_TYPE; toolUseId: string; durationMs: number }
    // 工具心跳按原调用关联，校准耗时并携带可选的运行描述。
    | { type: 'tool-progress'; toolUseId: string; elapsedSeconds: number; toolName: string; description?: string }
    // tool_use_summary：SDK 对一组工具执行结果的人话摘要，挂到对应工具卡片
    | { type: 'tool-use-summary'; summary: string; toolUseIds: string[] }
    // 后台任务事件
    | { type: 'bg-task-started'; taskId: string; toolUseId: string | null; toolName: 'Bash' | 'Agent' | 'Monitor'; description: string; subagentType?: string }
    | { type: 'bg-task-progress'; taskId: string; metrics: AgentMetrics; summary?: string }
    | { type: 'bg-task-completed'; taskId: string; status: 'completed' | 'failed' | 'stopped'; summary?: string; metrics?: AgentMetrics }
    | { type: 'bg-task-updated'; taskId: string; patch: Record<string, unknown> }
    // system-notice：原生 informational 解释后的聊天提示，不是存储协议事件。
    | { type: 'system-notice'; notice: SystemNoticeContent }
    | ({ type: string } & Record<string, unknown>)

/** 统一错误事件（判别成员；AgentEvent 末尾有 string 兜底成员，`type` 判别不足以收窄） */
export type ErrorEvent = Extract<AgentEvent, { type: 'error' }>

/** wakeup 事件（同上：string 兜底成员挡住判别收窄，渲染端经此取 source 档位） */
export type WakeupEvent = Extract<AgentEvent, { type: 'wakeup' }>

export type ToolResultPermission = {
    date: number
    result: 'approved' | 'denied'
    mode?: string
    allowedTools?: string[]
    decision?: 'approved' | 'approved_for_session' | 'denied' | 'abort'
}

/** Agent 工具执行的实时指标 */
export type AgentMetrics = {
    tokens: number
    toolUses: number
    durationMs: number
}

/** 面板补齐工具锚点；后台标志仍允许旧客户端存量数据缺省。其余字段直接消费 shared 契约。 */
export type BackgroundTask = Omit<BackgroundTaskItem, 'toolUseId' | 'isBackground'> & {
    toolUseId: string | null
    isBackground?: boolean
}

export type ToolUse = {
    type: 'tool-call'
    id: string
    name: string
    input: unknown
    description: string | null
    uuid: string
    parentUUID: string | null
}

/**
 * Claude Code 原生 unified diff patch（Edit/MultiEdit/Write 的 tool_use_result.structuredPatch）
 * lines 为 unified 前缀（' ' context / '-' 删除 / '+' 新增）+ 原行内容（前缀后无分隔空格，已实证）
 */
export type StructuredPatch = {
    oldStart: number
    oldLines: number
    newStart: number
    newLines: number
    lines: string[]
}

export type ToolResult = {
    type: 'tool-result'
    tool_use_id: string
    content: unknown
    is_error: boolean
    uuid: string
    parentUUID: string | null
    permissions?: ToolResultPermission
    /** Agent 工具的完成指标（来自 tool_use_result） */
    agentMetrics?: AgentMetrics
    /** Edit/MultiEdit/Write 的原生 diff patch（来自 tool_use_result.structuredPatch，携带文件真实行号） */
    structuredPatch?: StructuredPatch[]
    /** 原生回执确认的变更路径，可能不同于工具最初提交的路径。 */
    changedFilePath?: string
    /** 原生 SDK 结构化成功结果中的候选消息 ID；必须按 tool_use_id 核对原调用名。 */
    sendMessageId?: string
}

export type NormalizedAgentContent =
    | {
        type: 'text'
        text: string
        uuid: string
        parentUUID: string | null
    }
    | {
        type: 'reasoning'
        text: string
        uuid: string
        parentUUID: string | null
        /** thinking 块流式生成耗时（content_block_start→stop 的 wall clock 差）；仅 remote 有 */
        durationMs?: number
        /** thinking 块是否已收到 content_block_stop（思考完成）；仅 remote 有 */
        done?: boolean
    }
    | ToolUse
    | ToolResult
    | { type: 'summary'; summary: string }
    | { type: 'sidechain'; uuid: string; prompt: string; /** 消息自身的 parentUuid（sidechain 中段消息靠它沿链归属）；root 消息恒缺省（其 parentUuid 指向主线，不可用于回溯） */ parentUUID?: string }

export type AutoReviewStatus = 'denied' | 'unchecked'

/** 回合终态中已辨认的权限拒绝条目；无检查标记不等于明确拒绝。 */
export type PermissionDenialEvidence = { toolUseId: string; unchecked: boolean }

export type NormalizedMessage = ({
    role: 'user'
    /** text 恒为 ''（占位保持判别式）；blocks 为归一后的唯一数据源 */
    content: { type: 'text'; text: string; blocks: UserContentBlock[] }
} | {
    role: 'agent'
    content: NormalizedAgentContent[]
    /** assistant 正文在流完成前被 interrupt/abort 截断（spec D6：渲染「已截断」中性标注） */
    aborted?: boolean
} | {
    role: 'event'
    content: AgentEvent
    /** 只由原生 result 提取；不属于回合呈现，也不参与回合错误判定。 */
    permissionDenials?: readonly PermissionDenialEvidence[]
} | {
    /** 原生分类器明确拒绝的证据，只供工具行投影。 */
    role: 'auto-review-denied'
    content: { toolUseId: string }
} | {
    /** 只由可信系统输出归一化；用于附注原工具卡，不参与事件渲染。 */
    role: 'cross-session-delivery'
    content: CrossSessionDelivery
} | {
    /** mobi 注入的自定义消息（ADR 0002）：content = 统一 block 词汇表归一后的数组（全词汇通道） */
    role: 'custom'
    content: ContentBlock[]
}) & {
    id: string
    localId: string | null
    createdAt: number
    isSidechain: boolean
    meta?: MessageMeta
    usage?: UsageData
    status?: MessageStatus
    originalText?: string
    /** 非用户主动输入的消息（如 SDK 自动生成的中断消息），渲染时使用柔和样式 */
    isSynthetic?: boolean
    /** 流式快照消息（未落库，daemon 直接透传） */
    snapshot?: boolean
    /** user 消息的官方发送 uuid（落库 metadata.nativeId = SDKUserMessage.uuid，票 03）；
     *  仅 user 角色携带 */
    nativeId?: string
    /** agent 消息的官方回戳（SDK assistant 帧 user_message_uuid，票 03）；仅 agent 角色携带 */
    userMessageUuid?: string
    /** Anthropic 分配的 message.id（snapshot 与 full 共享，双保险第二道按 (messageId, type) 去重的键） */
    messageId?: string
    /**
     * assistant 消息实际使用的模型（SDK assistant 帧 message.model，如 deepseek-flash）。
     * 仅 agent 角色携带；reducer 用它为同轮 turn-result 标注模型——result 的 modelUsage
     * 是**会话累计**统计（含切模型前的旧模型条目），无法直接回答「本轮用了什么」。
     */
    model?: string
}

export type ToolPermission = {
    id: string
    status: 'pending' | 'approved' | 'denied' | 'canceled'
    reason?: string
    mode?: string
    allowedTools?: string[]
    suggestions?: PermissionUpdate[]
    decision?: 'approved' | 'approved_for_session' | 'denied' | 'abort'
    answers?: Record<string, string[]> | Record<string, { answers: string[] }>
    date?: number
    createdAt?: number | null
    completedAt?: number | null
}

export type ChatToolCall = {
    id: string
    name: string
    state: 'pending' | 'running' | 'completed' | 'error'
    input: unknown
    createdAt: number
    startedAt: number | null
    completedAt: number | null
    description: string | null
    /** SDK 确认的此次执行最终耗时；不等于卡片存活时长或整轮耗时。 */
    executionDurationMs?: number
    /** 原生 SendMessage 投递，不代表对方已读。 */
    crossSessionDeliveryStatus?: 'inbox' | CrossSessionDeliveryStatus
    /** 失败工具的 Auto 审查结论，不改变工具执行或审批状态。 */
    autoReviewStatus?: AutoReviewStatus
    /** 工具心跳的运行文案，与原调用描述和 Agent 阶段摘要分开。 */
    runningDescription?: string
    result?: unknown
    permission?: ToolPermission
    agentMetrics?: AgentMetrics
    /** Edit/MultiEdit/Write 的原生 diff patch（来自 tool-result，携带文件真实行号） */
    structuredPatch?: StructuredPatch[]
    /** 原生回执确认的变更路径，可能不同于工具最初提交的路径。 */
    changedFilePath?: string
    agentSummary?: string
    /** SDK tool_use_summary 挂载的工具组摘要（区别于 subagent 专用的 agentSummary） */
    summary?: string
}

export type UserTextBlock = {
    kind: 'user-text'
    id: string
    localId: string | null
    createdAt: number
    /** 归一后的 block 数组——下游唯一形态（渲染/预览/回填皆由此派生） */
    blocks: UserContentBlock[]
    status?: MessageStatus
    originalText?: string
    meta?: MessageMeta
    /** 非用户主动输入的消息（如 SDK 自动生成的中断消息），渲染时使用柔和样式 */
    isSynthetic?: boolean
    /** 官方发送 uuid（落库 metadata.nativeId = SDKUserMessage.uuid）：批注配对的
     *  uuid 命中键（spec quote-protocol-unification 票 03）；缺省 = 未绑定，只参与线性推导 */
    nativeId?: string
}

export type AgentTextBlock = {
    kind: 'agent-text'
    id: string
    localId: string | null
    createdAt: number
    text: string
    meta?: MessageMeta
    /** 非用户主动输入的消息（如 SDK 自动生成的中断消息），渲染时使用柔和样式 */
    isSynthetic?: boolean
    /** 是否正在流式输出 */
    isStreaming?: boolean
    /** 是否为流式 snapshot（snapshot 字段由 daemon 透传，尚未落库） */
    isSnapshot?: boolean
    /** 源 assistant 消息被截断（spec D6）：该块为消息内最后一个 text 块时渲染「已截断」中性标注 */
    aborted?: boolean
    /** 官方回戳（SDK 帧 user_message_uuid = 本 turn 回答的那条 user 消息 uuid）：
     *  批注配对 uuid 命中优先（票 03）；缺省 = 本帧未回戳，配对层继承/线性兜底 */
    userMessageUuid?: string
}

export type AgentReasoningBlock = {
    kind: 'agent-reasoning'
    id: string
    localId: string | null
    createdAt: number
    text: string
    meta?: MessageMeta
    /** 是否正在流式输出 */
    isStreaming?: boolean
    /** 是否为流式 snapshot（snapshot 字段由 daemon 透传，尚未落库） */
    isSnapshot?: boolean
    /** thinking 块流式生成耗时（ms）；仅 remote 有，local/历史消息为 undefined → 不展示时长 */
    durationMs?: number
    /** thinking 块是否已收到 content_block_stop（思考完成）；仅 remote 有 */
    done?: boolean
    /** 官方回戳（同 AgentTextBlock）：turn 首帧常是 thinking-only 消息——配对层的
     *  回戳继承以此为源（票 03），本块自身不是配对目标 */
    userMessageUuid?: string
}

export type CliOutputBlock = {
    kind: 'cli-output'
    id: string
    localId: string | null
    createdAt: number
    text: string
    source: 'user' | 'assistant'
    meta?: MessageMeta
}

/** Compact 总结消息块 */
export type CompactSummaryBlock = {
    kind: 'compact-summary'
    id: string
    localId: string | null
    createdAt: number
    text: string
    /** 压缩前 token 数 */
    preTokens: number
    /** 压缩后 token 数 */
    postTokens: number
    /** 压缩耗时（毫秒） */
    durationMs: number
    meta?: MessageMeta
}

/** 事件渲染提示，由 reducer 层设置，渲染层只负责执行 */
export type EventDisplay = {
    /** 内容对齐方式 */
    align?: 'left' | 'center' | 'right'
    /** 颜色主题 */
    color?: 'default' | 'secondary' | 'error' | 'warning' | 'success'
    /** 是否保留内边距，默认 true */
    padding?: boolean
}

export type AgentEventBlock = {
    kind: 'agent-event'
    id: string
    createdAt: number
    event: AgentEvent
    meta?: MessageMeta
    /** 渲染提示 */
    display?: EventDisplay
}

export type ToolCallBlock = {
    kind: 'tool-call'
    id: string
    localId: string | null
    createdAt: number
    tool: ChatToolCall
    children: ChatBlock[]
    meta?: MessageMeta
}

/**
 * 自定义消息块（ADR 0002）：daemon/mobi 注入的非 CC 消息（首期为 fork 溯源「fork 自会话 xxx」）。
 * blocks 为统一词汇表（text/image/document/quote）数组——unknown block 已在归一层
 * （normalizeContentBlocks）剔除；渲染层按 block.type 分发（见 blocks/CustomBlock.tsx），
 * 未注册项跳过不渲染。内部动作不走 block：文本中的 mobi:// 动作链接由 Markdown
 * 链接拦截层分发（ADR 0003，见 ui/ActionLink.tsx）。
 */
export type CustomBlock = {
    kind: 'custom'
    id: string
    localId: string | null
    createdAt: number
    blocks: ContentBlock[]
    meta?: MessageMeta
}

/** 进入聊天时间线的系统提示块。 */
export type SystemNoticeBlock = SystemNoticeContent & {
    kind: 'system-notice'
    id: string
    createdAt: number
    meta?: MessageMeta
}

export type ChatBlock = UserTextBlock | AgentTextBlock | AgentReasoningBlock | CliOutputBlock | CompactSummaryBlock | ToolCallBlock | AgentEventBlock | CustomBlock | SystemNoticeBlock
