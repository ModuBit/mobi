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
import { compareMessages, isQueuedInMobi, mergeMessages, reuseUnchangedMessages } from '@/core/lib/messages'
import { markMessagesSubmitted as applyMarkSubmitted } from '@/core/lib/markMessagesSubmitted'
import { trimByTurnBoundary } from '@/domain/chat/turnBoundary'

/** 贴底稳定大小（用户在底部看最新） */
export const VISIBLE_WINDOW = 400
/** 上滚看历史的容忍上限（2× VISIBLE_WINDOW，对齐 hapi 双阈值语义） */
export const EXPAND_WINDOW = 800

/**
 * 缺口补拉的页数上限（含最新页）。
 *
 * 断连期间落库的行可能远多于一页（重工具会话一分钟几十行，一页 200 行只够几分钟）。
 * 补拉从最新页沿时间线向前翻到断连前沿之前为止；翻满上限仍没翻到，说明离开得太久——
 * 继续翻下去只会把大量即将被 turn 边界裁剪丢掉的行拉进内存（手机端有 OOM 风险），
 * 此时放弃衔接：窗口以拉到的最新几页为界，更早内容回落为「上滚按需加载」。
 */
export const GAP_FILL_MAX_PAGES = 5

/**
 * 「屏幕上已有内容」的消息拉取（缺口补拉、上滚翻页）单页请求的超时。
 *
 * axios 默认不超时：手机唤醒瞬间的第一个请求常被静默黑洞——连接已死但无人回 RST，
 * 请求会挂到 TCP 重传放弃（十几分钟起）。挂死的请求会一直占着在途位（缺口补拉）或分页锁
 * （上滚，之后的上滚全被 isLoadingMore 挡住、加载态常驻），所以每页各自带超时。
 *
 * 首拉（fetchLatestMessages）不设：它被误超时会让慢网络下的会话页落成空列表，而挂死
 * 只是骨架态多停一会儿，两害相权取其轻。
 */
export const PAGE_FETCH_TIMEOUT_MS = 30_000

/**
 * 缺口补拉失败后的退避重试间隔（逐次拉长）。
 *
 * 由 syncRenderedMessageGaps 的补拉轮次消费：失败不代表缺口已补，欠账保留，前台内按此
 * 节奏重试。用尽后：屏幕上已有内容的窗口到此为止，留给下一次触发（回前台 / 重连 / 回到
 * 会话页）再补——不无限重试，后端不可用时重试只是请求风暴；窗口里还没有服务端内容的
 * 窗口转入 {@link GAP_RESYNC_KEEPALIVE_MS} 慢速续试。
 */
export const GAP_RESYNC_RETRY_DELAYS_MS = [1_000, 3_000, 10_000]

/**
 * 快速退避用尽后的续试间隔，只给「窗口里还没有服务端内容」的在场欠补窗口。
 *
 * 首拉一直失败时页面空着（或只有零散实时行）。就此停手的话，接口恢复得比退避窗口慢、
 * 而连接又没断（不会有重连来触发）时，页面会一直停在失败态。订阅仍在、页面在前台的
 * 前提下按本间隔续试：30s 一发不是请求风暴，断连照旧作废排队中的续试（与快速退避同一套
 * 作废规则），到点时页面在后台也不补。
 */
export const GAP_RESYNC_KEEPALIVE_MS = 30_000

/**
 * 窗口的缺口欠账：断连期间落库的行可能没经 SSE 进窗，窗口自断连前沿 `anchorAt` 之后不连续。
 *
 * 缺口是**连接级**的（一次断连影响所有已建立的窗口），而窗口离开会话页不会清
 * （只有会话删除才清）——所以「哪个窗口欠补」由窗口自己记账，不能只盯当前路由的会话：
 *   - 断连时给每个已建立的窗口记一笔（anchorAt = 断连前沿，即当时窗口内已落库行的最大 positionAt）
 *   - 一次**发起于订阅确认之后**的拉取成功才销账（其快照不早于订阅，之后由实时行接续）
 *   - anchorAt 在断连那一刻定格：重连后实时行会先于补拉入窗，届时窗口尾部已越过缺口，不能用
 *
 * 锚点取 positionAt（时间线排序键，与服务端分页同一顺序）而不是 seq：排队消息被消费时
 * position_at 跳到消费时刻而 seq 不变，两者顺序并不一致——「按 seq 判是否衔接」会被这类
 * 跳变行骗过（页内最小 seq 已低于前沿，页底却还差几百行没翻到）。
 *
 * 欠账不只来自断连：**窗口尚无服务端背书时拉取失败**（见 InternalState.serverBacked）同样记一笔
 * （anchorAt = null，什么都没证实）——欠账是「这个窗口还没有被一次订阅内的成功拉取证实过」的
 * 统一表达，补拉轮次只认它。
 */
