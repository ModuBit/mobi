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

import type { CacheStatus, ContextUsage, EffortLevel, PermissionMode, RuntimeState, SDKMetadata, Session, SessionEndReason, SessionStatus } from '@mobi/shared/types'
import { isObject } from '@mobi/shared'
import type { SessionHostMetadata } from '@mobi/shared/hostProtocol'
import type { Store } from '../store'
import { daemonLogger } from '../logger'
import { clampAliveTime } from './aliveTime'
import { isSessionRowDeletable } from './sessionDeleteGuard'
import { EventPublisher } from './eventPublisher'
import { applySessionEnd, projectSession } from './sessionProjection'
import type { FastModeStatePayload, SessionAlivePayload, SessionEndPayload, WakeupPayload } from './sessionFacts'
import { RuntimeStateStore } from './runtimeStateStore'
import { applyTeamStateDelta, handleTeamSessionEnd } from './teams'
import { isWebCreationTag } from './webSessionCreation'

export class SessionCache {
    /** 会话缓存：sessionId -> Session */
    private readonly sessions: Map<string, Session> = new Map()
    /**
     * 会话最后广播时间戳：sessionId -> timestamp
     * 用于节流广播，避免频繁发送 session-updated 事件（最小间隔 10 秒）
     */
    private readonly lastBroadcastAtBySessionId: Map<string, number> = new Map()

    /** runtimeState 写路径单一收口（深化候选⑤，见 runtimeStateStore.ts） */
    private readonly runtimeStateStore: RuntimeStateStore

    constructor(
        private readonly store: Store,
        private readonly publisher: EventPublisher
    ) {
        this.runtimeStateStore = new RuntimeStateStore(store)
    }

    getSessions(): Session[] {
        return Array.from(this.sessions.values())
    }

    getSessionsByNamespace(namespace: string): Session[] {
        // 从数据库获取该 namespace 的所有 sessions，确保数据一致性
        const storedSessions = this.store.sessions.getSessionsByNamespace(namespace)

        // 同步缓存：移除不在数据库中的 sessions
        for (const [id, session] of this.sessions) {
            if (session.namespace === namespace && !storedSessions.some(s => s.id === id)) {
                this.sessions.delete(id)
                this.lastBroadcastAtBySessionId.delete(id)
            }
        }

        // 刷新/加载 sessions 到缓存
        for (const stored of storedSessions) {
            this.refreshSession(stored.id)
        }

        return this.getSessions().filter((session) => session.namespace === namespace)
    }

    getSession(sessionId: string): Session | undefined {
        return this.sessions.get(sessionId)
    }

    /**
     * 按 namespace 取单个会话。
     *
     * 缓存 miss 时**回落数据库**，与 `getSessionsByNamespace`（列表侧）口径一致：行可能还在
     * DB 里、只是 inactive 超 1 小时后被本类的 `expireInactive` 驱逐了。少了这条回落，
     * 「有这个会话但它早就不在跑了」会被说成「没有这个会话」——而列表侧按 DB 一列就列得出来，
     * 两边打架只会让调用方（与它背后的 agent）加固错误结论。
     */
    getSessionByNamespace(sessionId: string, namespace: string): Session | undefined {
        const session = this.sessions.get(sessionId) ?? this.refreshSession(sessionId)
        if (!session || session.namespace !== namespace) {
            return undefined
        }
        return session
    }

    resolveSessionAccess(
        sessionId: string,
        namespace: string
    ): { ok: true; sessionId: string; session: Session } | { ok: false; reason: 'not-found' | 'access-denied' } {
        const session = this.sessions.get(sessionId) ?? this.refreshSession(sessionId)
        if (session) {
            if (session.namespace !== namespace) {
                return { ok: false, reason: 'access-denied' }
            }
            return { ok: true, sessionId, session }
        }

        return { ok: false, reason: 'not-found' }
    }

    getActiveSessions(): Session[] {
        return this.getSessions().filter((session) => session.active)
    }

    getOrCreateSession(tag: string, metadata: unknown, agentState: unknown, namespace: string, mode?: 'local' | 'remote', runtimeState?: unknown, workspaceId?: string | null): Session {
        const stored = this.store.sessions.getOrCreateSession(tag, metadata, agentState, namespace, runtimeState, workspaceId)
        const session = this.refreshSession(stored.id) ?? (() => { throw new Error('Failed to load session') })()

        // 如果传入了 mode 且 session 当前没有 mode，设置初始 mode
        if (mode !== undefined && session.mode === undefined) {
            session.mode = mode
        }

        return session
    }

    /** 严格注册只更新原行的宿主环境。以库内归档/在线状态和进程内活跃/附着事实共同裁决。 */
    registerExistingSession(sessionId: string, namespace: string, hostMetadata: SessionHostMetadata, isCliAttached: (id: string) => boolean) {
        const refusal = this.store.writeSessionTransaction(() => {
            const stored = this.store.sessions.getSession(sessionId)
            if (!stored) return 'not-found'
            if (stored.namespace !== namespace) return 'access-denied'
            if (stored.status === 'archived') return 'archived'
            if (stored.status === 'online' || this.sessions.get(sessionId)?.active || isCliAttached(sessionId)) return 'occupied'

            // 从原始库行合并，不经缓存投影裁掉旧/新版本暂不识别的 metadata。
            const previous = isObject(stored.metadata) ? stored.metadata : {}
            const merged = { ...previous, ...hostMetadata }
            if (JSON.stringify(previous) !== JSON.stringify(merged)) {
                const result = this.store.sessions.updateSessionMetadata(sessionId, merged, stored.metadataVersion, namespace)
                if (result.result !== 'success') throw new Error('Failed to update the existing session host metadata')
            }
            return null
        })
        if (refusal !== null) return { ok: false, reason: refusal } as const
        const session = this.refreshSession(sessionId)
        return session ? { ok: true, session } as const : { ok: false, reason: 'not-found' } as const
    }

