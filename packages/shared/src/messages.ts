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
import { getMeta, isObject } from './utils'
import { hasCrossSessionOrigin } from './inboundOrigin'

type RoleWrappedRecord = {
    role: string
    content: unknown
    meta?: unknown
}

/**
 * 消息信封 role 词汇（来源维度，单一来源）——三足鼎立（ADR 0002）：
 * - 'user'：mobi 构造的用户消息
 * - 'agent'：CC 返回的原始消息
 * - 'custom'：mobi 注入的自定义消息（如 fork 溯源「fork 自会话 xxx」），不来自 CC
 *
 * 信封传输/读取保持松散 string（见 RoleWrappedRecord）：历史信封还有 'assistant'
 * （老路径遗留，读取兼容），消费方一律对 role 做显式值判别、未知值走各自默认分支
 * （`role === 'agent'` 类判别天然免疫新值）——新增 role 取值只改这里 + 消费方按需显式接入。
 */
export const MESSAGE_ROLES = ['user', 'agent', 'custom'] as const

export function isRoleWrappedRecord(value: unknown): value is RoleWrappedRecord {
    if (!isObject(value)) return false
    return typeof value.role === 'string' && 'content' in value
}

export function unwrapRoleWrappedRecordEnvelope(value: unknown): RoleWrappedRecord | null {
    if (isRoleWrappedRecord(value)) return value
    if (!isObject(value)) return null

    const direct = value.message
    if (isRoleWrappedRecord(direct)) return direct

    const data = value.data
    if (isObject(data) && isRoleWrappedRecord(data.message)) return data.message as RoleWrappedRecord

    const payload = value.payload
    if (isObject(payload) && isRoleWrappedRecord(payload.message)) return payload.message as RoleWrappedRecord

    return null
}

/** 聊天本机命令的独立输出流；诊断留在原 tool_result，不与输出字节拼接。 */
export const LocalShellStreamsSchema = z.object({
    kind: z.literal('mobi-local-shell'),
    stdout: z.string(),
    stderr: z.string(),
})
export type LocalShellStreams = z.infer<typeof LocalShellStreamsSchema>

export function readLocalShellStreams(value: unknown): LocalShellStreams | undefined {
    if (!isObject(value) || value.kind !== 'mobi-local-shell') return undefined
    return LocalShellStreamsSchema.safeParse(value).data
}

/** unwrapOutputMessage 的产物 */
export interface UnwrappedOutputMessage {
    /** envelope 外层 role（'agent'/'user' 等，是否过滤由调用方按需决定） */
    role: string
    /** SDK 消息数据层：type、message 及 tool_use_result 等同级字段都在这层 */
    data: Record<string, unknown>
    /** Anthropic 消息体；system 消息（task_started 等）无 message 字段时为 null */
    message: Record<string, unknown> | null
    /** message.content 内容块数组；message 缺失或 content 非数组时为 null */
    blocks: unknown[] | null
}

/**
 * 解包 SDK 输出消息的通用骨架：
 * envelope → { role, content } → content.type === 'output' → data。
 * 此前这段解包在 daemon sync/tasks.ts 与 sync/teams.ts 三处手写且 role 校验已分叉，
 * 收口于此——envelope 格式变化只改这一处，不会再有静默丢 delta 的漏改点。
 *
 * - 不做 role 过滤：实测 envelope role 随真实消息类型变化（assistant 消息 'agent'、
 *   user 消息 'user'），各调用方按需用返回的 role 自行校验；真正的消息类型判别
 *   一律看 data.type（assistant/user/system）。
 * - message/blocks 可为 null：system 消息没有 message 字段（只带 subtype 等数据层
 *   字段），需要 blocks 的调用方（assistant tool_use / user tool_result）自行判空。
 */
export function unwrapOutputMessage(messageContent: unknown): UnwrappedOutputMessage | null {
    const record = unwrapRoleWrappedRecordEnvelope(messageContent)
    if (!record) return null

    const content = record.content
    if (!isObject(content) || content.type !== 'output') return null

    const data = isObject(content.data) ? content.data : null
    if (!data) return null

    const message = isObject(data.message) ? data.message : null
    const blocks = message && Array.isArray(message.content) ? message.content : null

    return { role: record.role, data, message, blocks }
}

/**
 * 从 output 信封提取 Anthropic message.id（snapshot 与 full 共享的稳定关联键）。
 * snapshot↔full 关联清理（web messageCache）与 reducer 双保险去重键（web normalize）
 * 必须同键——单点实现，消费方直接 import（此前两处手写下钻靠注释声明同源，易漂移）。
 */
export function extractAnthropicMessageId(messageContent: unknown): string | null {
    const id = unwrapOutputMessage(messageContent)?.message?.id
    return typeof id === 'string' && id.length > 0 ? id : null
}

