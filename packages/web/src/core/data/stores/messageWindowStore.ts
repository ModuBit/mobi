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
 * Per-session 消息窗口 store（仿 hapi message-window-store）。
 *
 * 与其他 store 不同，这里不用 zustand——其他 store 是全局 singleton（一个连接、一个 auth 状态），
 * 而消息窗口是 per-session keyed 的：用户可能同时打开多个 session，各自维护独立的消息列表、
 * 滚动位置、分页游标。因此用模块级 Map<sessionId, State> + Set<sessionId, listeners> pub/sub
 * 手写 external store，配合 React useSyncExternalStore 消费。generation 字段用于异步竞态防护
 *（fetch in flight 时若窗口被 clear，旧响应自动失效）。
 */

import type { DecryptedMessage, MessageStatus } from '@/core/data/api/types'
import type { MobiApi } from '@/core/data/api/client'
import type { SnapshotBlock, SnapshotBlockDelta } from '@mobi/shared'
import { applySnapshotBlockDeltas, locateSnapshotBlocks } from '@mobi/shared'
import { isTurnResultContent } from '@mobi/shared/messages'
import { resolveMessageCache } from '@/core/data/cache/messageCache'
import { maybePublishLiveNotice } from '@/core/data/stores/liveNoticeStore'
import { compareMessages, mergeMessages, isQueuedInMobi } from '@/core/lib/messages'
import { markMessagesSubmitted as applyMarkSubmitted } from '@/core/lib/markMessagesSubmitted'
import { trimByTurnBoundary } from '@/domain/chat/turnBoundary'

/** 贴底稳定大小（用户在底部看最新） */
export const VISIBLE_WINDOW = 400
/** 上滚看历史的容忍上限（2× VISIBLE_WINDOW，对齐 hapi 双阈值语义） */
export const EXPAND_WINDOW = 800

export interface MessageWindowState {
    sessionId: string
    messages: DecryptedMessage[]
    hasMore: boolean
    oldestSeq: number | null
    isLoading: boolean
    isLoadingMore: boolean
    messagesVersion: number
    /** 首页是否已成功拉取过一次（防多消费方 useMessages effect 重复触发 fetchLatest 致空会话循环） */
    hasFetchedLatest: boolean
    /**
     * 最近一次**实时**活动时刻（ms）：消息落地（full / delta 帧 / 实时新消息）与
     * 非消息的会话事件（session-updated 携带 runtimeState：任务进度、上下文水位等）都刷新。
     * 不用于渲染——供「运行指示静默告警」判活跃。不能用行的 createdAt 代替：
     * snapshot delta 只改 content、行 createdAt 保持流首帧时刻，模型恢复输出后
     * 活跃时间不会前进（still waiting 一旦出现就永不重置）。
     * backfill 重播 / 历史分页不计入（历史到达不是模型活动）。
     */
    lastActivityAt: number | null
}

export const EMPTY_STATE: MessageWindowState = {
    sessionId: 'unknown',
    messages: [],
    hasMore: false,
    oldestSeq: null,
    isLoading: false,
    isLoadingMore: false,
    messagesVersion: 0,
    hasFetchedLatest: false,
    lastActivityAt: null,
}

interface InternalState extends MessageWindowState {
    latestGeneration: number
    olderGeneration: number
    /**
     * 用户正在上滚阅读历史（following=false）。
     *
     * 阅读期间**暂停 turn 边界裁剪**：裁剪从头部丢整 turn，而用户此刻看的就是窗口头部——
     * 历史上滚加载进来的旧消息会被每次流式 ingest 立刻裁掉（实测 12 页加载全部 200，
     * 渲染气泡数纹丝不动），用户视角是「加载完成后内容整段消失/上移」。回到贴底后
     * 由 setHistoryReading 立即收敛，内存钳制恢复。
     */
    historyReading: boolean
}

function createState(sessionId: string): InternalState {
    return { ...EMPTY_STATE, sessionId, latestGeneration: 0, olderGeneration: 0, historyReading: false }
}

const states = new Map<string, InternalState>()
const listeners = new Map<string, Set<() => void>>()
/** 进行中的 latest 拉取（sessionId → generation），见 fetchLatestMessages 的在途去重 */
const latestInFlight = new Map<string, number>()

