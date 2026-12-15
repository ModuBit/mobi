# SyncEngine 架构

**文件**: [`packages/daemon/src/sync/syncEngine.ts`](/packages/daemon/src/sync/syncEngine.ts)

SyncEngine 是 daemon 的核心协调层，统一管理会话、机器、消息和事件。

## 1. 顶层视图

SyncEngine 是 **CLI ↔ Web 的中枢**。

```mermaid
graph LR
    CLI[CLI 客户端] <--> SyncEngine
    SyncEngine <--> Web[Web 前端]
```

## 2. 数据通道

### 2.1 消息/状态通道

CLI 状态变化通过 SSE 推送到 Web，Web 请求通过 RPC 调用 CLI。

```mermaid
graph LR
    CLI[CLI] -->|状态/消息| SyncEngine
    SyncEngine -->|SSE 推送| Web[Web]
    Web -->|HTTP 请求| SyncEngine
    SyncEngine -->|RPC 调用| CLI
```

### 2.2 终端通道

终端流直接通过 Socket.IO 转发，不经过 SyncEngine。

```mermaid
graph LR
    CLI[CLI 终端] <-->|Socket.IO 直连| Web[Web 终端]
```

**特点**：实时双向通信，不经过 SyncEngine、EventPublisher、SSE。

## 3. 组件架构

### 3.1 SyncEngine 内部组件

```mermaid
graph TB
    subgraph SyncEngine
        EP[EventPublisher<br/>事件广播]
        SC[SessionCache<br/>会话状态]
        PC[WorkspaceCache<br/>工作区缓存]
        MS[MessageService<br/>消息服务]
        RG[RpcGateway<br/>RPC 网关]
    end

    EP --> SSE[SSEManager]
    SC --> Store[(Store)]
    MS --> Store
```

### 3.2 组件与传输层关系

**上行流**（CLI → Web）：

```mermaid
graph LR
    CLI[CLI] -->|Socket.IO| IO[SocketServer]
    CLI -->|HTTP| WS[WebServer]
    IO --> SC[SessionCache]
    WS --> SC
    SC --> EP[EventPublisher]
    EP --> SSE[SSEManager]
    SSE --> Web[Web]
```

**HTTP 路径场景**：
- 会话初始化：`POST /cli/sessions`、`GET /cli/sessions/by-claude-session/:id`
  - 网页带 `creationId` 的新建统一交给 `WebSessionCreation`：在途合并、持久查重、首次工作区准入、领取待命进程与撤销后冷回退均在此处理。`POST /cli/sessions` 对准确匹配的已提交尝试返回原会话，不重写首消息或恢复旧工作区绑定；未提交时只接受仍有资格且通过工作区校验的尝试。认领成功后，提交会话与可选首消息，再复用既有消息补投。
- 消息回填：`GET /cli/sessions/:id/messages`（断线重连后获取缺失消息）

**Socket.IO 路径场景**：
- 心跳：`session-alive`
- 消息发送：`message`
- 状态更新：`update-metadata`、`update-state`
- 终端事件：`terminal:*`
- 会话结束：`session-end`

**下行流**（Web → CLI）：

```mermaid
graph LR
    Web[Web] --> WS[WebServer]
    WS --> MS[MessageService]
    WS --> RG[RpcGateway]
    MS --> IO[SocketServer]
    RG --> IO
    IO --> CLI[CLI]
```

