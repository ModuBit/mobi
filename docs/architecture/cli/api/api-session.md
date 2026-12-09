# ApiSessionClient (`apiSession.ts`)

Session 级别的 Socket.IO 客户端，负责 Claude 会话与 daemon 之间的双向消息同步。

## 核心职责

- 建立 session-scoped WebSocket 连接
- 双向消息转发（Claude 输出 → daemon，daemon 用户消息 → Claude）
- 消息回填（断线重连后补漏）
- Session 元数据/状态同步（带乐观锁）
- Terminal 会话管理
- Session-scoped RPC 处理

## 连接参数

```typescript
io(`${apiUrl}/cli`, {
    auth: {
        token,                          // Bearer token
        clientType: 'session-scoped',   // 连接身份标识
        sessionId                       // Session ID
    },
    transports: ['websocket'],
    reconnection: true,
    reconnectionAttempts: Infinity      // 永不放弃重连
})
```

## 消息流向

### Claude → daemon（上行）

```
Claude 进程输出 → loop.ts → ApiSessionClient.sendClaudeSessionMessage(body)
                                         │
                                         ├── type=user, 非sidechain → { role:'user', content:{text} }
                                         └── 其他 → { role:'agent', content:{output, data} }
                                         │
                                         ▼
                                   socket.emit('session-message')
```

- **用户消息**: `type === 'user'` 且非 sidechain/meta → 作为 `user` 角色发送
- **Agent 输出**: 所有其他消息作为 `agent` 角色发送
- **Summary 更新**: 检测 `type === 'summary'`，自动更新 session metadata
- **入站跨会话消息**: `sendInboundCrossSessionMessage(text, kind, origin, nativeId)`（2026-08-28；2026-09-01 批次 D 加 kind；2026-09-13 改收 `origin`）——UserPromptSubmit hook 观测的入站 turn（`classifyInboundTurn` 甄别 peer/scheduled/loop）唯一持久化入口，`role=user` + `meta.crossSession={from}` + `meta.turnOrigin=kind`（sentFrom 恒 'cli' 是存量形状，**不排队由 crossSession 标注决定**）。`origin` 是信封读侧归一出来的 `CrossSessionOrigin`（scheduled/loop 无来源会话，传 null）；meta 形状不在此拼装，由 shared 的 `toCrossSessionMeta` 单点产出（`packages/shared/src/inboundOrigin.ts`），与 daemon 自发投递那一路共用同一份

### daemon → Claude（下行）

```
socket.on('session-update', { body.t === 'new-message' })
                    │
                    ▼
            handleIncomingMessage()
                    │
                    ├── seq 去重检查（单调递增）
                    ├── UserMessageSchema 解析
                    ├── localId 合并（daemon 放在 message 外层，合并进 UserMessage）
                    ├── enqueueUserMessage()
                    └── 其他 → emit('session-message')
                    │
                    ▼
            pendingMessageCallback → loop.ts 处理
```

- **消息去重**: 基于 `seq` 单调递增，跳过旧消息
- **localId 合并**: daemon 将 `localId` 放在 message 外层（与 content 信封同级），`handleIncomingMessage` 将其合并进 UserMessage，供 `runClaude` 入队 → `collectBatch` → `emitMessagesConsumed` 追踪 consume
- **消息缓冲**: `pendingMessages` 队列，在 callback 注册前暂存消息

### 消息类型

| 类型 | 结构 | 方向 |
|------|------|------|
| 用户文本 | `{ role:'user', content:{type:'text', text} }` | daemon→Claude |
| Agent 输出 | `{ role:'agent', content:{type:'output', data} }` | Claude→daemon |
| Agent 事件 | `{ role:'agent', content:{type:'agent', data} }` | Claude→daemon |
| Session 事件 | `{ role:'agent', content:{type:'event', data} }` | Claude→daemon |

## 消息回填机制

断线重连后，通过 HTTP API 补漏丢失的消息：

```
reconnect → needsBackfill = true → backfillIfNeeded()
                                          │
                                          ▼
                            GET /cli/sessions/:id/messages?afterSeq=X&limit=200
                                          │
                                          ▼
                            逐页处理直到无新消息
```

- **触发条件**: `hasConnectedOnce` 后的每次重连
- **游标**: 基于 `lastSeenMessageSeq` 单调递增
- **分页**: 每页最多 200 条
- **去重**: `handleIncomingMessage` 的 seq 检查确保不重复
- **并发控制**: `backfillInFlight` 确保同时只有一个回填请求

