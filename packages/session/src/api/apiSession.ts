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

import { EventEmitter } from 'node:events'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { platform } from 'node:os'
import { logger } from '@mobi/node-core/logger'
import { configuration } from '@mobi/node-core/configuration'
import type { RawJSONLines } from '../claude/types'
import { SessionAttachConfigSchema, type SessionAttachConfig } from '@mobi/shared'
import type {
    AgentCreateSessionAck,
    AgentCreateSessionRequest,
    AgentListModelsAck,
    AgentSendMessageAck,
    AgentSendMessageRequest,
    AgentSessionsAck,
    AgentSessionsRequest,
    CacheStatus,
    WakeupSource,
    CommandLifecycleState,
    ContextUsage,
    CrossSessionOrigin,
    DecryptedMessage,
    EffortLevel,
    FastModeDisabledReason,
    FastModeState,
    MessageFact,
    SnapshotDeltaFrame,
    TurnOrigin,
    UiCommandAction,
    UiCommandAck,
    SessionEndReason,
    SessionPauseTrigger,
    DormancyBlocker,
    SessionGovernanceSnapshot,
} from '@mobi/shared'
import type {
    AgentState,
    MessageMeta,
    Metadata,
    Session,
    SessionModel,
    SessionPermissionMode,
    UserMessage,
} from '@mobi/node-core/api/types'
import { RpcHandlerManager } from '@mobi/node-core/rpc/RpcHandlerManager'
import { registerCommandHandlers, type LiveCapabilityGetter } from '@mobi/node-core/handlers/commands'
import { readFastModeState } from '@mobi/node-core/claudeSdk/capabilityCatalog'
import { IdleTimer } from '../modules/common/idleTimer'
import { SessionTransport } from './sessionTransport'
import { SessionChannel, type SessionEventPayload } from './sessionChannel'
import { TEMPORARY_SECRET_WAITING_RPC } from '@mobi/shared/temporarySecrets'
import type { SessionTemporarySecrets } from './temporarySecrets'

/**
 * 治理水位 rss：wrapper 自身 + 直接子进程（真正驻留数百 MB 的 claude CLI）。
 * 只报 wrapper 的 rss 会让 daemon 侧「rss 汇总 >70%/85%」口径几乎永不触发。
 * 子进程信息不可读（平台/权限/无子进程）时退回 wrapper 口径，采样失败不抛错。
 */
function sampleProcessTreeRss(): number {
    let rss = process.memoryUsage().rss
    try {
        if (platform() === 'linux') {
            const children = readFileSync(`/proc/${process.pid}/task/${process.pid}/children`, 'utf8').trim()
            for (const pid of children.split(/\s+/).filter(Boolean)) {
                const match = readFileSync(`/proc/${pid}/status`, 'utf8').match(/^VmRSS:\s+(\d+)\s+kB/m)
                if (match) rss += Number(match[1]) * 1024
            }
        } else {
            // BSD/macOS ps 没有 -P；一次列出全表再按 PPID 过滤（列：父 pid、rss KB）
            const output = execFileSync('ps', ['-o', 'ppid=,rss=', '-ax'], { encoding: 'utf8' })
            for (const line of output.trim().split('\n')) {
                const [ppid, rssKb] = line.trim().split(/\s+/)
                if (Number(ppid) === process.pid && Number.isFinite(Number(rssKb))) {
                    rss += Number(rssKb) * 1024
                }
            }
        }
    } catch {
        // 只保留 wrapper 口径
    }
    return rss
}

/**
 * CLI↔daemon 会话通道门面（深化候选③票①）。
 *
 * 实现拆为两个深 module，本类只做装配与转发（消费方零迁移）：
 * - {@link SessionTransport} 会话传输：连接/重连/退避/ack 超时/心跳——传输保活语义
 * - {@link SessionChannel} 会话协议：消息收发五族/快照/事实与状态上报/rewind 回报/
 *   agent 编排 RPC/版本化 CAS 更新——会话语义
 *
 * 留在门面的：生命周期编排（IdleTimer + rpcHandlerManager 接线、flush 排空顺序、
 * close 次序）与对消费者的 EventEmitter 事件（'reconnected'/'message'/'idle-timeout' 等）。
 */
