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

import type { DecryptedMessage, EffortLevel, PermissionMode, RuntimeState, SDKMetadata, Session, StopBackgroundTaskRequest, SyncEvent } from '@mobi/shared/types'
import type { ExecutorState } from '@mobi/node-core/api/types'
import { DEFAULT_STOP_KIND, isCancelQueued, reconcileModelChange, type SessionKillRequest, type Workspace, type WorkspaceFolder, type StopKind } from '@mobi/shared'
import type { RetainedWorktree } from '@mobi/shared'
import type { Server } from 'socket.io'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import type { Store } from '../store'
import type { ForkCreationFailureReason } from '../store/sessionFork'
import type { WorkspaceSessionsResult } from '../store/sessions'
import { RewindDeleteBoundTracker } from './rewindDeleteBoundTracker'
import type { SessionAlivePayload, SessionFactsSink } from './sessionFacts'
import type { RpcRegistry } from '../socket/rpcRegistry'
import type { SSEManager } from '../sse/sseManager'
import { EventPublisher, type SyncEventListener } from './eventPublisher'
import { LocalExecutor } from '../executor/localExecutor'
import { SessionExecutionAccess } from '../executor/sessionExecutionAccess'
import { createWorktreeLifecycleService, type SessionWorktreeDisposal } from '../worktree/service'
import { isUnexpectedAlreadyRunning, UNEXPECTED_ALREADY_RUNNING, type RpcRefreshMetadataResponse, type SpawnSessionOptions } from '../executor/executorHost'
import { getExecutorState } from './executorRuntime'
import { buildHostMetadata } from '@mobi/node-core/hostMetadata'
import { AgentSessionService } from './agentSessionService'
import { MessageService, type SendMessagePayload } from './messageService'
import { SkillInventoryBus } from './skillInventoryBus'
import { SdkMetadataRefresher } from './sdkMetadataRefresher'
import { WorkspaceCache } from './workspaceCache'
import { RpcGateway, type ApprovePermissionParams } from './rpcGateway'
import { SessionCache } from './sessionCache'
import { WebSessionCreation, type WebCreationInput } from './webSessionCreation'
import { OutdatedSessionConfigError } from './outdatedSessionConfigError'
import { SessionReviver, type ReviveOptions, type ReviveResult } from './sessionReviver'
import { SessionRegistry } from './sessionRegistry'
import { readRpcFailure } from './rpcFailure'
import { isExitedLifecycleState } from './lifecycleState'
import { disposeTranscript } from './transcriptDisposal'
import { SessionReceiveReadiness } from './sessionReceiveReadiness'
import { canStopWorkflow } from './workflowTasks'
import { daemonLogger } from '../logger'

export type { Session, SyncEvent } from '@mobi/shared/types'
export type { SyncEventListener } from './eventPublisher'
export type {
    RpcDeleteUploadResponse,
    RpcGetWebToolsConfigResponse,
    RpcListDirectoryResponse,
    RpcPathExistsResponse,
    RpcReadFileMetaResponse,
    RpcReadFileRangeResponse,
    RpcRefreshMetadataResponse,
    RpcReplaceUploadResponse,
    RpcSaveFileResponse,
    RpcSetWebToolsConfigResponse,
    RpcVerifyWebToolsProviderResponse,
    RpcWriteFileRangeResponse
} from '../executor/executorHost'

export type ResumeSessionResult = ReviveResult

/**
 * fork 会话创建（POST /api/sessions/:id/fork）的结构化结果：
 * 各失败 reason 由路由映射 HTTP 状态（session-not-found/access-denied → 404/403，
 * 锚点与 turn 起点校验 → 400，parent-native-missing → 409）。
 */
export type ForkSessionResult =
    | { ok: true; sessionId: string }
    | {
        ok: false
        /** access-denied 属于引擎的 namespace 协调；其余资格失败由 SessionForkStore 定义。 */
        reason: 'access-denied' | ForkCreationFailureReason
    }

/**
 * output style 切换的结构化结果（深化候选⑥）：在 CLI 的 RpcAcceptResult 之上叠加
 * confirmed（RPC 是否得到 CLI 明确回答），路由据此区分 409（confirmed：副作用确定
 * 未发生）与 502 + accepted:'unknown'（unconfirmed：副作用未知，引导刷新确认）。
 */
export type OutputStyleSwitchOutcome =
    | { accepted: true }
    | { accepted: false; reason: string; confirmed: true }
    | { accepted: false; reason: string; confirmed: false; cause?: string }

/**
 * 启动状态自愈宽限期（session-retention）：活着的会话子进程在 daemon 重启后自动重连，
 * 这段时间足够它们刷新 status_updated_at；宽限期后仍是旧时间戳的 online 行才判定为崩溃遗留。
 */
const STARTUP_STATUS_GRACE_MS = 15_000

export class SyncEngine {
    private readonly eventPublisher: EventPublisher
    private readonly sessionCache: SessionCache
    private readonly webSessionCreation: WebSessionCreation<Session>
    /** 会话治理登记簿（票 1.2）：心跳搭车快照的内存登记，Governor（迭代二）的数据面 */
    readonly sessionRegistry = new SessionRegistry()
    /** Agent 会话操作（B 类工具族）的业务规则入口；socket handler 经此取用，不重新实现一遍规则 */
    readonly agentSessions: AgentSessionService
    private readonly workspaceCache: WorkspaceCache
    private readonly messageService: MessageService
    /** skill 清单变更事件总线（发布方：skills 路由 / reload 命令观测；消费方：本引擎订阅后交给 refresher） */
    readonly skillInventory: SkillInventoryBus
    /** sdkMetadata 后台刷新（四道闸与作用面圈定的单点；接口见 sdkMetadataRefresher） */
    private readonly sdkMetadataRefresher: SdkMetadataRefresher
    private readonly rpcGateway: RpcGateway
    /** 执行层（ticket-15 起）：spawn/清理类编排的执行点；ticket-20 起 socket 实现退场，
     *  LocalExecutor 是唯一形态（深化候选②票③删 ExecutorHost 接口，测试注入走
     *  LocalExecutor + fake ExecutorBridge）；文件/审查族消费面在 executionAccess */
    readonly executor: LocalExecutor
    /** 会话执行访问（深化候选②票①）：文件/审查/web 工具等本机执行消费面的单一入口——
     *  此前的 27 个纯/轻透传方法迁入该 module，web 路由直接消费，本类不再转发 */
    readonly executionAccess: SessionExecutionAccess
    private readonly store: Store
    /**
     * 「这个会话此刻能不能收消息」的事实（不落库——它随会话进程生灭）。
     *
     * 与 `active` / `running` 都不同：那两个各自回答「进程在不在」与「这一轮在不在干活」，
     * 而建完会话到真能收消息之间隔着上百毫秒，正是这个事实要填的缝。为什么必须由 CLI 报
     * 而不是 daemon 猜，见 SessionReceiveReadiness 的说明。
     */
    private readonly receiveReadiness = new SessionReceiveReadiness()
    /** rewind 软删除上界（受理时写 / 截断回报消费；与 CLI socket handler 共用实例，index.ts 注入） */
    private readonly rewindDeleteBounds: RewindDeleteBoundTracker
    private inactivityTimer: NodeJS.Timeout | null = null
    /** 启动状态自愈定时器（宽限期后回落未重连的 online 行） */
    private startupStatusTimer: NodeJS.Timeout | null = null
    /** 会话苏醒编排（候选④）：resume 组装/唤醒去重/容错/预算意图的单源 */
    private readonly reviver: SessionReviver
    /**
     * executor（同进程 spawn 管线）就绪标志：bridge 注入即置位（server.setExecutorBridge）。
     * 取代旧 machineCache online 检查作为「能否 spawn/resume」的判据——旧判据依赖 machines 表
     * 行状态，新判据直接反映执行层接线事实：bridge 未注入时 spawn 必报「bridge 未接线」。
     */
    private executorReady = false
    /** daemon 主 namespace（setDaemonNamespace 由 hubServer 盖章）：daemon-status 事件无
     *  sessionId 可解析，投递路由（SSE shouldSend namespace 匹配）靠它 */
    private daemonNamespace: string | null = null
    /** 会话删除的 worktree 处置（票 10）：删除编排的一部分，routes 不再感知 */
    private readonly worktreeLifecycle: SessionWorktreeDisposal