    getSessionByClaudeSessionId(nativeSessionId: string, namespace: string): Session | null {
        const stored = this.store.sessions.getSessionByClaudeSessionId(nativeSessionId, namespace)
        if (!stored) return null
        // 先从内存缓存取，缓存未命中时从数据库加载（与其他读方法行为一致）
        return this.sessions.get(stored.id) ?? this.refreshSession(stored.id) ?? null
    }

    refreshSession(sessionId: string): Session | null {
        const stored = this.store.sessions.getSession(sessionId)
        if (!stored) {
            const existed = this.sessions.delete(sessionId)
            if (existed) {
                this.publisher.emit({ type: 'session-removed', sessionId })
            }
            return null
        }

        const existing = this.sessions.get(sessionId)

        // 整行投影单源（深化候选②）：字段装配与 schema 窄化内聚在 sessionProjection，
        // refreshSession 不再手抄字段清单（终结三列、pinned 各漏过一次的根因）
        const session = projectSession(stored, existing)

        this.sessions.set(sessionId, session)
        // 只在真正新增 session 时广播，避免循环触发
        if (!existing) {
            this.publisher.emit({ type: 'session-added', sessionId, data: session })
        }
        return session
    }

    warmupCache(): void {
        // 先清空缓存，确保移除数据库中已删除的 sessions
        this.sessions.clear()
        this.lastBroadcastAtBySessionId.clear()

        // 只加载最近 100 个 session，避免启动时加载过多数据
        const sessions = this.store.sessions.getRecentSessions(100)
        for (const session of sessions) {
            this.refreshSession(session.id)
        }
    }

    /**
     * 启动自愈：宽限期后把「没等到重连」的 online 行回落 dormant。
     *
     * 判活靠 status_updated_at：活着的会话子进程在宽限期内重连，handleSessionAlive
     * 会刷新时间戳；时间戳仍早于启动时刻的才是 daemon 崩溃遗留。archived 行不参与。
     * 返回值只用于日志。
     */
    reconcileStartupStatus(startupAt: number): number {
        const changedIds = this.store.sessions.reconcileStartupSessionStatus(startupAt, Date.now())
        for (const sessionId of changedIds) {
            const session = this.sessions.get(sessionId)
            if (!session) continue
            session.status = 'dormant'
            this.publisher.emit({
                type: 'session-updated',
                sessionId,
                data: { status: 'dormant', archivedAt: null },
            })
        }
        return changedIds.length
    }

    /**
     * 用户归档（session-retention 票 04）：status=archived 与 archived_at 同事务落库，
     * 同语句清除置顶（归档会话不占「置顶」分组）。前置休眠由 SyncEngine 编排，这里只管状态落位。
     * 广播完整 summary 级载荷（status/pinned/archivedAt），web 据此把行从主列表移除。
     */
    archiveSession(sessionId: string, at: number = Date.now()): boolean {
        const session = this.sessions.get(sessionId) ?? this.refreshSession(sessionId)
        if (!session) return false
        try {
            this.store.sessions.setSessionStatus(session.id, session.namespace, {
                status: 'archived', at, clearPinned: true,
            })
        } catch (error) {
            daemonLogger.warn(`[sessionCache] archiveSession 落库失败 (id=${sessionId}): ${(error as Error).message}`)
            return false
        }
        session.status = 'archived'
        session.archivedAt = at
        session.pinned = false
        // 内存 active 同步翻掉：广播带 active:false 但不改内存会让列表快照仍挂
        // active:true（前置休眠走早退分支时无人翻它），revive 反复打 stale 警告
        session.active = false
        this.publisher.emit({
            type: 'session-updated',
            sessionId,
            // 归档改变主列表三分组成员（行要从置顶/最近/工作区组消失）——对端视图
            // 失效依赖显式变更域声明（对照 syncEngine 置顶/归属变更三处）
            data: { status: 'archived', archivedAt: at, pinned: false, active: false },
            affects: 'membership',
        })
        return true
    }

    /**
     * 取消归档：回 dormant（不自动唤醒），archived_at 随语句清空；置顶不恢复（用户重定）。
     */
    unarchiveSession(sessionId: string, at: number = Date.now()): boolean {
        const session = this.sessions.get(sessionId) ?? this.refreshSession(sessionId)
        if (!session) return false
        if (session.status !== 'archived') return true
        try {
            this.store.sessions.setSessionStatus(session.id, session.namespace, { status: 'dormant', at })
        } catch (error) {
            daemonLogger.warn(`[sessionCache] unarchiveSession 落库失败 (id=${sessionId}): ${(error as Error).message}`)
            return false
        }
        session.status = 'dormant'
        session.archivedAt = null
        this.publisher.emit({
            type: 'session-updated',
            sessionId,
            // 取消归档让会话回主列表三分组——同 archive 显式声明 membership 变更域
            data: { status: 'dormant', archivedAt: null },
            affects: 'membership',
        })
        return true
    }

    /**
     * 保留状态迁移（DB + 内存同写，唯一写入口在 store）。
     *
     * `archived` 是用户终态：进程事件（附着/结束/心跳过期）一律不得把它翻回——
     * 否则归档会话会被一个迟到的存活事实悄悄「复活」。返回是否写入。
     */
    private setStatus(session: Session, status: SessionStatus, at: number): boolean {
        if (session.status === 'archived') return false
        try {
            this.store.sessions.setSessionStatus(session.id, session.namespace, { status, at })
        } catch {
            // 落库失败不阻塞内存收尾（行消失/列缺失仅损失持久状态，内存事实照常广播）
            daemonLogger.debug(`[sessionCache] setSessionStatus failed (id=${session.id}, status=${status})`)
        }
        session.status = status
        return true
    }

