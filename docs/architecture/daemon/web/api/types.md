# API 共享类型

各 API 端点共用的类型定义，源码位于 `packages/shared/src/schemas.ts`、`packages/shared/src/modes.ts` 和 `packages/shared/src/sessionSummary.ts`。

## 权限与模式

### PermissionMode

权限模式，控制 CLI 的自动审批行为。

**源码**: `packages/shared/src/modes.ts`

```typescript
type PermissionMode = 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan'
```

| 值 | 含义 | 标签 | 语义色 |
|---|------|------|--------|
| `default` | 默认模式，每次操作都需确认 | Default | neutral |
| `acceptEdits` | 自动接受编辑操作 | Accept Edits | warning |
| `bypassPermissions` | 跳过所有权限检查 | Yolo | danger |
| `plan` | 计划模式，只规划不执行 | Plan Mode | success |

### PermissionModeTone

语义颜色，用于前端展示不同权限模式的风险等级。

**源码**: `packages/shared/src/modes.ts`

```typescript
type PermissionModeTone = 'neutral' | 'info' | 'warning' | 'danger' | 'success'
```

### PermissionModeOption

权限模式选项（含标签和语义色），用于前端渲染选择器。

**源码**: `packages/shared/src/modes.ts`

```typescript
interface PermissionModeOption {
    mode: PermissionMode
    label: string        // 显示名称
    tone: PermissionModeTone
}
```

### EffortLevel

Agent 思考投入级别。

**源码**: `packages/shared/src/modes.ts`

```typescript
type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh'
```

| 值 | 标签 |
|---|------|
| `low` | Low |
| `medium` | Medium |
| `high` | High |
| `xhigh` | X-High |

### ClaudePermissionMode

Claude Code 原生权限模式枚举，值与 `PermissionMode` 相同。

**源码**: `packages/shared/src/modes.ts`

```typescript
type ClaudePermissionMode = 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan'
```

### ClaudeModelPreset

Claude 模型预设。

**源码**: `packages/shared/src/modes.ts`

```typescript
type ClaudeModelPreset = 'sonnet' | 'sonnet[1m]' | 'opus' | 'opus[1m]'
```

### AgentFlavor

Agent 类型标识，当前仅支持 Claude。

**源码**: `packages/shared/src/modes.ts`

```typescript
type AgentFlavor = 'claude'
```

## 消息与附件

### DecryptedMessage

已解密的消息，客户端发送或服务端存储的消息格式。

**源码**: `packages/shared/src/schemas.ts`

```typescript
interface DecryptedMessage {
    id: string            // 消息唯一 ID
    seq: number | null    // 服务端序号（持久化后分配），null 表示尚未入库
    localId: string | null // 客户端本地 ID（用于去重）
    lifecycle?: MessageLifecycle | null // 用户消息生命周期（'queued' 排队悬浮 / 'pushed' 已推给 CC / 'acked' 回显确认，其余 P2 写入）；null 表示非排队轨道
    lifecycleAt?: number | null // 最近一次 lifecycle 转换的时刻；非排队消息恒为 null
    content: unknown      // 消息内容：信封 {role, content, meta}——用户输入的 content 恒为 UserContentBlock[] 数组（text/image/document/quote，schema 见 shared userContentSchema.ts），agent 信封 data 为 SDK 原始消息透传（详见 message-lifecycle.md「mobi 信封」节）
    createdAt: number     // 创建时间戳（毫秒）
    snapshot?: boolean    // 标识流式快照消息（未落库，daemon 直接透传给 Web）
}
```

### AttachmentMetadata

附件元数据，描述上传文件的信息。

**源码**: `packages/shared/src/schemas.ts`

```typescript
interface AttachmentMetadata {
    id: string            // 附件唯一 ID
    filename: string      // 文件名
    mimeType: string      // MIME 类型，如 "image/png"
    size: number          // 文件大小（字节）
    path: string          // 服务端存储路径
    previewUrl?: string   // 预览 URL（图片等可预览文件）
}
```