interface PendingGap {
    /** 记账时的连接缺口纪元 */
    epoch: number
    /** 断连前沿；null = 窗口里没有「已证实连续」的落库行（断连时没有已落库行，或无背书窗口首拉失败） */
    anchorAt: number | null
}

export interface MessageWindowState {
    sessionId: string
    messages: DecryptedMessage[]
    hasMore: boolean
    oldestSeq: number | null
    isLoading: boolean
    isLoadingMore: boolean
    messagesVersion: number
    /**
     * 首页拉取是否已落定（成功或失败都置位）：防多消费方 useMessages effect 重复触发 fetchLatest
     * 致空会话循环，并驱动页面的历史加载占位。**不等于「窗口内容来自服务端」**——失败也置位，
     * 那是 InternalState.serverBacked 的事
     */
    hasFetchedLatest: boolean
    /**
     * 首页拉取失败，且窗口里还没有服务端证实过的内容（见 InternalState.serverBacked）。
     *
     * 此时页面看着像「新对话」（窗口为空）或「只有几条消息」（只有 SSE 实时攒下的行），其实
     * 是历史没到——页面据本字段把欢迎态换成失败提示 + 重试入口。窗口已有服务端内容之后的
     * 补拉 / 刷新失败不置位：内容在屏幕上，重试归补拉轮次，不必每次瞬时失败都打扰用户。
     * 下一次成功拉取即撤下。
     */
    latestLoadFailed: boolean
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
    latestLoadFailed: false,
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
    /** 缺口欠账；null = 窗口与订阅之后的实时流连续（见 PendingGap） */
    pendingGap: PendingGap | null
    /**
     * 窗口的落库行是否有服务端背书（首次成功拉取之后为 true）。
     *
     * 与 hasFetchedLatest 分工：hasFetchedLatest 是「首拉已落定（含失败）」的 UI/防重入标记，
     * 失败也置位；本字段只在**成功**后置位——窗口里有哪些行是服务端分页证实过的，只有它说了算。
     *
     * 没有背书的窗口里，落库行只可能是 SSE 实时攒下的（all=true 订阅给每个活跃会话都建了窗口，
     * 哪怕该会话页从未打开）：它们只在同一段已确认的订阅之内连续，其间断过连就有洞，而断连
     * 不给未建立的窗口记欠账、首拉又只带回最新一页——页底之前的攒行永远接不上。
     */
    serverBacked: boolean
}

function createState(sessionId: string): InternalState {
    return { ...EMPTY_STATE, sessionId, latestGeneration: 0, olderGeneration: 0, historyReading: false, pendingGap: null, serverBacked: false }
}

const states = new Map<string, InternalState>()
const listeners = new Map<string, Set<() => void>>()
/** 进行中的 latest 拉取：generation 用于结果判废，epoch/subscribed 记录发起时的连接状态 */
type InFlightFetch = { gen: number; epoch: number; subscribed: boolean; done: Promise<void> }
const latestInFlight = new Map<string, InFlightFetch>()

/**
 * 连接级缺口状态（SSEProvider 上报，见 noteConnectionGap / noteSubscribed）。
 * gapEpoch 每次断连递增；subscribed = 服务端已确认当前订阅。
 */
let gapEpoch = 0
let subscribed = false
/** 进行中的补拉轮次（每轮递增，旧轮次的续排重试作废）与其退避定时器 */
let gapRound = 0
let gapRetryTimer: ReturnType<typeof setTimeout> | null = null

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

/** 撤回事件可能先于命令回显；询问已知撤回事实，而不是由窗口里是否有行推测。 */
export function isMessageWithdrawn(sessionId: string, localId: string): boolean {
    return withdrawnTombstones.get(sessionId)?.has(localId) ?? false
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
    gapEpoch = 0
    subscribed = false
    gapRound = 0
    if (gapRetryTimer !== null) {
        clearTimeout(gapRetryTimer)
        gapRetryTimer = null
    }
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
        && next.latestLoadFailed === prev.latestLoadFailed
        && next.lastActivityAt === prev.lastActivityAt) {
        return prev
    }
    return next
}