export class ApiSessionClient extends EventEmitter {
    readonly sessionId: string
    private readonly transport: SessionTransport
    private readonly channel: SessionChannel
    readonly rpcHandlerManager: RpcHandlerManager
    private idleTimer: IdleTimer | null = null
    /**
     * 休眠 gate 判定（dormancy spec）：false = 有阻塞事务（审批/排队/turn/终端/后台任务），
     * 空闲到点不退出、进入 IdleTimer 阻塞复查。由 runClaude 装配完成后安装。
     */
    private dormancyDecide: (() => boolean) | null = null
    /**
     * 活 Query 能力源（slash 命令 / agent / model 列表）：launcher 就绪后由 runClaude
     * 安装，未安装（本地模式、启动早期）时 refreshMetadata 回退临时探针。
     */
    private liveCapabilitySource: LiveCapabilityGetter | null = null

    // 原 ApiClient.sessionSyncClient 工厂（ticket-12：ApiClient 归 node-core 后跨包无法直接构造本类）
    static create(token: string, session: Session): ApiSessionClient {
        return new ApiSessionClient(token, session)
    }

    /** 严格恢复不接受 HTTP 回执或启动参数兜底。尚未注册消息消费者，补投会先缓存在通道。 */
    static async createAttached(token: string, session: Session): Promise<{
        apiSession: ApiSessionClient
        attachedConfig: SessionAttachConfig
    }> {
        const { promise, resolve, reject } = Promise.withResolvers<SessionAttachConfig>()
        const apiSession = new ApiSessionClient(token, session, (config) => {
            const parsed = SessionAttachConfigSchema.safeParse(config)
            if (parsed.success) resolve(parsed.data)
            else reject(new Error('Invalid session attach configuration'))
        })
        const timer = setTimeout(() => reject(new Error('Timed out waiting for session attach configuration')), 5_000)
        try {
            return { apiSession, attachedConfig: await promise }
        } catch (error) {
            apiSession.close()
            throw error
        } finally {
            clearTimeout(timer)
        }
    }

    constructor(token: string, session: Session, onAttachConfig?: (config: SessionAttachConfig) => void) {
        super()
        this.sessionId = session.id

        this.rpcHandlerManager = new RpcHandlerManager({
            scopePrefix: this.sessionId,
            logger: (msg, data) => logger.debug(msg, data)
        })

        if (session.metadata?.path) {
            // 深化候选②票②：socket 注册只剩 refreshMetadata（唯一活 wire——daemon rpcGateway
            // 经 'rpc-request' 调用）；文件/上传/审查族 handler 注册已死（ticket-20 起 daemon
            // 全走 LocalExecutor 直调），不再上线
            registerCommandHandlers(this.rpcHandlerManager, session.metadata.path, {
                // 活 Query 可用时直接读（零新增进程）；否则 refreshMetadataImpl 回退探针
                getLiveCapabilities: () => this.liveCapabilitySource?.() ?? null,
            })
        }

        // 初始化 IdleTimer。休眠 gate 的复查判定经 onIdleTimeoutBlockedRecheck 注入
        // （单一接线：到点查 gate → 阻塞则 IdleTimer 自主进入复查节奏），provider 在
        // 构造后才由 runClaude 安装（installDormancyDecide），未安装时放行（同旧版语义）
        this.idleTimer = new IdleTimer({
            disconnectTimeoutMs: configuration.disconnectTimeoutMs,
            idleTimeoutMs: configuration.idleTimeoutMs,
            onDisconnectTimeout: () => this.handleDisconnectTimeout(),
            onIdleTimeout: () => this.handleIdleTimeout(),
            onIdleTimeoutBlockedRecheck: () => this.dormancyDecide?.() ?? true
        })

        // 设置 RPC 调用回调：只有显式标记 countsAsUserActivity 的 RPC 才到达这里
        // （白名单语义见 RpcHandlerOptions，历史三次复发的收口点）
        this.rpcHandlerManager.setOnRpcCalled((method) => {
            this.idleTimer?.reset(`rpc:${method}`)
        })

        const rpcHandlerManager = this.rpcHandlerManager
        this.transport = new SessionTransport(token, this.sessionId, {
            onConnected: ({ first }) => {
                this.emit('reconnected')
                rpcHandlerManager.onSocketConnect(this.transport.socket)
                this.idleTimer?.onReconnect()
                // 协议层连接反应：rewind 补发、snapshot 重基线、断窗补拉、存活上报
                this.channel.handleConnected(first)
            },
            onDisconnected: () => {
                rpcHandlerManager.onSocketDisconnect()
                this.idleTimer?.onDisconnect()
                this.channel.handleDisconnected()
            },
            onRpcRequest: (data) => rpcHandlerManager.handleRequest(data),
            onSessionUpdate: (update) => this.channel.handleSessionUpdate(update),
            onAttachConfig,
        })

        this.channel = new SessionChannel({
            token,
            session,
            transport: this.transport,
            onMessage: (content) => this.emit('message', content),
            // 版本化更新（metadata/agentState）不算用户活动：会话自身写入会让空闲计时
            // 被无限期清零（同样的自我击败语义见 RpcHandlerOptions）。用户活动只认
            // 消息出队 / 显式 RPC / 终端输入三类信号。
        })
        this.rpcHandlerManager.registerHandler(TEMPORARY_SECRET_WAITING_RPC, params => this.channel.temporarySecrets.confirmWaiting(params))
    }