/**
 * 已撤回行的墓碑（per-session Set<string>，成员为 localId 与 id 双锚点）。
 *
 * 存放位置选在 messageWindowStore（而非 withdrawStore）：拦截点在 merge/ingest——
 * 迟到的 acked 行广播 / snapshot 重放会以「本地不存在的 id」进入合并路径，被当新增插入
 * → 已撤回行复活（E2E 缺陷）；闸门必须落在数据入库前，与窗口数据同生命周期最内聚。
 * 有界性：clearMessageWindow（会话删除）随窗口状态一并清除；成员只在撤回时追加
 * （撤回低频，字符串 id 量级）——与 states Map 同款内存画像，不违反内存纪律（D10）。
 */
const withdrawnTombstones = new Map<string, Set<string>>()

/** 记录撤回墓碑（幂等） */
function recordWithdrawnIds(sessionId: string, ids: Array<string | null | undefined>): void {
    let set = withdrawnTombstones.get(sessionId)
    for (const id of ids) {
        if (!id) continue
        if (!set) {
            set = new Set()
            withdrawnTombstones.set(sessionId, set)
        }
        set.add(id)
    }
}

/** 该行是否已被撤回（localId / id 任一命中墓碑即命中） */
function isWithdrawn(sessionId: string, m: DecryptedMessage): boolean {
    const tombstone = withdrawnTombstones.get(sessionId)
    if (!tombstone || tombstone.size === 0) return false
    return (m.localId != null && tombstone.has(m.localId)) || (m.id != null && tombstone.has(m.id))
}

/**
 * 乱序 append 修复：窗口数组除「刚追加的末行」外恒有序（fetch/reconcile 排序入窗 +
 * 每次实时 append 都走本函数），乱序只可能出现在末尾——把末行 pop 出、从后向前找
 * 正确位置 splice 回去，其余行引用原样不动。position 回填的消息（turn-diff 审查卡
 * positionAt = 归属 result-1）晚于 position 已跳变的 queue 气泡到达时，盲目 append
 * 会把卡片压到气泡之后（E2E 实锤）；有序时调用方守卫拦截，本函数不进热路径。
 */
function insertOutOfOrderTail(messages: DecryptedMessage[]): DecryptedMessage[] {
    return insertOrdered(messages.slice(0, -1), messages[messages.length - 1]!)
}

/** 过滤墓碑命中行（fetch/ingest 入库前的统一闸门） */
function filterWithdrawn(sessionId: string, messages: DecryptedMessage[]): DecryptedMessage[] {
    const tombstone = withdrawnTombstones.get(sessionId)
    if (!tombstone || tombstone.size === 0) return messages
    return messages.filter(m => !isWithdrawn(sessionId, m))
}

/**
 * 有序插入一条消息（其余行引用原样不动），返回新数组。
 *
 * 乐观消息必须走这里而不是裸 append：它没有 positionAt，compareMessages 用 createdAt 兜底
 * （= 发送时刻，晚于一切已锚定行、早于一切 snapshot 行）。裸 append 会把它排到尾部残余的
 * snapshot 行之后——用户气泡被幽灵流式行压在上面（2026-10 报障「用户消息上方多出 thinking」）。
 */
function insertOrdered(messages: DecryptedMessage[], message: DecryptedMessage): DecryptedMessage[] {
    let idx = messages.length
    while (idx > 0 && compareMessages(messages[idx - 1]!, message) > 0) idx--
    if (idx === messages.length) return [...messages, message]
    const next = messages.slice()
    next.splice(idx, 0, message)
    return next
}

/**
 * 剪掉窗口内全部 snapshot 行（未等到 full 的流式预览）。
 *
 * 只在 turn 终态（result 实时入库）时调用：turn 结束即不存在活流，任何残留 snapshot 行
 * 都不可能再推进。它们会被 compareMessages 判「锚点在未来」，永久钉在窗口尾部——
 * 中断/被拒的死流基线经 resync 重放后即成为「凭空多出的 thinking」。
 */
function dropSnapshotRows(messages: DecryptedMessage[]): DecryptedMessage[] {
    if (!messages.some(m => m.snapshot)) return messages
    return messages.filter(m => !m.snapshot)
}

/** 测试用：清空所有 store 状态（vitest 隔离） */
export function _resetForTest(): void {
    states.clear()
    listeners.clear()
    withdrawnTombstones.clear()
    latestInFlight.clear()
}

function getState(sessionId: string): InternalState {
    const existing = states.get(sessionId)
    if (existing) return existing
    const created = createState(sessionId)
    states.set(sessionId, created)
    return created
}

function notify(sessionId: string): void {
    const subs = listeners.get(sessionId)
    if (!subs) return
    for (const l of subs) l()
}