/**
 * 上滚游标：窗口里时间线上最靠前（positionAt, seq 最小）的已落库行的 seq。
 *
 * 不能取最小 seq：排队消息被消费后位置跳到队尾而 seq 不变，最小 seq 可能落在窗口尾部——
 * 以它为游标，服务端返回的是已经加载过的最新一段，上滚永远翻不出更早的行。
 * 窗口里没有能定位到时间线的行（缺 seq / positionAt）时回退到最小 seq。
 * 仅 fetchLatest/fetchOlder 调用，流式期不触发。
 */
function computeOldestSeq(messages: DecryptedMessage[]): number | null {
    const bottom = timelineBottom(messages, false)
    if (bottom !== null) return bottom.seq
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
 * prev.oldestSeq 避免每条 chunk O(n)）。走到这里即窗口拿到服务端背书。
 */
function replaceWindowAndTrim(prev: InternalState, messages: DecryptedMessage[], hasMore: boolean) {
    const { messages: trimmed, oldestSeq } = trimAfterMerge(prev, messages)
    return { messages: trimmed, hasMore, oldestSeq: oldestSeq ?? computeOldestSeq(trimmed), isLoading: false, hasFetchedLatest: true, latestLoadFailed: false, serverBacked: true }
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
 * 行在时间线上的位置：已落库行取 positionAt（服务端排序键）；未落库行（乐观消息 / 流式快照）
 * 与缺 positionAt 的行返回 null——它们定位不到时间线上。
 *
 * 判「已落库」看 seq 而不是 positionAt：乐观消息也带 positionAt（客户端发送时刻），时钟偏快时
 * 会落到未来——拿它当前沿会以为缺口已经补到。
 */
function timelineAt(m: DecryptedMessage): number | null {
    if (typeof m.seq !== 'number' || typeof m.positionAt !== 'number') return null
    return m.positionAt
}

/** 窗口的时间线前沿：已落库行的最大 positionAt（null = 窗口里没有可定位的已落库行） */
function timelineFrontier(messages: DecryptedMessage[]): number | null {
    let max: number | null = null
    for (const m of messages) {
        const at = timelineAt(m)
        if (at !== null && (max === null || at > max)) max = at
    }
    return max
}

/** 时间线上的一点：positionAt 相同时以 seq 分先后（与服务端 position_at, seq 排序一致） */
interface TimelinePoint {
    positionAt: number
    seq: number
}

/**
 * 一页内容在时间线上的底边：(positionAt, seq) 最小的已落库行。
 *
 * 首页须排除排队行（lifecycle='queued'）：服务端会把仍未提交的排队消息额外钉入首页，它们
 * 按 seq 追加在页尾、**不在分页范围内**（position_at 可能远早于页底）——算进底边会让底边
 * 凭空下移，误判「已翻到前沿之前」。页内正常分页到的排队行被一并排除只会多翻一页，不会漏。
 */
function timelineBottom(rows: DecryptedMessage[], excludeQueued: boolean): TimelinePoint | null {
    let bottom: TimelinePoint | null = null
    for (const m of rows) {
        const at = timelineAt(m)
        if (at === null || (excludeQueued && m.lifecycle === 'queued')) continue
        const seq = m.seq as number
        if (bottom === null || at < bottom.positionAt || (at === bottom.positionAt && seq < bottom.seq)) {
            bottom = { positionAt: at, seq }
        }
    }
    return bottom
}

/** 两个可空上界的较大者（都为空 → null） */
function maxOf(a: number | null, b: number | null): number | null {
    if (a === null) return b
    if (b === null) return a
    return Math.max(a, b)
}

/**
 * 带超时的单页拉取（理由见 PAGE_FETCH_TIMEOUT_MS）。调用方的取消信号转发到本页：
 * 取消与超时一样让请求立即落定，不留给传输层异步 reject。
 */
function listPageWithTimeout(api: MobiApi, sessionId: string, beforeSeq: number | undefined, external?: AbortSignal): ReturnType<MobiApi['messages']['list']> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), PAGE_FETCH_TIMEOUT_MS)
    const onAbort = () => controller.abort(external?.reason)
    external?.addEventListener('abort', onAbort, { once: true })
    if (external?.aborted) onAbort()
    return api.messages.list(sessionId, { beforeSeq }, { signal: controller.signal }).finally(() => {
        clearTimeout(timer)
        external?.removeEventListener('abort', onAbort)
    })
}

// ──────────────────────────────────────────────────────────────
// 连接级缺口登记（SSEProvider 上报断连 / 订阅确认）
// ──────────────────────────────────────────────────────────────