    constructor(
        store: Store,
        io: Server,
        rpcRegistry: RpcRegistry,
        sseManager: SSEManager,
        rewindDeleteBounds?: RewindDeleteBoundTracker,
        executor?: LocalExecutor,
        /** 会话删除的 worktree 处置（票 10 编排归位）：缺省自建服务；测试注入 fake */
        worktreeLifecycle?: SessionWorktreeDisposal
    ) {        this.eventPublisher = new EventPublisher(sseManager, (event) => this.resolveNamespace(event))
        this.sessionCache = new SessionCache(store, this.eventPublisher)
        this.webSessionCreation = new WebSessionCreation(store, (id) => {
            const session = this.sessionCache.refreshSession(id)
            if (!session) throw new Error('Failed to load committed session')
            return session
        })
        this.worktreeLifecycle = worktreeLifecycle ?? createWorktreeLifecycleService({ store, getSyncEngine: () => this })
        this.agentSessions = new AgentSessionService({
            getSessionsByNamespace: (namespace) => this.sessionCache.getSessionsByNamespace(namespace),
            // 与 Web 侧 spawn 路由共用同一个实现——工作区归属规则只写一份
            checkWorkspaceAssignable: (workspaceId, namespace) => checkWorkspaceAssignable(this, workspaceId, namespace),
            spawnSession: async (directory, options) => {
                // agent 会话创建不走 resume（无 resume 目标，already-running 不可达），收窄回既有契约
                const result = await this.executor.spawnSession(directory, options)
                if (isUnexpectedAlreadyRunning(result)) {
                    return { type: 'error', message: UNEXPECTED_ALREADY_RUNNING, failure: 'other' }
                }
                // user 路径到顶走兜底放行，yield 不可达；防御位按错误透出
                if (result.type === 'governor-yielded') {
                    return { type: 'error', message: 'Session capacity reached', failure: 'other' }
                }
                return result
            },
            getSessionByNamespace: (sessionId, namespace) => this.sessionCache.getSessionByNamespace(sessionId, namespace),
            /**
             * 模型目录：`list_models` 与 create_session 的软校验共用同一个 per-cwd 能力目录
             *（零新增探测/缓存路径）。cwd 取宿主家目录 = 默认配置目录——清单不按项目分。
             */
            readModelCatalog: async () => {
                try {
                    const result = await this.executionAccess.hostRefreshMetadata(homedir())
                    if (!result.success) {
                        return { ok: false as const, error: result.error ?? 'metadata refresh failed' }
                    }
                    return { ok: true as const, models: result.metadata?.models ?? [] }
                } catch (error) {
                    return { ok: false as const, error: error instanceof Error ? error.message : String(error) }
                }
            },
            // 投递（RPC）与落库（DB）是两个独立步骤，顺序由服务决定：先投递成功才落库，
            // 失败不落库——Web 上不该出现一条永远不会被处理的消息
            pushAgentMessage: (sessionId, delivery) => this.rpcGateway.pushAgentMessage(sessionId, delivery),
            storeAgentMessage: (sessionId, delivery) => this.messageService.sendMessage(sessionId, {
                content: delivery.blocks,
                localId: delivery.messageId,
                // sentFrom 只写存量形状：跨会话行一直是 'cli'，而它**不承担语义**——
                // 「不进投递队列」现在由下面那行带下去的跨会话标注决定（判据见
                // shared 的 isQueueableUserSubmission 判据②，改这个取值弄不坏它）
                sentFrom: 'cli',
                // 来源身份交给 concept 去摊成 meta 形状（哪个键放 name、哪个放 id 不再在此决定）；
                // 它同时就是「这条不是待消费的用户提交」的判据点，messageService 也据此
                // 省掉向 CLI 房间的回灌（投递已经发生，别再回灌一次让目标 CLI 二次入队）
                origin: { fromName: delivery.fromName, fromSessionId: delivery.fromSessionId },
            }),
            // 初始名字（create_session 的 title）只写 mobi 侧，不走本类的 renameSession。
            // 那条路要多发一个 rename-session RPC 给会话进程，而此刻新会话的 RPC 还没装好
            // （它在 spawn 回执之后才注册）——必然撞空，且这里要的本来就是 mobi 侧的名字。
            // 先按 id 刷一次缓存：行是 CLI 连上来时建的，spawn 返回时通常已在缓存里，
            // 但这里不赌时序——刷新是便宜的，且 renameSession 找不到行会直接抛
            renameSession: async (sessionId, name) => {
                this.sessionCache.refreshSession(sessionId)
                await this.sessionCache.renameSession(sessionId, name)
            },
            waitUntilCanReceive: (sessionId, timeoutMs) => this.receiveReadiness.waitUntilCanReceive(sessionId, timeoutMs),
            canReceiveNow: (sessionId) => this.receiveReadiness.get(sessionId),
        })
        this.workspaceCache = new WorkspaceCache(store, this.eventPublisher)
        this.messageService = new MessageService(
            store, io, this.eventPublisher,
            (sessionId, text) => this.observeReloadCommandText(sessionId, text),
            (sessionId, metadata) => this.handleRealtimeEvent({ type: 'session-updated', sessionId, data: { metadata } }),
        )
        // skill 清单事件总线：本引擎是统一消费方（订阅 → 按作用面刷新 sdkMetadata）；
        // 发布方（skills 路由 / reload 命令观测）只持 bus 引用，不感知消费逻辑
        this.skillInventory = new SkillInventoryBus()
        this.sdkMetadataRefresher = new SdkMetadataRefresher({
            // 依赖经 this 动态取值：refreshMetadata 是实例方法（测试可替换/观测）
            getSession: (sessionId) => this.sessionCache.getSession(sessionId),
            getSessionsByNamespace: (namespace) => this.sessionCache.getSessionsByNamespace(namespace),
            refreshMetadata: (sessionId) => this.refreshMetadata(sessionId),
            applyRefreshedSDKMetadata: (sessionId, metadata, expectedVersion) =>
                this.sessionCache.applyRefreshedSDKMetadata(sessionId, metadata, expectedVersion),
        })
        this.skillInventory.subscribe(event => this.sdkMetadataRefresher.refreshInventory(event.namespace, event.target))
        this.rpcGateway = new RpcGateway(io, rpcRegistry)
        // socket 版实现已随 machine 通道删除（ticket-20）；缺省给无 bridge 的本地实现——
        // 非直调路径全可用，spawn 会报「bridge 未接线」（生产由 hubServer 注入带 bridge 的实例）
        this.executor = executor ?? new LocalExecutor(() => null)
        // 苏醒编排收口（候选④）：依赖经 this 动态取值——waitForActive /
        // markActivationError 保留实例方法（测试仍可 spyOn engine.waitForSessionActive）
        this.reviver = new SessionReviver({
            sessionCache: this.sessionCache,
            executor: this.executor,
            isExecutorReady: () => this.isExecutorReady(),
            markActivationError: (sessionId, code, detail) => this.markForkActivationErrorIfPending(sessionId, code, detail),
            waitForActive: (sessionId, timeoutMs) => this.waitForSessionActive(sessionId, timeoutMs),
            // 连接事实由 socket 层经 setCliAttachedProbe 注入（未接线前按「挂着」处理）
            isCliAttached: (sessionId) => this.cliAttachedProbe(sessionId),
            // 会话 id 归并后补投：附着补投先于归并，搬过来的排队消息需再触发一次
            redeliverQueued: (sessionId) => this.messageService.redeliverQueued(sessionId),
        })
        this.executionAccess = new SessionExecutionAccess(store, this.executor)
        this.store = store
        this.rewindDeleteBounds = rewindDeleteBounds ?? new RewindDeleteBoundTracker()
        this.factsSink = {
            handleSessionAlive: (payload) => this.handleSessionAlive(payload),
            handleSessionEnd: (payload) => {
                this.sessionCache.handleSessionEnd(payload)
                // 治理登记同步离场（不等 30s stale 窗口）
                this.sessionRegistry.remove(payload.sid)
                // 进程没了，这条「此刻」的事实跟着作废（回到没定论，而不是留个 false，见 clear 说明）
                this.receiveReadiness.clear(payload.sid)
            },
            handleContextUsage: (payload) => this.sessionCache.handleContextUsage(payload),
            handleRunStarted: (payload) => this.sessionCache.handleRunStarted(payload),
            handleCacheStatus: (payload) => this.sessionCache.handleCacheStatus(payload),
            handleFastModeState: (payload) => this.sessionCache.handleFastModeState(payload),
            handleWakeup: (payload) => this.sessionCache.handleWakeup(payload),
            handleReceiveReadiness: (payload) => this.receiveReadiness.set(payload.sid, payload.canReceive),
        }
        const startupAt = Date.now()
        this.warmupCache()
        this.scheduleStartupStatusReconcile(startupAt)
        this.inactivityTimer = setInterval(() => this.expireInactive(), 5_000)
    }