    get temporarySecrets(): Pick<SessionTemporarySecrets, 'request' | 'list'> {
        return this.channel.temporarySecrets
    }

    // ── 入站 ──

    onUserMessage(callback: (data: UserMessage) => void): void {
        this.channel.onUserMessage(callback)
    }

    // ── 出站消息五族（会话协议）──

    sendClaudeSessionMessage(body: RawJSONLines): void {
        this.channel.sendClaudeSessionMessage(body)
    }

    sendUserMessage(text: string, meta?: MessageMeta): void {
        this.channel.sendUserMessage(text, meta)
    }

    /** 落库入站 turn（UserPromptSubmit hook 观测到的 peer / scheduled / loop）——语义详见 SessionChannel */
    sendInboundCrossSessionMessage(text: string, kind: TurnOrigin, origin: CrossSessionOrigin | null, nativeId: string): void {
        this.channel.sendInboundCrossSessionMessage(text, kind, origin, nativeId)
    }

    sendAgentMessage(body: unknown): void {
        this.channel.sendAgentMessage(body)
    }

    sendSessionEvent(event: SessionEventPayload, id?: string): void {
        this.channel.sendSessionEvent(event, id)
    }

    // ── 流式快照三方法 ──

    /** 注册 snapshot 流重基线回调（delta 协议，socket 重连时触发全量重发） */
    setSnapshotTransportReset(fn: (() => void) | null): void {
        this.channel.setSnapshotTransportReset(fn)
    }

    /** 发送流式内容快照——全量帧（delta 协议基线）。语义详见 SessionChannel */
    sendContentSnapshot(message: DecryptedMessage, frame?: { rev: number }): void {
        this.channel.sendContentSnapshot(message, frame)
    }

    /** 发送流式内容快照——增量帧（首帧全量基线之后，仅携带增量 op） */
    sendSnapshotDelta(frame: SnapshotDeltaFrame): void {
        this.channel.sendSnapshotDelta(frame)
    }

    /** snapshot 流结束信号：full message 已持久化，daemon 据此精确清该流缓存与订阅游标 */
    sendSnapshotStreamEnd(localId: string): void {
        this.channel.sendSnapshotStreamEnd(localId)
    }

    // ── 消息事实六合一（旧接口翻译为 channel.report，wire 仍是 messages-facts 单事件）──

    /** 通知 daemon：这批 localId 的消息已推给 Claude Code（pushed 转换，写入 lifecycle/lifecycle_at） */
    emitMessagesSubmitted(localIds: string[]): void {
        if (localIds.length === 0) return
        this.channel.report({ kind: 'facts', facts: [{ kind: 'pushed', localIds, at: Date.now() }] })
    }