/**
 * 断连：递增缺口纪元，并给每个已建立的窗口记一笔缺口欠账（anchorAt = 此刻窗口的时间线前沿）。
 * 不 notify——此刻无内容可渲染，补拉要等订阅确认之后。
 */
export function noteConnectionGap(): void {
    gapEpoch += 1
    subscribed = false
    // 旧轮次的续排重试作废：其窗口的欠账仍在，由订阅确认后的新一轮去补
    cancelGapSyncRound()
    for (const [sessionId, state] of states) {
        // 首拉还没落定的窗口由首拉负责（首拉成功时以服务端为准，页底之前的 SSE 攒行整体让位，
        // 见 loadLatest 与 InternalState.serverBacked——攒行在断连处本就有洞，不能按窗口前沿衔接）；
        // 已欠账的保留更早的前沿（缺口下界不后移）
        if (!state.hasFetchedLatest || state.pendingGap !== null) continue
        states.set(sessionId, { ...state, pendingGap: { epoch: gapEpoch, anchorAt: timelineFrontier(state.messages) } })
    }
}

/** 服务端确认订阅已登记：此后发起的拉取，其快照与实时流之间没有空隙 */
export function noteSubscribed(): void {
    subscribed = true
}

export function isSubscriptionConfirmed(): boolean {
    return subscribed
}

/** 该窗口是否有未补的缺口 */
export function isMessageGapPending(sessionId: string): boolean {
    return (states.get(sessionId)?.pendingGap ?? null) !== null
}

/**
 * 当前正被渲染（有 useMessages 订阅者）且缺口未补的会话。
 * 补拉按「谁在场补谁」触发：离场的窗口欠账留着，回到会话页时再补（见 useMessages）。
 */
export function getRenderedGapSessions(): string[] {
    const out: string[] = []
    for (const [sessionId, state] of states) {
        if (state.pendingGap === null) continue
        if ((listeners.get(sessionId)?.size ?? 0) === 0) continue
        out.push(sessionId)
    }
    return out
}

/**
 * 一次成功拉取后的缺口销账。只有「发起于订阅确认之后、且期间未再断连」的拉取才能证明
 * 窗口与实时流衔接（inSync）；否则欠账保留——没有欠账的补记一笔，前沿取 coveredTo
 * （本次拉取证实「窗口覆盖到这里」的位置）。
 */
function settleGap(next: InternalState, prev: InternalState, inSync: boolean, startEpoch: number, coveredTo: number | null): InternalState {
    if (inSync) return next.pendingGap === null ? next : { ...next, pendingGap: null }
    if (prev.pendingGap !== null) return next
    return { ...next, pendingGap: { epoch: startEpoch, anchorAt: coveredTo } }
}

/**
 * 一次首页拉取失败后的窗口收口（loadLatest 与 reconcileLatestMessages 共用）。
 * 返回本次是否**新记**了一笔欠账（调用方据此决定要不要立即开一轮补拉）。
 *
 * 失败也置 hasFetchedLatest=true 避免空会话循环（用户切走再切回 clear 重置后会重试）。
 * - 窗口已有服务端背书：欠账原样保留，没有欠账也不补记——窗口内容未变，此前的连续性结论
 *   仍然成立，失败只是这一次没补上，重试归补拉轮次
 * - 窗口尚无服务端背书：这次失败什么都没证明，窗口仍是空的 / 只有 SSE 攒行（页面看着像
 *   空会话或只有几条消息）。置 latestLoadFailed 让页面给出失败提示；没有欠账的补一笔
 *   「什么都没证实」的欠账（anchorAt=null，无前沿可衔接）——不记就再没有补拉触发点
 *   （重连、回前台都只补欠账），页面会一直停在失败态直到手动刷新
 */
function settleFailedLatest(sessionId: string, gen: number, startEpoch: number): boolean {
    let recorded = false
    updateStateForGeneration(sessionId, 'latest', gen, p => {
        const next = _internal.buildState(p, { isLoading: false, hasFetchedLatest: true })
        if (p.serverBacked) return next
        if (p.pendingGap !== null) return { ...next, latestLoadFailed: true }
        recorded = true
        return { ...next, latestLoadFailed: true, pendingGap: { epoch: startEpoch, anchorAt: null } }
    })
    return recorded
}