function setState(sessionId: string, next: InternalState): void {
    states.set(sessionId, next)
    notify(sessionId)
}

function updateState(sessionId: string, updater: (prev: InternalState) => InternalState): void {
    const prev = getState(sessionId)
    const next = updater(prev)
    if (next !== prev) setState(sessionId, next)
}

/** 派生字段重算（messagesVersion 递增）。oldestSeq 由调用方按需传入——只在 fetchLatest/fetchOlder merge 后算，流式期不扫 */
function buildState(prev: InternalState, updates: Partial<MessageWindowState>): InternalState {
    const messages = updates.messages ?? prev.messages
    const messagesChanged = messages !== prev.messages
    // oldestSeq 不在每次 buildState 全扫（流式期每条 chunk O(n) 浪费）；
    // 仅 fetchLatest/fetchOlder merge 后显式传入 updates.oldestSeq，其余用 prev.oldestSeq
    const oldestSeq = updates.oldestSeq !== undefined ? updates.oldestSeq : prev.oldestSeq
    const next: InternalState = {
        ...prev,
        ...updates,
        messages,
        oldestSeq,
        messagesVersion: messagesChanged ? prev.messagesVersion + 1 : prev.messagesVersion,
    }
    // 无实质变化（messages + 派生字段均未变）→ 返回 prev 引用，让 updateState 的 no-op 守卫生效，避免无意义 notify
    if (next.messages === prev.messages
        && next.hasMore === prev.hasMore
        && next.isLoading === prev.isLoading
        && next.isLoadingMore === prev.isLoadingMore
        && next.oldestSeq === prev.oldestSeq
        && next.messagesVersion === prev.messagesVersion
        && next.hasFetchedLatest === prev.hasFetchedLatest
        && next.lastActivityAt === prev.lastActivityAt) {
        return prev
    }
    return next
}

/** 求 messages 中最小 seq（仅 fetchLatest/fetchOlder 调用，流式期不触发） */
function computeOldestSeq(messages: DecryptedMessage[]): number | null {
    let oldest: number | null = null
    for (const m of messages) {
        if (typeof m.seq === 'number' && (oldest === null || m.seq < oldest)) oldest = m.seq
    }
    return oldest
}

/**
 * 合并后的统一裁剪口：仅历史未穷尽（hasMore=true）时裁——历史已全部加载时裁掉的行
 * 上滚拉不回（fetchOlder 被 !hasMore 守卫拦截），用户将永久丢失这段查看能力。
 * 实际发生裁剪时重算 oldestSeq（fetchOlder 游标指向新的最老行，从那里继续往前拉）。
 */
function trimAfterMerge(prev: InternalState, messages: DecryptedMessage[]): { messages: DecryptedMessage[]; oldestSeq: number | null | undefined } {
    if (!prev.hasMore) return { messages, oldestSeq: undefined }
    // 用户正在读历史（上滚加载的旧消息就贴在窗口头部）：此刻裁头 = 裁掉用户正在看的内容
    if (prev.historyReading) return { messages, oldestSeq: undefined }
    const trimmed = trimByTurnBoundary(messages)
    if (trimmed === messages) return { messages, oldestSeq: undefined }
    return { messages: trimmed, oldestSeq: computeOldestSeq(trimmed) }
}

/**
 * 标记用户是否正在上滚阅读历史（following=false）。阅读期间暂停窗口裁剪（见
 * InternalState.historyReading）；恢复贴底时立即按 turn 边界收敛一次，把阅读期间
 * 积累的头部旧消息让出内存。
 */
export function setHistoryReading(sessionId: string, reading: boolean): void {
    _internal.updateState(sessionId, prev => {
        if (prev.historyReading === reading) return prev
        const next: InternalState = { ...prev, historyReading: reading }
        if (reading) return next
        const { messages, oldestSeq } = trimAfterMerge(next, next.messages)
        if (messages === next.messages) return next
        return { ...next, messages, oldestSeq: oldestSeq ?? next.oldestSeq, messagesVersion: prev.messagesVersion + 1 }
    })
}

/**
 * 整窗替换后的统一收口（fetchLatest / reconcile 共用）：窗口内容整体来自服务端响应，
 * 无论是否发生裁剪都必须重算 oldestSeq 游标（流式 ingest 不走这里——流式沿用
 * prev.oldestSeq 避免每条 chunk O(n)）。
 */
