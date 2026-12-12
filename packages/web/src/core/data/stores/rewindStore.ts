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

import { create } from 'zustand'
import { SyncEventSchema, type SyncEvent } from '@mobi/shared'
import { rewindFrom } from '@/core/data/stores/messageWindowStore'
import { captureAuthGeneration, type AuthGeneration } from './authGeneration'

/**
 * rewind 生命周期 store（per-session keyed，SSEProvider 写入、ChatContainer 消费）。
 *
 * 职责：承载两段回报（rewind-truncated → rewind-completed）的会话内状态机，
 * 供 ChatContainer 追加本地合成块（起点/终点）、驱动 isRewindInProgress 禁用 sender、
 * 30s 超时兜底解锁。对齐 backgroundTasksStore 的「SSE 层写、组件层读」模式。
 */

/** rewind-truncated SSE 载荷（shared SyncEventSchema 已收录，单一来源） */
export type RewindTruncatedEvent = Extract<SyncEvent, { type: 'rewind-truncated' }>

/** rewind-completed SSE 载荷（终态；filesRestored false 时 error 携带原因） */
export type RewindCompletedEvent = Extract<SyncEvent, { type: 'rewind-completed' }>

export type RewindSseEvent = RewindTruncatedEvent | RewindCompletedEvent

/** rewind 进行中状态（beginRewind 创建，completeRewind 清除） */
export type RewindProgress = {
    /** rewind 目标锚点（用户消息 nativeId）；远端发起进入时为空串（SSE 载荷不含锚点，仅存档不消费） */
    nativeId: string
    /** 回退发起时的代际，仅限制页面短反馈，不改变状态机。 */
    feedbackGeneration: AuthGeneration
    /** Web 确认 rewind 的时刻（POST 受理成功后） */
    startedAt: number
    /** rewind-truncated 到达时刻（null = 截断未回报）；30s 超时兜底自此起算 */
    truncatedAt: number | null
    /** 截断起始 seq（消息窗口清除范围，Task 14 消费） */
    deleteFromSeq: number | null
}

/** rewind 终态快照（保留供「已回退至此」分隔线与会话视图存续期渲染） */
export type RewindCompletion = {
    nativeId: string
    feedbackGeneration: AuthGeneration
    filesRestored: boolean
    error?: string
    /** 被安全护栏跳过的文件数（spec E2，symlink/链接） */
    skippedLinks?: number
    completedAt: number
}

interface RewindState {
    progressBySession: Map<string, RewindProgress>
    completionBySession: Map<string, RewindCompletion>
    /** Web 确认 rewind（POST 受理成功）→ 进入进行中态（清掉旧终态） */
    beginRewind: (sessionId: string, nativeId: string, feedbackGeneration?: AuthGeneration) => void
    /** SSE rewind-truncated → 记录截断回报（30s 超时兜底自此起算） */
    markTruncated: (sessionId: string, deleteFromSeq: number) => void
    /** SSE rewind-completed / 超时兜底 → 终态（清除进行中态）。返回是否生效（false = 守卫吞掉，无进行中态） */
    completeRewind: (sessionId: string, filesRestored: boolean, error?: string, skippedLinks?: number) => boolean
    /** 用户发新消息（新对话开始）→ 清除终态快照，「已回退至此」分隔线随之消失 */
    clearCompletion: (sessionId: string) => void
    /** 会话视图卸载清理 */
    clearSession: (sessionId: string) => void
}

