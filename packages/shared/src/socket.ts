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

import { z } from 'zod'
import type { PermissionMode, EffortLevel } from './modes'
import type { MessageCategory } from './messageClassification'
import type { MessageFact } from './messages'
import type { CrossSessionOrigin } from './inboundOrigin'
import type { CacheStatus, ContextUsage, FastModeDisabledReason, FastModeState, ModelInfo, SnapshotDeltaFrame, UiCommandAction, WakeupSource } from './schemas'
import type { UserContentBlock, UserMessageContent } from './userContentSchema'
import type { SessionAttachConfig } from './sessionConfig'

export type SocketErrorReason = 'namespace-missing' | 'access-denied' | 'not-found'

/** mobi 内置 MCP server 名（工具全名 = mcp__<server>__<tool>；server 拆分见 cli sessionTransports，
 *  web 渲染层匹配当前工具全名时从这里派生，历史落库名除外） */
export const MOBI_APPS_SERVER_NAME = 'mobi-apps'
export const MOBI_CORE_SERVER_NAME = 'mobi-core'

/** UI 命令回执（sendUiCommand 的 ack 载荷） */
export type UiCommandAck = {
    delivered: boolean
    reason?: string
}

/**
 * B 类（agent 会话操作）的失败原因。
 *
 * 与 SocketErrorReason 同源，另加两类**组装/入参**故障——这两类是编程错误而非
 * 访问问题，消费方不该把它们与"没权限"混为一谈。
 */
export type AgentOpFailureReason =
    | SocketErrorReason
    | 'invalid-payload'
    | 'handler-misconfigured'

/** 在线机器摘要（agent 视角）与 list_machines 回执已随 machine 概念移除退场
 *  （remove-machine 301）——单机世界 daemon 即宿主，agent 无需挑机器 */

/**
 * list_sessions 的 status 三档。
 *
 * **默认 ACTIVE**：agent 要派活就得找活着的会话——未激活的进程已经不在了，
 * 发消息必然失败。INACTIVE 存在的意义是让 agent 能区分「没有这个会话」与
 * 「有，但它没在跑」，而不是拿它当派活目标。
 */
export type AgentSessionStatus = 'ACTIVE' | 'INACTIVE' | 'ALL'

/** 会话摘要（agent 视角：够它挑出派活目标，不含 UI 呈现用的进度类字段） */
export type AgentSessionSummary = {
    sessionId: string
    /** 人写的标题。可能缺失、可能重名、**且会变**——只作展示，绝不当 id 用 */
    name?: string
    /** 会话摘要（目前主要由 change_title 写入），信息量弱，只作辅助匹配 */
    summary?: string
    /** 归属工作区（null = 游离） */
    workspaceId: string | null
    /** 工作目录。metadata 解析失败时缺省（不填假值） */
    path?: string
    /** 该会话的 CLI 进程是否还活着（daemon 内存态，非落库字段） */
    active: boolean
    /** 此刻是否有 turn 在跑 */
    running: boolean
    updatedAt: number
    /** 模型（来自 runtimeState，缺省 = 尚未上报） */
    model?: string
    pinned: boolean
}

/** list sessions 回执。判别联合而非可选字段：成功分支必带清单，
 *  消费方无需对 sessions 判空（与 UiCommandAck 的 delivered+reason? 形态不同，
 *  因为这里没有"成功但结果为空"与"失败"的语义混淆空间）。 */
export type AgentSessionsAck =
    | { ok: true; sessions: AgentSessionSummary[] }
    | { ok: false; reason: AgentOpFailureReason }

/**
 * list_sessions 的 limit 默认值与上限。
 *
 * 放协议层而不是 daemon 侧：工具 schema（给模型的契约）与 daemon 侧截断规则必须同源，
 * 各写一份必然漂移——模型看到的上限与真正生效的上限对不上是最难查的那类 bug。
 */
export const AGENT_SESSIONS_DEFAULT_LIMIT = 20
export const AGENT_SESSIONS_MAX_LIMIT = 50