**MessageService 场景**：
- 发送消息：`sendMessage`，首次写入标题后由 `SyncEngine` 刷新缓存并广播（见[首发命名](./message-service.md#首条-web-消息与会话标题)）

**RpcGateway 场景**：
- 权限操作：`approvePermission`、`denyPermission`
- 会话控制：`abortSession`、`requestSessionConfig`
- 会话创建：`spawnSession`、`resumeSession`
- 文件操作：`uploadFile`、`readSessionFile`、`listDirectory`
- Git 操作：`getGitStatus`、`getGitDiffFile`
- 搜索：`runRipgrep`

## 4. 数据流详解

| 方向 | 路径 | 说明 |
|------|------|------|
| CLI → Web | `Socket.IO → EventPublisher → SSE` | 状态/消息推送 |
| Web → CLI | `HTTP → RpcGateway → Socket.IO` | 远程调用 CLI |
| Web 发消息 | `HTTP → MessageService → Socket.IO` | 发送给 CLI |
| 持久化 | `Cache/Service → Store` | 存入 SQLite |

## 5. 终端流

```mermaid
flowchart LR
    CLI[CLI 终端] -->|输出| IO1[Socket.IO<br/>/cli namespace]
    IO1 -->|转发| IO2[Socket.IO<br/>/terminal namespace]
    IO2 -->|推送| Web[Web 终端组件]

    Web -->|输入| IO2
    IO2 -->|转发| IO1
    IO1 -->|执行| CLI
```

## 6. 六个子组件分工

| 组件 | 方向 | 作用 |
|------|------|------|
| EventPublisher | CLI → Web | 事件广播（通过 SSE） |
| SessionCache | 双向 | 会话状态管理 |
| WorkspaceCache | Web → Web | 工作区缓存（CRUD + workspace-* 事件广播，镜像 sessionCache 范式） |
| MessageService | Web → CLI | Web 发送消息给 CLI |
| RpcGateway | Web → CLI | 远程调用 CLI 功能 |

## 核心组件

| 组件 | 职责 |
|------|------|
| **[EventPublisher](./event-publisher.md)** | 事件发布器，向 SSE 推送实时事件 |
| **[SessionCache](./session-cache.md)** | 会话缓存，管理会话生命周期和活跃状态 |
| **WorkspaceCache** | 工作区缓存，管理工作区实体 CRUD 并广播 `workspace-added/updated/removed`；删除工作区时逐个广播名下会话的 `session-updated`（解绑进「最近」） |
| **[MessageService](./message-service.md)** | 消息服务，处理消息分页和发送 |
| **[RpcGateway](./rpc-gateway.md)** | RPC 网关，通过 Socket.IO 调用 CLI 功能 |
| **[Snapshot Delta 协议](./snapshot-delta.md)** | 流式消息增量传输：拼接器缓存 + SSE 转发游标 + 重基线/生命周期清理 |
| **SessionMessageRuntimeProjector** | 已持久化消息 → runtimeState 的连接级投影；封装跨消息配对、顺序合并、自动清理与持久化 |
| **SessionMessageFactsProcessor** | CLI 消息事实处理；封装不可信字段收窄、幂等/单调落库、连接级 native session 上下文并返回领域 publication |
| **AgentSessionService** | agent 触达其他会话的编排（列会话/查模型/建会话/投消息）；socket handler 只做校验与鉴权，业务规则全在此（见 ADR 0005） |
| **SessionReceiveReadiness** | 「会话此刻能不能收消息」（CLI 的 sink 接通/断开时翻转上报）的内存 latch + 「等它就绪」原语。**不落库不广播**：它是「此刻」的事实、每轮会翻转，只用于等就绪与把投递失败说准 |

## 初始化流程

```mermaid
flowchart LR
    A[创建 EventPublisher] --> B[创建 SessionCache]
    B --> PC[创建 WorkspaceCache]
    PC --> D[创建 MessageService]
    D --> E[创建 RpcGateway]
    E --> F[warmupCache<br/>预热缓存（含 workspaces 全量）]
    F --> G[启动定时器<br/>5s 清理不活跃]
```

## API 分类

### 会话查询

| 方法 | 作用 |
|------|------|
| `getSessions()` | 获取所有会话 |
| `getSessionsByNamespace()` | 按命名空间获取 |
| `getSession()` | 获取单个会话 |
| `getActiveSessions()` | 获取活跃会话 |
| `getSessionsByWorkspace()` | 按工作区分页获取会话（updated_at 游标） |
| `getUnboundSessions()` | 「最近」区分页（未归属工作区的会话） |

### 工作区操作

| 方法 | 作用 |
|------|------|
| `getWorkspaces()` | 按命名空间获取工作区列表 |
| `getWorkspace()` | 获取单个工作区（WorkspaceCache 读穿透回源 DB） |
| `createWorkspace()` | 创建工作区（广播 `workspace-added`） |
| `updateWorkspace()` | 改名 / 改 folders（广播 `workspace-updated`） |
| `deleteWorkspace()` | 删除工作区（事务内解绑名下会话，广播 `workspace-removed` + 逐个 `session-updated`） |
| `setSessionWorkspace()` | 会话归入 / 移出工作区 |

### executor 状态

| 方法 | 作用 |
|------|------|
| `isExecutorReady()` / `markExecutorReady()` | spawn/resume 判据（bridge 注入即置位） |
| `publishDaemonStatus()` | 广播 `daemon-status`（executor 状态权威源 = executorRuntime 内存单例） |

### 消息操作

| 方法 | 作用 |
|------|------|
| `getMessagesPage()` | 分页获取消息 |
| `getMessagesAfter()` | 获取指定序号后的消息 |
| `sendMessage()` | 发送消息 |

### 会话控制

| 方法 | 作用 |
|------|------|
| `spawnSession()` | 创建新会话 |
| `reviveSession()` | 手动恢复、发消息唤醒和编辑提前启动共用；预热只用空余名额，绑定原 ID。已休眠但旧宿主仍在退场时做有界复查；正式发送接管同一轮预热，落空则立即按正常预算启动 |
| `abortSession()` | 中止会话（`stopKind` 三档：`turn`/`turn-queue`/`turn-queue-tasks`，缺省 `turn`） |
| `renameSession()` | 重命名会话（更新 daemon DB 后 best-effort 同步 CC customTitle） |
| `deleteSession()` | 删除会话（编排收口：删前定位 → 删行 → transcript 处置 → worktree 处置 → 墓碑 → 快照清理） |
| `archiveSession()` | 归档会话：前置休眠（gate 阻塞透出 blockers）→ 落 archived 清置顶；判别联合 `{ok} / {reason:'not-found'} / {reason:'blocked', blockers}` |
| `unarchiveSession()` | 取消归档：回 dormant（不自动唤醒、不恢复置顶），非归档行幂等成功 |

### 权限操作

| 方法 | 作用 |
|------|------|
| `approvePermission()` | 批准权限请求 |
| `denyPermission()` | 拒绝权限请求 |

### 文件操作

| 方法 | 作用 |
|------|------|
| `uploadFile()` | 上传文件 |
| `deleteUploadFile()` | 删除上传文件 |
| `readSessionFile()` | 读取会话文件 |
| `listDirectory()` | 列出目录 |

### Git 操作

| 方法 | 作用 |
|------|------|
| `getGitStatus()` | 获取 Git 状态 |
| `getGitDiffNumstat()` | 获取变更统计 |
| `getGitDiffFile()` | 获取文件 diff |

### 前台任务转入后台

`SyncEngine.backgroundTask()` 按会话 ID 读取当前 `runtimeState.foregroundTasks`。只有 `toolUseId` 一致、带非空 `taskId` 且 `toolName` 为 `Bash` 或 `Agent` 的条目才下发会话级 `background-task` RPC。没有任务身份的旧条目仅供展示。RPC 只传该 `toolUseId`，不改运行态；前台列表的移除、后台列表的加入和后续终态均由 SDK 事件驱动的投影更新。离开前台的是已确认的前台任务时，新后台条目带 `fromForeground: true`；确认、交接与再次启动的规则见[前台任务确认与交接](../../message-lifecycle.md#前台任务确认与交接)。

### Workflow 后台运行态

一次 `local_workflow` 在 `runtimeState.backgroundTasks` 占一条。活跃集合 `background_tasks_changed` 可补建漏收的启动或移除已不活跃的运行；`task_progress.workflow_progress` 校验后只保留展示和控制所需的阶段、子代理 ID 与状态，不复制 prompt 或结果。以当前任务的生命周期 `run_id` 拦截旧运行事件，进度直接更新已持久化的条目，不依赖投影器连接级集合。停止调用只返回受理，终态通过 SDK 事件更新。

恢复时 SDK 可能先发一条不带 `run_id` 的恢复通知（`reason` 为 `unfinished_at_resume` 或 `worker_restart`）。只有 SQLite 中仍活跃、**当前 SDK 进程**未见到启动或活跃快照的同一 Workflow 才按该通知收尾；双方都有 `tool_use_id` 时必须一致。「已见过」的证据按 SDK 进程划界而不是按连接：同一连接内 SDK 子进程会被重启（launcher 以 resume 重启，连接不断、投影器不重建），所以 CLI 在每轮 query 就绪时上报 `sdk-process-started`，投影器据此作废证据——否则旧进程留下的运行会被一直当成当前进程的，收不了尾。`worker_restart` 不带 `task_type`，是不是 Workflow 由库里的条目认定，不是的交回普通后台任务路径。任何后台任务（含 Shell / Monitor / Agent）的终态写入后都从 rewind 闸门的活跃集合移除——恢复补记的终态不伴随活跃快照，不移除会一直拦住 rewind；随后走既有终态发布及清理流程。不为未知任务补卡，不影响已有新 run 的任务。

## 代码入口

```
packages/daemon/src/sync/
├── syncEngine.ts       # 主入口
├── eventPublisher.ts   # 事件发布
├── sessionCache.ts     # 会话缓存
├── workspaceCache.ts     # 工作区缓存（CRUD + workspace-* 事件）
├── messageService.ts   # 消息服务
├── sessionMessageRuntimeProjector.ts # 持久化消息 → runtimeState 投影
├── goalStatusProjection.ts # goal_status 原始行 → runtimeState.goalStatus 写/删投影（mods-goal-channel）
├── sessionMessageFactsProcessor.ts # CLI 消息事实 → 持久化 + 领域 publication
├── rpcGateway.ts       # RPC 网关
├── aliveTime.ts        # 活跃时间计算
├── backgroundTasks.ts  # 普通后台任务增量 + background_tasks_changed 活跃集合解析
├── foregroundTasks.ts  # 前台任务的配对与交接证据（主链 tool_use × 原生前台启动，按 SDK 进程隔离）
├── workflowTasks.ts    # Workflow 运行态投影、生命周期与停止目标校验
├── tasks.ts            # Task 工具增量提取（TaskCreate/TaskUpdate/TaskList/TaskGet）
├── teams.ts            # Team 状态增量提取（TeamCreate/TeamDelete/Task tool with team）
└── todos.ts            # TodoWrite 工具内容提取
```