    stop(): void {
        if (this.inactivityTimer) {
            clearInterval(this.inactivityTimer)
            this.inactivityTimer = null
        }
        if (this.startupStatusTimer) {
            clearTimeout(this.startupStatusTimer)
            this.startupStatusTimer = null
        }
        this.reviver.dispose()
    }

    /** 启动自愈（宽限后执行一次）：只回落启动后未重连的 online 行，见 STARTUP_STATUS_GRACE_MS */
    private scheduleStartupStatusReconcile(startupAt: number): void {
        this.startupStatusTimer = setTimeout(() => {
            this.startupStatusTimer = null
            try {
                const changed = this.sessionCache.reconcileStartupStatus(startupAt)
                if (changed > 0) {
                    daemonLogger.info(`[retention] startup status reconcile: online→dormant=${changed}`)
                }
            } catch (error) {
                daemonLogger.warn(`[retention] startup status reconcile failed: ${(error as Error).message}`)
            }
        }, STARTUP_STATUS_GRACE_MS)
        // 不吊住进程退出（短命进程/测试直接 exit）
        this.startupStatusTimer.unref?.()
    }

    subscribe(listener: SyncEventListener): () => void {
        return this.eventPublisher.subscribe(listener)
    }

    /** UI 命令发布入口（CLI socket handler 用）：统一走 handleRealtimeEvent 发布——
     *  未来加在它上面的横切关注点（缓存刷新等）不会绕过 ui-command */
    publishUiCommand(event: Extract<SyncEvent, { type: 'ui-command' }>): void {
        this.handleRealtimeEvent(event)
    }

    /** CLI 房间 new-message 广播出口（socket handler 经 deps 惰性取用）。
     *  过渡透传：信封构造权已收归 messageService 单一构造点，socket 侧 handler 只传参；
     *  消息受理 module（SessionMessageIntakeProcessor）落地后由其 publication 翻译直调 */
    emitCliNewMessage(...args: Parameters<MessageService['emitNewMessageToCli']>): void {
        this.messageService.emitNewMessageToCli(...args)
    }

    private resolveNamespace(event: SyncEvent): string | undefined {
        if (event.namespace) {
            return event.namespace
        }
        if ('sessionId' in event && event.sessionId) {
            return this.getSession(event.sessionId)?.namespace
        }
        // daemon-status 等无 sessionId 事件不带 namespace：广播层不过滤（全连接可见）
        return undefined
    }

    getSessions(): Session[] {
        return this.sessionCache.getSessions()
    }

    getSessionsByNamespace(namespace: string): Session[] {
        return this.sessionCache.getSessionsByNamespace(namespace)
    }

    getSession(sessionId: string): Session | undefined {
        return this.sessionCache.getSession(sessionId) ?? this.sessionCache.refreshSession(sessionId) ?? undefined
    }

    getSessionByNamespace(sessionId: string, namespace: string): Session | undefined {
        const session = this.sessionCache.getSessionByNamespace(sessionId, namespace)
            ?? this.sessionCache.refreshSession(sessionId)
        if (!session || session.namespace !== namespace) {
            return undefined
        }
        return session
    }

    resolveSessionAccess(
        sessionId: string,
        namespace: string
    ): { ok: true; sessionId: string; session: Session } | { ok: false; reason: 'not-found' | 'access-denied' } {
        return this.sessionCache.resolveSessionAccess(sessionId, namespace)
    }

    getActiveSessions(): Session[] {
        return this.sessionCache.getActiveSessions()
    }

    // ============ Agent 会话操作（B 类工具族）============
    // 实例见 `agentSessions` 字段

    // ============ 工作区（workspace entity）============

    getWorkspaces(namespace: string): Workspace[] {
        return this.workspaceCache.getWorkspaces(namespace)
    }

    getWorkspace(id: string): Workspace | undefined {
        return this.workspaceCache.getWorkspace(id)
    }

    createWorkspace(namespace: string, input: { name: string; folders: WorkspaceFolder[] }): Workspace {
        return this.workspaceCache.createWorkspace(namespace, input)
    }

    updateWorkspace(id: string, namespace: string, patch: { name?: string; folders?: WorkspaceFolder[] }): Workspace | null {
        return this.workspaceCache.updateWorkspace(id, namespace, patch)
    }

    deleteWorkspace(id: string, namespace: string): boolean {
        // 返回值 = 被解绑的 session ID 列表（null = 删除失败）；
        // 只对这些 id 刷新内存缓存，避免丢弃返回值的 O(namespace) 全量扫描
        const affected = this.workspaceCache.deleteWorkspace(id, namespace)
        if (affected === null) return false
        for (const sessionId of affected) {
            const session = this.sessionCache.refreshSession(sessionId)
            // 解绑后逐会话广播完整 session（workspaceId 已置空）+ membership 声明：
            // web 端据此 patch 会话本体并失效分组视图。载荷必须是**刷新后**的行——
            // 刷新前发出去只会把旧的 workspaceId 再确认一遍
            if (session) {
                this.eventPublisher.emit({ type: 'session-updated', sessionId, data: session, affects: 'membership' })
            }
        }
        return true
    }

    getSessionsByWorkspace(namespace: string, workspaceId: string, cursor: number | null, limit?: number): WorkspaceSessionsResult {
        return this.store.sessions.getSessionsByWorkspace(namespace, workspaceId, cursor, limit)
    }

    getUnboundSessions(namespace: string, cursor: number | null, limit?: number): WorkspaceSessionsResult {
        return this.store.sessions.getUnboundSessions(namespace, cursor, limit)
    }

    getPinnedSessions(namespace: string, cursor: number | null, limit?: number): WorkspaceSessionsResult {
        return this.store.sessions.getPinnedSessions(namespace, cursor, limit)
    }

    /** 归档会话分页列表（归档时间倒序游标，归档页数据源；项目过滤下推，前端触底加载） */
    getArchivedSessions(namespace: string, workspaceId: string | null | undefined, cursor: number | null, limit?: number) {
        return this.store.sessions.getArchivedSessions(namespace, workspaceId, cursor, limit)
    }

    /** 归档会话按工作区的组计数（归档页组头真实总数，不受分页影响） */
    getArchivedWorkspaceCounts(namespace: string) {
        return this.store.sessions.getArchivedWorkspaceCounts(namespace)
    }

    /**
     * 归档范围批量删除（归档页「全部删除」/ 组级删除全部）：逐条走单条删除编排
     * （transcript / worktree / 墓碑 / 快照清理全复用），单条失败不回滚，
     * 聚合逐条结果交前端报告。workspaceId 三态同 getArchivedSessionIds。
     */
    async deleteArchivedSessions(namespace: string, workspaceId?: string | null): Promise<Array<{ sessionId: string; ok: boolean; error?: string }>> {
        const ids = this.store.sessions.getArchivedSessionIds(namespace, workspaceId)
        const results: Array<{ sessionId: string; ok: boolean; error?: string }> = []
        for (const sessionId of ids) {
            try {
                await this.deleteSession(sessionId)
                results.push({ sessionId, ok: true })
            } catch (error) {
                results.push({ sessionId, ok: false, error: error instanceof Error ? error.message : String(error) })
            }
        }
        return results
    }

    /** 归档范围批量取消归档：逐条走单条取消归档（回 dormant），聚合逐条结果 */
    unarchiveArchivedSessions(namespace: string, workspaceId?: string | null): Array<{ sessionId: string; ok: boolean; error?: string }> {
        const ids = this.store.sessions.getArchivedSessionIds(namespace, workspaceId)
        return ids.map(sessionId => {
            const ok = this.unarchiveSession(sessionId)
            return { sessionId, ok, ...(ok ? {} : { error: 'Failed to unarchive the session' }) }
        })
    }