## 会话

### Session

Agent 会话，对应 CLI 的一次运行实例。

**源码**: `packages/shared/src/schemas.ts`

```typescript
interface Session {
    id: string              // 会话 ID
    namespace: string       // 命名空间（对应 CLI 所在目录）
    seq: number             // 版本号（乐观锁）
    createdAt: number       // 创建时间
    updatedAt: number       // 最后更新时间
    active: boolean         // 是否活跃（仅内存，不持久化）
    activeAt: number        // 最后活跃时间
    metadata: Metadata | null  // 会话元数据（名称、工作目录等）
    metadataVersion: number // 元数据版本号
    agentState: AgentState | null // Agent 状态
    agentStateVersion: number
    running: boolean        // Agent 是否在运行中
    runningAt: number       // 最后运行时间
    runtimeState?: RuntimeState // 运行时状态（todos、model 等）
    permissionMode?: PermissionMode
    mode?: 'local' | 'remote' // 会话模式
    workspaceId?: string | null // 归属工作区（null = 游离，进「最近」）
    tag?: string | null     // 标签（用于 getOrCreateSession 复用）
}
```

### SessionSummary

会话摘要，用于列表展示，由 `toSessionSummary()` 从 `Session` 派生。

**源码**: `packages/shared/src/sessionSummary.ts`

```typescript
interface SessionSummary {
    id: string
    active: boolean
    running: boolean
    activeAt: number
    updatedAt: number
    metadata: SessionSummaryMetadata | null
    todoProgress: { completed: number; total: number } | null
    taskProgress: { completed: number; total: number } | null
    pendingRequestsCount: number
    model?: string | null
    mode?: 'local' | 'remote'
}
```

### SessionSummaryMetadata

会话摘要中的精简元数据。

**源码**: `packages/shared/src/sessionSummary.ts`

```typescript
interface SessionSummaryMetadata {
    name?: string
    path: string
    summary?: { text: string }
    flavor?: string | null
    worktree?: WorktreeMetadata
}
```

## 工作区

「工作区实体化」引入的实体，会话通过 `workspaceId` 归属工作区。详见 [Workspaces API](./workspaces.md)。

### WorkspaceFolder

工作区源文件夹。

**源码**: `packages/shared/src/schemas.ts`

```typescript
interface WorkspaceFolder {
    path: string       // 机器本地路径
    primary: boolean   // 是否为主文件夹（即 Claude Code 的 cwd）
}
```

`validateWorkspaceFolders()` 校验：至少 1 项且恰好 1 项 `primary`。

### Workspace

工作区实体（folders 是宿主本地路径；machineId 已随 remove-machine 删除，ADR 0011）。

**源码**: `packages/shared/src/schemas.ts`

```typescript
interface Workspace {
    id: string
    namespace: string
    name: string
    folders: WorkspaceFolder[]
    createdAt: number
    updatedAt: number
    seq: number          // 乐观锁版本号
}
```

## 事件

### SyncEvent

SyncEngine 产生的事件，用于组件间通信。

**源码**: `packages/shared/src/schemas.ts`

```typescript
type SyncEvent =
    | { type: 'session-added', sessionId: string, data?: unknown, namespace?: string }
    | { type: 'session-updated', sessionId: string, data?: unknown, namespace?: string }
    | { type: 'session-removed', sessionId: string, namespace?: string }
    | { type: 'message-received', sessionId: string, message: DecryptedMessage, namespace?: string }
    | { type: 'daemon-status', data?: unknown, namespace?: string }
    | { type: 'toast', data: { title: string, body: string, sessionId: string, url: string, kind: 'ready' | 'permission', sessionName?: string, requestId?: string }, namespace?: string }
    | { type: 'message-snapshot', sessionId: string, message: DecryptedMessage, namespace?: string }
    | { type: 'heartbeat', data?: { timestamp: number }, namespace?: string }
    | { type: 'connection-changed', data?: { status: string, subscriptionId?: string }, connected?: boolean, reconnected?: boolean, namespace?: string }
    | { type: 'messages-submitted', sessionId: string, localIds: string[], submittedAt: number, namespace?: string }
    | { type: 'workspace-added', workspaceId: string, namespace: string }
    | { type: 'workspace-updated', workspaceId: string, namespace: string }
    | { type: 'workspace-removed', workspaceId: string, namespace: string }
```