/**
 * turn 终点判定（已解包产物形态）：agent result 输出行（SDK 轮次结束的 usage 概要行）。
 * 信封知识收口于此——fork 复制切割（daemon sessionFork）与前台任务孤儿清扫（daemon 投影器，
 * 热路径需复用单次解包产物）共用同一判据，'result' 类型字面量不再散落多处。
 */
export function isTurnResultUnwrapped(unwrapped: UnwrappedOutputMessage | null): boolean {
    if (!unwrapped) return false
    if (unwrapped.role !== 'agent') return false
    return unwrapped.data.type === 'result'
}

export function isTurnResultContent(content: unknown): boolean {
    return isTurnResultUnwrapped(unwrapOutputMessage(content))
}

export type { RoleWrappedRecord }

/**
 * 消息来源标识（meta.sentFrom）。
 *
 * 开放联合：已知来源（'cli' / 'webapp'）有补全，未来端可按字符串扩展，
 * `(string & {})` 让任意新值仍可赋值而不必先改这里。
 */
export type SentFrom = 'cli' | 'webapp' | (string & {})

/**
 * UI 回灌来源（generative-ui 回路②③）：`meta.sentFrom` 的**受控子集**——交互 UI 发出的
 * 消息（'openui' = fenced openui 块动作，'app' = 沙箱 app bridge 的 MobiApp.issueNewTurn），
 * 与端来源（'cli' / 'webapp'）同字段不同层，不并进 {@link SentFrom} 的开放联合。
 *
 * 单一来源（2026-10-10 架构评审候选 1 收口）：此前两个字面量散在 daemon 入口 zod、
 * web 发送类型、Tag 映射、锚点扫描四处各写一遍，加来源（如 openLink 第二通道）漏改
 * 任一处是静默错（Tag 不显示 / 锚点不识别）。daemon 的 sentFrom schema、web 的类型与
 * 映射都从这里派生——新增来源只改这里 + 各消费方按需显式接入。
 */
export const UI_MESSAGE_ORIGINS = ['openui', 'app'] as const
export type UiMessageOrigin = (typeof UI_MESSAGE_ORIGINS)[number]

/** UI 回灌来源的合法值 schema（daemon web 入口校验用，取值来源即 UI_MESSAGE_ORIGINS） */
export const UiMessageOriginSchema = z.enum(UI_MESSAGE_ORIGINS)

/** 是否为 UI 回灌来源（读取侧判别：meta.sentFrom 命中受控子集） */
export function isUiMessageOrigin(value: unknown): value is UiMessageOrigin {
    return typeof value === 'string' && (UI_MESSAGE_ORIGINS as readonly string[]).includes(value)
}

/**
 * 档③原地更新锚点的资格来源：仅 fenced openui 块携带 `meta.openuiAnchor`——app bridge
 * 无原地更新语义。锚点写入（daemon messageService 落库 / web 乐观气泡 meta）与读取
 * （web 终态扫描 readAnchor）都问这一个常量，不各写一遍字面量。
 */
export const UI_ANCHOR_ORIGIN: UiMessageOrigin = 'openui'

/**
 * 档③锚点 meta 的组装单源：daemon 落库（messageService）与 web 乐观气泡
 * （useSendMessage）两侧的 meta 必须**逐字段一致**——echo 合并不回填 meta，
 * 乐观气泡缺字段会让扫描按「无身份」配对（per-action E2E 实锤多操作卡 running）。
 * 资格闸（仅 openui 来源）与 `openui*` 键词汇都在这一处，两包各自展开即得。
 */
export function buildUiAnchorMeta(
    sentFrom: string | undefined,
    parts: { sourceBlock?: string; formState?: Record<string, unknown>; stateVar?: string },
): Record<string, unknown> {
    if (sentFrom !== UI_ANCHOR_ORIGIN) return {}
    return {
        ...(parts.sourceBlock ? { openuiAnchor: parts.sourceBlock } : {}),
        ...(parts.formState ? { openuiFormState: parts.formState } : {}),
        ...(parts.stateVar ? { openuiStateVar: parts.stateVar } : {}),
    }
}

/**
 * `$var` 状态变量标识符形状（单源）：daemon 落 `meta.openuiStateVar` 的 zod 校验
 * 与 web 快照回注的键判据（SNAPSHOT_KEY_RE）共用——两端正则漂移会造成
 * 「daemon 收下、刷新回注拒绝」的静默恢复失败。
 */
export const STATE_VAR_RE = /^\$[A-Za-z]\w*$/