    /**
     * 置顶 / 取消置顶（纯展示维度分组，不改归属）。置顶态变化时刷新内存缓存并广播
     * session-updated，Web 端连带失效「置顶」「工作区」「最近」三个分组视图；
     * 幂等置顶（态未变）视为成功但不广播，避免无意义的 SSE 扰动。
     */
    setSessionPinned(sessionId: string, pinned: boolean, namespace: string): boolean {
        const result = this.store.sessions.setSessionPinned(sessionId, pinned, namespace)
        if (result === 'not_found') return false
        if (result === 'noop') return true
        const session = this.sessionCache.refreshSession(sessionId)
        if (session) {
            this.eventPublisher.emit({ type: 'session-updated', sessionId, data: session, affects: 'membership' })
        }
        return true
    }

    /**
     * 归入工作区 / 解绑（移回「最近」）。workspaceId 须存在且同 namespace（store 层校验）。
     * 归属变化时刷新内存缓存并广播 session-updated，Web 端感知归属变化；
     * 幂等重归入（归属未变）视为成功但不广播，避免无意义的 SSE 扰动。
     */
    setSessionWorkspace(sessionId: string, workspaceId: string | null, namespace: string): boolean {
        const result = this.store.sessions.setSessionWorkspace(sessionId, workspaceId, namespace)
        if (result === 'not_found') return false
        if (result === 'noop') return true
        const session = this.sessionCache.refreshSession(sessionId)
        if (session) {
            this.eventPublisher.emit({ type: 'session-updated', sessionId, data: session, affects: 'membership' })
        }
        return true
    }

    getMessagesPage(sessionId: string, options: { limit: number; beforeSeq: number | null }): {
        messages: DecryptedMessage[]
        page: {
            limit: number
            beforeSeq: number | null
            nextBeforeSeq: number | null
            hasMore: boolean
        }
    } {
        return this.messageService.getMessagesPage(sessionId, options)
    }

    getMessagesAfter(sessionId: string, options: { afterSeq: number; limit: number }): DecryptedMessage[] {
        return this.messageService.getMessagesAfter(sessionId, options)
    }

    getSidechainMessages(sessionId: string, parentToolUseId: string): DecryptedMessage[] {
        return this.messageService.getSidechainMessages(sessionId, parentToolUseId)
    }

    handleRealtimeEvent(event: SyncEvent): void {
        if (event.type === 'session-updated' && event.sessionId) {
            this.sessionCache.refreshSession(event.sessionId)
        } else if (event.type === 'message-received' && event.sessionId) {
            if (!this.getSession(event.sessionId)) {
                this.sessionCache.refreshSession(event.sessionId)
            }
        }

        this.eventPublisher.emit(event)
    }

    /**
     * 会话追踪同步钩子（ticket-18 Q8）：会话 socket 重连/心跳到达时，把会话行
     * metadata（hostPid + 当前 nativeSessionId）同步给 executor 追踪表——daemon
     * 重启后的补登与查重键刷新都从这里驱动。由 server 在 executor bridge 就绪
     * 后注入；未注入（daemon 单独跑、测试）时为 no-op。
     */
    private sessionTrackingSync: ((sid: string) => void) | null = null

    setSessionTrackingSync(fn: ((sid: string) => void) | null): void {
        this.sessionTrackingSync = fn
    }

    /**
     * CLI socket 附着探针（由组装层注入 socket 层的持有者表）。默认「挂着」= 旧语义
     * （缓存 active 即视为可用），只在组装层接线前成立。
     */
    private cliAttachedProbe: (sessionId: string) => boolean = () => true

    setCliAttachedProbe(fn: (sessionId: string) => boolean): void {
        this.cliAttachedProbe = fn
    }

    /**
     * CLI 附着完成（socket 已进会话房间、接管旧连接之后）→ 补投仍 queued 的消息。
     *
     * 补投挂在「附着」而不是「active 翻转」上：进程被强杀时 CLI 来不及上报 session-end，
     * 心跳 30s 窗口里 active 仍为 true，翻转永不发生（2026-10-21 resume 首投滞留）。
     * 重复投递由 CLI 侧按 seq 单调守卫吞掉（sessionChannel.handleIncomingMessage），
     * 同连接只触发一次，能覆盖唤醒、断线重连、already-running 三条漏投路径。
     */
    handleCliAttached(sessionId: string): void {
        this.messageService.redeliverQueued(sessionId)
    }

    handleSessionAlive(payload: SessionAlivePayload): void {
        // 追踪同步先行（补登/查重键刷新，fire-and-forget；失败不影响激活语义）
        try {
            this.sessionTrackingSync?.(payload.sid)
        } catch (error) {
            daemonLogger.debug('[SYNC] Session tracking sync failed:', error)
        }
        // 激活翻转入参快照：handleSessionAlive 同步更新 sessionCache，前后各读一次即可判定翻转
        const wasActive = this.sessionCache.getSession(payload.sid)?.active ?? false
        this.sessionCache.handleSessionAlive(payload)
        // 治理快照登记（票 1.2）：心跳 2s 一拍 upsert；未携带（老 CLI / local 模式）跳过
        if (payload.governance) {
            this.sessionRegistry.upsert(payload.sid, payload.governance)
        }
        const isActive = this.sessionCache.getSession(payload.sid)?.active ?? false

        // 首次激活补拉 sdkMetadata：新会话 web 打开页面的首次 metadata GET 常早于 CLI 就绪，
        // 阻塞 RPC 失败留空后此前再无补拉信号（模型选择一直默认列表，刷新页面才恢复）。
        // CLI connect 时先重放注册全部 RPC handler 再发首个心跳（apiSession.ts），此点 RPC 必可达；
        // fire-and-forget 幂等：已提取过则 CAS 内容相等即静默，不会形成 refetch↔SSE 循环。
        // （排队消息补投不在这里：那是「附着」的事实，见 handleCliAttached）
        if (!wasActive && isActive) {
            void this.refreshSDKMetadataBackground(payload.sid)
        }
    }

    /**
     * CLI 会话事实上报 sink（深化候选③）：socket 层校验/鉴权后的落库入口，单一声明源见
     * sync/sessionFacts.ts。session-alive 走本类编排版（激活翻转补拉 sdkMetadata），
     * 其余直连 sessionCache——此前这里是四个一行透传方法，逐个暴露在 SyncEngine 公共
     * interface 上；收敛为 sink 后新增事实不再扩门面面积。
     */
    readonly factsSink: SessionFactsSink

    /**
     * daemon 状态读数（ticket 205）：host 静态身份 + executor 运行时内存单例。
     * GET /api/daemon/status 与 daemon-status SSE 共用本投影，保证两通道同形。
     */
    getDaemonStatus(): {
        status: 'ok'
        host: { hostname: string; platform: string; displayName?: string; homeDir?: string }
        executor: ExecutorState | null
    } {
        const metadata = buildHostMetadata()
        return {
            status: 'ok',
            host: {
                hostname: metadata.host,
                platform: metadata.platform,
                ...(metadata.displayName !== undefined && { displayName: metadata.displayName }),
                ...(metadata.homeDir !== undefined && { homeDir: metadata.homeDir }),
            },
            executor: getExecutorState(),
        }
    }

    /** daemon 状态变化广播（发射点唯一：updateExecutorState 的写路径经此出网） */
    publishDaemonStatus(): void {
        this.eventPublisher.emit({
            type: 'daemon-status',
            data: this.getDaemonStatus(),
            namespace: this.daemonNamespace ?? undefined,
        })
    }

    /**
     * daemon 主 namespace 盖章（401 起 registerLocalMachine 的 machines 行写入退场，
     * 唯一残留职责）：daemon-status 事件无 sessionId 可解析，SSE 投递路由
     * （shouldSend namespace 匹配）靠它。
     */
    setDaemonNamespace(namespace: string): void {
        this.daemonNamespace = namespace
    }