    handleSessionAlive(payload: SessionAlivePayload): void {
        const t = clampAliveTime(payload.time)
        if (!t) return

        const session = this.sessions.get(payload.sid) ?? this.refreshSession(payload.sid)
        if (!session) return

        const wasActive = session.active
        const wasRunning = session.running
        const previousMode = session.mode

        session.active = true
        session.activeAt = Math.max(session.activeAt, t)
        session.running = Boolean(payload.running)
        session.runningAt = t
        // 保留状态：每次「从非活跃到附着」都写 online 并刷新 status_updated_at（不逐心跳写，
        // 但 daemon 重启后的首次重连必须刷新——启动宽限期自愈靠这个时间戳判定它存活）。
        // 时间戳必须用 daemon 时钟：自愈拿它与 daemon 的 startupAt 比较，写 CLI 心跳的
        // 时钟会让偏慢的活会话在重启后被误降 dormant（跨时钟源比较无意义）
        if (!wasActive) this.setStatus(session, 'online', Date.now())
        // 唤醒收口：激活心跳到达即清终结字段（DB + 内存行）。clearSessionEnd 此前
        // 生产零调用——唤醒后 DB 残留 pause，daemon 重启后 Web 误显休眠、
        // warm-on-open 可对已唤醒会话重复触发。仅终结态时写，避免高频心跳重复落库
        if (session.endReason !== null && session.endReason !== undefined) {
            applySessionEnd(session, null)
            try {
                this.store.sessions.clearSessionEnd(session.id, session.namespace)
            } catch {
                daemonLogger.debug(`[sessionCache] clearSessionEnd failed (id=${session.id})`)
            }
        }
        if (payload.mode !== undefined) {
            session.mode = payload.mode
        }

        // keep-alive 携带的配置字段（缺省 = 本字段未上报，不参与合并）——
        // 落库 + 内存回填 + changed 判定由 RuntimeStateStore 单一收口，新增字段零接线
        const configPatch: Partial<RuntimeState> = {}
        if (payload.permissionMode !== undefined) configPatch.permissionMode = payload.permissionMode
        if (payload.model !== undefined) configPatch.model = payload.model
        if (payload.effort !== undefined) configPatch.effort = payload.effort
        if (payload.fastMode !== undefined) configPatch.fastMode = payload.fastMode
        if (payload.outputStyle !== undefined) configPatch.outputStyle = payload.outputStyle
        const configChanged = Object.keys(configPatch).length > 0
            ? this.runtimeStateStore.merge(session, configPatch, t).changed
            : false

        const now = Date.now()
        const lastBroadcastAt = this.lastBroadcastAtBySessionId.get(session.id) ?? 0
        const modeChanged = configChanged || previousMode !== session.mode
        const shouldBroadcast = (!wasActive && session.active)
            || (wasRunning !== session.running)
            || modeChanged
            || (now - lastBroadcastAt > 10_000)

        if (shouldBroadcast) {
            this.lastBroadcastAtBySessionId.set(session.id, now)
            this.publisher.emit({
                type: 'session-updated',
                sessionId: session.id,
                data: {
                    active: true,
                    activeAt: session.activeAt,
                    running: session.running,
                    status: session.status,
                    archivedAt: session.archivedAt ?? null,
                    mode: session.mode,
                    permissionMode: session.permissionMode,
                    // 唤醒收口：显式带 null 清掉 Web 缓存的休眠标记（缺字段的增量载荷
                    // 永远清不掉旧值）；与 session-end 载荷同字段名
                    endReason: session.endReason ?? null,
                    pauseTrigger: session.pauseTrigger ?? null,
                    endedAt: session.endedAt ?? null,
                    model: session.runtimeState?.model,
                    effort: session.runtimeState?.effort,
                    fastMode: session.runtimeState?.fastMode,
                    outputStyle: session.runtimeState?.outputStyle
                }
            })
        }
    }

    /**
     * 「merge runtimeState → 确有变化才广播」的共用收口（CLI 采集类上报共用）。
     *
     * 只在 store 判定确有变化时广播：CLI 每轮 result 帧都会重报同一份
     * fastModeState / cacheStatus，无条件广播等于每轮给所有 web 客户端推一遍整份
     * runtimeState（数 KB，含 todos / tasks / contextUsage），还会触发客户端侧的
     * 「会话有活动」打点。落库失败一律吞掉——采集路径不该阻塞 CLI，下次事件会重报。
     */
    private mergeAndBroadcastRuntime(session: Session, patch: Record<string, unknown>): void {
        try {
            if (!this.runtimeStateStore.merge(session, patch).changed) return
        } catch {
            return
        }
        this.publisher.emit({ type: 'session-updated', sessionId: session.id, data: { runtimeState: session.runtimeState } })
    }

    /**
     * 处理上下文用量上报（CLI 事件驱动采集）。
     * 落库到 runtimeState.contextUsage（RuntimeStateStore 单一收口）
     * + SSE 推 runtimeState patch 给 web。作为 runtimeState 字段落库，resume 时首屏从 DB
     * 直接读到值，下次 init/result 采集即覆盖成最新。
     */
    handleContextUsage(payload: { sid: string; contextUsage: ContextUsage | null }): void {
        const session = this.sessions.get(payload.sid) ?? this.refreshSession(payload.sid)
        if (!session) return
        // 流式首轮 / 进程重启后：CLI 侧累计成本记忆还没建立（0），整对象覆盖会把 daemon
        // 已持久化的真实累计成本刷成 $0.00，直到该 turn 的 result 才恢复——与窗口基线
        // 同一类回退。/clear 会先显式上报 null 清空，故只需「新值为 0 且历史非 0」时续用历史值
        const incoming = payload.contextUsage
        const previousCost = session.runtimeState?.contextUsage?.costUsd ?? 0
        const contextUsage = incoming && incoming.costUsd === 0 && previousCost > 0
            ? { ...incoming, costUsd: previousCost }
            : incoming ?? undefined
        // contextUsage 为 null → 清空（/clear 后新会话从 0 开始）；否则落库覆盖
        this.mergeAndBroadcastRuntime(session, { contextUsage })
    }