/**
 * 拉取首页消息并补齐缺口的共用实现。两个入口只差在途语义：
 * - `refresh`（fetchLatestMessages）：首拉 / 操作后刷新，沿用 isLoading 锁 + 在途去重，不设超时
 * - `gap`（syncMessageGap）：缺口补拉。在途请求只有在「快照不早于当前订阅」时才复用，
 *   否则让位（登记新 generation，旧请求返回时自会判废）；每页各自带超时
 *
 * 两个入口都会补齐缺口（最新页接不上本地窗口时向前翻页），衔接锚点见 PendingGap。
 *
 * 窗口**首次**成功拉取时不 merge 而是以服务端为准：此前窗口里的落库行只可能是 SSE 实时攒下的
 * （会话页从未打开，all=true 订阅照样给每个活跃会话建窗口），只在同一段已确认的订阅之内连续——
 * 页面开过一夜、daemon 重启过一次，攒行中间就是一段洞。首拉只带回最新一页，页底之前的攒行
 * 既接不上、也没有欠账去补（断连不给未建立的窗口记账），于是「进入会话页，列表中段缺一段」。
 * 所以页底之前的落库行整体让位（等同刷新后的首屏，更早历史回落为上滚按需加载）。
 */
function loadLatest(api: MobiApi, sessionId: string, mode: 'refresh' | 'gap'): Promise<void> {
    const prev = _internal.getState(sessionId)
    const inFlight = latestInFlight.get(sessionId)
    if (inFlight) {
        if (mode === 'refresh') {
            if (prev.isLoading) return Promise.resolve()
            // 在途去重：isLoading 锁只在 store 为空时生效——SSE 快照先于首拉入库时（冷加载下
            // 两个消费方的 mount effect 先后触发，perf/基线.md 长任务归因实测）isEmpty=false →
            // isLoading 恒为 false，并发第二笔不会被任何锁挡住。记录在途 generation：同会话
            // 已有在途拉取则直接复用其结果；store 被 clear（generation 递增）后在途记录过期
            if (isCurrentGeneration(sessionId, 'latest', inFlight.gen)) return inFlight.done
            latestInFlight.delete(sessionId)
        } else if (inFlight.epoch === gapEpoch && inFlight.subscribed) {
            // 在途那笔发起于订阅确认之后且期间未再断连：快照不早于订阅，直接复用
            return inFlight.done
        }
        // 否则让位：在途那笔的快照取于本次重新订阅之前（或期间又断过），覆盖不了当前缺口
    }
    // isLoading 语义 = 「首次加载且 store 无数据」。
    // 补拉（store 已有数据）静默 merge，不翻 isLoading —— 它是「空列表首拉」信号，
    // 页面以 hasFetchedLatest 驱动历史加载占位；补拉翻 isLoading 会让占位态凭空重现。
    const isEmpty = prev.messages.length === 0
    const gen = beginAsyncGeneration(sessionId, 'latest', { isLoading: isEmpty })
    const startEpoch = gapEpoch
    const startSubscribed = subscribed
    // 衔接锚点 = 断连前沿：有欠账取欠账定格的前沿（重连后入窗的实时行已把窗口尾部推高，不能用）；
    // 否则窗口此前连续，取此刻窗口的时间线前沿。没有服务端背书且不欠账的窗口没有「此前连续」
    // 的前沿可衔接（落库行全是 SSE 攒行，页底之前的要整体让位）——不向前翻页
    const anchorAt = prev.pendingGap ? prev.pendingGap.anchorAt : prev.serverBacked ? timelineFrontier(prev.messages) : null
    // 单页拉取：缺口补拉的每页各自带超时（只给 gap：理由见 PAGE_FETCH_TIMEOUT_MS）——
    // 多页补拉不共享总预算，慢网络下翻页不会被整体拖垮后从头重来
    const listPage = mode === 'gap'
        ? (beforeSeq: number | undefined) => listPageWithTimeout(api, sessionId, beforeSeq)
        : (beforeSeq: number | undefined) => api.messages.list(sessionId, { beforeSeq })

    // 先登记在途、后启动请求：请求若同步失败（list 直接抛错），finally 里的在途清理要能找到
    // 自己这条记录——登记晚于启动会留下一条「已完成」的在途记录，之后的补拉全被它短路
    const entry: InFlightFetch = { gen, epoch: startEpoch, subscribed: startSubscribed, done: Promise.resolve() }
    latestInFlight.set(sessionId, entry)
    entry.done = (async () => {
        try {
            const first = await listPage(undefined)
            if (!isCurrentGeneration(sessionId, 'latest', gen)) return

            const fetched: DecryptedMessage[] = [...first.data.messages]
            let hasMore = first.data.page.hasMore
            let bottom = timelineBottom(fetched, true)
            // 缺口补齐：最新页的底边还没翻过断连前沿 → 以底边行为游标继续向前翻页。
            // 判衔接只能靠「翻到前沿之前」，不能靠 seq 差值：seq 不连续是常态（ephemeral /
            // 软删除行不进分页），而 position_at 才是分页的真实顺序。
            // 必须严格小于：审查卡落库在归属 result 的前一位（position_at = result − 1），
            // 底边恰好停在前沿行上时，它前面那一张还没拉到。
            // 只拉最新页不补齐，窗口中段就会永久缺一段：更早历史由 oldestSeq 向前翻，永远填不到它。
            // 游标取底边行（而非服务端按「页内最小 seq」给的 nextBeforeSeq）：页内含位置跳变
            // （排队消费）的行时，后者会把本页大半重拉一遍，白占页数预算
            for (let pages = 1; anchorAt !== null && bottom !== null && bottom.positionAt >= anchorAt && hasMore && pages < GAP_FILL_MAX_PAGES; pages++) {
                const page = await listPage(bottom.seq)
                if (!isCurrentGeneration(sessionId, 'latest', gen)) return
                // 游标行之前已无行（服务端按页内最小 seq 报的 hasMore 在含跳变行时偏保守）：
                // 以实际返回为准
                if (page.data.messages.length === 0) {
                    hasMore = false
                    break
                }
                fetched.push(...page.data.messages)
                hasMore = page.data.page.hasMore
                const next = timelineBottom(page.data.messages, false)
                if (next === null) break
                bottom = next
            }

            // 页数用尽仍没翻过前沿 → 放弃衔接（见 GAP_FILL_MAX_PAGES）
            const cutoff = bottom === null ? null : bottom.positionAt
            const unbridged = cutoff !== null && anchorAt !== null && cutoff >= anchorAt && hasMore
            updateStateForGeneration(sessionId, 'latest', gen, p => {
                let base = p.messages
                // 断点之前不再连续（放弃衔接），或窗口此前没有服务端背书（落库行全是 SSE 攒下的、
                // 没有连续性保证）→ 页底之前的落库行整体让位：窗口以拉到的最老一页起，让位的
                // 部分由上滚按需加载回来（hasMore 仍为 true）。未落库行（乐观消息 / 流式快照，
                // 无 seq）不属于「更早历史」，原样保留
                if (cutoff !== null && (unbridged || !p.serverBacked)) {
                    base = base.filter(m => m.seq == null || (typeof m.positionAt === 'number' && m.positionAt >= cutoff))
                }
                // 撤回墓碑闸门：响应迟到 / daemon 侧撤回落库竞态时，响应仍可能含已撤回行——跳过不合并
                // 内容没变的行换回既有行对象：补拉大概率什么都没变（例行重连 / 冷启动确认后的
                // 对账），不该让整列表因新引用白重渲染一遍
                const merged = reuseUnchangedMessages(p.messages, mergeMessages(base, filterWithdrawn(sessionId, fetched)))
                // turn 边界裁剪（#40 C-1）：重连补拉把窗口带回全量时收敛内存
                const next = _internal.buildState(p, replaceWindowAndTrim(p, merged, hasMore))
                // 本次证实「窗口覆盖到这里」= 拉取前的窗口前沿与快照顶部中的较大者。不能取合并后
                // 窗口的最大 positionAt：其间入窗的实时行是订阅之后到的，快照顶部到它们之间
                // 才是没保证连续的区间
                return settleGap(next, p, startSubscribed && subscribed && startEpoch === gapEpoch, startEpoch, maxOf(anchorAt, timelineFrontier(fetched)))
            })
            // 拉取落定后仍欠账（发起时尚未订阅 / 期间又断连）而订阅此刻已确认 → 立即补一轮
            syncIfStillOwing(api, sessionId)
        } catch (err) {
            // 至少留日志便于诊断（页面另据 latestLoadFailed 给出失败提示）
            console.error('[messageWindowStore] fetchLatest failed', sessionId, mode, err)
            if (!isCurrentGeneration(sessionId, 'latest', gen)) return
            if (settleFailedLatest(sessionId, gen, startEpoch)) syncIfStillOwing(api, sessionId)
        } finally {
            if (latestInFlight.get(sessionId)?.gen === gen) latestInFlight.delete(sessionId)
        }
    })()
    return entry.done
}