    /** 通知 daemon：这批 localId 的用户消息已绑定 native 锚点（push 给 SDK 时生成，批内同值）。
     * nativeSessionId 在 push 时已知（非首条消息）则直接带上，省去 attach 补写往返；
     * 首条消息 push 时 session id 未知，留空由 attach 补写 */
    emitMessagesBound(bindings: { localId: string; nativeId: string }[], nativeSessionId?: string): void {
        if (bindings.length === 0) return
        this.channel.report({
            kind: 'facts',
            facts: bindings.map((b): MessageFact => ({
                kind: 'bound',
                localId: b.localId,
                nativeId: b.nativeId,
                ...(nativeSessionId ? { nativeSessionId } : {})
            })),
        })
    }

    /** 通知 daemon：native session 已切换（onSessionFound 变化），补写该会话缺 nativeSessionId 的消息行 */
    emitNativeAttached(nativeSessionId: string): void {
        this.channel.report({ kind: 'facts', facts: [{ kind: 'attached', nativeSessionId }] })
    }

    /** 通知 daemon：CC 已回显接收该 nativeId 的用户消息（acked 转换，rewind 判据） */
    emitMessagesAcked(nativeId: string): void {
        this.channel.report({ kind: 'facts', facts: [{ kind: 'acked', nativeId, at: Date.now() }] })
    }

    /** 上报 command_lifecycle 终态信号（CC 排队消息生命周期回执转译，见 commandLifecycleToFact）。
     *  state 含 refused（跨会话 peer 消息被拒收）；terminalReason 开放透传（上游 Open set，U-13） */
    emitLifecycleFact(
        nativeId: string,
        state: CommandLifecycleState,
        at?: number,
        terminalReason?: string,
    ): void {
        this.channel.report({
            kind: 'facts',
            facts: [{ kind: 'lifecycle', nativeId, state, at: at ?? Date.now(), ...(terminalReason ? { terminalReason } : {}) }],
        })
    }

    /** 上报撤回（#53：最后一条 user 无输出即停）——daemon 据此软删除并广播 message-withdrawn 回填 */
    emitWithdrawnFact(nativeId: string): void {
        this.channel.report({ kind: 'facts', facts: [{ kind: 'withdrawn', nativeId, at: Date.now() }] })
    }

    // ── 运行状态上报（旧接口翻译为 channel.report）──

    /**
     * 上报上下文用量（事件驱动采集）。
     * daemon 落库到 runtimeState.contextUsage + SSE 推 web。
     */
    reportContextUsage(usage: ContextUsage): void {
        this.channel.report({ kind: 'context-usage', contextUsage: usage })
    }

    /**
     * 清空上下文用量（/clear 后新会话从 0 开始）。
     * 复用 context-usage 通道，contextUsage 传 null：daemon 据此清 runtimeState.contextUsage + SSE 推，
     * web 端用量线隐藏，直到下次真实 turn 的 result 到达。
     */
    clearContextUsage(): void {
        this.channel.report({ kind: 'context-usage', contextUsage: null })
    }

    /**
     * 上报当前轮次起点（running 翻转 false→true 时，SessionBase.onRunningChange 触发）。
     * daemon 落库到 runtimeState.runStartedAt + SSE 推 web——StatusBar 计时的权威来源，
     * 不随 web 消息窗口化丢失（docs/pending.md #55）。
     */
    reportRunStarted(at: number): void {
        this.channel.report({ kind: 'run-started', runStartedAt: at })
    }

    /**
     * 上报「新的 SDK 进程开始驱动本会话」。同一连接内 SDK 子进程会被重启（launcher 以 resume 重启），
     * daemon 的连接级状态需要进程边界才能判断「某条 SDK 消息来自哪个进程」；先于本进程的任何
     * SDK 消息发出（同一 socket 先发先到）。原始事件不落库；daemon 借它清除上一个进程留在
     * runtimeState.foregroundTasks 的前台任务，清单有变化时发布 session-updated。
     */
    reportSdkProcessStarted(): void {
        this.channel.report({ kind: 'sdk-process-started' })
    }