export const useRewindStore = create<RewindState>((set) => ({
    progressBySession: new Map(),
    completionBySession: new Map(),

    beginRewind: (sessionId, nativeId, feedbackGeneration = captureAuthGeneration()) =>
        set((state) => ({
            progressBySession: new Map(state.progressBySession).set(sessionId, {
                nativeId,
                feedbackGeneration,
                startedAt: Date.now(),
                truncatedAt: null,
                deleteFromSeq: null,
            }),
            // 新一轮 rewind 开始：旧终态分隔线让位
            completionBySession: (() => {
                const next = new Map(state.completionBySession)
                next.delete(sessionId)
                return next
            })(),
        })),

    markTruncated: (sessionId, deleteFromSeq) =>
        set((state) => {
            const prev = state.progressBySession.get(sessionId)
            if (!prev) return state
            const next = new Map(state.progressBySession)
            next.set(sessionId, { ...prev, truncatedAt: Date.now(), deleteFromSeq })
            return { progressBySession: next }
        }),

    completeRewind: (sessionId, filesRestored, error, skippedLinks) => {
        let applied = false
        set((state) => {
            const prev = state.progressBySession.get(sessionId)
            const existingCompletion = state.completionBySession.get(sessionId)
            // 守卫：无进行中态时区分两种情况——
            // 1) corrective 覆盖（T4 路径 B refusal）：progress 不存在但已有 completion
            //    （onRewindTruncated 先 emit success 删了 progress，随后 corrective
            //    emitRewindCompleted(false, refused) 到达）→ 允许覆盖已存的 success completion
            // 2) stray：progress 与 completion 均不存在（页面重载/SSE 重连后迟到）→ 丢弃，
            //    不注入幽灵终态（无对应 rewind 的「已回退至此」分隔线）
            if (!prev && !existingCompletion) return state
            applied = true
            const nextProgress = new Map(state.progressBySession)
            nextProgress.delete(sessionId)
            const nextCompletion = new Map(state.completionBySession)
            // corrective 覆盖时保留原 nativeId（progress 已无，从 existingCompletion 取）
            const nativeId = prev?.nativeId ?? existingCompletion?.nativeId ?? ''
            nextCompletion.set(sessionId, {
                nativeId,
                feedbackGeneration: prev ? prev.feedbackGeneration : existingCompletion?.feedbackGeneration ?? null,
                filesRestored,
                error,
                skippedLinks,
                completedAt: Date.now(),
            })
            return { progressBySession: nextProgress, completionBySession: nextCompletion }
        })
        return applied
    },

    clearCompletion: (sessionId) =>
        set((state) => {
            if (!state.completionBySession.has(sessionId)) return state
            const nextCompletion = new Map(state.completionBySession)
            nextCompletion.delete(sessionId)
            return { completionBySession: nextCompletion }
        }),

    clearSession: (sessionId) =>
        set((state) => {
            if (!state.progressBySession.has(sessionId) && !state.completionBySession.has(sessionId)) return state
            const nextProgress = new Map(state.progressBySession)
            nextProgress.delete(sessionId)
            const nextCompletion = new Map(state.completionBySession)
            nextCompletion.delete(sessionId)
            return { progressBySession: nextProgress, completionBySession: nextCompletion }
        }),
}))

/** 指定会话的 rewind 进行中状态（无则 undefined——zustand Object.is 稳定） */
export function useRewindProgress(sessionId: string): RewindProgress | undefined {
    return useRewindStore((state) => state.progressBySession.get(sessionId))
}

/** 指定会话的最近一次 rewind 终态（无则 undefined） */
export function useRewindCompletion(sessionId: string): RewindCompletion | undefined {
    return useRewindStore((state) => state.completionBySession.get(sessionId))
}

/**
 * 从未知 SSE 事件中解析 rewind 两段回报（SSEClient 只 JSON.parse 不做 zod 校验）。
 * 形状校验复用 shared SyncEventSchema（单一来源，避免 web 侧手写副本静默失配）——
 * 先按 type 字段判别（非 rewind 事件零成本直返 null，不跑整个 union 的 zod parse），
 * 再 safeParse 收敛形状，不符返回 null。
 */
export function parseRewindSseEvent(event: unknown): RewindSseEvent | null {
    if (!event || typeof event !== 'object') return null
    const type = (event as Record<string, unknown>).type
    if (type !== 'rewind-truncated' && type !== 'rewind-completed') return null
    const parsed = SyncEventSchema.safeParse(event)
    if (!parsed.success) return null
    return parsed.data.type === 'rewind-truncated' || parsed.data.type === 'rewind-completed'
        ? parsed.data
        : null
}

/**
 * SSE rewind 两段回报接入（SSEProvider 在 handleSyncEvent 分发前调用）：
 * 识别并消费事件，返回 true 表示已消费（调用方跳过后续 switch）。
 * truncated 到达即清消息窗口（seq >= deleteFromSeq 的已加载行，与 daemon 软删除同范围）——
 * 无论会话视图是否挂载，窗口数据保持正确，切回时无需补拉。
 */
export function ingestRewindSseEvent(event: unknown): boolean {
    const parsed = parseRewindSseEvent(event)
    if (!parsed) return false
    const store = useRewindStore.getState()
    if (parsed.type === 'rewind-truncated') {
        // 远端发起（另一 tab/设备 rewind，本 tab 无进行中态）→ 由 truncated 驱动进入生命周期（#4）：
        // 后续 completed 落终态（「已回退至此」分隔线）、30s 超时兜底随之生效，sender 同步禁用。
        // 载荷不含锚点，nativeId 留空（completion.nativeId 仅存档不消费）；
        // 本地已发起则不覆盖（保留真实锚点）。页面重载后迟到的孤立 truncated 会被
        // daemon 去重挡住（M5 不重放广播），到达即说明 rewind 真实在途
        if (!store.progressBySession.get(parsed.sessionId)) {
            store.beginRewind(parsed.sessionId, '')
        }
        store.markTruncated(parsed.sessionId, parsed.deleteFromSeq)
        rewindFrom(parsed.sessionId, parsed.deleteFromSeq)
    } else {
        store.completeRewind(parsed.sessionId, parsed.filesRestored, parsed.error, parsed.skippedLinks)
    }
    return true
}
