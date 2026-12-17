# Remote 模式

Remote 模式通过 Claude Code SDK 的 `query()` 函数驱动 Claude，消息经由 daemon 中转，支持 Web 端远程控制。这是 Mobi 的核心价值所在。

---

## 架构

```mermaid
flowchart TB
    subgraph WebUser["Web 用户"]
        Browser["浏览器"]
    end

    subgraph daemon["daemon 侧"]
        SocketSrv["Socket.IO Server"]
        SSESrv["SSE 推送"]
    end

    subgraph CLI["CLI 进程"]
        subgraph RemoteLauncher["ClaudeRemoteLauncher"]
            MainLoop["主循环<br/>while(!exitReason)"]
            MsgQueue["nextMessage()<br/>等待用户消息"]
            ClaudeRemote["claudeRemote()<br/>SDK query()"]
            Permission["PermissionHandler<br/>工具审批"]
            Converter["SDKToLogConverter<br/>消息格式转换"]
            OutQueue["OutgoingMessageQueue<br/>有序发送"]
        end

        SessionQ["MessageQueue<br/>用户消息队列"]
        InkUI["Ink UI<br/>RemoteModeDisplay"]
    end

    subgraph SDK["Claude Code SDK"]
        Query["query()"]
        ClaudeProcess["Claude 进程<br/>（SDK 内部管理）"]
    end

    Browser -->|"发送消息"| SocketSrv
    SocketSrv -->|"onUserMessage()"| SessionQ
    SessionQ -->|"nextMessage()"| MsgQueue
    MsgQueue --> ClaudeRemote
    ClaudeRemote --> Query
    Query --> ClaudeProcess

    ClaudeProcess -->|"SDKMessage"| ClaudeRemote
    ClaudeRemote -->|"onMessage()"| Converter
    ClaudeRemote -->|"onMessage()"| Permission
    Converter --> OutQueue
    OutQueue -->|"sendClaudeSessionMessage()"| SocketSrv
    SocketSrv -->|"SSE"| SSESrv
    SSESrv -->|"推送"| Browser
```

## ClaudeRemoteLauncher

**文件**: `packages/session/src/claude/claudeRemoteLauncher.ts`（440 行）

`ClaudeRemoteLauncher` 继承自 `RemoteLauncherBase`，是 Remote 模式的核心编排器。

### 类结构

```mermaid
classDiagram
    class RemoteLauncherBase {
        <<abstract>>
        +messageBuffer: MessageBuffer
        +hasTTY: boolean
        +exitReason: RemoteLauncherExitReason
        #createDisplay(context)* React.ReactElement
        #runMainLoop()* Promise~void~
        #cleanup()* Promise~void~
        +start(handlers) RemoteLauncherExitReason
        #setupAbortHandlers()
        #clearAbortHandlers()
        #requestExit(reason, handler)
    }

    class ClaudeRemoteLauncher {
        -session: Session
        -abortController: AbortController
        -abortFuture: Future
        -permissionHandler: PermissionHandler
        #createDisplay(context) RemoteModeDisplay
        #runMainLoop() Promise~void~
        #cleanup() Promise~void~
        -abort() Promise~void~
        -handleAbortRequest()
        -handleSwitchRequest()
    }

    RemoteLauncherBase <|-- ClaudeRemoteLauncher
```

### 启动流程

```mermaid
flowchart TB
    Start["claudeRemoteLauncher(session)"] --> New["new ClaudeRemoteLauncher(session)"]
    New --> Launch["launcher.launch()"]
    Launch --> Start["start({ onExit, onSwitchToLocal })"]
    Start --> Setup["setupTerminal()"]
    Setup --> Ink["渲染 Ink UI (RemoteModeDisplay)"]
    Ink --> RunLoop["runMainLoop()"]
    RunLoop --> Finally["cleanup()"]
    Finally --> Finalize["finalizeTerminal()"]
    Finalize --> Return["返回 'switch' | 'exit'"]
```

### 主循环（runMainLoop）