    /**
     * 处理会话恢复时的 prompt cache 状态上报（SessionStart resume/fork 且过期时 CLI 上报）。
     * 落库到 runtimeState.cacheStatus（RuntimeStateStore 单一收口）+ SSE 推 runtimeState patch。
     * cacheStatus 为 null → merge 传 undefined 删字段（首个 result 帧 CLI 已清，此处兜底）。
     */
    handleCacheStatus(payload: { sid: string; cacheStatus: CacheStatus | null }): void {
        const session = this.sessions.get(payload.sid) ?? this.refreshSession(payload.sid)
        if (!session) return
        this.mergeAndBroadcastRuntime(session, { cacheStatus: payload.cacheStatus ?? undefined })
    }

    /**
     * 处理快速模式执行态上报（每轮 result 帧 + 切换后的 reinitialize 回读）。
     * 落库到 runtimeState.fastModeState / fastModeDisabledReason（RuntimeStateStore 单一收口）
     * + SSE 推 runtimeState patch。这是 SDK 的**权威**值：与用户意图字段 fastMode 分开，
     * web 优先读它，缺失才回落 metadata.sdkMetadata.fastModeState（启动快照）。
     * null → merge 传 undefined 删字段（原因字段一并清，避免「已恢复 on 却还挂着旧原因」）。
     */
    handleFastModeState(payload: FastModeStatePayload): void {
        const session = this.sessions.get(payload.sid) ?? this.refreshSession(payload.sid)
        if (!session) return
        this.mergeAndBroadcastRuntime(session, {
            fastModeState: payload.fastModeState ?? undefined,
            // 原因只在「有状态且不是 on」时有意义：state 为 on / null 时清掉旧原因，
            // 否则会残留「已恢复 on 却还挂着 free」的假提示
            fastModeDisabledReason: payload.fastModeState && payload.fastModeState !== 'on'
                ? payload.fastModeDisabledReason
                : undefined,
        })
    }

    /**
     * 处理轮次起点上报（CLI running 翻转 false→true 时，SessionBase.onRunningChange 触发）。
     * 落库到 runtimeState.runStartedAt（RuntimeStateStore 单一收口）
     * + SSE 推 runtimeState patch 给 web——StatusBar 计时的权威来源，不随消息窗口化丢失
     *（docs/pending.md #55）。轮次结束后保留旧值（running=false 时 UI 不消费）
     */
    handleRunStarted(payload: { sid: string; runStartedAt: number }): void {
        const session = this.sessions.get(payload.sid) ?? this.refreshSession(payload.sid)
        if (!session) return
        // 时间倒退保护仅在「上一轮仍在跑」时生效（session.running 来自 keepAlive，CLI 在
        // 翻转 false→true 时先发 run-started 再发 keepAlive(true)——run-started 到达时
        // running 反映上一轮状态）：此时旧值重报只可能是重连重投递，静默忽略。
        // running=false（轮次已结束/机器接管）后的上报必是新轮次起点——CLI 只在翻转时上报、
        // 不重试，此时即便时间戳早于存量值（CLI 机器时钟偏慢/NTP 回拨）也必须接受，
        // 否则计时起点永久陈旧（elapsed 虚大）
        if (session.running
            && typeof session.runtimeState?.runStartedAt === 'number'
            && session.runtimeState.runStartedAt >= payload.runStartedAt) {
            return
        }
        try {
            this.runtimeStateStore.merge(session, { runStartedAt: payload.runStartedAt })
        } catch {
            // 落库失败不阻塞 CLI 流程（下次翻转会重试上报）
            return
        }
        // runStartedAt 是时间戳，同值重报（重连重投递）上面已按 running 分支拦掉；
        // 走到这里必是新起点，直接广播
        this.publisher.emit({
            type: 'session-updated',
            sessionId: session.id,
            data: { runtimeState: session.runtimeState },
        })
    }

    /**
     * 处理 CC 内建定时任务/循环自醒上报（CLI reportWakeup：hook/tap 甄别 source 后上报）。
     * 覆盖写 runtimeState.lastWakeup + SSE 推 runtimeState patch——会话级「最近一次唤醒」
     * 状态事实（runtimeState 面板/诊断可读）。注意：消息流系统行**不走这里**，走
     * reportWakeup 的第二个出口 sendSessionEvent（wakeup session event 落库 + SSE）；
     * 当前 web/src 尚无 lastWakeup 消费点。人工与跨会话消息不触发（CLI 侧甄别）。
     */
    handleWakeup(payload: WakeupPayload): void {
        const session = this.sessions.get(payload.sid) ?? this.refreshSession(payload.sid)
        if (!session) return
        this.mergeAndBroadcastRuntime(session, { lastWakeup: { source: payload.source, at: Date.now() } })
    }