function replaceWindowAndTrim(prev: InternalState, messages: DecryptedMessage[], hasMore: boolean) {
    const { messages: trimmed, oldestSeq } = trimAfterMerge(prev, messages)
    return { messages: trimmed, hasMore, oldestSeq: oldestSeq ?? computeOldestSeq(trimmed), isLoading: false, hasFetchedLatest: true }
}

export function getMessageWindowState(sessionId: string): MessageWindowState {
    return getState(sessionId)
}

export function subscribeMessageWindow(sessionId: string, listener: () => void): () => void {
    const subs = listeners.get(sessionId) ?? new Set()
    subs.add(listener)
    listeners.set(sessionId, subs)
    return () => {
        const cur = listeners.get(sessionId)
        if (!cur) return
        cur.delete(listener)
        if (cur.size === 0) listeners.delete(sessionId)
    }
}

export function clearMessageWindow(sessionId: string): void {
    // 墓碑随窗口状态一并清除（有界性锚点：会话删除后同 id 新行不再被拦截）
    withdrawnTombstones.delete(sessionId)
    latestInFlight.delete(sessionId)
    const prev = getState(sessionId)
    setState(sessionId, {
        ...createState(sessionId),
        latestGeneration: prev.latestGeneration + 1,
        olderGeneration: prev.olderGeneration + 1,
    })
}

// 内部 helper（后续 task 用）
export const _internal = { getState, updateState, buildState }

// ──────────────────────────────────────────────────────────────
// 异步竞态防护 + 数据流入 action
// ──────────────────────────────────────────────────────────────

type AsyncKind = 'latest' | 'older'

function getGeneration(s: InternalState, kind: AsyncKind): number {
    return kind === 'latest' ? s.latestGeneration : s.olderGeneration
}
function setGeneration(s: InternalState, kind: AsyncKind, g: number): InternalState {
    return kind === 'latest' ? { ...s, latestGeneration: g } : { ...s, olderGeneration: g }
}
function beginAsyncGeneration(sessionId: string, kind: AsyncKind, updates: Partial<MessageWindowState>): number {
    let gen = 0
    _internal.updateState(sessionId, prev => {
        gen = getGeneration(prev, kind) + 1
        return setGeneration(_internal.buildState(prev, updates), kind, gen)
    })
    return gen
}
function isCurrentGeneration(sessionId: string, kind: AsyncKind, gen: number): boolean {
    return getGeneration(_internal.getState(sessionId), kind) === gen
}
function updateStateForGeneration(sessionId: string, kind: AsyncKind, gen: number, updater: (prev: InternalState) => InternalState): void {
    _internal.updateState(sessionId, prev => getGeneration(prev, kind) !== gen ? prev : updater(prev))
}

/**
 * 拉取首页消息（首次进入 / 重连补拉）。
 * generation 防竞态：await 前后校验当前 generation，过期请求丢弃。
 * merge 不覆盖——SSE 已到的消息不会被首页响应冲掉。
 */
export async function fetchLatestMessages(api: MobiApi, sessionId: string): Promise<void> {
    const prev = _internal.getState(sessionId)
    if (prev.isLoading) return
    // 在途去重：isLoading 锁只在 store 为空时生效——SSE 快照先于首拉入库时（冷加载下
    // 两个消费方的 mount effect 先后触发，perf/基线.md 长任务归因实测）isEmpty=false →
    // isLoading 恒为 false，并发第二笔不会被任何锁挡住，只会被 generation 判废，纯浪费。
    // 记录在途 generation：同会话已有在途拉取则直接复用其结果；store 被 clear（generation
    // 递增）后在途记录过期，放行新拉取
    const inFlight = latestInFlight.get(sessionId)
    if (inFlight !== undefined) {
        if (isCurrentGeneration(sessionId, 'latest', inFlight)) return
        latestInFlight.delete(sessionId)
    }
    // isLoading 语义 = 「首次加载且 store 无数据」。
    // 重连补拉（store 已有数据）静默 merge，不翻 isLoading —— 它是「空列表首拉」信号，
    // 页面以 hasFetchedLatest 驱动历史加载占位；补拉翻 isLoading 会让占位态凭空重现。
    const isEmpty = prev.messages.length === 0
    const gen = beginAsyncGeneration(sessionId, 'latest', { isLoading: isEmpty })
    latestInFlight.set(sessionId, gen)
    try {
        const res = await api.messages.list(sessionId, { beforeSeq: undefined })
        if (!isCurrentGeneration(sessionId, 'latest', gen)) return
        updateStateForGeneration(sessionId, 'latest', gen, prev => {
            // 撤回墓碑闸门：响应迟到 / daemon 侧撤回落库竞态时，响应仍可能含已撤回行——跳过不合并
            const merged = mergeMessages(prev.messages, filterWithdrawn(sessionId, res.data.messages))
            // turn 边界裁剪（#40 C-1）：重连补拉把窗口带回全量时收敛内存
            return _internal.buildState(prev, replaceWindowAndTrim(prev, merged, res.data.page.hasMore))
        })
    } catch (err) {
        // 静默吞错会让首次加载失败时用户看到空会话（ChatWelcome）无反馈——至少留日志便于诊断
        console.error('[messageWindowStore] fetchLatest failed', sessionId, err)
        if (!isCurrentGeneration(sessionId, 'latest', gen)) return
        // 失败也置 hasFetchedLatest=true 避免空会话循环（用户切走再切回 clear 重置后会重试）
        updateStateForGeneration(sessionId, 'latest', gen, prev => _internal.buildState(prev, { isLoading: false, hasFetchedLatest: true }))
    } finally {
        if (latestInFlight.get(sessionId) === gen) latestInFlight.delete(sessionId)
    }
}