```mermaid
flowchart TB
    Start["runMainLoop()"] --> Setup2["初始化组件:<br/>PermissionHandler<br/>OutgoingMessageQueue<br/>SDKToLogConverter"]
    Setup2 --> Register["注册 RPC: abort, switch"]
    Register --> Loop["while (!exitReason)"]

    Loop --> SessionMsg["显示会话状态消息"]
    SessionMsg --> CheckNew{"新会话?"}
    CheckNew -->|是| Reset["重置 PermissionHandler<br/>SDKToLogConverter"]
    CheckNew -->|否| Continue["继续现有会话"]

    Reset --> CreateCtrl["new AbortController()"]
    Continue --> CreateCtrl
    CreateCtrl --> CallRemote["claudeRemote(opts)<br/>SDK query()"]

    CallRemote --> Success{"正常完成?"}
    Success -->|是| Consume["consumeOneTimeFlags()"]
    Success -->|异常| CheckExit{"有 exitReason?"}
    CheckExit -->|是| EndLoop["退出循环"]
    CheckExit -->|否| SendError["发送错误消息<br/>continue 重试"]

    Consume --> CheckAbort{"被中止?"}
    CheckAbort -->|是| SendAbort["发送 'Aborted by user'"]
    CheckAbort -->|否| Loop

    SendAbort --> Loop

    subgraph Cleanup2["每次迭代清理"]
        Terminate["终止未完成的 tool calls"]
        Flush["flush OutgoingMessageQueue"]
        ResetPerm["重置 PermissionHandler"]
    end

    CallRemote --> Cleanup2
```

### 前台任务转入后台

`ClaudeRemoteLauncher` 注册会话级 `background-task` RPC。每次请求都读取当前 Query，把一个明确的 `toolUseId` 传给 `Query.backgroundTasks(toolUseId)`；无有效 ID 时拒绝，无 Query 时返回 `false`。launcher 不缓存目标任务、不调用无参的全部转后台，也不修改后台任务的默认设置。完整请求链路见 [Sessions API](../../../daemon/web/api/sessions.md)。

### Query 重启单槽

rewind 和 output style 切换都需要结束当前 SDK Query，但后续语义不同：rewind 保留 native sessionId 并在下一轮传入 `resumeSessionAt`，output style 清除 sessionId，以 `/clear` 语义启动新 Query。

`QueryRestartController`（`src/claude/utils/queryRestart.ts`）是这条重启协议的唯一状态所有者：

1. 受理入口先占位，防止 rewind 文件恢复的 `await` 窗口被另一个重启覆盖。
2. 准备成功后，先公开待执行请求，再清理已排队消息并注入隔离的 `RESTART_EXIT_SENTINEL`，保证哨兵被 launcher 读到时一定有配对状态。
3. launcher 收到哨兵后，output style 请求立即完成；rewind 请求保留到截断成功、拒绝或失败后再完成。
4. 完成操作校验请求对象身份，迟到的旧轮回调不会清除后来的新请求。

handler 不再直接维护 pending / in-flight 字段，也不自行编排清队列与哨兵入队顺序。

### 退出控制

| 操作 | 触发方式 | 效果 |
|------|----------|------|
| **Ctrl+C** | 终端 `onExit` handler | `requestExit('exit')` → 中止 SDK → 清理退出 |
| **双击空格** | 终端 `onSwitchToLocal` handler | `requestExit('switch')` → 切换到 Local |
| **RPC abort** | daemon 侧发送 abort RPC | 三档分派（`stopKind`，批次 A）：`'turn'` 只停本轮（含撤回两段式判定）；`'turn-queue'` 加 `interrupt({cancelQueued:true})` 清 CC 层队列；`'turn-queue-tasks'` 再遍历 `stopTask` 终止后台任务（`perTaskStopAffordance: true` 下点按不再连带后台） |
| **RPC switch** | daemon 侧发送 switch RPC | 切换到 Local 模式 |

## claudeRemote — SDK 集成

**文件**: `packages/session/src/claude/claudeRemote.ts`（720 行）

`claudeRemote` 是与 Claude Code SDK 交互的核心函数，通过 `query()` 驱动 Claude。内部维护**双循环**：`sdkOutputLoop`（消费 SDK 输出）和 `userInputLoop`（拉取用户输入，带 gated pump 门控）。

### daemon 待命进程接手