## 版本化状态更新

### updateMetadata(handler)

```
当前 metadata → handler(新值) → emitWithAck('update-metadata', {sid, expectedVersion, metadata})
                                         │
                                         ├── success → 应用新版本
                                         ├── version-mismatch → 获取最新值，backoff 重试
                                         └── error → 抛异常，backoff 重试
```

### updateAgentState(handler)

同样的乐观锁模式，用于更新 agent 状态。

两个更新操作各自有 `AsyncLock` 保证串行执行。

## Terminal 管理

通过 `TerminalManager` 管理 daemon 侧发起的终端会话：

| 事件 | 方向 | 说明 |
|------|------|------|
| `terminal:open` | daemon→CLI | 创建终端实例 |
| `terminal:write` | daemon→CLI | 写入数据 |
| `terminal:resize` | daemon→CLI | 调整大小 |
| `terminal:close` | daemon→CLI | 关闭终端 |
| `terminal:ready` | CLI→daemon | 终端就绪 |
| `terminal:output` | CLI→daemon | 输出数据 |
| `terminal:exit` | CLI→daemon | 终端退出 |
| `terminal:error` | CLI→daemon | 错误 |

所有 Terminal 事件通过 Zod Schema 校验 + `sessionId` 过滤。

## RPC 支持

Session 级 RPC 通过 `RpcHandlerManager` 管理：
- 构造时注册 `commonHandlers`（文件操作、bash、git 等）
- 通过 `rpc-request` 事件接收 daemon 侧的 RPC 调用
- 方法名格式: `{sessionId}:{method}`

## Session 事件

`sendSessionEvent` 发送特殊事件到 daemon：

| 事件类型 | 数据 | 用途 |
|----------|------|------|
| `switch` | `{ mode: 'local'|'remote' }` | 通知模式切换 |
| `message` | `{ message: string }` | 系统消息 |
| `context-cleared` | - | /clear 完成（web 退出清空态 + 清水位） |
| `resume-history-unavailable` | - | 普通恢复找不到旧记录，在原 Mobi 会话用新上下文继续；持久显示，不触发清历史语义 |
| `compact-started` | - | 压缩开始（手动 /compact 与自动压缩双源同汇，launcher `CompactStartGate` 幂等收口；web 进入压缩态） |
| `compact-completed` | - | 压缩结束（compact result 时无论成败；web 退出压缩态兜底） |
| `permission-mode-changed` | `{ mode }` | 权限模式变更 |
| `ready` | - | Session 就绪 |

### 消息事实上报（messages-facts）

CLI→daemon 的消息事实收敛为单一 socket 事件 `messages-facts`（载荷 `{ sid, facts: MessageFact[] }`，shared `MessageFact` 联合类型）。四个 emit 方法 + 新增的 `emitLifecycleFact` / `emitWithdrawnFact` 全部收敛到私有 `emitFacts` 统一出口：

| 方法 | fact kind | 触发 |
|------|-----------|------|
| `emitMessagesSubmitted(localIds)` | `pushed` | `runClaude` 绑定到 `MessageQueue.setOnBatchConsumed` 回调，批次消费后自动触发；daemon 侧 `markMessagesPushed` 推进 `lifecycle='pushed'` 并转发 SSE 给 Web |
| `emitMessagesBound(bindings, nativeSessionId?)` | `bound` | push 给 SDK 时生成预设 uuid（native 锚点），`(localId, nativeId)` 配对即确定即上报 |
| `emitNativeAttached(nativeSessionId)` | `attached` | `onSessionFound` 中 id 真正变化时补写该会话缺 nativeSessionId 的消息行 |
| `emitMessagesAcked(nativeId)` | `acked` | CC isReplay 回显确认（rewind 判据） |
| `emitLifecycleFact(nativeId, state)` | `lifecycle` | `onMessage` 中 `commandLifecycleToFact` 拦截 CC 的 command_lifecycle 帧（started→processing、completed→done、cancelled/discarded/refused 直传，可选 `terminal_reason` 透传），转终态信号上报 |
| `emitWithdrawnFact(nativeId)` | `withdrawn` | 撤回刚发消息（#53，批次 A）：`handleAbortRequest('turn')` 撤回两段式复验通过后上报，daemon 侧软删除 + SSE `message-withdrawn` |