/**
 * 上滚加载历史。游标用 oldestSeq；merge 到 messages 头部。
 * generation 防竞态同 fetchLatest。
 */
export async function fetchOlderMessages(api: MobiApi, sessionId: string, signal?: AbortSignal): Promise<void> {
    const prev = _internal.getState(sessionId)
    if (signal?.aborted || prev.isLoadingMore || !prev.hasMore || prev.oldestSeq === null) return
    const gen = beginAsyncGeneration(sessionId, 'older', { isLoadingMore: true })
    const releasePage = () => updateStateForGeneration(sessionId, 'older', gen, p => _internal.buildState(p, { isLoadingMore: false }))
    // 取消即归还分页锁，不能等传输异步 reject：重新挂载可能已在同一帧开始恢复。
    signal?.addEventListener('abort', releasePage, { once: true })
    try {
        signal?.throwIfAborted()
        const res = await api.messages.list(sessionId, { beforeSeq: prev.oldestSeq }, { signal })
        // 自动恢复已结束：即使传输恰好已完成，也不能把取消的一页补进窗口。
        signal?.throwIfAborted()
        if (!isCurrentGeneration(sessionId, 'older', gen)) return
        updateStateForGeneration(sessionId, 'older', gen, p => {
            const merged = mergeMessages(filterWithdrawn(sessionId, res.data.messages), p.messages)
            return _internal.buildState(p, { messages: merged, hasMore: res.data.page.hasMore, isLoadingMore: false, oldestSeq: computeOldestSeq(merged) })
        })
    } catch (err) {
        if (!signal?.aborted) console.error('[messageWindowStore] fetchOlder failed', sessionId, err)
        releasePage()
    } finally {
        signal?.removeEventListener('abort', releasePage)
    }
}

/**
 * SSE 增量入库（message-received / message-snapshot）。
 * 用 resolveMessageCache 逐条 reduce，保留 snapshot→full 替换清理语义。
 * 不分路径、不 trim——窗口裁剪由上层 effect 负责。
 * backfill（daemon attach 补写路径的重播标记）：只 merge 已在窗口的行——历史行重播以旧
 * positionAt/乱序 append 会出 ghost 气泡；窗口外行直接丢弃（fetchLatest 自带补写后的 metadata）。
 */