`sessionPrewarm.ts` 使用 SDK `prewarm()` 启动 Claude，等 daemon 发来创建编号和实际目录后，以空的消息流调用 `spare.claim()`。`claim()` 同步返回 Query；等待 `spare.claimed` 成功并核对目录、原生会话编号后，才请求 daemon 保存。保存后复用这条 Query 和输入流，既不重启 Claude，也不改首消息处理路径。`system/init` 是 Claude 的输出事件，不是创建保存回执。

Mobi 不为等待保存而阻塞 Claude 原生启动回调；会话未保存时只不向这条流交付 Web 首消息。Claude 自己的启动配置仍按原生行为执行。会话进程收到断连时用 SQLite 区分已提交与未提交，不能把查询失败等同于未提交。daemon 在线且明确返回专用的创建撤销码时，未确认归属的待命宿主可以退出；普通 409 不作撤销证明。

### 提前激活（2026-08-28）

startup 预热成功后**不等首条用户消息**即 attach query 并启动 `sdkOutputLoop`——首条消息等待窗口内的 SDK 旁路流量（Claude Code 原生跨会话消息等）从会话第一秒起被消费落库。配套语义：

- `LoopContext.hasInput`：init 仅在已有输入 push 时置 running=true（提前激活后启动 init 不代表 turn 运行，无 result 复位会令 web 永久显示「运行中」）；置位由 `markInputPushed` 在各 push 路径统一驱动
- `LoopContext.initialModel`：循环先于首条消息启动，模型名在 initial 处理后回填（stream_event 缺 model 时的快照兜底）
- 首条消息消费路径不变（`nextMessage` → `handleSpecialCommand` → push）；`userInputLoop` 在 initial 处理后才启动，避免双消费者竞争绕过首条特殊命令
- 预热失败通常等到首条消息再冷启动；rewind 截断轮保持串行、不提前激活。
- 普通恢复在本地检查发现无可用旧记录，或 `startup()` 在握手前明确报告 `resume_target_not_found` 时，改用一个新原生 ID。后者只在输入尚未交给 SDK 时重新预热一次；冷启动沿用已选定的新 ID，不重放已投递的消息。Mobi ID 与历史消息不变，连接新 Query 时写入 `resume-history-unavailable`。fork 和 rewind 不以新对话代替指定的旧记录。
- `config_file_invalid` 保留 SDK 的原始结果；只有这条结果已入发送队列且随后 SDK 抛出同类启动异常，才省略通用进程退出消息。日志与退出清理不变。
- 详见 `docs/superpowers/specs/2026-08-28-cross-session-visibility-design.md`

### 入站跨会话消息观测

SDK 进程内 hook（`sdkOptions.hooks.UserPromptSubmit`）把入站 prompt 直达 wrapper（`onInboundPrompt` → launcher `handleInboundPrompt`）：`parseInboundCrossSession`（`claude/utils/inboundCrossSession.ts`）按 `source` 字段 + `<cross-session-message>` 信封甄别后，经 `ApiSessionClient.sendInboundCrossSessionMessage` 落库为带 `meta.crossSession = { from }` 的 user 消息（web 端渲染「📨 来自 xxx」标签）。SDK `Options.settings` 内联 `{ crossSessionInbound: "accept" }` 防 headless 默认 hold 吞消息（remote 不落盘 settings 文件，见 ADR 0001）。

### 原生跨会话发送回执

`UserPromptSubmit` 也能观察到本会话发出消息后的投递通知，但不能把 hook 正文当来源证明。`claude/utils/crossSessionDelivery.ts` 只对符合通知格式的 prompt 异步扫原生记录尾窗，按 `session_id`、`prompt_id` 和正文核对同一行，再要求 `promptSource:system`、`rowSource:harness`、`turnOrigin:system`、`isMeta:true`。短窗口内未核实则不生成回执；不等待落盘才返回 hook，也不改投递或审批。仅将消息 ID 与状态上报给发送方会话。

### 执行流程

