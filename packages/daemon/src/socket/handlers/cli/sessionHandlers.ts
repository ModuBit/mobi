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

import { CacheStatusSchema, ContextUsageSchema, FastModeDisabledReasonSchema, FastModeStateSchema, SessionEndReasonSchema, SessionGovernanceSnapshotSchema, SessionPauseTriggerSchema, SnapshotDeltaFrameSchema, WakeupSourceSchema, type ClientToServerEvents, type SDKMetadata } from '@mobi/shared'
import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { daemonLogger } from '../../../logger'
import type { Store, StoredMessage, StoredSession } from '../../../store'
import type { SyncEvent } from '../../../sync/syncEngine'
import type { BackgroundTaskTracker } from '../../../sync/backgroundTaskTracker'
import type { RewindDeleteBoundTracker } from '../../../sync/rewindDeleteBoundTracker'
import type { SnapshotSync } from '../../../sync/snapshotSync'
import type { SessionSocketCapabilities } from '../../capabilities'
import { toDecryptedMessage } from '../../../sync/messageService'
import { sdkMetadataChanged } from '../../../sync/sessionCache'
import {
    SessionMessageFactsProcessor,
    type MessageFactsPublication,
} from '../../../sync/sessionMessageFactsProcessor'
import {
    SessionMessageIntakeProcessor,
    type SessionMessageIntakePublication,
} from '../../../sync/sessionMessageIntakeProcessor'
import { SessionMessageRuntimeProjector } from '../../../sync/sessionMessageRuntimeProjector'
import type { CliSocketWithData } from '../../socketTypes'
import type { AccessErrorReason, AccessResult } from './types'

type ResolveSessionAccess = (sessionId: string) => AccessResult<StoredSession>

type EmitAccessError = (scope: 'session', id: string, reason: AccessErrorReason) => void

type UpdateMetadataHandler = ClientToServerEvents['update-metadata']
type UpdateStateHandler = ClientToServerEvents['update-state']

const messageSchema = z.object({
    sid: z.string(),
    // message 任意形状（内容信封）；增量帧（snapshotDelta 路径）下可为 undefined
    message: z.union([z.string(), z.unknown()]).optional(),
    localId: z.string().optional(),
    /** 上游 native 事实（rewind 锚点）：CLI 在 SDK 下发消息时自带，两者无时序问题 */
    metadata: z.object({
        nativeId: z.string().optional(),
        nativeSessionId: z.string().optional()
    }).optional(),
    snapshot: z.boolean().optional(),
    /** 全量帧的 rev 标记（delta 协议）：新 CLI 携带，缺省 = legacy 全量（直通不建链） */
    frame: z.object({ rev: z.number().int().nonnegative(), baseRev: z.null() }).optional(),
    /** 增量帧（delta 协议）：携带时 message 缺省，走拼接器 apply 路径 */
    snapshotDelta: SnapshotDeltaFrameSchema.optional(),
    category: z.enum(['discard', 'ephemeral', 'persistent']).optional(),
    /** 审查卡位置声明（turn-diff 卡等 CLI 合成消息）：值为**归属 result 行**的 nativeId
     *  （CLI 时间轴锚定具体行，不找「最新」——封口异步期间下一轮 result 可能已落库）。
     *  落库 position_at = 该 result 行 position_at - 1（getResultPositionAt）——排在 result
     *  之前，且恒早于 queue 投喂的 position 地板（MAX+1），queue 立即投喂场景卡片不输给
     *  下一轮用户气泡；锚查不到（异常时序）退回默认落库时刻 */
    positionBeforeResultId: z.string().optional()
})

const updateMetadataSchema = z.object({
    sid: z.string(),
    expectedVersion: z.number().int(),
    metadata: z.unknown()
})

const updateStateSchema = z.object({
    sid: z.string(),
    expectedVersion: z.number().int(),
    agentState: z.unknown().nullable()
})

/** 会话消息/事实 handler 的依赖：连接级私有依赖 + 能力投影（能力签名单源
 *  ../../capabilities.ts，架构评审候选⑥票①——此前同一组签名三层手写且已漂移） */