    /**
     * 上报快速模式的 SDK 权威执行态（每轮 result 帧携带；与用户意图的 fastMode 分开）。
     * daemon 落库到 runtimeState.fastModeState / fastModeDisabledReason + SSE 推 web。
     */
    reportFastModeState(state: FastModeState, reason?: FastModeDisabledReason): void {
        this.channel.report({
            kind: 'fast-mode-state',
            fastModeState: state,
            ...(reason ? { fastModeDisabledReason: reason } : {}),
        })
    }

    /**
     * 切换快速模式后主动回读「此刻」状态：走 SDK `reinitialize()` 拿新鲜结果，
     * 不是启动快照。只在用户显式切换后调用（代价与副作用见 LiveCapabilitySource.reinitialize）；
     * 读不到或无活 Query 时静默——下一轮 result 会补上。
     */
    async refreshFastModeState(): Promise<void> {
        const source = this.liveCapabilitySource?.() ?? null
        if (!source) return
        try {
            const snapshot = await readFastModeState(source)
            if (!snapshot) return
            this.reportFastModeState(snapshot.state, snapshot.reason)
        } catch (error) {
            logger.debug('[fastMode] reinitialize read failed, next result will refresh:', error)
        }
    }

    /**
     * 上报「本会话此刻能不能收消息」（sink 接通 / 断开时各一次，**状态翻转才报**）。
     *
     * daemon 用它等「建完即可用」：从 spawn 回执到 sink 接通隔着 130–550ms，回执那一刻只有
     * 「进程上线了」。也用它把投递失败说准——「还没接上」和「已经退出」是两回事。
     *
     * 它是**此刻**的事实，不是稳定属性：sink 在每轮收尾被清空、下一轮再接上，所以这个值
     * 会反复翻转（见 daemon 侧 SessionReceiveReadiness 的说明）。
     *
     * 这里是唯一的出口，但**写端不在这里**：谁在什么时候翻，由
     * [`claude/utils/inboundChannel.ts`](../claude/utils/inboundChannel.ts) 的 InboundChannel 决定
     * （sink 生死与上报必须同步，两者分开在两个文件里就是靠人记着配对）。
     */
    reportReceiveReadiness(canReceive: boolean): void {
        this.channel.report({ kind: 'receive-readiness', canReceive })
    }

    /**
     * 上报会话恢复时的 prompt cache 状态（daemon 落库到 runtimeState.cacheStatus + SSE 推 web）。
     * 仅 SessionStart(resume/fork) 且缓存过期时调用；首个 result 帧到达时由
     * sendClaudeSessionMessage 统一清空（过期提示只在首轮前有意义）。
     */
    reportCacheStatus(cacheStatus: CacheStatus): void {
        this.channel.report({ kind: 'cache-status', cacheStatus })
    }

    /**
     * 上报 CC 内建定时任务/循环自醒（daemon 落库到 runtimeState.lastWakeup + SSE 推 web）。
     * UserPromptSubmit hook 检出 source ∈ wakeup 枚举时调用（人工/跨会话消息不报）。
     * 双出口收口于此：runtimeState 上报 + session event 落库（消息流系统行，刷新不丢），
     * 调用方一次调用两件事都齐——两出口分开曾靠各调用点人肉配对。
     */
    reportWakeup(source: WakeupSource): void {
        this.channel.report({ kind: 'wakeup', source })
        this.sendSessionEvent({ type: 'wakeup', source })
    }

    // ── rewind（会话协议）──

    /**
     * 反查 rewind 截断边界：同 metadata.nativeId 的最小 seq 行（锚点批首行，1:N 批整批同删的定界）。
     * 未找到返回 0，调用方按边界反查失败处理（跳过 truncated 上报，completed 带 error 收尾）。
     */
    fetchRewindBoundary(nativeId: string): Promise<number> {
        return this.channel.fetchRewindBoundary(nativeId)
    }

    /** rewind 截断成功上报（CLI → daemon，ack 确认制）：daemon 即刻软删除 seq ∈ [deleteFromSeq, 受理上界] 的行并转 SSE */
    emitRewindTruncated(nativeId: string, deleteFromSeq: number): void {
        this.channel.emitRewindTruncated(nativeId, deleteFromSeq)
    }