/** createSessionForAgent 入参 */
export type AgentCreateSessionRequest = {
    sid: string
    /** 绝对路径，daemon 本机解析。目录不存在时创建（既有 spawn 语义） */
    directory: string
    workspaceId?: string
    model?: string
    effort?: EffortLevel
    /** 快速模式预设（创建时携带）：flag 层注入，不写 settings 文件 */
    fastMode?: boolean
    permissionMode?: PermissionMode
    /**
     * 会话标题（可选，与 Web 侧改名的上限同规则）。
     *
     * **是初始名字，不是最终名字**：新会话的 agent 一旦自己 `change_title` 就会覆盖它——
     * 那是更懂上下文的一方在命名，本来就该覆盖。它的价值在于「刚建出来、还没人自我命名」
     * 的那段时间里认得出这个会话（很多会话永远不会自我命名）。
     */
    title?: string
    /**
     * 是否等新会话**能收消息**再返回（默认 `true`）。
     *
     * 默认等，是因为 `create_session` 的语义是「建完即可用」：拿到 id 立刻投递是常规动作，
     * 不该靠「它想一轮要好几秒」这个巧合兜住——spawn 回执到输入通道接通实测差 134–549ms。
     *
     * 传 `false` 就是旧语义（spawn 回执即返回），只在**明确知道接下来不会马上投递**时才用。
     * 超时预算固定在 daemon 侧、不在这里暴露：签名上多一个旋钮就是多一个会被填错的地方。
     */
    waitForReady?: boolean
}

/**
 * 建完的那一刻，新会话**能不能收消息**。三种都是「建好了」，差别只在就绪与否与是否查过。
 *
 * 它不是成败，所以不叫 ready/failed：等不到**不判失败**——会话确实建好了、进程在跑，
 * 只是输入通道还没接上。为此判失败会逼 agent 再建一个，正是「一物两建」要避免的。
 */
export type AgentCreateSessionReadiness =
    /** 返回前已确认能收，直接投递是安全的 */
    | 'ready'
    /** 等满固定预算仍没等到：会话在，但此刻投递可能落空 */
    | 'not-ready'
    /** 没等（`waitForReady: false`）。**不是「不能收」**——daemon 没有这个事实 */
    | 'not-checked'

/**
 * create_session 回执。
 *
 * 失败用**自由文本**而非 AgentOpFailureReason 码：建会话的失败来自上游且是开放集合
 * （目录建不出来 / 进程起来即退 / 超时 / 工作区归属不符），每种都会被翻译成一句
 * 给人看的话。与 D15 的 per-target `error` 同口径——码在这里没有消费方。
 */
export type AgentCreateSessionAck =
    | {
        ok: true
        sessionId: string
        readiness: AgentCreateSessionReadiness
        /**
         * 建成了、但有件事得让 agent 知道（目前唯一来源：请求的模型不在宿主模型清单里，
         * 已回落默认模型）。**不是失败**——会话已经存在，只是与入参有一处出入。
         */
        notice?: string
    }
    | { ok: false; error: string }

/**
 * listModelsForAgent 回执（工具 `list_models`）。
 *
 * 失败用自由文本而非 reason 码，理由与 AgentCreateSessionAck 同：探测失败是开放集合
 *（超时 / 空清单 / 端点异常），每种都翻译成一句能行动的话——码在这里没有消费方。
 */
export type AgentListModelsAck =
    | { ok: true; models: ModelInfo[] }
    | { ok: false; error: string }

/** send_message_to_session 入参 */
export type AgentSendMessageRequest = {
    sid: string
    /** 目标会话 id（至少 1 个）。扇出逐条独立，不做事务——投递一旦发生就收不回来 */
    targets: string[]
    /** 与 Web composer 同形的内容三形态（裸 string / 单 block / block 数组） */
    content: UserMessageContent
}

/**
 * 单个目标的投递结果。
 *
 * 失败用**自由文本**而非 AgentOpFailureReason 码，理由与 AgentCreateSessionAck 同：
 * 失败来自上游且是开放集合，每种都翻译成一句给人看的话，码在这里没有消费方。
 * 内容类失败（本期只支持文本）对**每个目标**都产出同一条错误——它表达的是
 * 「这条消息投不出去」，而不是「这个目标有问题」，但结果形状不为它另开分支。
 */
export type AgentSendMessageTargetResult = {
    sessionId: string
    ok: boolean
    error?: string
}

/**
 * send_message_to_session 回执。
 *
 * 顶层 ok:false 只留给「一整个请求都没进入扇出」的情况（入参形状、鉴权、装配），
 * 与 list/create 同口径；一旦进入扇出，成败一律逐条体现，顶层恒 ok:true。
 */
export type AgentSendMessageAck =
    | { ok: true; results: AgentSendMessageTargetResult[] }
    | { ok: false; reason: AgentOpFailureReason }