export type SessionHandlersDeps = {
    store: Store
    resolveSessionAccess: ResolveSessionAccess
    emitAccessError: EmitAccessError
    /** 活跃后台任务集合（写侧：SessionMessageRuntimeProjector——background_tasks_changed 整体替换、
     *  任务终态落库后移除；读侧：rewind API 闸门） */
    backgroundTaskTracker: BackgroundTaskTracker
    /** 快照同步 module：接收已校验的全量/增量帧并维护流生命周期。 */
    snapshotSync: SnapshotSync
    /** rewind 软删除上界（写侧：SyncEngine 受理时 mark；读侧：受理 module rewindTruncate 消费，共用实例） */
    rewindDeleteBoundTracker?: RewindDeleteBoundTracker
} & Partial<Pick<SessionSocketCapabilities, 'factsSink' | 'emitCliNewMessage' | 'onWebappEvent'>>

export function registerSessionHandlers(socket: CliSocketWithData, deps: SessionHandlersDeps): void {
    const { store, resolveSessionAccess, emitAccessError, backgroundTaskTracker, rewindDeleteBoundTracker, snapshotSync, factsSink, emitCliNewMessage, onWebappEvent } = deps

    // runtimeState 投影内部持有跨消息配对状态，故每个 Socket 连接独立实例化。
    const runtimeProjector = new SessionMessageRuntimeProjector(store, backgroundTaskTracker)
    // attached 事实同样建立连接级 native session 上下文，每个 Socket 独立实例化。
    const messageFactsProcessor = new SessionMessageFactsProcessor(store)
    // 消息受理 module（连接级：编排注入的 projector，nsid 补写复用 factsProcessor 的连接级上下文）。
    // 落库规则（position 锚定/边界指针/快照清理/nsid 补写）的权威入口在此，adapter 只校验与翻译。
    // rewindDeleteBoundTracker 为组装层共享实例（SyncEngine 受理时 mark，此处消费），非连接级
    const intakeProcessor = new SessionMessageIntakeProcessor(
        store,
        snapshotSync,
        runtimeProjector,
        (sessionId, metadata) => messageFactsProcessor.enrichMetadata(sessionId, metadata),
        rewindDeleteBoundTracker,
    )

    /** 事实处理 module 只返回领域 publication；Socket adapter 在此翻译为 room + SSE 通知。 */
    const broadcastStoredMessages = (
        sid: string,
        msgs: StoredMessage[],
        options?: { backfill?: boolean },
    ): void => {
        const backfillFlag = options?.backfill ? { backfill: true as const } : undefined
        for (const msg of msgs) {
            const base = toDecryptedMessage(msg)
            // CLI 房间广播走 messageService 单一构造点（信封 id/createdAt 复用消息行自身）；
            // 排除发送方自身 socket，防 CLI 收到自己上报消息的 echo 二次入队
            emitCliNewMessage?.(sid, msg, base, { ...backfillFlag, exceptSocketId: socket.id })
            onWebappEvent?.({
                type: 'message-received',
                sessionId: sid,
                message: base,
                ...backfillFlag,
            })
        }
    }

    // fact module 惰性产出 publication（逐 fact 持久化即发布）。逐条 try-catch 隔离：
    // 单条失败（持久化或广播）只跳过本条并留痕，不中止迭代——迭代一旦中断，生成器剩余
    // fact 既不落库也不广播，CLI 已上报的事实会静默丢失（日志留痕供对账补齐）
    const publishMessageFacts = (publications: Iterable<MessageFactsPublication>): void => {
        for (const publication of publications) {
            try {
                if (publication.type === 'stored-messages') {
                    broadcastStoredMessages(publication.sessionId, publication.messages, {
                        backfill: publication.backfill,
                    })
                } else {
                    onWebappEvent?.(publication)
                }
            } catch (error) {
                daemonLogger.error(`[messages-facts] publication 发布失败（跳过继续）: type=${publication.type} sid=${publication.sessionId} ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
            }
        }
    }

    /** 受理 module publication 的翻译（对齐 publishMessageFacts）：runtime-state-updated
     *  归并为 session-updated SSE；stored-messages 走广播出口。单条失败留痕不中止。 */
    const publishIntakePublications = (publications: Iterable<SessionMessageIntakePublication>): void => {
        for (const publication of publications) {
            try {
                if (publication.type === 'stored-messages') {
                    broadcastStoredMessages(publication.sessionId, publication.messages)
                } else if (publication.type === 'runtime-state-updated') {
                    onWebappEvent?.({ type: 'session-updated', sessionId: publication.sessionId, data: publication.data })
                } else {
                    onWebappEvent?.(publication)
                }
            } catch (error) {
                daemonLogger.error(`[session-message] 受理 publication 发布失败（跳过继续）: type=${publication.type} sid=${publication.sessionId} ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
            }
        }
    }

    socket.on('session-message', (data: unknown) => {
        const parsed = messageSchema.safeParse(data)
        if (!parsed.success) {
            // 帧被拒即流断（后续 delta 全失配），必须留痕——静默丢弃会让冻死无法归因
            daemonLogger.warn(`[snapshot-delta] session-message 载荷校验失败: ${parsed.error.issues[0]?.path.join('.') ?? '?'} ${parsed.error.issues[0]?.message ?? ''}`)
            return
        }

        const { sid, localId, snapshot } = parsed.data

        // 增量帧与全量基线：Socket adapter 只负责载荷与访问校验；版本衔接和缓存推进由 SnapshotSync 决定。
        if (parsed.data.snapshotDelta || snapshot) {
            const sessionAccess = resolveSessionAccess(sid)
            if (!sessionAccess.ok) {
                emitAccessError('session', sid, sessionAccess.reason)
                return
            }
            const result = snapshotSync.ingest(parsed.data.snapshotDelta
                ? { kind: 'delta', sessionId: sid, frame: parsed.data.snapshotDelta }
                : {
                    kind: 'full',
                    sessionId: sid,
                    localId: localId ?? null,
                    content: parsed.data.message,
                    rev: parsed.data.frame?.rev ?? null,
                })
            if (result.status === 'accepted') onWebappEvent?.(result.publication)
            return
        }

        const raw = parsed.data.message

        const content = typeof raw === 'string'
            ? (() => {
                try {
                    return JSON.parse(raw) as unknown
                } catch {
                    return raw
                }
            })()
            : raw

        const sessionAccess = resolveSessionAccess(sid)
        if (!sessionAccess.ok) {
            emitAccessError('session', sid, sessionAccess.reason)
            return
        }
        const session = sessionAccess.value

        // 受理主路径：落库规则（nsid 补写/position 锚定/边界指针/快照清理）与投影编排的
        // 权威入口在 SessionMessageIntakeProcessor，adapter 只校验载荷与访问权、翻译 publication
        publishIntakePublications(intakeProcessor.intake({
            sessionId: sid,
            category: parsed.data.category ?? 'persistent',
            content,
            localId,
            metadata: parsed.data.metadata ?? null,
            positionBeforeResultId: parsed.data.positionBeforeResultId,
            namespace: session.namespace,
        }))
    })

    // snapshot 流结束（delta 协议）：full message 已持久化，精确清理该流的缓存与全部订阅游标。
    // full 的 localId（jsonl uuid）与流的 sdkUuid 不同，daemon 无法自行映射——信号由 CLI 在
    // 标记 fullDelivered 时附带发出（老 daemon 无此 handler，静默忽略，零兼容风险）
    socket.on('snapshot-stream-end', (data: { sid?: unknown; localId?: unknown }) => {
        if (!data || typeof data.sid !== 'string' || typeof data.localId !== 'string' || data.localId.length === 0) {
            return
        }
        const sessionAccess = resolveSessionAccess(data.sid)
        if (!sessionAccess.ok) {
            emitAccessError('session', data.sid, sessionAccess.reason)
            return
        }
        snapshotSync.endStream(data.sid, data.localId)
    })

    const handleUpdateMetadata: UpdateMetadataHandler = (data, cb) => {
        const parsed = updateMetadataSchema.safeParse(data)
        if (!parsed.success) {
            cb({ result: 'error' })
            return
        }

        const { sid, metadata, expectedVersion } = parsed.data
        const sessionAccess = resolveSessionAccess(sid)
        if (!sessionAccess.ok) {
            cb({ result: 'error', reason: sessionAccess.reason })
            return
        }

        const result = store.sessions.updateSessionMetadata(
            sid,
            metadata,
            expectedVersion,
            sessionAccess.value.namespace,
        )
        if (result.result === 'success') {
            cb({ result: 'success', version: result.version, metadata: result.value })
        } else if (result.result === 'version-mismatch') {
            cb({ result: 'version-mismatch', version: result.version, metadata: result.value })
        } else {
            cb({ result: 'error' })
        }

        if (result.result === 'success') {
            const update = {
                id: randomUUID(),
                seq: Date.now(),
                createdAt: Date.now(),
                body: {
                    t: 'update-session' as const,
                    sid,
                    metadata: { version: result.version, value: result.value },
                    agentState: null
                }
            }
            socket.to(`session:${sid}`).emit('session-update', update)
            onWebappEvent?.({ type: 'session-updated', sessionId: sid, data: { sid, metadata: result.value } })
            // sdkMetadata 子对象有变（CLI update-metadata 路径：commands_changed 补投、outputStyle
            // 切换等）→ 补发 sdk-metadata-refreshed。web 只监听该事件失效 sdkMetadata query，
            // session-updated 不触发 refetch——缺此通知 / 面板将持续显示旧命令直到页面重开
            // （pending #99）。比较取写入前的 raw stored 行（sessionAccess 在写前解析），与
            // applyRefreshedSDKMetadata 的 raw 基准同理；等价闸防 refetch↔SSE 死循环
            const oldSdk = (sessionAccess.value.metadata as Record<string, unknown> | null)?.sdkMetadata as SDKMetadata | undefined
            const newSdk = (result.value as Record<string, unknown> | null)?.sdkMetadata as SDKMetadata | undefined
            if (sdkMetadataChanged(oldSdk, newSdk)) {
                onWebappEvent?.({ type: 'sdk-metadata-refreshed', sessionId: sid })
            }
        }
    }

    socket.on('update-metadata', handleUpdateMetadata)

    const handleUpdateState: UpdateStateHandler = (data, cb) => {
        const parsed = updateStateSchema.safeParse(data)
        if (!parsed.success) {
            cb({ result: 'error' })
            return
        }

        const { sid, agentState, expectedVersion } = parsed.data
        const sessionAccess = resolveSessionAccess(sid)
        if (!sessionAccess.ok) {
            cb({ result: 'error', reason: sessionAccess.reason })
            return
        }

        const result = store.sessions.updateSessionAgentState(
            sid,
            agentState,
            expectedVersion,
            sessionAccess.value.namespace
        )
        if (result.result === 'success') {
            cb({ result: 'success', version: result.version, agentState: result.value })
        } else if (result.result === 'version-mismatch') {
            cb({ result: 'version-mismatch', version: result.version, agentState: result.value })
        } else {
            cb({ result: 'error' })
        }

        if (result.result === 'success') {
            const update = {
                id: randomUUID(),
                seq: Date.now(),
                createdAt: Date.now(),
                body: {
                    t: 'update-session' as const,
                    sid,
                    metadata: null,
                    agentState: { version: result.version, value: agentState }
                }
            }
            socket.to(`session:${sid}`).emit('session-update', update)
            onWebappEvent?.({ type: 'session-updated', sessionId: sid, data: { sid, agentState: result.value, agentStateVersion: result.version } })
        }
    }

    socket.on('update-state', handleUpdateState)

    // ===== 会话事实上报（深化候选③）：公共前置收口 =====
    // 载荷 schema 表：统一 Zod 校验（此前各 handler 手写 typeof / Zod / isFinite 三种风格并存）。
    // session-alive / session-end / run-started 只严格校验鉴权与关键标量字段（历史行为：
    // 其余字段透传，CLI 是其值权威）；context-usage 的非空载荷必须是合法
    // schema（防 malformed 落库 + SSE 推 web 崩溃）
    const factSchemas = {
        'session-alive': z.object({
            sid: z.string(),
            time: z.number(),
            // 治理快照搭车（票 1.2）：出现时必须在边界校验——SessionRegistry 会把它
            // 直接交给 Governor 解引用 gateBlockers，脏载荷不得穿到预算判定
            governance: SessionGovernanceSnapshotSchema.optional(),
        }).passthrough(),
        'context-usage': z.object({ sid: z.string(), contextUsage: ContextUsageSchema.nullable() }),
        'cache-status': z.object({ sid: z.string(), cacheStatus: CacheStatusSchema.nullable() }),
        // 快速模式权威执行态：state 可 null（清空），reason 只在非 on 时出现。
        // 两个枚举都做**单字段降级**（.catch）：SDK 扩了新取值时只丢这一个字段（web 退回
        // metadata.sdkMetadata 快照），不能让整条载荷校验失败被丢——那会让面板永远停在旧态。
        // 口径与 RuntimeStateSchema.permissionMode 的 .catch 一致。
        'fast-mode-state': z.object({
            sid: z.string(),
            fastModeState: FastModeStateSchema.nullable().catch(null),
            fastModeDisabledReason: FastModeDisabledReasonSchema.optional().catch(undefined),
        }),
        'run-started': z.object({ sid: z.string(), runStartedAt: z.number().finite().positive() }).passthrough(),
        // SDK 进程边界：判据是「事件到了」本身，载荷只有 sid
        'sdk-process-started': z.object({ sid: z.string() }),
        // 两个字段都是判据本身，缺一不可（不是「其余字段透传」那一类）
        'receive-readiness': z.object({ sid: z.string(), canReceive: z.boolean() }),
        // CC 内建定时任务/循环自醒（wakeup-source spec）：source 是判据本身
        'wakeup': z.object({ sid: z.string(), source: WakeupSourceSchema }),
        // endReason/pauseTrigger 可选（老 CLI 兼容），出现时必须是合法枚举（票 1.1）
        'session-end': z.object({
            sid: z.string(),
            time: z.number(),
            endReason: SessionEndReasonSchema.optional(),
            pauseTrigger: SessionPauseTriggerSchema.optional(),
        }).passthrough(),
    } as const

    /** 事实上报公共前置：payload 校验 → session 鉴权 → sink 分发。
     *  新增一种事实 = schema 表加一项 + SessionFactsSink 加一个方法 + 一行转发，不再复制样板 */
    const validateAndForward = <S extends z.ZodType<{ sid: string }>>(
        schema: S,
        raw: unknown,
        deliver: (data: z.infer<S>) => void
    ): void => {
        const parsed = schema.safeParse(raw)
        if (!parsed.success) return
        const sessionAccess = resolveSessionAccess(parsed.data.sid)
        if (!sessionAccess.ok) {
            emitAccessError('session', parsed.data.sid, sessionAccess.reason)
            return
        }
        deliver(parsed.data)
    }

    // CLI 离线收尾：把仍排队的本地 user 消息全部 invoke，防悬浮条卡死（通知性副作用，
    // 不属「落库事实」，故独立于 sink——挂 session-end 转发之后）。
    // 通过同一事实 module 处理，避免保留第二份 pushed 推进规则。
    const forcePushUnsubmittedAfterEnd = (sid: string): void => {
        const unsubmitted = store.messages.getUnsubmittedLocalMessages(sid)
        if (unsubmitted.length === 0) return
        const lids = unsubmitted.map(m => m.localId).filter((l): l is string => Boolean(l))
        publishMessageFacts(messageFactsProcessor.process({
            sessionId: sid,
            facts: [{ kind: 'pushed', localIds: lids, at: Date.now() }],
        }))
    }

    socket.on('session-alive', (raw) => validateAndForward(factSchemas['session-alive'], raw, (data) => factsSink?.handleSessionAlive?.(data)))
    socket.on('context-usage', (raw) => validateAndForward(factSchemas['context-usage'], raw, (data) => factsSink?.handleContextUsage?.(data)))
    socket.on('cache-status', (raw) => validateAndForward(factSchemas['cache-status'], raw, (data) => factsSink?.handleCacheStatus?.(data)))
    socket.on('fast-mode-state', (raw) => validateAndForward(factSchemas['fast-mode-state'], raw, (data) => factsSink?.handleFastModeState?.(data)))
    socket.on('run-started', (raw) => validateAndForward(factSchemas['run-started'], raw, (data) => factsSink?.handleRunStarted?.(data)))
    // 不进 factsSink：不落库原始事件。投影器据此作废旧进程证据，并发布清除前台条目后的运行态。
    socket.on('sdk-process-started', (raw) => validateAndForward(factSchemas['sdk-process-started'], raw, ({ sid }) => {
        const runtimeState = runtimeProjector.beginSdkProcess(sid)
        if (runtimeState) {
            publishIntakePublications([{ type: 'runtime-state-updated', sessionId: sid, data: { sid, runtimeState } }])
        }
    }))
    socket.on('receive-readiness', (raw) => validateAndForward(factSchemas['receive-readiness'], raw, (data) => factsSink?.handleReceiveReadiness?.(data)))
    socket.on('wakeup', (raw) => validateAndForward(factSchemas['wakeup'], raw, (data) => factsSink?.handleWakeup?.(data)))
    socket.on('session-end', (raw, ack) => {
        // ack 制：CLI 关 socket 前等这个回执（shared/socket.ts 的 session-end 注释）
        const parsed = factSchemas['session-end'].safeParse(raw)
        if (!parsed.success) {
            ack?.({ ok: false })
            return
        }
        const sessionAccess = resolveSessionAccess(parsed.data.sid)
        if (!sessionAccess.ok) {
            emitAccessError('session', parsed.data.sid, sessionAccess.reason)
            ack?.({ ok: false })
            return
        }
        factsSink?.handleSessionEnd?.(parsed.data)
        forcePushUnsubmittedAfterEnd(parsed.data.sid)
        ack?.({ ok: true })
    })

    // Socket adapter 只校验批次外层和会话访问权；每种 fact 的语义由 module 内部收窄。
    socket.on('messages-facts', (data: { sid?: unknown; facts?: unknown }) => {
        if (!data || typeof data.sid !== 'string' || !Array.isArray(data.facts)) return
        const sessionAccess = resolveSessionAccess(data.sid)
        if (!sessionAccess.ok) {
            emitAccessError('session', data.sid, sessionAccess.reason)
            return
        }
        publishMessageFacts(messageFactsProcessor.process({
            sessionId: data.sid,
            facts: data.facts,
        }))
    })

    // rewind 两段回报 SSE 事件（shared SyncEventSchema 已收录 rewind-truncated / rewind-completed）
    const emitRewindEvent = (event: Extract<SyncEvent, { type: 'rewind-truncated' | 'rewind-completed' }>) => {
        onWebappEvent?.(event)
    }

    // rewind 截断成功（CLI 两段回报第一段，含 CLI 反查的锚点批首行 seq）：
    // daemon 即刻软删除（先 CLI 截断成功再 daemon 删），随即转 SSE 过渡态。
    // 软删除带上界（M3）：只删 rewind 受理时点已存在的行——回报迟到时，受理后新发的消息不被误删。
    // ack 确认制（M5）：CLI 可靠队列据此出队；去重后重放回报仅回 ack（软删除/SSE 不重复执行）
    socket.on('rewind-truncated', (data: { sid: string; nativeId: string; deleteFromSeq: number }, ack?: () => void) => {
        // deleteFromSeq 须为正整数（seq 从 1 起）：daemon 是软删除的执行端，CLI 端 reportRewindCompletion
        // 的 >0 防御不足以兜底异常载荷——0/负数会让 seq >= fromSeq 命中全部行，整会话历史被软删除
        if (!data || typeof data.sid !== 'string'
            || typeof data.nativeId !== 'string' || data.nativeId.length === 0
            || !Number.isInteger(data.deleteFromSeq) || data.deleteFromSeq <= 0) {
            ack?.()
            return
        }
        const sessionAccess = resolveSessionAccess(data.sid)
        if (!sessionAccess.ok) {
            emitAccessError('session', data.sid, sessionAccess.reason)
            ack?.()
            return
        }
        // 软删规则（幂等重放判定/上界消费）在受理 module；adapter 只做载荷校验、访问权与 SSE 翻译
        const executed = intakeProcessor.rewindTruncate({
            sessionId: data.sid,
            nativeId: data.nativeId,
            deleteFromSeq: data.deleteFromSeq,
        })
        if (executed) {
            emitRewindEvent({ type: 'rewind-truncated', sessionId: data.sid, deleteFromSeq: data.deleteFromSeq })
        }
        ack?.()
    })

    // rewind 终态（CLI 两段回报第二段）：filesRestored false 时 error 携带原因，转 SSE。
    // 重放安全（web 无进行中态即忽略），ack 确认制同上
    socket.on('rewind-completed', (data: { sid: string; filesRestored: boolean; error?: string; skippedLinks?: number }, ack?: () => void) => {
        if (!data || typeof data.sid !== 'string' || typeof data.filesRestored !== 'boolean'
            || (data.error !== undefined && typeof data.error !== 'string')
            || (data.skippedLinks !== undefined && typeof data.skippedLinks !== 'number')) {
            ack?.()
            return
        }
        const sessionAccess = resolveSessionAccess(data.sid)
        if (!sessionAccess.ok) {
            emitAccessError('session', data.sid, sessionAccess.reason)
            ack?.()
            return
        }
        emitRewindEvent({ type: 'rewind-completed', sessionId: data.sid, filesRestored: data.filesRestored, error: data.error, skippedLinks: data.skippedLinks })
        ack?.()
    })
}