/**
 * 拉取首页消息（首次进入 / 操作后刷新）。
 * merge 不覆盖——SSE 已到的消息不会被首页响应冲掉；唯一例外是窗口的首次成功拉取
 * （页底之前没有连续性保证的 SSE 攒行让位，见 loadLatest）。
 */
export function fetchLatestMessages(api: MobiApi, sessionId: string): Promise<void> {
    return loadLatest(api, sessionId, 'refresh')
}

/**
 * 缺口补拉：把断连期间落库的消息行补齐到窗口，使「断连前沿 → 最新」之间无空洞。
 *
 * 结果以窗口的缺口欠账为准（isMessageGapPending），不靠返回值：成功销账、失败或被取代
 * 则欠账保留，由调用方择机再补。发起时机见 SSEProvider 与 syncRenderedMessageGaps。
 */
export function syncMessageGap(api: MobiApi, sessionId: string): Promise<void> {
    return loadLatest(api, sessionId, 'gap')
}

/**
 * 作废进行中的补拉轮次（在途请求不动——其结果由窗口欠账与 generation 自行裁决），清掉排队重试。
 * 断连经 noteConnectionGap 自动作废；新一轮补拉开跑时也先作废旧轮次。
 */
function cancelGapSyncRound(): void {
    gapRound += 1
    if (gapRetryTimer !== null) {
        clearTimeout(gapRetryTimer)
        gapRetryTimer = null
    }
}