/**
 * 用户消息生命周期状态（messages.lifecycle 列 / DecryptedMessage.lifecycle）。
 * - `null`：非排队轨道（agent/CLI/system 输出等），从不进入排队悬浮条
 * - `'queued'`：webapp 用户提交、等待 CLI 消费（悬浮展示）
 * - `'pushed'`：CLI 已 push 给 Claude Code（原 queue_state='consumed'）
 * - `'acked'`：CC isReplay 回显确认收到（原 metadata.nativeAckAt）
 * - `'processing'`：CC 开始处理本条（command_lifecycle:started，P2 写入）
 * - `'done'` / `'cancelled'` / `'discarded'`：CC 终态——完成 / turn 死亡连坐 / 被显式丢弃（P2 写入）
 * - `'refused'`：跨会话 peer 消息被接收侧策略拒收（command_lifecycle:refused，U-8）
 * - `'withdrawn'`：撤回
 * 转换单调前进：只会 queued→pushed→acked→processing→{done|cancelled|discarded|refused}，queued→withdrawn
 */
export type MessageLifecycle = 'queued' | 'pushed' | 'acked' | 'processing' | 'done' | 'cancelled' | 'discarded' | 'refused' | 'withdrawn'

/** lifecycle 状态推进序——与 daemon advanceMessagesLifecycle 的 SQL CASE rank 同语义，勿单边改。
 *  终态（done/cancelled/discarded/refused）同为 4：互不覆盖（first-terminal-wins）。withdrawn 单独高位（永不后续推进）。 */
export const LIFECYCLE_RANK: Record<Exclude<MessageLifecycle, null>, number> = {
    queued: 0, pushed: 1, acked: 2, processing: 3, done: 4, cancelled: 4, discarded: 4, refused: 4, withdrawn: 5,
}

/**
 * command_lifecycle 帧可驱动的 lifecycle 状态（单一来源）——MessageLifecycle 的命令轨道子集：
 * started→processing、completed→done、cancelled/discarded/refused 直传（CLI commandLifecycleToFact 转译）。
 * 与 MessageLifecycle/LIFECYCLE_RANK 的对应：排除 queued/pushed/acked（daemon 自身推进，不经
 * command_lifecycle 帧）与 withdrawn（撤回留档，仅 daemon 内部写入）；本集合全部落在 rank 3/4 档。
 * satisfies 保证不越出 MessageLifecycle 值域（消费端勿手写字面量联合副本，新增状态只改这里）。
 */
export const COMMAND_LIFECYCLE_STATES = ['processing', 'done', 'cancelled', 'discarded', 'refused'] as const satisfies readonly MessageLifecycle[]

export type CommandLifecycleState = (typeof COMMAND_LIFECYCLE_STATES)[number]

/**
 * 排队轨道前段（单一来源）：queued→pushed→acked 单调推进，lifecycle 停在这一段 =
 * 消息尚未被 agent 消费。web 终态扫描的 result 配对只认消费后的锚点消息——
 * satisfies 保证不越出 MessageLifecycle 值域（消费端勿手写字面量副本）。
 */
export const QUEUE_LIFECYCLE_STATES = ['queued', 'pushed', 'acked'] as const satisfies readonly MessageLifecycle[]

/** candidate 是否比 current 更靠后（rank 严格更大且不同 rank——同 rank 的不同终态互不覆盖）。
 *  null（非排队轨道）不参与推进。 */
export function isLifecycleAhead(current: MessageLifecycle | null | undefined, candidate: MessageLifecycle | null | undefined): boolean {
    if (!current || !candidate) return false
    if (current === candidate) return false
    if (LIFECYCLE_RANK[current] === LIFECYCLE_RANK[candidate]) return false
    return LIFECYCLE_RANK[current] < LIFECYCLE_RANK[candidate]
}

/**
 * 停止动作三档（批次 A：停止 × 队列语义闭环）。
 * - 'turn'：只中断当前 turn（web 点按停止；队列照跑、后台任务存活）
 * - 'turn-queue'：中断当前 turn + 清空两层队列（daemon queued 物理删除 + CC 层 cancel_queued）
 * - 'turn-queue-tasks'：再终止全部运行中的后台任务（遍历 stopTask）
 */
/** StopKind 的运行时取值（单一来源）：daemon abort 路由的 z.enum 直接引用，
 *  勿在消费端手写字符串数组副本（新增档位只改这里） */
export const STOP_KIND_VALUES = ['turn', 'turn-queue', 'turn-queue-tasks'] as const

export type StopKind = (typeof STOP_KIND_VALUES)[number]

export const DEFAULT_STOP_KIND: StopKind = 'turn'

/** 该档位是否需要随 interrupt 发送 cancel_queued（清 CC 层队列） */
export function isCancelQueued(kind: StopKind): boolean {
    return kind !== 'turn'
}

/** 该档位是否需要遍历停止运行中的后台任务 */
export function shouldStopTasks(kind: StopKind): boolean {
    return kind === 'turn-queue-tasks'
}

/** terminal_reason 的 aborted_* 取值（SDK result 的中断死亡回执已知集合，单一来源） */
export const ABORTED_TERMINAL_REASONS = ['aborted_streaming', 'aborted_tools'] as const