    private expireInactive(): void {
        // 心跳过期 = 这个会话已经不在了。顺带抹掉挂在它生命周期上的进程内事实——CLI 被强杀
        // 或崩溃时不会上报 session-end，这里是「它没了」唯一的兜底判据，否则那些事实只增不减。
        // （machineCache 的 expireInactive 已随 ticket-25 多机分支收敛删除：machines 表恒本机，
        // 常驻 active、无过期语义）
        for (const sessionId of this.sessionCache.expireInactive()) {
            this.receiveReadiness.clear(sessionId)
        }
    }

    private warmupCache(): void {
        this.sessionCache.warmupCache()
        this.workspaceCache.warmupCache()
    }

    getOrCreateSession(tag: string, metadata: unknown, agentState: unknown, namespace: string, mode?: 'local' | 'remote', runtimeState?: unknown, workspaceId?: string | null): Session {
        return this.sessionCache.getOrCreateSession(tag, metadata, agentState, namespace, mode, runtimeState, workspaceId)
    }

    getSessionByClaudeSessionId(nativeSessionId: string, namespace: string): Session | null {
        return this.sessionCache.getSessionByClaudeSessionId(nativeSessionId, namespace)
    }

    async sendMessage(
        sessionId: string,
        payload: SendMessagePayload
    ): Promise<void> {
        await this.messageService.sendMessage(sessionId, payload)
    }

    /** 取消仍排队的消息（物理删除）；已 invoke 的不动 */
    cancelQueuedMessage(sessionId: string, localId: string): { cancelled: boolean; submitted: boolean } {
        return this.messageService.cancelQueuedMessage(sessionId, localId)
    }

    /** 通知 CLI 从内存队列移除排队消息（两阶段取消的 CLI 侧 RPC） */
    async cancelCliQueuedMessage(sessionId: string, localId: string): Promise<{ status: 'cancelled' | 'submitted' }> {
        return await this.rpcGateway.cancelCliQueuedMessage(sessionId, localId)
    }

    /** 通知 CLI 把仍排队的消息 steer（立即提交 SDK input stream） */
    async steerCliQueuedMessage(sessionId: string, localId: string): Promise<{ status: 'steered' | 'submitted' }> {
        return await this.rpcGateway.steerCliQueuedMessage(sessionId, localId)
    }

    /** 查询某 localId 消息的提交状态（非破坏性） */
    getMessageSubmitState(sessionId: string, localId: string): { exists: boolean, submitted: boolean } {
        return this.messageService.getMessageSubmitState(sessionId, localId)
    }

    async approvePermission(params: ApprovePermissionParams): Promise<void> {
        await this.rpcGateway.approvePermission(params)
    }

    async denyPermission(
        sessionId: string,
        requestId: string,
        decision?: 'approved' | 'approved_for_session' | 'denied' | 'abort',
        reason?: string
    ): Promise<void> {
        await this.rpcGateway.denyPermission(sessionId, requestId, decision, reason)
    }

    async abortSession(sessionId: string, stopKind: StopKind = DEFAULT_STOP_KIND): Promise<void> {
        // 先 RPC 后批删：CLI 已收到（受理）才成立，此刻才删 daemon 层排队消息——RPC 抛错
        // （CLI 离线/超时）则不删（安全方向：少删不误删，重试后仍有得删）。
        // 取舍：result 回拉竞态（CLI 中断 result 先于批删到达、pump 拉走 queued 消息）窗口
        // 极小可接受，且 CC 层消息由 cancelQueued 兜底。store 在本层持有（同 rewind 的
        // this.store.messages 用法），web 路由层不接触 store。
        await this.rpcGateway.abortSession(sessionId, stopKind)
        if (isCancelQueued(stopKind)) {
            this.store.messages.cancelAllQueuedMessages(sessionId)
        }
    }

    /** 当前会话的前台投影决定是否下发；真正的切换及后续状态以 CLI 及 SDK 事件为准。 */
    async backgroundTask(sessionId: string, toolUseId: string): Promise<boolean> {
        const session = this.store.sessions.getSession(sessionId)
        const runtime = session?.runtimeState as RuntimeState | null | undefined
        const eligible = runtime?.foregroundTasks?.some(item => item.toolUseId === toolUseId
            && typeof item.taskId === 'string' && item.taskId.trim().length > 0
            && (item.toolName === 'Bash' || item.toolName === 'Agent'))
        if (!eligible) return false
        return await this.rpcGateway.backgroundTask(sessionId, toolUseId)
    }

    /** 返回是否受理；Workflow 的终态只认 SDK 事件，不能用 RPC 受理代替。 */
    async stopTask(sessionId: string, taskId: string, workflow?: StopBackgroundTaskRequest['workflow']): Promise<boolean> {
        const session = this.store.sessions.getSession(sessionId)
        const runtime = session?.runtimeState as RuntimeState | null | undefined
        const task = runtime?.backgroundTasks?.find(item => item.taskId === taskId)
        // 只接受当前会话的一条后台任务；禁止把 Workflow 子代理 ID 当作普通后台任务直传。
        if (!session || task?.status !== 'running') return false
        if (task.toolName === 'Workflow' || workflow) {
            if (!workflow || !canStopWorkflow(task, workflow)) return false
            return await this.rpcGateway.stopWorkflowTask(sessionId, { taskId, workflow })
        }
        // 普通后台任务保留跨重启兜底：SDK 对已不存在的任务可能静默 no-op。
        await this.rpcGateway.stopTask(sessionId, taskId)
        this.sessionCache.markBackgroundTaskStopped(sessionId, taskId, session.namespace)
        return true
    }

    // rewind 预检（Web → daemon → CLI RPC 转发）：锚点存在性 + rewindFiles(dryRun)，结果原样透传给 Web
    async rewindDryRun(sessionId: string, nativeId: string): Promise<unknown> {
        return await this.rpcGateway.rewindDryRun(sessionId, nativeId)
    }

    // rewind 执行（RPC 只做受理；CLI 闸门复检，结果经 socket 两段回报 → SSE 推 Web）
    async rewind(sessionId: string, nativeId: string, restoreFiles: boolean): Promise<unknown> {
        // 受理时点上界在 RPC 前采样：CLI handler 在回 ack 前要 await 文件回滚（大仓库可超
        // rpcGateway 30s 超时）——daemon 侧 RPC 抛错但 CLI 已受理并继续截断，迟到回报仍需上界防御，
        // 故结果未知（抛错）与受理成功两条路径都标记（fail-safe，M3）
        const maxSeq = this.store.messages.getMaxSeq(sessionId)
        let result: unknown
        try {
            result = await this.rpcGateway.rewind(sessionId, nativeId, restoreFiles)
        } catch (err) {
            this.rewindDeleteBounds.markAccepted(sessionId, maxSeq)
            throw err
        }
        // 受理成功 → 记录软删除上界（受理时点最大 seq，M3：迟到截断回报不得吞掉受理后新行）。
        // CLI socket handler 的 rewind-truncated 消费此上界收窄软删除范围；
        // CLI 干净拒绝（accepted:false）不标记——rewind 不会执行，无迟到回报可防御
        if (!result || typeof result !== 'object' || (result as { accepted?: unknown }).accepted !== false) {
            this.rewindDeleteBounds.markAccepted(sessionId, maxSeq)
        }
        return result
    }

    /**
     * fork 会话创建（web 点 fork → 建行 + 复制锚点 turn + 溯源消息，fork-session spec §5.1）。
     * namespace 访问协调留在引擎；锚点资格、复制范围与原子建行由 sessionFork module 收口。
     * 成功后 refreshSession 使 fork 行进缓存并发 session-added SSE，
     * web 列表即时出现「待激活」项。CLI 离线时点 fork 允许（复制是 daemon 侧动作）。
     */
    forkSession(sessionId: string, anchorNativeId: string, namespace: string): ForkSessionResult {
        const access = this.sessionCache.resolveSessionAccess(sessionId, namespace)
        if (!access.ok) {
            return { ok: false, reason: access.reason === 'access-denied' ? 'access-denied' : 'session-not-found' }
        }

        const result = this.store.sessionFork.createFork(sessionId, anchorNativeId)
        if (!result.ok) return result

        // fork 行进内存缓存（首次新增触发 session-added SSE）
        this.sessionCache.refreshSession(result.sessionId)

        return { ok: true, sessionId: result.sessionId }
    }