/**
 * 触发一轮缺口补拉：给在场（正被渲染）且欠补的窗口各补一次。
 *
 * 「谁欠补」以窗口自己的记账为准——补成功的窗口自动退出名单，重试只补剩下的；所以失败 /
 * 超时 / 被取代都不需要额外的标记去追踪。一轮下来仍有窗口欠补 → 按
 * GAP_RESYNC_RETRY_DELAYS_MS 退避重试；用尽后（见 nextGapRetryDelay）欠账保留，留给下一次
 * 触发（回前台 / 重连 / 回到该会话页）。没有欠补窗口时是 no-op。
 *
 * 调用时机（SSEProvider / useMessages）：服务端确认订阅之后、回前台、进入一个欠补的会话页。
 */
export function syncRenderedMessageGaps(api: MobiApi): void {
    cancelGapSyncRound()
    void runGapSyncRound(api, gapRound, 0)
}

/**
 * 本轮之后的下一次重试间隔；null = 本轮次到此为止。
 * 快速退避用尽后，只要还有窗口没拿到服务端内容就转入慢速续试（GAP_RESYNC_KEEPALIVE_MS）。
 */
function nextGapRetryDelay(retryIdx: number, owing: string[]): number | null {
    const backoff = GAP_RESYNC_RETRY_DELAYS_MS[retryIdx]
    if (backoff !== undefined) return backoff
    return owing.some(sessionId => !_internal.getState(sessionId).serverBacked) ? GAP_RESYNC_KEEPALIVE_MS : null
}

async function runGapSyncRound(api: MobiApi, round: number, retryIdx: number): Promise<void> {
    await Promise.all(getRenderedGapSessions().map(sessionId => syncMessageGap(api, sessionId)))
    if (round !== gapRound) return
    const owing = getRenderedGapSessions()
    if (owing.length === 0) return
    const delay = nextGapRetryDelay(retryIdx, owing)
    if (delay === null) return
    gapRetryTimer = setTimeout(() => {
        gapRetryTimer = null
        // 到点时页面在后台 → 不补（定时器被节流、网络多半未就绪）：欠账保留，回前台再补
        if (document.hidden) return
        void runGapSyncRound(api, round, retryIdx + 1)
    }, delay)
}

/**
 * 拉取落定后窗口仍欠账、而订阅此刻已确认 → 不等下一次触发（重连确认 / 回前台 / 回到会话页），
 * 立即补一轮。
 *
 * 补拉的触发点一律按「订阅确认」结算，但拉取可能恰好跨过确认时刻：冷启动直进会话页时首拉先于
 * SSE 建连发出、却在确认之后才返回——确认事件到达那一刻窗口还不欠账，那一轮补拉空转；欠账
 * 记在确认之后，就再没有触发点去补（快照早于订阅登记的那一段行两头落空）。失败同理：SSE 没断
 * （订阅一直有效）而首拉失败时，不会有任何连接事件来触发重试。
 *
 * 未订阅 / 不欠账 → no-op。只在「成功后仍欠账」与「无背书窗口首拉失败」两处调用：补拉轮次自身
 * 的失败走 runGapSyncRound 的退避重试，不再从这里续排（否则失败即重排，退避形同虚设）。
 */