统一走 `messages-facts` 事件（#54 收敛已完成）：原 4 个独立事件已从 daemon 与 shared 协议中下线。

### 上下文用量上报

`reportContextUsage(usage)` 通过 `socket.emit('context-usage', { sid, contextUsage })` 上报上下文用量。来源双路：启动采样/result 采样由 `contextUsageTracker` 调 SDK `getContextUsage({ detail: 'summary' })`（**本地估算，零 API/零 LLM**，`detail:'full'` 才触发 count_tokens——勿用）；`maxTokens` 取 summary 的 `rawMaxTokens`（CC 权威窗口）。daemon 落库到 `runtimeState.contextUsage`（复用 `updateRuntimeStateField`）+ SSE 推 Web。

### 缓存状态上报

`reportCacheStatus(cacheStatus)` 通过 `socket.emit('cache-status', { sid, cacheStatus })` 上报会话恢复时的 prompt cache 状态（SessionStart resume/fork 且 `prompt_cache_likely_expired=true` 时，组装单点在 `claude/utils/cacheStatus.ts`，remote 进程内 hook 与 local HTTP hook 共用）。daemon 落库到 `runtimeState.cacheStatus` + SSE 推 Web；首个 result 帧到达时 `sendClaudeSessionMessage` 咽喉点无条件 emit `null` 清空（daemon 侧 merge 幂等，常态零开销）。两侧均有 `[cache-probe]` info 探针日志（cache-miss 调查观测点）。

`reportFastModeState(state, reason?)` 通过 `socket.emit('fast-mode-state', …)` 上报快速模式的 SDK 权威执行态，两个来源共用这一个出口：每轮 result 帧（`claudeRemote` 的 `onFastModeState` 回调，缺字段时不上报、保持上一次权威值）与 `refreshFastModeState()`（切换 fastMode 后经 `node-core` 的 `readFastModeState` 调 `reinitialize()` 取新鲜值——它有重投挂起审批的副作用，只在显式切换时调用）。daemon 落库 `runtimeState.fastModeState` / `fastModeDisabledReason` 并广播；state 为 `on` 或 `null` 时连同原因一起清空，避免残留陈旧原因。

> ⚠️ **`totalTokens` 现状与目标（2026-08-26 实测钉死）**：当前实现 `calcContextUsageFromResult` 用 `result.usage` 的三项和当"当前占用"——**口径错误**：`result.usage` 是 turn 内主循环所有请求的逐项累计（实测 255232 = 127488+127744），会远超窗口（1M 窗口显示 1.12M）且随 turn 内请求数波动。正确口径 = 主线最后一条 assistant 的瞬时水位（见下），修复方案见 `docs/superpowers/specs/2026-08-25-context-waterline-design.md`（含 assistant usage 在装配层丢失、需从 stream_event 捕获注入的根因）。

> usage 账本语义（2026-08-26 修正）：`message_start` 的 `usage` 输入三项（input/cc/cr）是终值（请求发出时输入已 tokenize 完），`output_tokens` 为占位；`message_delta` 的 `usage.output_tokens` 为累计终值，输入三项亦可回填非空累计值（SDK 类型 `BetaMessageDeltaUsage` 三项为 `number|null`，服务端实践常态为 null）；**无 `message_end`**，`message_stop` 不带 usage。两者都是**单次 API 请求**的账（Messages API 无状态，每个 turn 的工具循环 = 多次独立请求，input 随历史逐次变大），**无会话累计字段**。「上下文占用」语义 = 该条消息完成后的瞬时占用（message_start 三项 + message_delta output 四项和）——`result.usage` **不是**它（是累计），此前"`result` 带来的正是它"的结论错误，已推翻。当前 `handleStreamEvent` 处理 `message_start` 只拿 `model`/`message.id`/`sdkUuid`，usage 未捕获——这正是装配消息 usage 全 0 的根因（修复见上述 spec）。

### 接收就绪上报

`reportSdkProcessStarted()` 通过 `socket.emit('sdk-process-started', { sid })` 上报**新的 SDK 进程开始驱动本会话**。写端在 launcher 的 `onQueryReady` 接线里（每轮 query 一次）：attach 编舞保证它先于该进程任何 SDK 消息的转发，同一 socket 先发先到。daemon 不落库原始事件，只用它给连接级的 runtimeState 投影器划进程边界，并清除上一个进程留在库里的前台任务清单（`runtimeState.foregroundTasks`，有变化时发布 `session-updated` SSE；见 [daemon socket 文档](../../../daemon/socket/README.md) 的 `sdk-process-started`）。