    /**
     * 手动休眠（dormancy spec §D.11）：CLI gate 自查 → 通过即走既有退出路径
     * （killSession = cleanupAndExit，与空闲超时退出同款）；阻塞则原样返回逐项
     * blocker 给 web toast。RPC 失败（超时/断连）按阻塞处理——不确定状态下宁可不休眠
     */
    async dormantSession(sessionId: string): Promise<{ ok: boolean; blockers?: string[] }> {
        // 幂等：会话已休眠（web 点击与 CLI 退出竞态窗口）直接成功，不问 gate 也
        // 不报「RPC handler not registered」这类与语义无关的错
        const session = this.sessionCache.getSession(sessionId) ?? this.sessionCache.refreshSession(sessionId)
        if (!session || !session.active) return { ok: true }
        // DB 终态已退出（CLI 自行退出但 session-end 丢失）→ 幂等成功：再走 RPC
        // 必然 unreachable，还会把传输故障伪装成 "work in progress"（2026-09-30 事故）。
        // 悬挂的 active 在此一并翻掉（killAndEndSession 的 isExitedInDb 分支只补
        // handleSessionEnd 收尾、不走 RPC）——归档等下游动作依赖 active 反映真实
        if (this.isExitedInDb(sessionId)) {
            if (session.active) {
                await this.killAndEndSession(sessionId, { endReason: 'pause', pauseTrigger: 'manual' })
            }
            return { ok: true }
        }
        let check: { ok: boolean; blockers: string[] }
        try {
            check = await this.rpcGateway.dormancyCheck(sessionId)
        } catch (error) {
            // unreachable/timeout 是框架句子，不透给 web；分类语义 = 会话此刻不可达
            const { kind, message } = readRpcFailure(error)
            return { ok: false, blockers: [kind === 'other' ? message : 'Session is not reachable'] }
        }
        if (!check.ok) return check
        // 手动休眠是「可唤醒」语义：必须落 pause/manual，否则默认 stop 会让 warm-on-open
        // 永远识别不到 pause 态（人工休眠是最主要的预热入口）
        await this.killAndEndSession(sessionId, { endReason: 'pause', pauseTrigger: 'manual' })
        return { ok: true }
    }

    /** DB 里的退出终态：CLI 退出后 metadata 落 exited（存量行为 archived），缓存可能仍悬挂 active */
    private isExitedInDb(sessionId: string): boolean {
        const session = this.sessionCache.getSession(sessionId) ?? this.sessionCache.refreshSession(sessionId)
        return isExitedLifecycleState(session?.metadata?.lifecycleState)
    }

    /**
     * 用户归档（session-retention 票 04）：先把在线会话休眠（gate 阻塞原样透出 blockers，
     * 语义与手动休眠一致），再落 archived 状态（清置顶）。已归档幂等成功。
     * 判别联合：定位失败（not-found）与休眠阻塞（blocked）是两种失败语义，路由据此分流
     * 404/409——不再用「哨兵字符串混进 blockers」让路由做字符串匹配。
     */
    async archiveSession(sessionId: string): Promise<
        | { ok: true }
        | { ok: false; reason: 'not-found' }
        | { ok: false; reason: 'write-failed' }
        | { ok: false; reason: 'blocked'; blockers: string[] }
    > {
        const session = this.sessionCache.getSession(sessionId) ?? this.sessionCache.refreshSession(sessionId)
        if (!session) return { ok: false, reason: 'not-found' }
        if (session.status === 'archived') return { ok: true }

        // 前置休眠：归档必须是 dormant。在线会话走既有休眠管线（gate 自查 + RPC kill）；
        // 阻塞时原样透出，不做任何强制路径（close 语义已作废）
        if (session.active) {
            const dormant = await this.dormantSession(sessionId)
            if (!dormant.ok) return { ok: false, reason: 'blocked', blockers: dormant.blockers ?? [] }
        }
        if (!this.sessionCache.archiveSession(sessionId)) {
            // 会话在上面已确认存在，false 只剩「落库失败」一种来源——不能报 404，
            // 否则写库故障被伪装成会话不存在，用户永远拿不到可操作的错误
            return { ok: false, reason: 'write-failed' }
        }
        return { ok: true }
    }

    /** 取消归档：回 dormant（不自动唤醒、不恢复置顶）。非归档行幂等成功 */
    unarchiveSession(sessionId: string): boolean {
        return this.sessionCache.unarchiveSession(sessionId)
    }

    /**
     * 终止会话并合成 session-end 事实（手动休眠 / Governor 逐出共用同一收尾口径）。
     * DB 终态已退出 → 跳过必然 unreachable 的 killSession，只补收尾
     * （handleSessionEnd 翻掉悬挂的 active）；RPC 失败由调用方收口，这里不吞。
     */
    private async killAndEndSession(sessionId: string, end?: SessionKillRequest): Promise<void> {
        if (!this.isExitedInDb(sessionId)) {
            await this.rpcGateway.killSession(sessionId, end)
        }
        this.factsSink.handleSessionEnd?.({ sid: sessionId, time: Date.now(), ...end })
    }

    /**
     * Governor 逐出（票 2.2）：pause/governor_evict 单出口——经 killSession RPC 指定
     * 终结语义，会话进程先记因再走单出口退出；daemon 侧同步合成 session-end 事实
     * （与手动休眠/归档同一收尾口径），不依赖 CLI 的 session-death 载荷必达。
     * gate 守卫已在受害者选择侧完成（Registry gateBlockers 空 + minVictimIdleMs），
     * 这里不再二次自查
     */
    async evictSessionForGovernor(sessionId: string): Promise<void> {
        await this.killAndEndSession(sessionId, { endReason: 'pause', pauseTrigger: 'governor_evict' })
    }

    /**
     * 清除 session runtimeState 中的指定字段并推送 SSE 更新
     */
    clearRuntimeStateFields(sessionId: string, fields: string[], namespace: string): boolean {
        return this.sessionCache.clearRuntimeStateFields(sessionId, fields, namespace)
    }

    async renameSession(sessionId: string, name: string): Promise<void> {
        await this.sessionCache.renameSession(sessionId, name)
        // fire-and-forget：不 await RPC，避免阻塞 Web rename HTTP 响应。
        // CLI 忙时 RPC 可能等长达 30s（emitWithAck timeout），而 sessionCache 已更新，
        // 应让调用方立即拿到结果；RPC 失败（CLI 离线 / 会话未就绪）仅 warn 不影响本地一致性
        void this.rpcGateway.requestRename(sessionId, name).catch(error => {
            daemonLogger.warn(`[renameSession] 同步 CC 标题失败 (best-effort，忽略): ${(error as Error).message}`)
        })
    }