| 事件类型 | 触发场景 |
|---------|---------|
| `session-added` | 新会话首次加载到内存缓存 |
| `session-updated` | 会话状态变化（活跃/思考/配置等） |
| `session-removed` | 会话从缓存/数据库中删除 |
| `message-received` | 收到新消息 |
| `daemon-status` | executor 状态变化（就绪/spawn 结果/关停，权威源 executorRuntime 内存单例） |
| `toast` | `ready` = Agent 回复完成（`sessionName` 供页头胶囊显示）；`permission` = CLI 请求确认（`requestId` 锚定审批卡片） |
| `message-snapshot` | 流式快照消息（未落库，daemon 直接透传给 Web） |
| `heartbeat` | 心跳事件 |
| `connection-changed` | 连接状态变化 |
| `messages-submitted` | 排队消息被 CLI 推送给 Claude Code（`lifecycle='pushed'` + `lifecycleAt` 落库；载荷 `submittedAt` 即 push 时刻），Web 据此把悬浮消息翻为正式消息 |
| `workspace-added` / `workspace-updated` / `workspace-removed` | 工作区 CRUD（namespace 必填——EventPublisher 不认 workspaceId，无缓存回查） |

## 会话元数据

### Metadata

会话元数据，包含 CLI 环境和 SDK 信息。

**源码**: `packages/shared/src/schemas.ts`

```typescript
interface Metadata {
    path: string                     // 工作目录
    host: string                     // 主机名
    version?: string                 // CLI 版本
    name?: string                    // 会话名称
    os?: string                      // 操作系统
    summary?: { text: string, updatedAt: number } // 会话摘要
    claudeSessionId?: string         // Claude 原生会话 ID
    tools?: string[]                 // 可用工具列表
    sdkMetadata?: SDKMetadata        // SDK 元数据
    homeDir?: string                 // 用户主目录
    mobiHomeDir?: string             // Mobi 主目录
    mobiLibDir?: string              // Mobi 库目录
    mobiToolsDir?: string            // Mobi 工具目录
    startedFromDaemon?: boolean      // 是否由 daemon spawn 启动
    hostPid?: number                 // 主进程 PID
    startedBy?: 'daemon' | 'runner' | 'terminal' // 启动来源（'runner' 为存量行读侧容错）
    lifecycleState?: string          // 生命周期状态
    lifecycleStateSince?: number     // 生命周期状态变更时间
    archivedBy?: string              // 归档操作者
    archiveReason?: string           // 归档原因
    flavor?: string | null           // Agent 类型
    worktree?: WorktreeMetadata      // Git Worktree 信息
    gitBranch?: string               // Git 当前分支
    additionalDirectories?: string[] // 冻结的附加目录（从工作区 folders 派生后写回，resume 时直接回放）
}
```

### WorktreeMetadata

Git Worktree 元数据。

**源码**: `packages/shared/src/schemas.ts`

```typescript
interface WorktreeMetadata {
    basePath: string
    branch: string
    name: string
    worktreePath?: string
    createdAt?: number
}
```

## SDK 元数据

SDK 相关的元信息，来自 CLI 的 `initializationResult`。

**源码**: `packages/shared/src/schemas.ts`

### SlashCommand

SDK 斜杠命令信息。

```typescript
interface SlashCommand {
    name: string
    description: string
    argumentHint: string
}
```