/**
 * 一条待投递/已投递的跨会话消息（daemon 侧编排的载荷，也是 push-agent-message RPC 的载荷）。
 *
 * 传的是**归一后的 blocks**，不是渲染好的文本，也不含信封：信封的插入与
 * blocks→payload 转换都在**目标 CLI** 侧做（那一步是 Web 用户消息在跑的同一个函数）。
 * 三个标识由 daemon 解析/预生成后带下去——CLI 没有别的会话的信息，反查不了。
 */
export type AgentMessageDelivery = {
    /** 归一后的内容块（信封不在其中；CLI 在转换前把信封以首尾两个 text block 插在它外面） */
    blocks: UserContentBlock[]
    /** 信封的 message-id，兼作落库行的 localId（daemon 预生成，投递前就确定，不必等落库） */
    messageId: string
    /** 信封 from-name。类型取自 `CrossSessionOrigin`——发送方身份的 concept 在
     *  `inboundOrigin.ts`，此处是它的 RPC 形态 */
    fromName: CrossSessionOrigin['fromName']
    /** 信封 from-session-id；收件方据此回信。**mobi 自发投递这一路恒有 id**，故把 concept 里
     *  可空的取值收窄为非空。
     *
     *  字段保持**平铺**而不是嵌成一个 origin 对象：这是 daemon↔CLI 的 wire 形状，改布局会让旧 CLI
     *  的 `parseAgentMessagePush` 解析失败（它判 null 并把消息报成「拒收」），故只收形状的类型来源，
     *  不动布局 */
    fromSessionId: NonNullable<CrossSessionOrigin['fromSessionId']>
}

/**
 * push-agent-message RPC 回执（CLI → daemon）。
 *
 * 失败**不抛错**：抛错会把这条回执变成连接故障（daemon 只能报「目标会话不可达」），
 * 而 handler 其实跑了、只是没收下（input stream 已关 / 没接上）。与 spawn 回执的
 * `{ type: 'error' }` 同一路数——出站 RPC 的失败用返回值表达，异常留给传输层。
 */
export type AgentMessagePushResult =
    | { status: 'delivered' }
    | { status: 'rejected'; reason: string }

export const TerminalOpenPayloadSchema = z.object({
    sessionId: z.string().min(1),
    terminalId: z.string().min(1),
    cols: z.number().int().positive(),
    rows: z.number().int().positive()
})

export type TerminalOpenPayload = z.infer<typeof TerminalOpenPayloadSchema>

export const TerminalWritePayloadSchema = z.object({
    sessionId: z.string().min(1),
    terminalId: z.string().min(1),
    data: z.string()
})

export type TerminalWritePayload = z.infer<typeof TerminalWritePayloadSchema>

export const TerminalResizePayloadSchema = z.object({
    sessionId: z.string().min(1),
    terminalId: z.string().min(1),
    cols: z.number().int().positive(),
    rows: z.number().int().positive()
})

export type TerminalResizePayload = z.infer<typeof TerminalResizePayloadSchema>

export const TerminalClosePayloadSchema = z.object({
    sessionId: z.string().min(1),
    terminalId: z.string().min(1)
})

export type TerminalClosePayload = z.infer<typeof TerminalClosePayloadSchema>

export const TerminalReadyPayloadSchema = z.object({
    sessionId: z.string().min(1),
    terminalId: z.string().min(1)
})

export type TerminalReadyPayload = z.infer<typeof TerminalReadyPayloadSchema>

export const TerminalOutputPayloadSchema = z.object({
    sessionId: z.string().min(1),
    terminalId: z.string().min(1),
    data: z.string()
})

export type TerminalOutputPayload = z.infer<typeof TerminalOutputPayloadSchema>

export const TerminalExitPayloadSchema = z.object({
    sessionId: z.string().min(1),
    terminalId: z.string().min(1),
    code: z.number().int().nullable(),
    signal: z.string().nullable()
})

export type TerminalExitPayload = z.infer<typeof TerminalExitPayloadSchema>

export const TerminalErrorPayloadSchema = z.object({
    sessionId: z.string().min(1),
    terminalId: z.string().min(1),
    message: z.string(),
    /** 结构化错误码（dormancy：session_waking = 会话休眠唤醒中，web 据此自动重试 create） */
    code: z.literal('session_waking').optional()
})

export type TerminalErrorPayload = z.infer<typeof TerminalErrorPayloadSchema>