    /** rewind 终态上报（CLI → daemon，ack 确认制）：转 SSE；filesRestored=false 时 error 携带原因；skippedLinks 为安全护栏跳过的文件数（spec E2） */
    emitRewindCompleted(filesRestored: boolean, error?: string, skippedLinks?: number): void {
        this.channel.emitRewindCompleted(filesRestored, error, skippedLinks)
    }

    // ── agent 编排 RPC（B 类工具族 / UI 命令）──

    /**
     * 发送 UI 命令到 daemon（agent-apps，A 类 UI 呈现）。
     * ack 回执（{ delivered } 是 open_in_mobi 等工具的核心语义，不用 fire-and-forget）；
     * 超时/断连 reject，由调用方按连接故障处理（与离线 delivered:false 语义区分）。
     */
    sendUiCommand(action: UiCommandAction): Promise<UiCommandAck> {
        return this.channel.sendUiCommand(action)
    }

    /**
     * 列出会话供 agent 挑选派活目标（B 类工具族）。
     * 业务失败（入参非法 / 无权限）走 ack 的 ok:false，连接故障走 reject——语义详见 SessionChannel。
     */
    listSessionsForAgent(query: Omit<AgentSessionsRequest, 'sid'>): Promise<AgentSessionsAck> {
        return this.channel.listSessionsForAgent(query)
    }

    /**
     * 起一个新会话（B 类工具族）。等待上限 45s：这一步真的在起进程（daemon 等会话 webhook
     * 最多 15s + RPC 自身 30s 上限），ack 可能几秒后才回——口径详见 SessionChannel。
     */
    createSessionForAgent(input: Omit<AgentCreateSessionRequest, 'sid'>): Promise<AgentCreateSessionAck> {
        return this.channel.createSessionForAgent(input)
    }

    /**
     * 查宿主可用的模型清单（B 类工具族，`list_models` 的通道）。
     * 无业务入参——清单取宿主默认配置目录，口径见 SessionChannel。
     */
    listModelsForAgent(): Promise<AgentListModelsAck> {
        return this.channel.listModelsForAgent()
    }

    /**
     * 把一条消息投给若干会话（B 类工具族）。等待上限 60s：daemon 侧每个目标一次 30s RPC 往返，
     * 扇出并发但要等最慢的回来。**进了扇出顶层恒 ok:true**，成败逐条看 results——详见 SessionChannel。
     */
    sendMessageToSessionsForAgent(input: Omit<AgentSendMessageRequest, 'sid'>): Promise<AgentSendMessageAck> {
        return this.channel.sendMessageToSessionsForAgent(input)
    }

    // ── 保活（会话传输）──

    /** rss 采样抽稀：每 N 拍心跳采一次进程内存（2s 一拍 × 15 = 30s 粒度，内存分级足够） */
    private static readonly RSS_SAMPLE_EVERY_N_BEATS = 15
    private keepAliveBeatCount = 0
    private lastRssSample: number | undefined
    /** 治理阻塞项 provider（票 1.2）：runClaude 装配后安装——gate 判定仍走 dormancyDecide，两路同源事实 */
    private governanceBlockers: (() => DormancyBlocker[]) | null = null

    keepAlive(
        running: boolean,
        mode: 'local' | 'remote',
        runtime?: { permissionMode?: SessionPermissionMode; model?: SessionModel; effort?: EffortLevel; outputStyle?: string },
    ): void {
        this.transport.keepAlive(this.sessionId, running, mode, runtime, this.buildGovernanceSnapshot(running, mode))
    }

    /** 治理水位快照（票 1.2）：state/lastActivityAt 本地可得；blockers 经 provider；rss 抽稀采样；
     *  mode（票 2.2 裁决 #12）——local 仅占名额，daemon 侧逐出与内存汇总据此排除 */
    private buildGovernanceSnapshot(running: boolean, mode: 'local' | 'remote'): SessionGovernanceSnapshot {
        // 心跳顺带驱动空闲自愈：空闲定时器链丢失时按 lastActivityAt 补判到点
        // （心跳是会话存活的必要信号，用它兜底生命周期判定，见 IdleTimer.tick）
        this.idleTimer?.tick()
        this.keepAliveBeatCount++
        if (this.keepAliveBeatCount % ApiSessionClient.RSS_SAMPLE_EVERY_N_BEATS === 1) {
            this.lastRssSample = sampleProcessTreeRss()
        }
        return {
            state: running ? 'active' : 'idle',
            lastActivityAt: this.idleTimer?.getLastActivityAt() ?? Date.now(),
            gateBlockers: this.governanceBlockers?.() ?? [],
            mode,
            ...(this.lastRssSample !== undefined && { rss: this.lastRssSample }),
        }
    }