    async deleteSession(sessionId: string): Promise<{
        transcriptDeleted: boolean
        transcriptRetainedReason?: string
        retainedWorktree?: RetainedWorktree
    }> {
        // 删除前读执行定位与 transcript 定位（删后 store 无行可查）；metadata 缺失不阻塞删除。
        // 寻址规则单源在 executionAccess（store 直读）
        const cwd = this.executionAccess.tryResolveCwd(sessionId)
        const located = cwd !== null ? { cwd } : null
        const session = this.sessionCache.getSession(sessionId) ?? this.sessionCache.refreshSession(sessionId)
        // CLI 已退出 = 连接事实（active 心跳）或退出事实（lifecycleState，读旧写新）任一成立。
        // 走到这里路由已先自动休眠成功，active 恒 false；lifecycleState 是防呆双保险
        const cliExited = !session?.active || isExitedLifecycleState(session?.metadata?.lifecycleState)
        const nativeSessionId = session?.metadata?.nativeSessionId ?? null
        // 候选链 id 必须在删行前取（删除会级联清消息）：当前 id + 该会话消息上出现过的
        // 历史链 id（/clear 换链前的 jsonl 仍是本会话记录）。排除被其它存活会话绑定的
        // id——fork 复制行可能仍带祖先链 id，祖先 transcript 属于父会话
        const nativeIds = [...new Set([
            ...(nativeSessionId ? [nativeSessionId] : []),
            ...this.store.messages.getSessionNativeSessionIds(sessionId),
        ])].filter(id => !this.store.sessions.isNativeSessionIdBoundElsewhere(id, sessionId))

        await this.sessionCache.deleteSession(sessionId)

        // transcript 处置（票 07）：逐链处置，任一保留即如实带回原因（诚实告知）
        const dispositions = nativeIds.length > 0
            ? nativeIds.map(id => disposeTranscript(id, cwd, cliExited))
            : [disposeTranscript(nativeSessionId, cwd, cliExited)]
        const transcriptDeleted = dispositions.every(d => d.deleted)
        const transcriptRetainedReason = dispositions
            .map(d => d.retainedReason)
            .filter(Boolean)
            .join('; ') || undefined

        // worktree 处置（票 10 编排归位，原 routes 层）：删行后触发（服务读 store 判
        // 「同一 worktree 是否仍被其他行引用」）；干净删、脏保留带回事实、失败不阻塞删除
        let retainedWorktree: RetainedWorktree | undefined
        try {
            const disposal = await this.worktreeLifecycle.disposeAfterSessionDelete({ id: sessionId, metadata: session?.metadata ?? {} })
            retainedWorktree = disposal.retained
            if (disposal.warning) {
                daemonLogger.warn(`[deleteSession] worktree 处置降级 (${sessionId}): ${disposal.warning}`)
            }
        } catch (error) {
            daemonLogger.warn(`[deleteSession] worktree 处置失败 (best-effort，忽略): ${(error as Error).message}`)
        }

        // 墓碑（best-effort）：事后排查与 native id 复用识别；写失败不影响删除结果
        try {
            this.store.sessions.addSessionTombstone({ sessionId, nativeSessionId, deletedAt: Date.now() })
        } catch (error) {
            daemonLogger.warn(`[deleteSession] 墓碑写入失败 (best-effort): ${(error as Error).message}`)
        }

        // best-effort 清理轮次快照引用（ADR 0008 refs 治理 / pending #87）：CLI 离线时
        // 引用暂留——不消费不转发，仅占本机 .git 空间，不影响正确性
        if (located) {
            void this.executor.clearTurnSnapshots(located.cwd, sessionId).catch((error) => {
                daemonLogger.warn(`[deleteSession] 清理轮次快照引用失败 (best-effort，忽略): ${(error as Error).message}`)
            })
        }
        // 单对象组装：可选键 undefined 时不进 JSON，响应形状与旧双分支完全一致
        return {
            transcriptDeleted,
            ...(transcriptDeleted ? {} : { transcriptRetainedReason }),
            ...(retainedWorktree && { retainedWorktree }),
        }
    }

    /**
     * 换模型时按目标模型能力收敛 effort / fastMode（规则单源在 `@mobi/shared` 的
     * `reconcileModelChange`）。放在 daemon 这一层是因为它同时是 web 与 agent/API
     * 的入口——只靠面板隐藏按钮挡不住直调 API 传 `effort:"max"` + 不支持该档位的模型。
     * 只在 config 显式带 model 时介入：单改 effort / fastMode 的路由不受影响。
     */
    private reconcileForModelChange<T extends { model?: string | null; effort?: EffortLevel; fastMode?: boolean }>(
        sessionId: string,
        config: T
    ): T {
        if (config.model === undefined) return config
        const session = this.sessionCache.getSession(sessionId)
        // 目录查表与收敛一体（reconcileModelChange）：查不到目标模型（auto / 预设别名 /
        // 探针没列它）就不收敛——能力未知不等于没有能力
        const patch = reconcileModelChange(session?.metadata?.sdkMetadata?.models, config.model, {
            effort: config.effort ?? session?.runtimeState?.effort,
            fastMode: config.fastMode ?? session?.runtimeState?.fastMode,
        })
        return { ...config, ...patch }
    }

    async applySessionConfig(
        sessionId: string,
        config: {
            permissionMode?: PermissionMode
            model?: string | null
            effort?: EffortLevel
            fastMode?: boolean
        }
    ): Promise<void> {
        const requested = this.reconcileForModelChange(sessionId, config)
        const result = await this.rpcGateway.requestSessionConfig(sessionId, requested)
        if (!result || typeof result !== 'object') {
            throw new Error('Invalid response from session config RPC')
        }
        const obj = result as { applied?: { permissionMode?: Session['permissionMode']; model?: string | null; effort?: EffortLevel; fastMode?: boolean } }
        const applied = obj.applied
        if (!applied || typeof applied !== 'object') {
            throw new Error('Missing applied session config')
        }

        // 回执核对：请求了哪几个字段，CLI 就必须逐个回ack。缺字段只可能是「对端不认识它」——
        // 会话进程活得比 daemon 久，换二进制不重启会话时跑的仍是加字段之前的代码。照单全收
        // 会让链路变成「HTTP 200 + 界面毫无变化 + 没有任何报错」（2026-10-28：Oct 25 起的会话
        // 进程点快速模式无反应，DB 里 runtimeState.fastMode 从未出现）；如实失败，让 web 提示重启
        const missing = Object.keys(requested)
            .filter((key) => requested[key as keyof typeof requested] !== undefined)
            .filter((key) => !(key in applied))
        if (missing.length > 0) {
            throw new OutdatedSessionConfigError(missing)
        }

        this.sessionCache.applySessionConfig(sessionId, applied)
    }

    /** 休眠会话配置暂存（dormancy spec §C.9）：只落 DB runtimeState，不做进程推送（无从推起）；
     *  唤醒 resume 时经 spawn 选项带回（resumeSession 组装处已读 runtimeState） */
    applyDormantSessionConfig(
        sessionId: string,
        config: {
            permissionMode?: PermissionMode
            model?: string | null
            effort?: EffortLevel
            fastMode?: boolean
            outputStyle?: string
        }
    ): void {
        // 休眠会话同样要收敛（唤醒时这些值随 spawn 选项带回，不收敛会把越界值带上天）
        this.sessionCache.applyDormantConfig(sessionId, this.reconcileForModelChange(sessionId, config))
    }

    /**
     * 切换 output style（/clear 语义）：受理转发 CLI，权威值由重启后 init 上报的
     * metadata.sdkMetadata.outputStyle 与 keep-alive 的 runtimeState.outputStyle 回流，此处不写 sessionCache。
     *
     * 结构化受理结果（深化候选⑥，rewind 先例——CLI 拒绝不走 throw，分层不再依赖
     * 错误文案子串匹配），路由据 confirmed 区分 409 / 502：
     * - confirmed: true = CLI 明确回答（accepted:false 业务拒绝，或 handler throw 的
     *   {error} 包装——受理段同步无 await，throw 即未受理），副作用确定未发生
     * - confirmed: false = RPC 层异常（超时 / 断连 / 响应畸形），CLI 可能已受理并重启，
     *   副作用未知（路由 502 + accepted:'unknown'，引导刷新确认而非盲目重试——重试 =
     *   再触发一次 /clear 多丢一轮上下文）
     */
    async switchOutputStyle(sessionId: string, style: string): Promise<OutputStyleSwitchOutcome> {
        let result: unknown
        try {
            result = await this.rpcGateway.switchOutputStyle(sessionId, style)
        } catch (error) {
            return {
                accepted: false,
                reason: 'output style switch unconfirmed',
                confirmed: false,
                cause: error instanceof Error ? error.message : String(error),
            }
        }
        if (result && typeof result === 'object' && (result as { accepted?: unknown }).accepted === true) {
            return { accepted: true }
        }
        if (result && typeof result === 'object' && (result as { accepted?: unknown }).accepted === false) {
            // CLI 结构化拒绝（RpcAcceptResult）：副作用确定未发生
            const reason = (result as { reason?: unknown }).reason
            return {
                accepted: false,
                reason: typeof reason === 'string' && reason.length > 0 ? reason : 'output style switch rejected',
                confirmed: true,
            }
        }
        // handler throw 的 {error} 包装（Method not found 等）：受理段同步，throw 即未受理
        const rpcError = typeof (result as { error?: unknown } | null)?.error === 'string'
            ? (result as { error: string }).error
            : null
        return {
            accepted: false,
            reason: rpcError ?? 'Output style switch was not accepted',
            confirmed: rpcError !== null,
        }
    }

    /** executor 就绪标志接线（见 executorReady 字段说明）：bridge 注入时调用，幂等 */
    markExecutorReady(): void {
        this.executorReady = true
    }