```mermaid
flowchart TB
    Start["claudeRemote"] --> Select["选恢复目标或新原生 ID"]
    Select --> Warmup["startup() 预热"]
    Warmup -->|普通恢复明确找不到旧记录| Fresh["改用新原生 ID 重试一次"]
    Fresh --> Outcome
    Warmup -->|其他结果| Outcome{"预热成功?"}
    Outcome -->|是| EarlyActivate["常规轮 attach query + 启动 sdkOutputLoop<br/>不等首条消息，旁路流量即时落库"]
    Outcome -->|否，常规轮| GetInitial
    EarlyActivate --> GetInitial["等首条消息<br/>nextMessage()"]

    GetInitial --> NoMsg{"无消息?"}
    NoMsg -->|是| Return1["finally 清理后返回"]
    NoMsg -->|否| CheckSpecial{"特殊命令?"}

    CheckSpecial -->|"/clear"| Clear["session.reset()<br/>onSessionReset()"]
    CheckSpecial -->|"/compact"| Compact["标记 compact 命令"]
    CheckSpecial -->|"正常消息"| PushMsg["推送初始消息到 messages<br/>（startup 失败时此处 fallback attach）"]
    PushMsg --> InputLoop["启动 userInputLoop<br/>与输出循环 Promise.race"]
    InputLoop --> Iterate["for await (message of response)"]

    Iterate --> OnMsg["onMessage(message)<br/>通知 Launcher"]
    Iterate --> SystemInit{"system init?"}
    SystemInit -->|是| WaitFile["等待会话文件写入磁盘<br/>onSessionFound(sessionId)"]
    Iterate --> Result{"result?"}
    Result -->|是| Thinking["updateThinking(false)"]
    Thinking --> OnReady["onReady()"]
    OnReady --> NextMsg["nextMessage()<br/>等待下一条消息"]
    NextMsg --> HasNext{"有下一条?"}
    HasNext -->|是| PushNext["推送到 messages<br/>SDK 继续迭代"]
    HasNext -->|否| End["messages.end()"]
```

### SDK Options 构建

```typescript
const sdkOptions: Options = {
    cwd: opts.path,
    resume: target.resume ?? undefined,
    mcpServers: opts.mcpServers,
    permissionMode: mode.permissionMode,
    model: mode.model,
    fallbackModel: mode.fallbackModel,
    systemPrompt: ...,           // 自定义系统提示词 + mobi 提示词
    allowedTools: [...],         // 合并 mode 和 mobi 工具（含 mcp__mobi-core__* / mcp__mobi-apps__* 预授权）
    disallowedTools: mode.disallowedTools,
    toolAliases: {               // web 工具替换（常驻注入）：模型 emit WebSearch/WebFetch
        WebSearch: 'mcp__mobi-core__web_search',   // → 执行层重定向到 mobi-core in-process 工具
        WebFetch: 'mcp__mobi-core__web_fetch',     // （见 src/webtools/）
    },
    canUseTool: canCallTool,     // 权限审批回调
    abortController,
    pathToClaudeCodeExecutable,
    settings: { crossSessionInbound: 'accept' },  // 内联对象（ADR 0001：remote 零临时文件）
    hooks: {                       // SDK 进程内 hook 回调
        UserPromptSubmit: [...],   // 入站跨会话消息观测
        SessionStart: [...],       // sessionId 绑定（守卫收口于 launcher 的 applySessionIdBinding）
                                   // + 缓存信号观测（resume/fork 时 buildCacheStatusFromSessionStart → onCacheStatus → reportCacheStatus，[cache-probe] 探针日志）
    },
    additionalDirectories: [blobsDir, ...(opts.additionalDirectories ?? [])],
}
```

热启动绑定工作区时，宿主在认领前沿用冷启动的附加目录筛选规则，把实际使用的工作区目录（包括空列表）随首次注册冻结到 `metadata.additionalDirectories`。恢复时同样使用这份列表；SDK 仍另外追加 Mobi 自身的目录。游离会话不因热启动而写入冻结列表。

### 消息流（PushableAsyncIterable）

`claudeRemote` 使用 `PushableAsyncIterable` 实现消息推送。采用**双循环架构**：`sdkOutputLoop` 消费 SDK 输出，`userInputLoop` 拉取用户输入。`userInputLoop` 带 **gated pump（门控泵 C-2）**：agent 运行时不 pull 消息（`isRunning()` 为 true 时先 `waitForIdle`），等 result（running 翻 false）才拉取，消息始终停留在 MessageQueue 中排队：