    handleSessionEnd(payload: SessionEndPayload): void {
        const t = clampAliveTime(payload.time) ?? Date.now()

        const session = this.sessions.get(payload.sid) ?? this.refreshSession(payload.sid)
        if (!session) return

        // 终结原因落库（票 1.1）：结构化 endReason/pauseTrigger 写 sessions 行；
        // 老 CLI 无载荷按 stop 处理（人不可辨来源时保守标记为终结名单而非休眠）
        const endedReason: SessionEndReason = payload.endReason ?? 'stop'
        try {
            this.store.sessions.markSessionEnded(session.id, session.namespace, {
                endReason: endedReason,
                pauseTrigger: payload.pauseTrigger,
                endedAt: t,
            })
        } catch {
            // 落库失败不阻塞收尾（内存 active=false 照常，列缺失/行消失仅损失 endReason 事实）
            daemonLogger.debug(`[sessionCache] markSessionEnded failed (id=${session.id})`)
        }

        // 内存行同步终结字段（与落库同值；pause 态消费方如 WarmOnOpen 即时可判）。
        // 早退分支与正常收尾同值，统一在分支前写
        applySessionEnd(session, { reason: endedReason, trigger: payload.pauseTrigger ?? null, at: t })
        // 进程结束 = 无进程可唤醒；archived 行保持归档（迟到的结束事实不翻状态）
        this.setStatus(session, 'dormant', t)

        if (!session.active && !session.running) {
            return
        }

        session.active = false
        session.running = false
        session.runningAt = t

        // Session 结束时标记 team members/tasks 为 completed。
        // 从 DB 现读做收尾判定与计算（内存 runtimeState 可能落后于 session-message 路径的
        // 直写），再走字段级合并写——不基于陈旧内存快照全量覆盖（#62 双写竞态）
        const freshRuntimeState = (this.store.sessions.getSession(session.id)?.runtimeState
            ?? session.runtimeState) as Record<string, unknown> | undefined
        if (freshRuntimeState?.teamState) {
            const teamName = (freshRuntimeState.teamState as { teamName: string }).teamName
            const endedTeamState = handleTeamSessionEnd(freshRuntimeState.teamState as Parameters<typeof handleTeamSessionEnd>[0])
            // 标记 completed 后走 applyTeamStateDelta 自动清理（all-done → null）
            const newTeamState = applyTeamStateDelta(null, {
                _action: 'update',
                ...endedTeamState,
            }) ?? undefined
            // 完成该 team 创建的 runtime_state.tasks
            const tasks = freshRuntimeState.tasks as Array<Record<string, unknown>> | undefined
            const newTasks = tasks?.map(t =>
                (t.metadata as Record<string, unknown>)?._teamName === teamName
                    && t.status !== 'completed' && t.status !== 'deleted'
                    ? { ...t, status: 'completed' }
                    : t
            )
            // 持久化更新（tasks 仅在 DB 现值存在时入 patch），写序由 RuntimeStateStore 保证
            const patch: Record<string, unknown> = { teamState: newTeamState }
            if (tasks) patch.tasks = newTasks
            try {
                this.runtimeStateStore.merge(session, patch)
            } catch {
                // 合并写失败（会话行消失 / namespace 不匹配）：收尾判定照常广播，但持久化已丢失——留痕便于诊断
                daemonLogger.warn(`[sessionCache] handleSessionEnd mergeRuntimeState failed, teamState 收尾未持久化 (id=${session.id})`)
            }
        }

        // 广播（teamState 已自动清理，无需额外包含 runtimeState；endReason 供 web 区分休眠/终结名单）
        this.publisher.emit({
            type: 'session-updated',
            sessionId: session.id,
            data: {
                active: false,
                running: false,
                status: session.status,
                archivedAt: session.archivedAt ?? null,
                mode: session.mode,
                // 恒带（缺省值已按 stop 归一）：Web 增量补丁需要确定值区分休眠/终结
                endReason: endedReason,
                pauseTrigger: payload.pauseTrigger ?? null,
                endedAt: t,
            },
        })
    }

    /**
     * 心跳过期的兜底清理。
     *
     * 返回**这一轮判定为「它已经不在了」的会话 id**（翻 inactive 或驱逐）——调用方据此
     * 一并清掉挂在会话生命周期上的进程内状态（如「此刻能不能收消息」）。CLI 被强杀或
     * 崩溃时不会上报 session-end，这里是唯一能得知它已经不在的地方；否则那些状态只增不减。
     */
    expireInactive(now: number = Date.now()): string[] {
        const sessionTimeoutMs = 30_000
        const evictionMs = 3_600_000 // 1 小时
        const gone = new Set<string>()

        for (const session of this.sessions.values()) {
            if (!session.active) continue
            if (now - session.activeAt <= sessionTimeoutMs) continue
            this.markDetached(session.id)
            gone.add(session.id)
        }

        // 驱逐长时间 inactive 的 session（仍在 DB 中，按需重新加载）
        for (const [id, session] of this.sessions) {
            if (!session.active && now - session.activeAt > evictionMs) {
                this.sessions.delete(id)
                this.lastBroadcastAtBySessionId.delete(id)
                gone.add(id)
            }
        }

        return [...gone]
    }

    /**
     * 就地判定「它已经不在了」：active/running 立刻作废并广播（幂等：非 active 静默返回）。
     *
     * 只在心跳过期（expireInactive）时调用——socket 脱落本身不足以判死（可能只是瞬时断线，
     * 唤醒判定只读探针、不改缓存）；连续 30s 没心跳才收口，避免进程被强杀后陈旧 active
     * 一直挂在缓存里（2026-10-21 resume 首投滞留的背景）。
     */
    markDetached(sessionId: string): void {
        const session = this.sessions.get(sessionId)
        if (!session?.active) return
        session.active = false
        session.running = false
        // 心跳过期 = 进程已被强杀/崩溃，无进程可唤醒；archived 行保持归档
        this.setStatus(session, 'dormant', Date.now())
        this.publisher.emit({
            type: 'session-updated',
            sessionId,
            data: { active: false, status: session.status, archivedAt: session.archivedAt ?? null },
        })
    }

    /** live 字段的落库键（深化候选②：新增 live 字段在此追加即获得「落库+内存+广播」，
     *  restart 语义字段如 outputStyle 不在此列——不写缓存，权威值由重启后 init/keep-alive 回流） */
    static readonly LIVE_CONFIG_KEYS = ['permissionMode', 'model', 'effort', 'fastMode'] as const