    isExecutorReady(): boolean {
        return this.executorReady
    }

    registerWebSession(
        namespace: string,
        tag: string,
        registration: { metadata: unknown; agentState: unknown; runtimeState?: unknown; workspaceId?: string; mode?: 'local' | 'remote' },
    ): Session | null {
        if (this.webSessionCreation.isCommitted(namespace, tag)) {
            // 恢复既有会话时按原路径合并宿主元数据，不重写首消息。
            return this.getOrCreateSession(tag, registration.metadata, registration.agentState, namespace,
                registration.mode, registration.runtimeState, registration.workspaceId)
        }
        const session = this.webSessionCreation.accept(namespace, tag, registration)
        if (session && session.mode === undefined) session.mode = registration.mode
        return session
    }

    createWebSession(namespace: string, request: WebCreationInput) {
        return this.webSessionCreation.run(namespace, request, async (tag, control) => {
            const { creationId: _creationId, firstMessage: _firstMessage, directory, ...options } = request
            const creation = { tag, namespace }
            const workspace = options.workspaceId ? this.getWorkspace(options.workspaceId) : undefined
            const primary = workspace?.folders.find(folder => folder.primary)
            // 非工作区主目录的请求保留现有 cold 目录校验与额外目录规则。
            const usesPrimaryDirectory = !options.workspaceId || (primary && resolve(primary.path) === resolve(directory))
            const standby = usesPrimaryDirectory && await this.executor.takeSessionPrewarm(directory, { ...options, creation })
            if (standby) {
                let committed: string | undefined
                control.guard(standby.isEligible, (id) => {
                    committed = id
                    standby.handoff(id)
                })
                const cwd = resolve(directory)
                const additionalDirectories = workspace?.folders.map(folder => folder.path).filter(path => resolve(path) !== cwd) ?? []
                try {
                    await standby.claim({
                        type: 'claim', id: tag, cwd: directory, additionalDirectories,
                        workspaceId: options.workspaceId, model: options.model, permissionMode: options.permissionMode,
                        effort: options.effort, fastMode: options.fastMode, outputStyle: options.outputStyle,
                    })
                } finally {
                    // 归属只看事务。已提交但通知丢失也不能再启实例或送同一首消息。
                    if (!committed) standby.release()
                }
                if (committed) return { type: 'success', sessionId: committed }
                creation.tag = control.nextAttempt()
            }
            const coldTag = creation.tag
            return this.spawnSession(directory, {
                ...options,
                creation: { tag: coldTag, namespace, isCommitted: () => this.webSessionCreation.isCommitted(namespace, coldTag) },
            })
        })
    }

    async spawnSession(
        directory: string,
        options: SpawnSessionOptions = {},
    ): Promise<{ type: 'success'; sessionId: string } | { type: 'error'; message: string }> {
        const result = await this.executor.spawnSession(directory, options)
        // Web 新会话路径无 resume 目标，already-running 不可达；防御性按错误处理
        if (isUnexpectedAlreadyRunning(result)) {
            return { type: 'error', message: UNEXPECTED_ALREADY_RUNNING }
        }
        if (result.type === 'error') {
            // 传输分类是 daemon 内部的说法（给 agent 的失败翻译用，见 rpcFailure），
            // 不进 HTTP body：Web 只读 message，多带一个字段等于悄悄改了一处对外契约
            return { type: 'error', message: result.message }
        }
        // user 路径到顶走兜底放行，yield 不可达；防御位按错误透出
        if (result.type === 'governor-yielded') {
            return { type: 'error', message: 'Session capacity reached' }
        }
        return result
    }

    /**
     * fork 行激活失败的 daemon 侧标记（spec §5.3「CLI 离线 / 机器关机」场景：CLI 进程内的
     * forkError 上报通道不可达，错误态由 daemon 直接落档）。仅 forkFrom 在场的行生效；
     * best-effort，写失败仅 warn（下次激活重试路径会重新标记）。
     */
    private markForkActivationErrorIfPending(sessionId: string, code: string, detail?: string): void {
        const session = this.getSession(sessionId)
        if (!session?.metadata?.forkFrom) return
        const ok = this.store.sessionFork.markForkActivationError(sessionId, code, detail)
        if (!ok) {
            daemonLogger.warn(`[forkSession] forkError 落档放弃（并发竞争或会话消失）: ${sessionId}`)
        }
    }

    /**
     * 苏醒唯一入口（手动恢复 / 发消息唤醒 / 预热共用；去重在 reviver 内按会话 id 收口）。
     * opts.namespace 有值 = web 路由（校验归属），缺省 = 内部调用。
     * opts.intent 是预算意图（activate 缺省 / prewarm），映射规则单源在 reviver。
     * 永不 reject：异常已由 reviver 消化为 error result，消息路径可忽略返回值。
     */
    reviveSession(sessionId: string, opts?: ReviveOptions): Promise<ResumeSessionResult> {
        return this.reviver.revive(sessionId, opts)
    }

    async waitForSessionActive(sessionId: string, timeoutMs: number = 15_000): Promise<boolean> {
        const start = Date.now()
        while (Date.now() - start < timeoutMs) {
            const session = this.getSession(sessionId)
            if (session?.active) {
                return true
            }
            await new Promise((resolve) => setTimeout(resolve, 250))
        }
        return false
    }

    async refreshMetadata(sessionId: string): Promise<RpcRefreshMetadataResponse> {
        return await this.rpcGateway.refreshMetadata(sessionId)
    }

    updateSDKMetadata(sessionId: string, metadata: SDKMetadata): void {
        this.sessionCache.updateSDKMetadata(sessionId, metadata)
    }

    /**
     * 后台刷新 sdkMetadata（SWR 配套）。
     * 由 metadata 端点在命中缓存时 fire-and-forget 调用；四道闸（活跃/节流/并发/版本）
     * 与 force 的补跑承诺收在 SdkMetadataRefresher（幂等，重复刷新无副作用）。
     */
    refreshSDKMetadataBackground(sessionId: string, options?: { force?: boolean }): Promise<void> {
        return this.sdkMetadataRefresher.request(sessionId, options)
    }

    // ============ reload 命令观测（skill-inventory-changed 的会话内发布源）============

    /**
     * 会话进程内的 CC reload 命令（/reload-skills、/reload-plugins）重载的是该会话
     * 自己的 CC 进程清单——只影响发起会话（各自独立进程），作用面因此显式声明为
     * session，不按工作区外溢。
     * 检测用 startsWith（trim 后）：匹配命令及其参数形态；不用 contains——聊天内容里
     * 偶然提到命令名不该触发刷新。受理即发布（不等轮次结束）：简单优先；已知时序
     * 特性是受理刻 CC 尚未执行完 reload，该次刷新可能拿到旧值，最终收敛仍由 SWR
     * 兜底与等价闸保证（重复刷新幂等无副作用）。
     */
    private static readonly RELOAD_COMMANDS = ['/reload-skills', '/reload-plugins'] as const

    /** 用户消息受理时观测 reload 命令文本（MessageService.sendMessage 受理点回调） */
    observeReloadCommandText(sessionId: string, text: string): void {
        const trimmed = text.trim()
        if (!SyncEngine.RELOAD_COMMANDS.some(cmd => trimmed.startsWith(cmd))) return
        const session = this.getSession(sessionId)
        if (!session) return
        this.skillInventory.emit({
            type: 'skill-inventory-changed',
            namespace: session.namespace,
            target: { kind: 'session', sessionId },
        })
    }
}

/**
 * 工作区归属校验（web/cli 路由共用判定，收口在 engine 层避免各路由内联漂移）：
 * - not_found：工作区不存在或跨 namespace（调用方一般映射 404）
 * - ok：可归属。单机语义（ticket-25）下 workspace 与会话/请求恒同机，机器匹配判据
 *   随多机分支收敛删除，这里只判存在性与 namespace。
 */
export function checkWorkspaceAssignable(
    engine: SyncEngine,
    workspaceId: string,
    namespace: string
): 'ok' | 'not_found' {
    const workspace = engine.getWorkspace(workspaceId)
    if (!workspace || workspace.namespace !== namespace) {
        return 'not_found'
    }
    return 'ok'
}