    /**
     * 安装治理阻塞项 provider（票 1.2）：与 installDormancyDecide 共用同一份 dormancy facts，
     * 由 runClaude 在装配完成时安装；未安装按无阻塞上报（同 dormancyDecide 缺省语义）
     */
    installGovernanceBlockers(get: () => DormancyBlocker[]): void {
        this.governanceBlockers = get
    }

    // ── 会话结束 ──

    /**
     * 会话结束上报（ack 制）：确认 daemon 落达（或超时兜底）才返回，调用方（cleanup
     * 流程）据此再关 socket——裸 emit + 立即 close 会把事件丢在本地缓冲，daemon 收不到
     * session-end，active 永久悬挂（2026-09-30 事故）。超时/断连时关闭照常进行，
     * daemon 侧由心跳过期清扫收敛 active。
     */
    sendSessionDeath(payload?: { endReason: SessionEndReason; pauseTrigger?: SessionPauseTrigger }): Promise<void> {
        return this.channel.sendSessionDeath(payload)
    }

    // ── 版本化 CAS 更新（会话协议）──

    updateMetadata(handler: (metadata: Metadata) => Metadata): void {
        this.channel.updateMetadata(handler)
    }

    updateAgentState(handler: (state: AgentState) => AgentState): void {
        this.channel.updateAgentState(handler)
    }

    // ── 生命周期（门面职责）──

    /** 排空在途更新 + 确认 daemon 落达（deadline 语义，超时放弃不抛） */
    async flush(options?: { timeoutMs?: number }): Promise<void> {
        const deadlineMs = Date.now() + (options?.timeoutMs ?? 5_000)
        const remainingMs = () => Math.max(0, deadlineMs - Date.now())

        await this.channel.drainPendingUpdates(remainingMs)

        if (remainingMs() === 0) {
            return
        }

        const connected = await this.transport.waitForConnected(remainingMs())
        if (!connected) {
            return
        }

        const pingTimeoutMs = remainingMs()
        if (pingTimeoutMs === 0) {
            return
        }

        await this.transport.ping(pingTimeoutMs)
    }

    close(): void {
        this.channel.temporarySecrets.close()
        this.rpcHandlerManager.setOnRpcCalled(undefined)
        this.rpcHandlerManager.onSocketDisconnect()
        this.idleTimer?.destroy()
        this.transport.disconnect()
    }

    /**
     * 安装休眠 gate 判定（IdleTimer 阻塞复查的数据源；构造后装配，见构造处注释）
     */
    installDormancyDecide(decide: () => boolean): void {
        this.dormancyDecide = decide
    }

    /**
     * 安装活 Query 能力源（refreshMetadata 的数据源；构造后装配——launcher 晚于本类创建）。
     * 与 installDormancyDecide 同一模式：未安装时 refreshMetadata 走临时探针。
     */
    installLiveCapabilitySource(getter: LiveCapabilityGetter): void {
        this.liveCapabilitySource = getter
    }

    /**
     * 启动空闲计时器
     */
    startIdleTimer(): void {
        this.idleTimer?.start()
    }

    /**
     * 重置空闲计时器（有活动时）
     *
     * @param source 活动来源（观测维度，见 IdleTimer.reset）
     */
    resetIdleTimer(source: string = 'api-session'): void {
        this.idleTimer?.reset(source)
    }

    private handleDisconnectTimeout(): void {
        logger.debug('[API] Disconnect timeout, exiting')
        this.emit('disconnect-timeout')
    }

    private handleIdleTimeout(): void {
        // 阻塞判定已内聚在 IdleTimer（onIdleTimeoutBlockedRecheck）：到达此回调即 gate 放行
        logger.debug('[API] Idle timeout, exiting')
        this.emit('idle-timeout')
    }
}