export const UpdateNewMessageBodySchema = z.object({
    t: z.literal('new-message'),
    sid: z.string(),
    message: z.object({
        id: z.string(),
        seq: z.number(),
        createdAt: z.number(),
        localId: z.string().nullable().optional(),
        content: z.unknown()
    }),
    /** 补写回填标记（daemon attach 路径）：与 SSE 侧 SyncEventSchema message-received 的
     *  backfill 同义——标识历史行重播而非新消息，消费方据此只 merge 不 append */
    backfill: z.boolean().optional()
})

const UpdateSessionBodySchema = z.object({
    t: z.literal('update-session'),
    sid: z.string(),
    metadata: z.object({
        version: z.number(),
        value: z.unknown()
    }).nullable(),
    agentState: z.object({
        version: z.number(),
        value: z.unknown().nullable()
    }).nullable()
})

export const UpdateSchema = z.object({
    id: z.string(),
    seq: z.number(),
    body: z.union([UpdateNewMessageBodySchema, UpdateSessionBodySchema]),
    createdAt: z.number()
})

export type Update = z.infer<typeof UpdateSchema>

export interface ServerToClientEvents {
    /** 严格恢复：在附着补投之前交付该时刻的权威配置。 */
    'session-attach-config': (config: SessionAttachConfig) => void
    /** daemon→CLI 会话推送（session room）：new-message / update-session 两种 body，按 body.t 判别 */
    'session-update': (data: Update) => void
    'rpc-request': (data: { method: string; params: unknown }, callback: (response: unknown) => void) => void
    'terminal:open': (data: TerminalOpenPayload) => void
    'terminal:write': (data: TerminalWritePayload) => void
    'terminal:resize': (data: TerminalResizePayload) => void
    'terminal:close': (data: TerminalClosePayload) => void
    error: (data: { message: string; code?: SocketErrorReason; scope?: 'session'; id?: string }) => void
}

/** 消息的上游 native 事实（rewind 锚点）——nativeId 为 transcript 消息 uuid；nativeSessionId 为所属
 * 上游 session uuid（新会话首批用户消息 push 时可能未知，可空，待 attach 补写） */
export interface NativeMessageMetadata {
    nativeId?: string
    nativeSessionId?: string
    /** CC 接收确认时刻（isReplay 回显落点）；缺省 = 未确认（不可 rewind） */
    nativeAckAt?: number
    /** command_lifecycle 终态的 terminal_reason（开放透传，web 只解释已知 key，spec §7.6） */
    terminalReason?: string
}