    /**
     * 休眠会话配置暂存（dormancy spec §C）：进程不在无从推送，只落 DB runtimeState；
     * 唤醒 spawn 时经 spawn 选项带回（resumeSession 已从 runtimeState 组装 spawn 选项）。
     * outputStyle 也在此落库——活跃路径「重启后 init 上报权威值」在休眠下不存在，
     * 暂存值即唯一事实；活跃路径不经过本方法，outputStyle 的 restart 语义不变。
     */
    applyDormantConfig(sessionId: string, config: { permissionMode?: PermissionMode; model?: string | null; effort?: EffortLevel; fastMode?: boolean; outputStyle?: string }): void {
        this.applyRuntimeStatePatch(sessionId, config, null)
    }

    /**
     * runtimeState 配置落库的单一管线（get/refresh → 过滤 → merge → 广播），
     * applySessionConfig / applyDormantConfig 共用；allowedKeys=null = 透传全部字段。
     * 落库 + 内存回填经 RuntimeStateStore 单一收口（undefined 过滤：merge 以 undefined
     * 表示清除）；web 切换后 CLI keep-alive 会再带回同值，先落库消除「CLI 掉线期间
     * 重启丢切换」窗口
     */
    private applyRuntimeStatePatch(sessionId: string, config: Record<string, unknown>, allowedKeys: ReadonlySet<string> | null): void {
        const session = this.sessions.get(sessionId) ?? this.refreshSession(sessionId)
        if (!session) {
            return
        }
        const patch: Record<string, unknown> = {}
        for (const [key, value] of Object.entries(config)) {
            if (value !== undefined && (allowedKeys === null || allowedKeys.has(key))) {
                patch[key] = value
            }
        }
        if (Object.keys(patch).length > 0) {
            this.runtimeStateStore.merge(session, patch)
        }
        // 只推 runtimeState：配置切换不改变分组归属。变更域的显式信号是 affects:'membership'
        // （置顶/归属/删工作区解绑三处发出），配置类事件不带——web 端据此决定是否失效
        // 工作区视图，不再按载荷形状推断（2026-10-28 前靠形状推断时，一次切换连带 10 个 GET）
        this.publisher.emit({ type: 'session-updated', sessionId, data: { runtimeState: session.runtimeState } })
    }

    applySessionConfig(sessionId: string, config: { permissionMode?: PermissionMode; model?: string | null; effort?: EffortLevel; fastMode?: boolean }): void {
        this.applyRuntimeStatePatch(sessionId, config, new Set(SessionCache.LIVE_CONFIG_KEYS))
    }

    async renameSession(sessionId: string, name: string): Promise<void> {
        const session = this.sessions.get(sessionId)
        if (!session) {
            throw new Error('Session not found')
        }

        const currentMetadata = session.metadata ?? { path: '', host: '' }
        // 用户显式重命名：以新 name 为准，并清除自动摘要 summary。
        // web 端 getSessionDisplayName 优先级为 summary.text > name，若保留旧 summary，
        // 用户命名会被自动摘要盖住，表现为“重命名提示成功但显示未生效”。
        // summary 仅承载 Claude 自动摘要，下次 summary 事件会重新填充。
        const newMetadata = { ...currentMetadata, name, summary: undefined }

        const result = this.store.sessions.updateSessionMetadata(
            sessionId,
            newMetadata,
            session.metadataVersion,
            session.namespace,
        )

        if (result.result === 'error') {
            throw new Error('Failed to update session metadata')
        }

        if (result.result === 'version-mismatch') {
            throw new Error('Session was modified concurrently. Please try again.')
        }

        this.refreshSession(sessionId)
    }

    async deleteSession(sessionId: string): Promise<void> {
        const session = this.sessions.get(sessionId)
        if (!session) {
            throw new Error('Session not found')
        }

        // 守卫单一来源 sessionDeleteGuard（fork 行未激活不算 active，spec §4.3）
        if (!isSessionRowDeletable(session)) {
            throw new Error('Cannot delete active session')
        }

        const deleted = this.store.sessions.deleteSession(sessionId, session.namespace)
        if (!deleted) {
            throw new Error('Failed to delete session')
        }

        this.sessions.delete(sessionId)
        this.lastBroadcastAtBySessionId.delete(sessionId)

        this.publisher.emit({ type: 'session-removed', sessionId, namespace: session.namespace })
    }

    async mergeSessions(oldSessionId: string, newSessionId: string, namespace: string): Promise<void> {
        if (oldSessionId === newSessionId) {
            return
        }

        this.store.writeSessionTransaction(() => {
            const oldStored = this.store.sessions.getSessionByNamespace(oldSessionId, namespace)
            const newStored = this.store.sessions.getSessionByNamespace(newSessionId, namespace)
            if (!oldStored || !newStored) throw new Error('Session not found for merge')

            // 两条独立的创建记录不能归并为一条；正常恢复的接收行只有普通宿主标签。
            const creationTag = oldStored.tag && isWebCreationTag(oldStored.tag) ? oldStored.tag : null
            if (creationTag && newStored.tag && isWebCreationTag(newStored.tag) && newStored.tag !== creationTag) {
                throw new Error('Cannot merge distinct session creations')
            }
            this.store.messages.mergeSessionMessages(oldSessionId, newSessionId)

            const mergedMetadata = this.mergeSessionMetadata(oldStored.metadata, newStored.metadata)
            if (mergedMetadata !== null && mergedMetadata !== newStored.metadata) {
                const result = this.store.sessions.updateSessionMetadata(newSessionId, mergedMetadata, newStored.metadataVersion, namespace)
                if (result.result !== 'success') throw new Error('Failed to merge session metadata')
            }

            if (oldStored.runtimeState !== null && oldStored.runtimeStateUpdatedAt !== null) {
                const oldRuntimeState = oldStored.runtimeState as RuntimeState
                const newRuntimeState = (newStored.runtimeState as RuntimeState) ?? {}
                const mergedRuntimeState = this.mergeRuntimeState(oldRuntimeState, newRuntimeState)
                if (Object.keys(mergedRuntimeState).length > 0 && !this.store.sessions.setRuntimeState(
                    newSessionId, mergedRuntimeState, Math.max(oldStored.runtimeStateUpdatedAt, newStored.runtimeStateUpdatedAt ?? 0), namespace,
                )) throw new Error('Failed to merge session runtime state')
            }

            // 删除旧行与转移创建身份同提交：重试只会查到旧行或新行，不会再次创建。
            if (!this.store.sessions.deleteSession(oldSessionId, namespace)) throw new Error('Failed to delete old session during merge')
            if (creationTag && creationTag !== newStored.tag && !this.store.sessions.replaceSessionTag(newSessionId, namespace, creationTag)) {
                throw new Error('Failed to preserve session creation identity')
            }
        })

        const existed = this.sessions.delete(oldSessionId)
        if (existed) {
            this.publisher.emit({ type: 'session-removed', sessionId: oldSessionId, namespace })
        }
        this.lastBroadcastAtBySessionId.delete(oldSessionId)

        this.refreshSession(newSessionId)
    }