/**
 * 是否为「被 interrupt/abort 截断的终态」reason（SDK result.terminal_reason 命中 aborted_*）。
 * 跨端单源：CLI（撤回后中断 result 的转发抑制 / 中断时跳过 usage 上报）与
 * web（aborted 灰行推导）共用——禁止消费端手写 `===` 副本（新增取值只改这里）。
 */
export function isAbortedTerminalReason(reason: unknown): boolean {
    return typeof reason === 'string' && (ABORTED_TERMINAL_REASONS as readonly string[]).includes(reason)
}

/**
 * CLI→daemon 的消息事实（messages-facts 事件载荷元素）。批内合并，一次往返。
 * `at` 为 CLI 观测时刻，缺省由 daemon 取接收时刻。
 * kind 语义：pushed=排队消息已推给 SDK、bound=native 锚点绑定、attached=native session 补写、
 * acked=CC isReplay 回显确认、lifecycle=command_lifecycle 帧转译、withdrawn=撤回（#53）。
 */
export type MessageFact =
    | { kind: 'bound'; localId: string; nativeId: string; nativeSessionId?: string }
    | { kind: 'attached'; nativeSessionId: string }
    | { kind: 'pushed'; localIds: string[]; at?: number }
    | { kind: 'acked'; nativeId: string; at?: number }
    | { kind: 'lifecycle'; nativeId: string; state: CommandLifecycleState; terminalReason?: string; at?: number }
    | { kind: 'withdrawn'; nativeId: string; at?: number }

/** 从消息 content 信封读取 sentFrom 来源标识 */
export function getSentFrom(content: unknown): SentFrom | null {
    const meta = getMeta(content)
    const sf = isObject(meta) ? (meta as { sentFrom?: unknown }).sentFrom : undefined
    return typeof sf === 'string' ? sf as SentFrom : null
}

// 跨会话来源的身份与读写已收进 `inboundOrigin.ts`（架构评审候选 #1）：
// 该概念原先在此处只有一个 `{ from }` 的残骸（声明了但全仓零引用），而真正的形状散在
// RPC 载荷 / 信封 / 落库 meta / web 四处。现在形状与判据只有 `inboundOrigin.ts` 一处，
// 消费方经 `@mobi/shared` 取（桶导出路径不变）。

/** 是否为 CLI 来源（Claude Code 输出流回显，永不排队） */
export function isCliOrigin(content: unknown): boolean {
    return getSentFrom(content) === 'cli'
}

/**
 * 是否为「可进入排队轨道的用户提交消息」。
 *
 * 语义（denylist）：两条不排队的理由，说的是同一件事——「这条不是待消费的用户提交」：
 *
 * ① **CLI 来源**：Claude Code 输出流的回显（local-command-stdout、compact continuation
 *    summary、CLI 自己转记的用户文本等），已在对话里。
 * ② **带跨会话标注的入站 turn**：agent 投递的跨会话消息、CC 原生 peer 消息、scheduled /
 *    loop 唤醒。这三类落库那一刻**都已经进过 SDK**（投递走 push-agent-message RPC；
 *    其余由 UserPromptSubmit hook 观测到一条已提交的 prompt），不是「排队等 CLI 来取」的提交。
 *
 * 其余所有来源（webapp 及未来端）默认排队。
 *
 * **判据②读的是结构，不是某个取值**（2026-09-13）：两个写入方（daemon 的 `sendMessage` 带
 * origin、CLI 的 `sendInboundCrossSessionMessage`）此前都靠把 `sentFrom` 写成 `'cli'` 来借
 * 「不排队」这个副作用——不变量于是挂在一个与事实不符的取值上，谁改一个字符串，这三类入站
 * 消息就静默进队列（Web 上多一条永不会被消费的悬浮消息）。现在读来源标注本身
 * （见 `inboundOrigin.ts`），写什么 `sentFrom` 都弄不坏它。
 *
 * ⚠️ 判据必须问「crossSession 键在不在」（`hasCrossSessionOrigin`），**不能**问
 * `isMobiDelivered`（那条要求 fromSessionId 非空）：CC 原生 peer 与 scheduled / loop 都没有
 * fromSessionId，而它们有 localId、role 也是 user——漏掉就是真的进队列。
 *
 * 这是「排队」的**唯一写入决策点**：daemon `addMessage` 据此决定 lifecycle。
 * Web 端只读 lifecycle，不再反推来源。
 */
export function isQueueableUserSubmission(content: unknown, localId: string | null | undefined): boolean {
    if (!localId) return false
    if (!isRoleWrappedRecord(content)) return false
    if (content.role !== 'user') return false
    if (isCliOrigin(content)) return false
    return !hasCrossSessionOrigin(getMeta(content))
}