export function ingestIncomingMessages(sessionId: string, incoming: DecryptedMessage[], options?: { skipIfNotSnapshot?: boolean; backfill?: boolean }): void {
    // 撤回墓碑闸门：迟到的同 id 广播不复活已撤回行（E2E 缺陷）
    incoming = filterWithdrawn(sessionId, incoming)
    if (incoming.length === 0) return
    // 实时系统提示发布（02 票）：warning informational 经 liveNoticeStore 弹页头横幅。
    // backfill 重播是历史行回放（补写路径），不属实时信号，跳过——「刷新即消失」的保证点
    if (!options?.backfill) {
        for (const m of incoming) maybePublishLiveNotice(sessionId, m)
    }
    _internal.updateState(sessionId, prev => {
        // backfill 预过滤（与 filterWithdrawn 同构的前置闸门）：merge 不引入新 id，Set 一次
        // 建好即可——历史行重播批量到达时避免逐行 O(窗口) 线性扫
        let effective = incoming
        if (options?.backfill) {
            const known = new Set(prev.messages.map(m => m.id))
            effective = incoming.filter(m => known.has(m.id))
            if (effective.length === 0) return prev
        }
        let messages = prev.messages
        for (const m of effective) {
            messages = resolveMessageCache(messages, m, options)
        }
        if (messages === prev.messages) return prev
        // 乱序到达守卫：常态 positionAt 单调（append 即有序）零成本放行；末尾逆序
        // （position 回填消息晚到）时只把末行插回正确位置，其余行引用不动
        const prevTail = prev.messages[prev.messages.length - 1]
        const tail = messages[messages.length - 1]
        if (tail !== prevTail && prevTail !== undefined && compareMessages(prevTail, tail!) > 0) {
            messages = insertOutOfOrderTail(messages)
        }
        // turn 终态（result 实时入库）→ 剪掉窗口内残留的流式快照行：turn 已结束，这些流
        // 不可能再等到 full。backfill 是历史回放（重连补拉），不能据此判活流已死。
        if (!options?.backfill && effective.some(m => isTurnResultContent(m.content))) {
            messages = dropSnapshotRows(messages)
        }
        // 实时入库时刻（活跃判据）：backfill 是历史重播，不代表模型在活动，沿用旧值
        const lastActivityAt = options?.backfill ? prev.lastActivityAt : Date.now()
        // turn 边界裁剪（#40 C-1）：超阈值时裁头，游标随裁剪点前移（历史由 fetchOlder 回补）
        const { messages: trimmed, oldestSeq: trimmedOldest } = trimAfterMerge(prev, messages)
        if (trimmed !== messages) {
            return _internal.buildState(prev, { messages: trimmed, oldestSeq: trimmedOldest, lastActivityAt })
        }
        // oldestSeq：prev 无值（空 store 首次 SSE 早到）则算一次建立游标；
        // 流式期 prev.oldestSeq 已有，新消息 seq 递增不改变 min，沿用 prev.oldestSeq 避免每条 chunk O(n)
        const oldestSeq = prev.oldestSeq === null ? computeOldestSeq(messages) : prev.oldestSeq
        return _internal.buildState(prev, { messages, oldestSeq, lastActivityAt })
    })
}

/**
 * SSE snapshot 增量帧入库（message-snapshot-delta，delta 协议票 02）。
 *
 * 按 localId 定位窗口内该 snapshot 消息，baseRev 严格衔接才应用 op（与 daemon/shared 的
 * apply 语义同源）；任何不衔接/无记录/违规 op 均 no-op——丢弃优于错乱，等全量基线
 * （resync 补发或 message-snapshot 全量）或 full message 终态替换。
 * 应用成功后浅拷贝目标消息行（数组新引用驱动下游 memo；content 内部 blocks 就地变异，
 * 旧行已被替换丢弃）并推进 snapshotRev 供下一帧衔接校验。
 */
export function ingestSnapshotDelta(
    sessionId: string,
    frame: { localId: string; rev: number; baseRev: number; deltas: SnapshotBlockDelta[] },
): void {
    _internal.updateState(sessionId, prev => {
        // 只匹配流式 snapshot 行（snapshot 标记 + 已入 delta 链有 rev）：localId 命中普通行
        // （如 full message 落库行复用了流 uuid）时不得拼半截内容
        const idx = prev.messages.findIndex(
            m => m.snapshot && m.snapshotRev !== undefined && !isWithdrawn(sessionId, m)
                && (m.localId === frame.localId || m.id === frame.localId),
        )
        if (idx === -1) return prev
        const target = prev.messages[idx]
        // rev 严格衔接才应用（legacy 全量无 rev、落库行、失联后均不拼）
        if (target.snapshotRev !== frame.baseRev) {
            return prev
        }
        const blocks = locateSnapshotBlocks(target.content)
        if (blocks === null) return prev
        // 克隆 blocks 后再应用（O(#blocks) 对象浅拷贝，text/thinking 字符串引用共享）：
        // 旧行的 content 仍被下游 memo/normalize 引用，shared 的 apply 是就地变异，
        // 直接应用会造成撕裂读（旧引用看到半应用状态）且失败路径污染当前 state 无回滚
        const cloned = blocks.map(b => ({ ...b }))
        if (!applySnapshotBlockDeltas(cloned, frame.deltas)) {
            return prev
        }
        const nextMessages = prev.messages.slice()
        nextMessages[idx] = { ...target, snapshotRev: frame.rev, content: cloneSnapshotEnvelope(target.content, cloned) }
        // delta 帧是流式期最主要的活性信号（行 createdAt 不变）：刷新活跃时刻，
        // 运行指示的静默告警据此重新计时（见 MessageWindowState.lastActivityAt）
        return _internal.buildState(prev, { messages: nextMessages, lastActivityAt: Date.now() })
    })
}