```
初始消息 → messages.push(userMessage)
    │
    SDK query({ prompt: messages })
    │
    ├── for await (message of response)
    │   ├── onMessage(message)           ← 通知 Launcher 处理
    │   ├── system init → onSessionFound
    │   ├── result → updateThinking(false) → resolveIdle → nextMessage()
    │   │   ├── gated pump 放行（agent idle）→ pull 一批
    │   │   ├── 有消息 → messages.push() ← SDK 自动继续
    │   │   └── 无消息 → messages.end()  ← SDK 结束迭代
    │   └── user → 检查 aborted tool_result
    │
    └── catch AbortError → 忽略
```

**门控效果**：用户在 agent 运行期间发送的消息（status='queued'）会排队悬浮在 Web 端，等 agent idle（result 到达）后才被真正拉取并送给 SDK，此时 CLI 通过 `onBatchConsumed` → `emitMessagesSubmitted`（内部走 `emitFacts` 统一出口，`messages-facts` 事件 pushed fact）通知 daemon 将这批消息的 `lifecycle` 推进为 `'pushed'`（`lifecycleAt` 落库）。

**command_lifecycle 帧拦截**：CC 对排队消息（push 时预设的 `command_uuid` = nativeId）发出 `command_lifecycle` 生命周期回执。`onMessage` 中纯函数 `commandLifecycleToFact`（`claudeRemote.ts`）把 started→processing、completed→done、cancelled/discarded/refused 直传（帧上可选 `terminal_reason` 原样透传进 fact），控制帧不 convert 不落库（分类层 discard 兜底），只取信号 `emitLifecycleFact`（`messages-facts` lifecycle fact）上报 daemon 终态推进。

### 用户 `!bash`