### AgentInfo

SDK 子代理信息。

```typescript
interface AgentInfo {
    name: string
    description: string
    model?: string
}
```

### ModelInfo

SDK 模型信息。

```typescript
interface ModelInfo {
    value: string
    displayName: string
    description: string
}
```

### AccountInfo

SDK 账户信息。

```typescript
interface AccountInfo {
    email?: string
    organization?: string
    subscriptionType?: string
    tokenSource?: string
    apiKeySource?: string
    apiProvider?: 'firstParty' | 'bedrock' | 'vertex' | 'foundry' | 'anthropicAws' | 'mantle' | 'gateway'
}
```

### FastModeState

SDK 快速模式状态。

```typescript
type FastModeState = 'off' | 'cooldown' | 'on'
```

### SDKMetadata

SDK 元数据聚合。

```typescript
interface SDKMetadata {
    commands?: SlashCommand[]
    agents?: AgentInfo[]
    outputStyle?: string
    availableOutputStyles?: string[]
    models?: ModelInfo[]
    account?: AccountInfo
    fastModeState?: FastModeState
}
```

## Agent 状态

### AgentState

Agent 状态，表示当前是否受用户控制以及等待处理的请求。

**源码**: `packages/shared/src/schemas.ts`

```typescript
interface AgentState {
    controlledByUser?: boolean | null
    requests?: Record<string, AgentStateRequest> | null
}
```

### AgentStateRequest

Agent 等待中的请求（如权限确认）。

**源码**: `packages/shared/src/schemas.ts`

```typescript
interface AgentStateRequest {
    tool: string
    arguments: unknown
    createdAt?: number | null
    sdkHints?: SDKUIHints
}
```

### SDKUIHints

SDK UI 提示信息。

**源码**: `packages/shared/src/schemas.ts`

```typescript
interface SDKUIHints {
    title?: string
    displayName?: string
    description?: string
    decisionReason?: string
    blockedPath?: string
    agentID?: string
    agentDescription?: string
    agentSubagentType?: string
    // SDK 0.3.268 审批 hint（cli 透传，web PermissionFooter 消费）
    defaultToNo?: boolean        // 不可单键误批：web 拒绝升主位、approve 降次要行
    suppressAlwaysAllowRule?: boolean // 不得提供持久「不再询问」档：web 隐藏全部持久档
}
```

## 运行时状态

### RuntimeState

运行时状态，存储会话的扩展状态（todos、teamState、model 等）。未来新增功能可在此对象中添加字段，无需修改数据库 schema。

**源码**: `packages/shared/src/schemas.ts`

```typescript
interface RuntimeState {
    todos?: TodoItem[]
    tasks?: TaskItem[]
    backgroundTasks?: BackgroundTaskItem[]
    foregroundTasks?: ForegroundTaskItem[] // 前台执行中任务清单（daemon 从消息投影维护）
    teamState?: TeamState
    model?: string | null
    effort?: EffortLevel
    fastMode?: boolean // 用户意图（开关）。与下面的 SDK 权威执行态分开
    fastModeState?: FastModeState // SDK 权威执行态 on/cooldown/off（每轮 result 帧 + 切换后 reinitialize 回读）；web 优先读它，缺失回落 metadata.sdkMetadata.fastModeState
    fastModeDisabledReason?: FastModeDisabledReason // 此刻不可用的原因，只在 state 非 on 时存在
    permissionMode?: PermissionMode // CLI keep-alive 上报落库，daemon 重启后 resume 回放
    outputStyle?: string
    contextUsage?: ContextUsage // 上下文用量快照（CLI 事件驱动上报，见 ContextUsage）
    goalStatus?: GoalStatus | null // 当前/最近一次 /goal 状态；由 daemon 受理点从 goal_status 原始行投影（goalStatusProjection，met:true 即删）；null 表示清空/手动清理
    runStartedAt?: number // 当前轮次起点（CLI running 翻转 false→true 时上报，StatusBar 计时权威来源）
    cacheStatus?: CacheStatus // 会话恢复（resume/fork）时 prompt cache 过期状态；首 turn result 后 CLI 清空
}
```