/**
 * 记录一次**非消息**的实时活动（session-updated 携带 runtimeState：任务进度、上下文水位、
 * 运行状态翻转等）。静默告警的活动时间因此覆盖「模型没吐字、但 agent 仍在推进」的情形
 * （单纯靠消息行会误报「长时间无响应」，见 MessageWindowState.lastActivityAt）。
 *
 * 只更新**已有**窗口状态：从未进入会话页的会话不建状态（states Map 有界，随
 * clearMessageWindow 回收）；时间单调不回退（乱序到达的旧事件不覆盖新活动）。
 */
export function markSessionActivity(sessionId: string, at: number = Date.now()): void {
    const prev = states.get(sessionId)
    if (!prev || (prev.lastActivityAt !== null && prev.lastActivityAt >= at)) return
    setState(sessionId, _internal.buildState(prev, { lastActivityAt: at }))
}

/** 沿 snapshot 信封固定形状（content.content.data.message.content）克隆并替换 blocks——
 *  各层浅拷贝，仅 delta 应用涉及的末层换新 */
function cloneSnapshotEnvelope(content: unknown, blocks: SnapshotBlock[]): unknown {
    const c = content as { content?: { data?: { message?: { content?: unknown } } } }
    const envelope = c.content!
    const data = envelope.data!
    const message = data.message!
    return {
        ...c,
        content: { ...envelope, data: { ...data, message: { ...message, content: blocks } } },
    }
}

/**
 * rewind 超时对账（M4）：重拉首页并以服务端为准**替换**窗口内容——
 * 与 fetchLatest 的 merge 语义不同，服务端已软删除的行（SSE 事件丢失时本地残留）
 * 会被移除；仅保留本地未提交的乐观行（sending/queued/failed，服务端无对应行）。
 * 供超时兜底在解锁 sender 前收敛「界面 ↔ daemon DB」的失同步。
 */
export async function reconcileLatestMessages(api: MobiApi, sessionId: string): Promise<void> {
    const prev = _internal.getState(sessionId)
    if (prev.isLoading) return
    const gen = beginAsyncGeneration(sessionId, 'latest', {})
    try {
        const res = await api.messages.list(sessionId, { beforeSeq: undefined })
        if (!isCurrentGeneration(sessionId, 'latest', gen)) return
        updateStateForGeneration(sessionId, 'latest', gen, p => {
            // 服务端真相为主体；本地乐观行（未提交，服务端必然无行）merge 回来防丢输入——
            // sending/queued/failed 都可能尚未在服务端落行（queued = 运行中排队，POST 消费在途）。
            // 乐观行同样过撤回墓碑闸门：重入窗口的已撤回行不得借对账复活
            const localPending = filterWithdrawn(sessionId, p.messages.filter(m => m.status === 'sending' || m.status === 'queued' || m.status === 'failed'))
            const messages = mergeMessages(filterWithdrawn(sessionId, res.data.messages), localPending)
            // hasMore 必须跟随响应更新：替换后窗口只剩一页，沿用旧值 false 会让
            // 已加载的更早历史永远无法再加载（fetchOlderMessages 的 !prev.hasMore 守卫）
            return _internal.buildState(p, replaceWindowAndTrim(p, messages, res.data.page.hasMore))
        })
    } catch (err) {
        // 对账失败保持现状（超时兜底按原路径收尾），留日志诊断
        console.error('[messageWindowStore] reconcileLatest failed', sessionId, err)
        if (!isCurrentGeneration(sessionId, 'latest', gen)) return
        updateStateForGeneration(sessionId, 'latest', gen, p => _internal.buildState(p, { isLoading: false, hasFetchedLatest: true }))
    }
}

// ──────────────────────────────────────────────────────────────
// queued/optimistic actions
// ──────────────────────────────────────────────────────────────

/**
 * 按谓词过滤窗口消息（各「移除行」action 的共用脚手架）：
 * updateState + filter + 长度守卫（无行命中不动 state，避免无意义 notify）+ buildState。
 * 返回是否实际移除了行（供撤回判断「目标是否在本地窗口」）。
 */