`reportReceiveReadiness(canReceive)` 通过 `socket.emit('receive-readiness', { sid, canReceive })` 上报**本会话此刻能不能收消息**。它是唯一的 socket 出口，但**写端不在这里**——谁在什么时候翻，由 [`claude/utils/inboundChannel.ts`](/packages/session/src/claude/utils/inboundChannel.ts) 的 `InboundChannel` 决定，因为「sink 装上去」与「上报能收」必须同进同出，而它们的两处触发点（`onAgentMessageSinkReady` 接通 / launch `finally` 断开）在 launcher 里相隔 87 行。

翻转规则两条：

- **翻转才报**：同一状态重复置位不重复 emit（轮次之间是 `true` / `false` 交替）。
- **从没接通过的一轮不报 `false`**：query 都没起来就进 `finally` 的那种轮次，真相是「还没有过上报」，不是「连接没了」。daemon 把 `false` 读作「它连上过、现在连接没了」（`unreachableDeliveryMessage` 的两个分支就按这个值分），多报一个 `false` 会让 daemon 说出一句写端无从知道的话。

它是**「此刻」的事实，不是稳定属性**：sink 每轮收尾被清空、下一轮再接上，同一个会话会反复翻转。所以 daemon 侧**不落库、不广播**，只在进程内喂 `SessionReceiveReadiness`（一个 keyed by sessionId 的内存 latch + 「等它就绪」原语），用途只有两个：

- `create_session` 的「建完即可用」——等它变真再返回（spawn 回执与 sink 接通实测差 134–549ms，所以判据只能是 sink，**不能**是 `active` / `running` / RPC handler 登记）
- 投递失败时区分「还没接上」（该重试）与「连接没了」（该放弃）

**别拿它当投递闸门**：轮次之间那段几十毫秒会翻成假，用它拦投递会把健康会话挡在门外（D43：先试，再解释）。

## IdleTimer 集成

ApiSessionClient 集成 `IdleTimer` 实现 Session 自动超时关闭：

### 超时类型

| 类型 | 触发条件 | 默认超时 |
|------|---------|---------|
| 连接断开超时 | Socket.IO 断开且重连失败 | 10 分钟 |
| 交互不活跃超时 | 无任何信息流活动 | 1 天 |

### 核心方法

| 方法 | 说明 |
|------|------|
| `startIdleTimer()` | 启动计时器（Remote 模式） |
| `stopIdleTimer()` | 停止计时器（Local 模式） |
| `resetIdleTimer()` | 重置计时器（有活动时） |

### 事件发射

| 事件 | 触发时机 |
|------|---------|
| `disconnect-timeout` | 连接断开超时 |
| `idle-timeout` | 交互不活跃超时 |

### 活动重置触发点

- 用户发送消息（`nextMessage` 回调）
- Agent 输出（`onMessage` 回调）
- 权限审批响应
- 终端输入
- RPC 调用（通过 `setOnRpcCalled` 回调）
- 状态更新（`updateMetadata` / `updateAgentState`）

## 生命周期

```
constructor → autoConnect=false
    │
    ▼ (外部调用 socket.connect() 或等待自动重连)
connect → onSocketConnect → backfillIfNeeded → session-alive
    │
    ├── 消息循环 (send/receive)
    ├── 状态同步 (metadata/agentState)
    ├── RPC 处理
    └── Terminal 管理
    │
disconnect → closeAll terminals → mark needsBackfill
    │
    ▼ (reconnect)
connect → backfillIfNeeded → ...
    │
close → disconnect socket, cleanup
```

### flush() 优雅关闭

```
flush({ timeoutMs })
    ├── drain metadataLock
    ├── drain agentStateLock
    ├── waitForConnected
    └── socket.timeout().emitWithAck('ping')  // 确认消息到达
```

用于 session 结束时确保所有待发消息到达 daemon。

## 关键设计

1. **队列解耦**: `pendingMessages` 队列解耦消息到达与消费者注册的时序
2. **seq 去重**: 基于单调递增 seq 的消息去重
3. **AsyncLock**: metadata 和 agentState 更新各自串行化
4. **backoff 重试**: 版本冲突时自动重试
5. **volatile keepAlive**: `session-alive` 使用 volatile emit（不保证送达，避免堆积）