export interface ClientToServerEvents {
    /** 临时敏感信息申请与查询只传元数据；原文不经过会话 socket。 */
    'temporary-secret': (data: unknown, ack: (response: unknown) => void) => void
    /** CLI→daemon 会话消息落库主通道（agent output / agent event / snapshot 透传，按 content 判别） */
    'session-message': (data: {
        sid: string
        message: unknown
        localId?: string
        metadata?: NativeMessageMetadata
        snapshot?: boolean
        /** 全量帧的 rev 标记（delta 协议）：新 CLI 携带，缺省 = legacy 全量（老协议直通） */
        frame?: { rev: number; baseRev: null }
        /** 增量帧（delta 协议）：携带时 message 字段缺省，daemon 走拼接器路径。
         *  同时携带 snapshot:true——老 daemon（无 delta 分支）至少按快照透传处理而非误落库
         *  （混版本防 transcript 污染）；新 daemon 分支顺序 snapshotDelta 优先，不受影响 */
        snapshotDelta?: SnapshotDeltaFrame
        category?: MessageCategory
        /** 审查卡位置声明（turn-diff 卡等 CLI 合成消息）：值为**归属 result 行**的 nativeId
         *  ——daemon 据此把落库 position_at 定为该 result 行之前（-1ms，CLI 锚定具体行不找
         *  「最新」），恒早于 queue 投喂的 position 地板（MAX+1），queue 立即投喂场景卡片
         *  不输给下一轮用户气泡。老 daemon 忽略 */
        positionBeforeResultId?: string
    }) => void
    /** snapshot 流结束信号（delta 协议）：full message 已持久化，daemon 据此精确清理该流缓存
     *  （full 的 localId 与流的 sdkUuid 不同，daemon 无法自行映射）。老 daemon 无此 handler，静默忽略 */
    'snapshot-stream-end': (data: {
        sid: string
        /** 流式 snapshot 的 localId（message_start 的 sdkUuid） */
        localId: string
    }) => void
    'session-alive': (data: {
        sid: string
        time: number
        running: boolean
        /** @deprecated 会话驱动模式。local 已退场（tui-fork 票 07），新会话恒报 remote */
        mode?: 'local' | 'remote'
        permissionMode?: PermissionMode
        model?: string | null
        effort?: EffortLevel
        /** 当前 output style：随 keep-alive 上报，daemon 落 runtimeState.outputStyle 供 resume 回放 */
        outputStyle?: string
        /** 快速模式开关（随 keep-alive 上报，daemon 落 runtimeState.fastMode） */
        fastMode?: boolean
    }) => void
    // ack 制：CLI 关 socket 前等回执，裸 emit + 立即 close 会把事件丢在本地缓冲
    // （daemon 收不到 → active 永久悬挂，2026-09-30 事故）
    'session-end': (data: { sid: string; time: number }, ack: (response: { ok: boolean }) => void) => void
    'update-metadata': (data: { sid: string; expectedVersion: number; metadata: unknown }, cb: (answer: {
        result: 'error'
        reason?: SocketErrorReason
    } | {
        result: 'version-mismatch'
        version: number
        metadata: unknown | null
    } | {
        result: 'success'
        version: number
        metadata: unknown | null
    }) => void) => void
    'update-state': (data: { sid: string; expectedVersion: number; agentState: unknown | null }, cb: (answer: {
        result: 'error'
        reason?: SocketErrorReason
    } | {
        result: 'version-mismatch'
        version: number
        agentState: unknown | null
    } | {
        result: 'success'
        version: number
        agentState: unknown | null
    }) => void) => void
    'rpc-register': (data: { method: string }) => void
    'rpc-unregister': (data: { method: string }) => void
    'terminal:ready': (data: TerminalReadyPayload) => void
    'terminal:output': (data: TerminalOutputPayload) => void
    'terminal:exit': (data: TerminalExitPayload) => void
    'terminal:error': (data: TerminalErrorPayload) => void
    ping: (callback: () => void) => void
    // ===== 消息事实协议 =====
    /** CLI→daemon 统一消息事实事件：批内合并多 kind fact 一次往返（MessageFact 联合见 messages.ts）。
     *  原 4 个独立事件（messages-submitted/bound/native-attached/acked）已下线，语义由各 fact kind 承载 */
    'messages-facts': (data: { sid: string; facts: MessageFact[] }) => void
    /** rewind 截断成功（CLI → daemon）：daemon 即刻按 deleteFromSeq 软删除并转 SSE */
    'rewind-truncated': (data: { sid: string; nativeId: string; deleteFromSeq: number }) => void
    /** rewind 终态（CLI → daemon）：filesRestored false 时 error 携带原因；skippedLinks>0 时部分路径被安全护栏跳过 */
    'rewind-completed': (data: { sid: string; filesRestored: boolean; error?: string; skippedLinks?: number }) => void
    /** CLI 事件驱动上报上下文用量（daemon 落库到 runtimeState.contextUsage + SSE 推 web）。
     * contextUsage 为 null 表示清空（/clear 后新会话从 0 开始，用量线隐藏直到下次真实 turn） */
    'context-usage': (data: { sid: string; contextUsage: ContextUsage | null }) => void
    /** CLI 轮次起点上报（running 翻转 false→true 时，daemon 落库到 runtimeState.runStartedAt + SSE 推 web）。
     * StatusBar 计时的权威来源——不随 web 消息窗口化丢失（docs/pending.md #55） */
    'run-started': (data: { sid: string; runStartedAt: number }) => void
    /** CLI 上报「新的 SDK 进程开始驱动本会话」（每个新进程接管时一次，先于它的任何 SDK 消息到达）。
     * 同一连接内 SDK 进程会被重启（launcher 以 resume 重启子进程，连接不断），daemon 据此给连接级
     * 状态划进程边界——目前消费方是 runtimeState 投影器里「本进程已见过该任务」的证据，恢复补记的
     * 终态（task_notification.reason）靠它辨别任务是否属于之前的进程。原始事件不落库；daemon 借它
     * 清除上一个进程留在 runtimeState.foregroundTasks 的前台任务，清单有变化时发布 session-updated */
    'sdk-process-started': (data: { sid: string }) => void
    /** CLI 会话恢复（resume/fork）时上报 prompt cache 状态（daemon 落库到 runtimeState.cacheStatus + SSE 推 web）。
     * cacheStatus 为 null 表示清空（首 turn result 到达后 CLI 清除，过期提示只在首轮前有意义） */
    'cache-status': (data: { sid: string; cacheStatus: CacheStatus | null }) => void
    /** CLI 上报快速模式的 SDK 权威执行态（daemon 落库到 runtimeState.fastModeState +
     * fastModeDisabledReason，SSE 推 web）。来源两处：每轮 result 帧、切换 fastMode 后的
     * reinitialize 回读。state 为 null 表示清空（读取方回落 metadata 快照） */
    'fast-mode-state': (data: { sid: string; fastModeState: FastModeState | null; fastModeDisabledReason?: FastModeDisabledReason }) => void
    /** CLI「本会话此刻能不能收消息」的翻转上报（sink 接通 true / 轮次收尾断开 false）。
     * **不落库**——只喂 daemon 的会话内 latch（等「建完即可用」），跨进程重启没有意义；
     * 且它会反复翻转，不是「会话还在不在」的判据。 */
    'receive-readiness': (data: { sid: string; canReceive: boolean }) => void
    /** CLI 上报 CC 内建定时任务/循环自醒（daemon 落库到 runtimeState.lastWakeup + SSE 推 web）。
     * 来源：UserPromptSubmit hook 的 source 字段（人工与跨会话消息不带，不上报） */
    'wakeup': (data: { sid: string; source: WakeupSource }) => void
    /** CLI→daemon 的 UI 命令（agent 触达 mobi 界面，A 类）。ack 语义：delivered=true 表示已广播给活跃 Web 连接
     *  （非"用户已看到"，Web 不参与 ack）；无 Web 在线时 delivered=false（调用成功非错误，CLI 转平和反馈）。
     *  socket 断开/ack 超时由 emitWithAck reject 体现，属连接故障，与离线语义区分 */
    'sendUiCommand': (data: { sid: string; action: UiCommandAction }, cb: (answer: UiCommandAck) => void) => void
    /** CLI→daemon 的会话操作（agent 触达其他会话，B 类）。与 A 类的区别：不依赖 Web 在线、
     *  不是瞬态呈现（落库即终态）。namespace 由 daemon 从鉴权过的 sid 解析，CLI 不填。 */
    /** 同上，列出会话供 agent 挑选派活目标。sid 是发问方自己的会话（daemon 据此定 namespace），
     *  其余字段是 agent 的查询条件——namespace 不在入参里，也不可信。 */
    'listSessionsForAgent': (data: AgentSessionsRequest, cb: (answer: AgentSessionsAck) => void) => void
    /** 同上，在本机起一个新会话进程。语义是「现在就有了这个会话」，
     *  没有「建了行但空着」的中间态——建完即可往里发消息。 */
    'createSessionForAgent': (data: AgentCreateSessionRequest, cb: (answer: AgentCreateSessionAck) => void) => void
    /** 同上，查宿主当前可用的模型清单。**无业务入参**（只有鉴权用的 sid）：清单取宿主
     *  默认配置目录，per-project 差异不足以支撑一个入参，调用方通常也还没有目录。 */
    'listModelsForAgent': (data: AgentListModelsRequest, cb: (answer: AgentListModelsAck) => void) => void
    /** 同上，把一条消息投给别的会话。**不经投递队列**——daemon 落库即终态并经 RPC 直推目标
     *  CLI 的 input stream，因此不可取消、不可编辑、不在 Web 上呈现排队态。
     *  成功判据是「已进入对方输入流」，不是「对方已读」。 */
    'sendMessageToSessionForAgent': (data: AgentSendMessageRequest, cb: (answer: AgentSendMessageAck) => void) => void
}

/** listModelsForAgent 入参：只有发问方自己的会话 id（daemon 据此定 namespace / 鉴权） */
export type AgentListModelsRequest = {
    sid: string
}

/** listSessionsForAgent 入参 */
export type AgentSessionsRequest = {
    sid: string
    /** 匹配标题 / 摘要 / 工作目录（大小写不敏感的子串匹配） */
    keyword?: string
    /** 缺省 ACTIVE */
    status?: AgentSessionStatus
    /** 缺省 20，上限 50（超出按上限截断，不报错） */
    limit?: number
    /** 只看某个工作区下的会话 */
    workspaceId?: string
}