    private mergeSessionMetadata(oldMetadata: unknown | null, newMetadata: unknown | null): unknown | null {
        if (!oldMetadata || typeof oldMetadata !== 'object') {
            return newMetadata
        }
        if (!newMetadata || typeof newMetadata !== 'object') {
            return oldMetadata
        }

        const oldObj = oldMetadata as Record<string, unknown>
        const newObj = newMetadata as Record<string, unknown>
        const merged: Record<string, unknown> = { ...newObj }
        let changed = false

        if (typeof oldObj.name === 'string' && typeof newObj.name !== 'string') {
            merged.name = oldObj.name
            changed = true
        }

        const oldSummary = oldObj.summary as { text?: unknown; updatedAt?: unknown } | undefined
        const newSummary = newObj.summary as { text?: unknown; updatedAt?: unknown } | undefined
        const oldUpdatedAt = typeof oldSummary?.updatedAt === 'number' ? oldSummary.updatedAt : null
        const newUpdatedAt = typeof newSummary?.updatedAt === 'number' ? newSummary.updatedAt : null
        if (oldUpdatedAt !== null && (newUpdatedAt === null || oldUpdatedAt > newUpdatedAt)) {
            merged.summary = oldSummary
            changed = true
        }

        if (oldObj.worktree && !newObj.worktree) {
            merged.worktree = oldObj.worktree
            changed = true
        }

        if (typeof oldObj.path === 'string' && typeof newObj.path !== 'string') {
            merged.path = oldObj.path
            changed = true
        }
        if (typeof oldObj.host === 'string' && typeof newObj.host !== 'string') {
            merged.host = oldObj.host
            changed = true
        }

        return changed ? merged : newMetadata
    }

    private mergeRuntimeState(oldState: RuntimeState, newState: RuntimeState): RuntimeState {
        const merged: RuntimeState = { ...newState }

        // 合并 todos（优先使用更新的）
        if (oldState.todos && !newState.todos) {
            merged.todos = oldState.todos
        }

        // 合并 tasks（优先使用更新的）
        if (oldState.tasks && !newState.tasks) {
            merged.tasks = oldState.tasks
        }

        // 合并 teamState
        if (oldState.teamState && !newState.teamState) {
            merged.teamState = oldState.teamState
        }

        // 合并 model（如果新会话没有 model，保留旧会话的 model）
        if (oldState.model !== undefined && newState.model === undefined) {
            merged.model = oldState.model
        }

        // 合并 effort（如果新会话没有 effort，保留旧会话的 effort）
        if (oldState.effort !== undefined && newState.effort === undefined) {
            merged.effort = oldState.effort
        }

        // 合并 outputStyle（resume 后新会话 keep-alive 尚未上报前，保留旧会话的值）
        if (oldState.outputStyle !== undefined && newState.outputStyle === undefined) {
            merged.outputStyle = oldState.outputStyle
        }

        return merged
    }

    /**
     * 清除 session runtimeState 中的指定字段并推送 SSE 更新。
     * 返回请求是否被受理（会话存在且写库未失败）；字段本来就不存在是幂等成功（受理但无变化不广播）。
     */
    clearRuntimeStateFields(sessionId: string, fields: string[], namespace: string): boolean {
        const session = this.sessions.get(sessionId) ?? this.refreshSession(sessionId)
        if (!session || session.namespace !== namespace) return false

        const result = this.store.sessions.clearRuntimeStateFields(sessionId, fields, namespace)
        if (!result.ok) return false
        if (result.changed) {
            // 刷新缓存并推送 SSE
            this.refreshSession(sessionId)
            const updated = this.sessions.get(sessionId)
            if (updated) {
                this.publisher.emit({
                    type: 'session-updated',
                    sessionId,
                    data: { sid: sessionId, runtimeState: updated.runtimeState },
                })
            }
        }
        return true
    }

    /**
     * 手动停止后台任务受理成功后落终态（status=running 才动作，幂等）。
     *
     * 为什么不等 CLI 的事件：跨重启后 CLI resume 的新 query 里旧 taskId 已不存在，
     * SDK stopTask 静默 no-op 且终态事件早已错过（2026-09-23 实测幽灵 running 卡死）——
     * RPC ok 即终局的权威信号。任务若真在跑，SDK 后续 task_updated(killed→stopped)
     * 与此收敛一致（applyBackgroundTaskDelta 终态 upsert 幂等）。
     */
    markBackgroundTaskStopped(sessionId: string, taskId: string, namespace: string): boolean {
        const session = this.sessions.get(sessionId) ?? this.refreshSession(sessionId)
        if (!session || session.namespace !== namespace) return false

        const tasks = session.runtimeState?.backgroundTasks ?? []
        const idx = tasks.findIndex(task => task.taskId === taskId)
        // 条目不存在 / 已终态：幂等成功（与 clearRuntimeStateFields 同语义）
        if (idx < 0 || tasks[idx].status !== 'running') return true

        const next = [...tasks]
        next[idx] = { ...next[idx], status: 'stopped' as const, completedAt: Date.now() }
        const { changed } = this.runtimeStateStore.merge(session, { backgroundTasks: next }, Date.now())
        if (changed) {
            this.publisher.emit({
                type: 'session-updated',
                sessionId,
                data: { sid: sessionId, runtimeState: session.runtimeState },
            })
        }
        return true
    }