### TodoItem

待办事项。

**源码**: `packages/shared/src/schemas.ts`

```typescript
interface TodoItem {
    content: string
    status: 'pending' | 'in_progress' | 'completed'
    activeForm: string
}
```

### TaskItem

任务项。

**源码**: `packages/shared/src/schemas.ts`

```typescript
interface TaskItem {
    id: string
    subject: string
    description?: string
    status: 'pending' | 'in_progress' | 'completed' | 'deleted'
    activeForm?: string
    owner?: string
    metadata?: Record<string, unknown>
}
```

### ForegroundTaskItem

前台任务项。`toolUseId` 是转后台请求传入的工具调用 ID；`taskId` 和 `toolName` 都存在且 `taskId` 非空时，才表示 daemon 已确认可尝试操作的原生前台 Bash 或 Agent 任务。缺少这些字段的旧条目只用于展示。

```typescript
interface ForegroundTaskItem {
    toolUseId: string
    taskId?: string
    toolName?: 'Bash' | 'Agent'
    description?: string | null
    subagentType?: string | null
    startedAt: number
}
```

### BackgroundTaskItem

后台任务项。

**源码**: `packages/shared/src/schemas.ts`

```typescript
interface BackgroundTaskItem {
    taskId: string
    toolUseId?: string | null
    toolName: 'Bash' | 'Agent' | 'Monitor' | 'Workflow' | 'unknown'
    description: string
    subagentType?: string
    workflow?: WorkflowTask
    status: 'running' | 'completed' | 'failed' | 'stopped' | 'paused'
    /** 是否为后台任务（SDK 对所有 Bash/Agent 任务都 emit task_started，此标志由 daemon 判定后写入） */
    isBackground: boolean
    /** 先在前台运行、随后转入后台；只有 daemon 亲历「已确认的前台条目被后台条目替换」才写入 */
    fromForeground?: boolean
    metrics?: {
        tokens: number
        toolUses: number
        durationMs: number
    }
    summary?: string
    startedAt: number
    completedAt?: number
}
```

### WorkflowTask

仅 `toolName: 'Workflow'` 的后台任务使用。`name`、`runId`、`progress` 均可缺省；`progress` 由 `phases: { index, title }[]` 和 `agents: { index, label, phaseIndex?, agentId?, status }[]` 组成。子代理状态为 `queued | running | completed | failed | stopped | unknown`。无唯一 `agentId` 的子代理只展示，不提供停止操作。

## Team

Team（多代理协作）相关类型。

**源码**: `packages/shared/src/schemas.ts`

### TeamState

Team 整体状态。

```typescript
interface TeamState {
    teamName: string
    description?: string
    members?: TeamMember[]
    tasks?: TeamTask[]
    messages?: TeamMessage[]
    updatedAt?: number
}
```

### TeamMember

Team 成员。

```typescript
interface TeamMember {
    name: string
    agentId?: string
    agentType?: string
    status?: 'active' | 'idle' | 'shutdown' | 'running' | 'completed'
    prompt?: string
    startedAt?: number
    lastProgressAt?: number
    taskIds?: string[]
}
```

### TeamTask

Team 任务。

```typescript
interface TeamTask {
    id: string
    title?: string
    subject?: string
    description?: string
    status?: 'pending' | 'in_progress' | 'completed' | 'blocked' | 'deleted'
    owner?: string
    createdAt?: number
}
```

### TeamMessage

Team 内部消息。

```typescript
interface TeamMessage {
    from: string
    to: string
    summary: string
    type: 'message' | 'broadcast' | 'shutdown_request' | 'shutdown_response'
    timestamp: number
}
```