function syncIfStillOwing(api: MobiApi, sessionId: string): void {
    if (!subscribed || !isMessageGapPending(sessionId)) return
    // 让位给 loadLatest 的 finally：在途记录清掉之后再开轮次，否则新补拉会被「复用在途」短路
    queueMicrotask(() => syncRenderedMessageGaps(api))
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
        const res = await listPageWithTimeout(api, sessionId, prev.oldestSeq, signal)
        // 自动恢复已结束：即使传输恰好已完成，也不能把取消的一页补进窗口。
        signal?.throwIfAborted()
        if (!isCurrentGeneration(sessionId, 'older', gen)) return
        updateStateForGeneration(sessionId, 'older', gen, p => {
            const rows = filterWithdrawn(sessionId, res.data.messages)
            // 游标行之前已无行（服务端按页内最小 seq 报的 hasMore 在含位置跳变行时偏保守）：
            // 以实际返回为准，否则每次上滚都空转一次
            const merged = mergeMessages(rows, p.messages)
            return _internal.buildState(p, {
                messages: merged,
                hasMore: rows.length === 0 ? false : res.data.page.hasMore,
                isLoadingMore: false,
                oldestSeq: computeOldestSeq(merged),
            })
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
    // 请求发起时的窗口快照（行 id → 行对象）。响应只覆盖到发起那一刻的落库状态：等待期间
    // 入窗、或被实时事件换新（行对象引用变了）的行比响应新，整窗替换时要把它们留下
    const before = new Map(prev.messages.map(m => [m.id, m]))
    const gen = beginAsyncGeneration(sessionId, 'latest', {})
    const startEpoch = gapEpoch
    const startSubscribed = subscribed
    try {
        const res = await api.messages.list(sessionId, { beforeSeq: undefined })
        if (!isCurrentGeneration(sessionId, 'latest', gen)) return
        updateStateForGeneration(sessionId, 'latest', gen, p => {
            // 服务端真相为主体；本地乐观行（未提交，服务端必然无行）merge 回来防丢输入——
            // sending/queued/failed 都可能尚未在服务端落行（queued = 运行中排队，POST 消费在途）。
            // 乐观行同样过撤回墓碑闸门：重入窗口的已撤回行不得借对账复活
            const localPending = p.messages.filter(m => m.status === 'sending' || m.status === 'queued' || m.status === 'failed')
            // 等待响应期间入窗 / 被实时更新的行（rewind 之后的新回复、流式快照……）
            const arrived = p.messages.filter(m => before.get(m.id) !== m)
            const serverRows = filterWithdrawn(sessionId, res.data.messages)
            const messages = reuseUnchangedMessages(p.messages, mergeMessages(serverRows, filterWithdrawn(sessionId, [...localPending, ...arrived])))
            // hasMore 必须跟随响应更新：替换后窗口只剩一页，沿用旧值 false 会让
            // 已加载的更早历史永远无法再加载（fetchOlderMessages 的 !prev.hasMore 守卫）
            const next = _internal.buildState(p, replaceWindowAndTrim(p, messages, res.data.page.hasMore))
            // 窗口已整体换成服务端最新页：断连前的旧前沿随之作废（更早历史降为按需加载）。
            // 发起于订阅确认之后且期间未再断连 → 与实时流衔接；否则以「窗口覆盖到这里」欠账——
            // 取响应顶部与发起前前沿的较大者，不含等待期间入窗的实时行（它们到得比快照晚，
            // 其后连续；没保证连续的是快照顶部到它们之间）
            return startSubscribed && subscribed && startEpoch === gapEpoch
                ? { ...next, pendingGap: null }
                : { ...next, pendingGap: { epoch: startEpoch, anchorAt: maxOf(timelineFrontier(serverRows), timelineFrontier(prev.messages)) } }
        })
    } catch (err) {
        // 对账失败保持现状（超时兜底按原路径收尾），留日志诊断
        console.error('[messageWindowStore] reconcileLatest failed', sessionId, err)
        if (!isCurrentGeneration(sessionId, 'latest', gen)) return
        if (settleFailedLatest(sessionId, gen, startEpoch)) syncIfStillOwing(api, sessionId)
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
    const alreadyWithdrawn = isMessageWithdrawn(sessionId, localId)
    recordWithdrawnIds(sessionId, [localId])
    const idx = prev.messages.findIndex(m => m.localId === localId || m.id === localId)
    if (idx !== -1) {
        for (const m of prev.messages.slice(idx)) {
            recordWithdrawnIds(sessionId, [m.localId, m.id])
        }
    }
    const removed = filterMessages(sessionId, m => !isWithdrawn(sessionId, m))
    if (!removed && !alreadyWithdrawn) notify(sessionId)
    return removed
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