    updateSDKMetadata(sessionId: string, sdkMetadata: SDKMetadata): void {
        // 通用写路径（CLI socket 推送的 outputStyle/fastMode 等、阻塞首次加载等）。
        // 不在此发 SSE——SWR 的 web refetch 通知只属于后台刷新路径（见 applyRefreshedSDKMetadata），
        // 否则每次 CLI 写都逼所有 web 客户端 refetch + 再触发一次后台 RPC。
        const session = this.sessions.get(sessionId)
        if (!session) return

        const currentMetadata = (session.metadata ?? { path: '', host: '' }) as Record<string, unknown>
        const newMetadata = { ...currentMetadata, sdkMetadata }

        const result = this.store.sessions.updateSessionMetadata(
            sessionId,
            newMetadata,
            session.metadataVersion,
            session.namespace,
        )

        if (result.result === 'success') {
            this.refreshSession(sessionId)
        }
    }

    /**
     * 后台刷新专用：compare-and-swap 写 sdkMetadata。
     * 同步完成「读缓存 → 相等比较 → 写库 → 发 SSE」，JS 单线程内无 TOCTOU 窗口。
     *
     * 仅当新内容与缓存实际不同（稳定 JSON 串对比，对象按 key、数组按元素内容排序，
     * 顺序无关）才写库并发 sdk-metadata-refreshed SSE；相同则什么都不做。
     * 「内容相等即不发」是打破 SWR「refetch ↔ SSE」无限循环的唯一闸——SDK 跨次
     * 返回顺序不稳也不会被误判为变化。仅后台刷新路径调用。
     *
     * @param expectedVersion 发起后台 RPC 时快照的 metadataVersion；apply 时若当前版本已不同，
     *   说明 RPC 期间有别处写入了 metadata（如阻塞首装、CLI 推送），RPC 结果可能 stale，放弃写。
     *   undefined 时不守卫（保留非后台调用方行为）。
     * @returns 是否实际发生了变更（写了库 + 发了 SSE）
     */
    applyRefreshedSDKMetadata(sessionId: string, sdkMetadata: SDKMetadata, expectedVersion?: number): boolean {
        const session = this.sessions.get(sessionId)
        if (!session) return false

        // 版本守卫：杜绝 stale RPC 覆盖并发写入（见 @param expectedVersion）
        if (expectedVersion !== undefined && session.metadataVersion !== expectedVersion) {
            return false
        }

        // 比较基准必须取 raw stored.metadata（未裁剪），不能用内存 session.metadata.sdkMetadata：
        // 后者经 refreshSession 的 MetadataSchema.safeParse（Zod 默认 strip）裁掉了 Schema 未声明的字段，
        // 一旦 SDK 返回新字段（如 model 的 resolvedModel/supportsEffort，或未来新增），内存值就会
        // 永久 ≠ RPC 完整值，相等闸永不闭合 → refetch↔SSE 死循环。Schema 是下游消费契约，不该兼任
        // 原始数据等价比对基准。
        const stored = this.store.sessions.getSession(sessionId)
        const cachedSdk = (stored?.metadata as Record<string, unknown> | undefined)?.sdkMetadata as SDKMetadata | undefined
        if (cachedSdk && sdkMetadataEqual(cachedSdk, sdkMetadata)) {
            return false
        }

        const currentMetadata = (session.metadata ?? { path: '', host: '' }) as Record<string, unknown>
        const newMetadata = { ...currentMetadata, sdkMetadata }
        const result = this.store.sessions.updateSessionMetadata(
            sessionId,
            newMetadata,
            session.metadataVersion,
            session.namespace,
        )
        if (result.result !== 'success') return false

        this.refreshSession(sessionId)
        this.publisher.emit({
            type: 'sdk-metadata-refreshed',
            sessionId,
            namespace: session.namespace,
        })
        return true
    }
}

/**
 * sdkMetadata 等价比较（顺序无关）。用于后台刷新判定「是否真变了」。
 */
function sdkMetadataEqual(a: SDKMetadata, b: SDKMetadata): boolean {
    return stableStringify(a) === stableStringify(b)
}

/**
 * sdkMetadata 变更判定（含 undefined 语义，供 update-metadata 写边界复用）：
 * 一边有一边无即变；两边都有按顺序无关等价比较。任何 sdkMetadata 实际变更的写路径
 * 都应据此决定是否发 sdk-metadata-refreshed（web 只监听该事件失效 sdkMetadata query）。
 */
export function sdkMetadataChanged(a: SDKMetadata | undefined, b: SDKMetadata | undefined): boolean {
    if (a === undefined || b === undefined) {
        return a !== b
    }
    return !sdkMetadataEqual(a, b)
}

/**
 * 稳定 JSON 串：对象按 key 排序、数组按元素稳定串排序（数组顺序无关）。
 * commands/agents/models 等集合，SDK 跨次返回顺序可能不稳——若按原序比较，
 * 会把「顺序抖动」误判为内容变化，每次后台刷新都写库 + 发 SSE，触发
 * refetch ↔ SSE 无限循环（每轮 spawn 一次 SDK RPC）。
 */
function stableStringify(value: unknown): string {
    if (value === null || typeof value !== 'object') return JSON.stringify(value)
    if (Array.isArray(value)) {
        return '[' + value.map(stableStringify).sort().join(',') + ']'
    }
    const obj = value as Record<string, unknown>
    return '{' + Object.keys(obj).sort().map(k => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',') + '}'
}