function filterMessages(sessionId: string, pred: (m: DecryptedMessage) => boolean): boolean {
    let removed = false
    _internal.updateState(sessionId, prev => {
        const next = prev.messages.filter(pred)
        if (next.length === prev.messages.length) return prev
        removed = true
        return _internal.buildState(prev, { messages: next })
    })
    return removed
}

/** 乐观发送（useSendMessage onMutate） */
export function appendOptimisticMessage(sessionId: string, message: DecryptedMessage): void {
    _internal.updateState(sessionId, prev => _internal.buildState(prev, { messages: insertOrdered(prev.messages, message) }))
}

/** 取消排队（useCancelQueuedMessage onMutate）—— 按 localId 或 id 移除 */
export function removeOptimisticMessage(sessionId: string, localId: string): void {
    filterMessages(sessionId, m => m.localId !== localId && m.id !== localId)
}

/** SSE messages-submitted：queued 被 agent 消费，翻 lifecycleAt + lifecycle */
export function markMessagesSubmitted(sessionId: string, localIds: string[], submittedAt: number): void {
    if (localIds.length === 0) return
    _internal.updateState(sessionId, prev => {
        const next = applyMarkSubmitted(prev.messages, localIds, submittedAt)
        if (next === prev.messages) return prev
        return _internal.buildState(prev, { messages: next })
    })
}

/**
 * rewind 截断：清除窗口内 seq >= deleteFromSeq 的已加载行（与 daemon 软删除范围一致，spec §4.4）。
 * 无 seq 行（乐观/快照）保留——rewind 期间会话必为 idle，正常无在途行；
 * 清除后剩余不足视口时由 BubbleListChat 的 fill 级联自动 prepend 补足。
 * oldestSeq 不变（只删尾部，最小 seq 不动）。
 */
export function rewindFrom(sessionId: string, deleteFromSeq: number): void {
    filterMessages(sessionId, m => m.seq == null || m.seq < deleteFromSeq)
}

/**
 * 消息撤回（#53）：移除目标 localId 及其后全部行——与 daemon softDeleteMessagesFrom
 * 的「无上界软删除」对齐，兜住撤回期间竞态到达的后继行。锚点兼容 localId / id
 * （daemon 广播的 localId 取 row.localId ?? row.id）；目标不存在时不动任何行
 * （撤回尽力而为，fetchLatestMessages refetch 兜底对账）。
 *
 * 同时记 tombstone（目标锚点 + 被移除的全部尾随行，localId/id 双记）：迟到的 acked
 * 行广播 / snapshot 以同 id 重放时在 merge/ingest 前被跳过，防「已乐观移除的行被当
 * 新增合并」复活（E2E 缺陷）。
 *
 * 返回是否实际移除了行：SSE 层据此决定是否 refetch 对账——已乐观移除（本地窗口即
 * 一致状态）时跳过 refetch；目标不在本地窗口（另一端撤回 / 窗口外历史行）才拉取。
 */
export function withdrawFrom(sessionId: string, localId: string): boolean {
    const prev = _internal.getState(sessionId)
    recordWithdrawnIds(sessionId, [localId])
    const idx = prev.messages.findIndex(m => m.localId === localId || m.id === localId)
    if (idx !== -1) {
        for (const m of prev.messages.slice(idx)) {
            recordWithdrawnIds(sessionId, [m.localId, m.id])
        }
    }
    return filterMessages(sessionId, m => !isWithdrawn(sessionId, m))
}

/** 发送状态机（sending/sent/failed） */
export function updateMessageStatus(sessionId: string, localId: string, status: MessageStatus): void {
    if (!localId) return
    _internal.updateState(sessionId, prev => {
        let changed = false
        const next = prev.messages.map(m => {
            if (m.localId !== localId || m.status === status) return m
            changed = true
            return { ...m, status }
        })
        if (!changed) return prev
        return _internal.buildState(prev, { messages: next })
    })
}

/**
 * 清队列档批量取消（stopKind=turn-queue / turn-queue-tasks）：乐观移除全部本地 queued 行，
 * 与 daemon 批量物理删除同步发生——abort onSettled 的 fetchLatest 走 merge（只增/更新不删），
 * 缺这步服务端已删的 queued 行残留，QueuedMessagesBar 悬浮条不消失（E2E 缺陷）。
 * 展示口径单源 isQueuedInMobi：排除 status sending/failed 的乐观在途行（未被 daemon 建行的，
 * daemon 批删删不到它们，照常留在输入轨道）。
 */
export function removeQueuedMessages(sessionId: string): void {
    filterMessages(sessionId, m => !isQueuedInMobi(m))
}