`!bash` 由会话宿主执行，不走模型 `Bash` 工具的审批通道。默认要求沙箱；依赖缺失、初始化或包装失败时，回报「命令未执行」，不启动子进程、不将命令转交模型。失败只影响该条命令，普通对话仍可继续。配置入口见 [会话侧配置](../../../../configuration.md#bash-本地-shell-隔离)。

已交给 Shell 的命令以超时、非零退出码或终止信号判定失败；`stderr` 本身不表示失败。通常 Web 工具回执和可选的 SDK 上下文注入共用这一结果；临时敏感信息专用命令在两处都分开保留 stdout、stderr 和宿主诊断。用户点「停止」时，宿主取消当前本机命令，而不是仅中断 SDK Query；沙箱准备尚未结束时不再启动命令。已运行的命令沿原沙箱执行链停止，宽限后不再等待仍未关闭的输出管道；回执显示「命令已停止」，不启动新的模型轮次。

## PermissionHandler — 工具权限审批

**文件**: `packages/session/src/claude/utils/permissionHandler.ts`（506 行）

Remote 模式下，Claude 的所有工具调用都需经过 `PermissionHandler` 审批。

### 架构

```mermaid
flowchart TB
    SDK["SDK canUseTool 回调"] --> Handler["handleToolCall()<br/>PermissionHandler"]

    Handler --> Auto{"自动审批?"}
    Auto -->|是| Allow["behavior: 'allow'"]
    Auto -->|否| Request["创建审批请求<br/>toolCalls.set(id, request)"]

    Request --> daemon["sendClaudeSessionMessage()<br/>发送审批请求到 daemon"]
    daemon --> WebUser["Web 用户审批"]
    WebUser -->|"approved / denied"| RPC["rpc-request: respond-to-permission"]
    RPC --> Respond["handlePermissionResponse()"]
    Respond -->|"approved"| Allow
    Respond -->|"denied"| Deny["behavior: 'deny'<br/>message: 原因"]

    Auto -->|"特殊工具"| Special["自动处理:<br/>exit_plan_mode → deny<br/>AskUserQuestion → approve"]
```

### 自动审批规则

| 工具 | 规则 | 说明 |
|------|------|------|
| `exit_plan_mode` / `ExitPlanMode` | 自动拒绝 | Plan mode 退出由 Mobi 控制 |
| `AskUserQuestion` | 自动允许 | 用户问题工具始终通过 |
| `request_user_input` | 自动允许 | 用户输入工具始终通过 |
| 已缓存允许的工具 | 自动允许 | 同一工具名 + 相同参数模式 |
| `allowedTools` 列表内 | 自动允许 | mode 中指定的允许工具 |
| Bash 命令 | 前缀/字面量匹配 | 已允许的 Bash 模式自动通过 |

### Bash 权限缓存

```typescript
// 允许的 Bash 字面量（如 "git status"）
allowedBashLiterals: Set<string>

// 允许的 Bash 前缀（如 "git " → 匹配所有 git 命令）
allowedBashPrefixes: Set<string>

// 允许的工具列表
allowedTools: string[]
```

## SDKToLogConverter — 消息格式转换

**文件**: `packages/session/src/claude/utils/sdkToLogConverter.ts`

将 Claude Code SDK 的 `SDKMessage` 转换为 daemon 可理解的日志格式：

```
SDKMessage (type: 'assistant')
    │
    ├── SDKToLogConverter.convert()
    │   ├── 提取 content blocks
    │   ├── 关联 parent_tool_use_id
    │   ├── 添加时间戳、sessionId、cwd
    │   └── 返回 LogMessage
    │
    └── OutgoingMessageQueue.enqueue(logMessage)
         └── sendClaudeSessionMessage() → daemon
```

### 消息类型映射

| SDK 类型 | 日志类型 | 说明 |
|----------|----------|------|
| `system` (init) | — | 不生成日志，仅触发 onSessionFound |
| `assistant` | `assistant` | Claude 的回复（含 tool_use） |
| `user` (tool_result) | `user` | 工具执行结果 |
| `result` | — | 不生成日志，标记完成 |

### Sidechain 消息处理

SDK 中的 `Task` 工具会创建 sidechain（子任务）。`SDKToLogConverter` 为每个 sidechain 的 prompt 生成虚拟 user message：

```
assistant (tool_use: Task, input.prompt)
    │
    └── convertSidechainUserMessage(toolCallId, prompt)
         └── { type: 'user', parent_tool_use_id: toolCallId, ... }
```

## OutgoingMessageQueue — 有序消息发送

**文件**: `packages/session/src/claude/utils/OutgoingMessageQueue.ts`（207 行）

确保发送到 daemon 的消息有序且完整。

### 工作原理

```mermaid
flowchart LR
    Input["enqueue(logMessage)"] --> Check{"有延迟?"}
    Check -->|否| Assign["分配递增 ID<br/>立即发送"]
    Check -->|是| Buffer["缓冲等待<br/>关联 toolCallIds"]

    Buffer --> Release["releaseToolCall(id)"]
    Release --> Flush["flush 缓冲消息<br/>按 ID 顺序发送"]
```

**延迟机制**：
- Assistant 消息包含 tool_use → 延迟 250ms（等待可能的 tool_result）
- tool_result 到达 → 立即释放关联的延迟消息
- 防止 tool_use 和 tool_result 在 daemon 侧顺序错乱

### 保序策略

```typescript
// 递增 ID 保证顺序
private nextId = 0

// 消息结构
{
    id: nextId++,          // 递增 ID
    message: logMessage,   // 日志内容
    delay: number | null,  // 延迟毫秒数
    toolCallIds: string[]  // 关联的 tool call IDs
}
```

## Plan Mode 特殊处理

`claudeRemoteLauncher` 将 `PermissionHandler` 的模式切换回调接到当前 Query。批准计划时先等待模式切换，再让 SDK 在同一轮继续；不拦截或改写 `ExitPlanMode` 的工具回执。审批细节见 [权限处理](permission.md#exitplanmode)。

## Ink UI

Remote 模式使用 Ink 渲染终端界面：

**组件**: `RemoteModeDisplay`（`packages/session/src/ui/ink/RemoteModeDisplay.tsx`）

```
┌──────────────────────────────────────┐
│ Mobi - Remote Mode                   │
│ Session: abc123                      │
│──────────────────────────────────────│
│ ═══════════════════════════════════  │ ← 分隔线（新会话开始）
│ Starting new Claude session...       │ ← 状态消息
│                                      │
│ [Claude 回复内容]                     │ ← formatClaudeMessageForInk
│                                      │
│ ● Thinking...                        │ ← 思考状态指示
│──────────────────────────────────────│
│ Ctrl+C: Exit  |  Space×2: Local Mode │ ← 操作提示
└──────────────────────────────────────┘
```

**仅在 DEBUG 模式下显示**（`process.env.DEBUG ? session.logPath : undefined`），生产环境不渲染 Ink UI。
