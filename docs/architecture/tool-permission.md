# 工具权限审批流

本文档描述当 Claude Agent SDK 调用工具需要用户授权时，请求如何到达 Web 端、用户操作后结果如何回传到 SDK 的完整链路。

四种场景共用同一套基础设施，但在审批结果处理上各有差异：

| 场景 | 核心差异 |
|------|----------|
| **普通工具** | allow/deny，`updatedInput` 原样透传 |
| **ExitPlanMode** | 批准时"欺骗" SDK：deny + 注入重启消息，实现中途切换权限模式 |
| **AskUserQuestion** | 批准时将用户答案注入 `updatedInput`，用权限通道传输数据 |
| **RequestUserInput** | 与 AskUserQuestion 类似，但使用独立的 `RequestUserInputFooter` 组件，支持不同的问题格式 |

---

## 基础设施

### 共享协议（Shared）

**AgentState** — `packages/shared/src/schemas.ts`

SDK 每次需要权限时，CLI 将请求存入 `AgentState.requests`：

```typescript
AgentState.requests: Record<toolCallId, {
    tool: string
    arguments: unknown
    createdAt: number
    sdkHints?: SDKUIHints  // SDK 提供的 UI 提示（标题、描述等，含 0.3.268 审批 hint：defaultToNo / suppressAlwaysAllowRule）
}>
```

**PermissionMode** — `packages/shared/src/modes.ts`

六种权限模式（自由度递增，auto 置顶）：`'auto'`（自动审批，智能放行常规、拦截危险）、`'default'`（逐次审批）、`'acceptEdits'`（自动允许编辑）、`'plan'`（规划模式，不允许编辑操作）、`'dontAsk'`（未预批准的一律拒绝、不弹窗）、`'bypassPermissions'`（跳过所有）。

**Socket.IO 事件** — `packages/shared/src/socket.ts`

| 事件 | 方向 | 用途 |
|------|------|------|
| `update-state` | CLI → daemon | 同步 `AgentState`（含 pending 权限请求） |
| `rpc-request` | daemon → CLI | 转发 Web 端的审批结果 |
| `rpc-register` / `rpc-unregister` | CLI → daemon | 注册/注销 RPC 方法 |

### CLI 端

**PermissionHandler** — `packages/session/src/claude/utils/permissionHandler.ts`

核心类，实现 SDK 的 `canUseTool` 回调。职责：

1. 检查白名单（`allowedTools`、`allowedBashPrefixes`）和权限模式 → 自动放行
2. 未命中 → 创建 pending Promise，阻塞 SDK
3. 收到 RPC 审批结果 → 转换为 `PermissionResult` → resolve Promise

**BasePermissionHandler** — `packages/session/src/modules/common/permission/BasePermissionHandler.ts`

抽象基类，提供：

- `pendingRequests` Map 管理
- `updateAgentState()` — 修改 `AgentState.requests` 并同步到 daemon
- RPC handler 注册 — 注册 `'permission'` 方法，接收审批结果

**SDK 接入点** — `packages/session/src/claude/claudeRemote.ts`

```typescript
// SDK 配置
canUseTool: async (toolName, input, options) => {
    return await opts.canCallTool(toolName, input, options)  // → PermissionHandler.handleToolCall
}
```

### daemon 端

**HTTP 路由** — `packages/daemon/src/web/routes/permissions.ts`

| 路由 | 用途 |
|------|------|
| `POST /sessions/:id/permissions/:requestId/approve` | 批准，可附带 `{ mode, allowTools, decision, answers }`；answers 值类型 `PermissionAnswers`（string/number/boolean/string[] + 嵌套格式，批次 C 为 elicitation 表单值放宽） |
| `POST /sessions/:id/permissions/:requestId/deny` | 拒绝，可附带 `{ decision, reason }` |

**RpcGateway** — `packages/daemon/src/sync/rpcGateway.ts`

通过 Socket.IO `rpc-request` 将审批结果转发到 CLI 端。查找 RpcRegistry 中注册的 CLI socket 发送。

**AgentState 同步** — `packages/daemon/src/socket/handlers/cli/sessionHandlers.ts`

CLI 发送 `update-state` 后，daemon 写入 SQLite（乐观锁），广播 `session-updated` SSE 事件。

### Web 端

**SSE 接收** — `packages/web/src/core/providers/SSEProvider.tsx`

收到 `session-updated` 事件后，更新 React Query 缓存中的 `session.agentState`。

**权限提取** — `packages/web/src/domain/chat/reducerTools.ts`

`getPermissions(agentState)` 遍历 `agentState.requests`，生成 pending 权限条目。

**UI 渲染** — `packages/web/src/features/chat/blocks/toolCallBlock.tsx`

`status === 'pending'` 时根据工具类型渲染对应 Footer：
- 普通工具 / ExitPlanMode → `PermissionFooter`
- AskUserQuestion → `AskUserQuestionFooter`

---

## 完整数据流

```mermaid
sequenceDiagram
    participant SDK as Agent SDK
    participant CLI as CLI PermissionHandler
    participant daemon as daemon
    participant Web as Web UI

    SDK->>CLI: canUseTool(toolName, input)
    Note over CLI: 检查白名单/权限模式
    alt 自动放行
        CLI-->>SDK: allow
    else 需要授权
        CLI->>CLI: 创建 pending Promise (阻塞 SDK)
        CLI->>daemon: Socket.IO 'update-state' (AgentState.requests[id])
        daemon->>daemon: 写入 SQLite (乐观锁)
        daemon->>Web: SSE 'session-updated'
        Web->>Web: 更新 React Query 缓存
        Web->>Web: 渲染授权 UI

        Note over Web: 用户点击 Allow / Deny
        Web->>daemon: POST approve / deny
        daemon->>CLI: Socket.IO 'rpc-request' (审批结果)
        CLI->>CLI: handlePermissionResponse → PermissionResult
        CLI->>CLI: resolve(pending Promise)
        CLI-->>SDK: PermissionResult
    end
```

---

## 场景一：普通工具

**触发**：SDK 调用 Bash、Edit、Write 等需要授权的工具。

**Web UI**：`PermissionFooter` — 提供「允许本次」、按 SDK 建议展示的授权范围和拒绝操作。文件编辑类工具的主操作「允许本次」不传权限模式；只有在次级入口明确选择「自动接受文件编辑」才传 `mode: 'acceptEdits'`。另有「带原因拒绝」入口（展开 textarea 输入原因，走 `denyWithFeedback` 带 reason；对齐 Claude Code CLI 的 reject-with-feedback）。

**输入区接力**：可预览的 `Edit` / `Write` 只在 `agentState.requests` 真实存在时由 `ComposerInfoPanel` 上方优先呈现。文件卡插入或收起时优先维持正在操作的审批控件在滚动区内的位置，输入框与草稿不重挂、不自动聚焦。若聊天尾泡此时本来就会显示「等待确认」，只隐藏它的重复提示；尾泡及可见的本轮耗时继续使用原计时实例，回复、静默、工具运行提示仍由聊天流原有口径控制。卡片随原请求消失而收起，不从批准或请求消失推断工具已经执行或成功。非文件审批、问答、队列与通知继续走原入口。

**会话内预览**：`FileApprovalCard` 从原待批请求读取内容；卡片路径和预览共用文件工具的目标路径解析。`Edit` 的 `replace_all: true` 表示替换同一文件内所有匹配，否则是单处替换；审批卡与预览都显示范围。对比只使用 `old_string` / `new_string`，行号相对于片段而不是文件。`FileProposalBody` 只把每侧不超过 200 行、两侧合计不超过 32 Ki UTF-16 码元的请求送入 `DiffView`；超预算时改为分别显示前后原文，长文本可分段阅读。`Write` 只显示拟写入文本。打开或关闭预览不发送审批结果；`AdaptiveDialog` 桌面使用共享对话框，移动端使用共享 BottomSheet，关闭后回到预览入口。

**SDK 0.3.268 审批 hint**（cli `handleToolCall` 透传到 `sdkHints`，web 据此调整弹窗形态）：
- `suppressAlwaysAllowRule: true` → 隐藏全部持久档（suggestion 档 / fallback 字面档 / Edit「全部允许」），只留「允许本次」+ 拒绝——该规则会超出本 ask 的授权范围
- `defaultToNo: true` → 拒绝升主位（danger 实心）、approve 降次要行，消除单键误批的视觉引导
- SDK suggestions 为空时的 fallback 档（Bash 命令字面 / 工具名进 mobi Set）文案为「允许此命令」而非「本次会话允许」——字面粒度换参数仍会再询问，文案不冒充会话级语义（pending.md #74）

**CLI 处理** — `permissionHandler.ts:handlePermissionResponse`

```typescript
response.approved
    ? {
        behavior: 'allow',
        updatedInput: pending.input,  // 原样透传
        updatedPermissions,            // 可选：白名单更新
    }
    : {
        behavior: 'deny',
        message: response.reason || 'The user doesn\'t want to proceed...',
    }
```

### reason 的传递

拒绝时用户填写的 reason（仅 ExitPlanMode 场景有输入框）：

| 链路 | 状态 |
|------|------|
| Web → daemon → CLI → SDK | 正常传递，作为 deny `message` 传给模型 |
| CLI 回传 Web 展示 | **丢失** — `PermissionsField` 类型未定义 `reason` 字段 |

---

## 场景二：ExitPlanMode

**触发**：模型在 plan mode 下完成规划，调用 `exit_plan_mode` 工具（携带 `plan` 参数）。

**Web UI**：`PermissionFooter` — 特殊四按钮（auto 为 primary）：
- 自动审批（`approveWithMode('auto')`，primary — 日常推荐档）
- 自动接受编辑（`approveWithMode('acceptEdits')`）
- 手动审批（`approveWithMode('default')`）
- 继续规划（deny，带反馈输入框）

隐藏了"本次会话允许"按钮。

### 批准时的"欺骗"机制

批准 plan 时，实际向 SDK 返回的是 **deny**：

```typescript
// 1. 向消息队列头部注入重启消息，携带新的权限模式
session.queue.unshift(PLAN_FAKE_RESTART, { permissionMode: response.mode })

// 2. 返回 deny（不是 allow）
pending.resolve({ behavior: 'deny', message: PLAN_FAKE_REJECT })
```

**原因**：SDK 不支持在 turn 中途切换权限模式。返回 deny 让 SDK 结束当前 turn，然后主循环从队列取出 `PLAN_FAKE_RESTART` 开启新 turn，此时权限模式已切换。

**UI 层面**：`claudeRemoteLauncher` 拦截 `PLAN_FAKE_REJECT` 的 tool_result，替换为 `"Plan approved"`（去掉 `is_error` 标记），所以用户看到的是正常的成功结果。

### 拒绝时

```typescript
// reason 作为 deny message 传给模型，模型继续规划
pending.resolve({ behavior: 'deny', message: response.reason || 'Plan rejected' })
```

---

## 场景三：AskUserQuestion

**触发**：模型调用 `AskUserQuestion` 工具，携带问题列表。

**Web UI**：`AskUserQuestionFooter` — 渲染选项列表（单选 radio / 多选 checkbox），支持"其他"自由输入；另提供「聊一聊」（Chat about this）按钮，单击不答题，直接 `deny` 带固定 seed 文案（`buildChatAboutThisReason` 构造，对齐 Claude Code CLI），引导 Claude 主动反问而非给出 dead-end。

**提交**：调用 `approve` API，传递 `{ answers: { "question text": ["选项A"] } }`。answers 的 key 是 question text（符合官方 SDK 要求），value 是 `string[]`（选项 label 数组）。

### 利用 updatedInput 注入答案

Web 端提交时 answers value 为 `string[]`，CLI 端 `buildAskUserQuestionUpdatedInput` 将其转换为 SDK 要求的 `string` 格式（单选取 `[0]`，多选 `join(', ')`）：

```typescript
// 「聊一聊」：用户带 reason（seed 文案）拒绝 → 透传成 deny message，
// 引导 Claude 主动反问（对齐 Claude Code CLI 的 Chat about this）。
const reason = response.reason?.trim()
if (reason) {
    pending.resolve({ behavior: 'deny', message: reason })
    return completion
}

const answers = response.answers ?? {}
if (Object.keys(answers).length === 0) {
    // 没选任何选项 → deny
    pending.resolve({ behavior: 'deny', message: 'No answers were provided.' })
} else {
    // 将 answers 注入原始 input，value 转为 string
    pending.resolve({
        behavior: 'allow',
        updatedInput: buildAskUserQuestionUpdatedInput(pending.input, answers)
    })
}
```

SDK 收到的最终工具输入变为：

```json
{
    "questions": [...],
    "answers": {
        "Which runtime to use?": "bun",
        "Which features to enable?": "auth, logging"
    }
}
```

**注意**：这里不看 `response.approved` 字段，而是看 `answers` 是否非空来决定 allow/deny。本质上是用权限拦截点做了数据注入。

---

## 场景四：RequestUserInput

**触发**：模型调用 `RequestUserInput` 工具，携带问题列表。

**Web UI**：`RequestUserInputFooter` — 独立的 Footer 组件，渲染问题输入 UI。

**处理方式**：与 AskUserQuestion 类似，审批时将用户答案注入 `updatedInput`，使用 `buildRequestUserInputUpdatedInput` 转换答案格式。CLI 端同样通过 `answers` 是否非空来决定 allow/deny。

**区别**：`RequestUserInput` 有独立的 Footer 组件（`RequestUserInputFooter`）和 View 组件（`RequestUserInputView`），支持与 AskUserQuestion 不同的问题格式和交互方式。

---

## 场景五：MCP Elicitation（批次 C）

**触发**：MCP 服务器主动发起 form elicitation（`Options.onElicitation` 回调，MCP 协议层用户输入请求——不是工具审批）。

**CLI 端**：`PermissionHandler.handleElicitation` —— `mode === 'url'` 一律 decline（授权链路留 pending #63）；form 模式校验 `requestedSchema`（object + properties）后以**合成 toolName `mcp_elicitation`** 走既有 pending 体系（D1：shared 协议零改动），pending id 用 control_request envelope 的 `requestId`；`serverName`/`message`/`requestedSchema` 放 `arguments`，`title`/`displayName`/`description` 走 `sdkHints`。响应回来后 `coerceElicitationContent` 按 schema 逐字段转型（number/boolean/enum）组 `ElicitResult.content`——**转型单点位在 handleElicitation 内**；abort/turn 重置经 `cancelPendingRequests` reject 统一转 `{ action: 'cancel' }`（不向 SDK 抛异常/null，fail-closed 契约）。

**Web UI**：`ElicitationFormCard` —— elicitation 没有 tool_use 消息，不进 reducer block 体系：`getPermissions` 与 `ToolInteractionPanel` 按 `isElicitationToolName` 过滤（防 ensureToolBlock 建幽灵工具块），由 `ComposerInfoPanel` 内的请求区直接消费 `agentState.requests` 渲染表单卡片（composer 面板区域）。表单按 schema 字段类型映射：string→Input（enum→Select）、number→InputNumber、boolean→Switch；提交走既有 approve API 的 answers 通道（值含 number/boolean）。

**生命周期**：与工具审批一致——已决即从 `requests` 移除、卡片消失、不落档历史；刷新/重连后由 agentState.requests 首拉恢复。

---

## 关键文件索引

| 层 | 文件 | 职责 |
|---|---|---|
| **Shared** | `packages/shared/src/schemas.ts` | AgentState、AgentStateRequest、SDKUIHints Schema |
| **Shared** | `packages/shared/src/modes.ts` | PermissionMode 枚举 |
| **Shared** | `packages/shared/src/socket.ts` | Socket.IO 事件类型定义 |
| **CLI** | `packages/session/src/claude/utils/permissionHandler.ts` | 核心权限处理器，四种场景的审批结果处理 |
| **CLI** | `packages/session/src/modules/common/permission/BasePermissionHandler.ts` | 抽象基类：pending 管理、RPC 注册、agentState 同步 |
| **CLI** | `packages/session/src/claude/claudeRemoteLauncher.ts` | SDK 接入、PLAN_FAKE_REJECT 拦截 |
| **CLI** | `packages/session/src/claude/claudeRemote.ts` | SDK `canUseTool` 配置 |
| **CLI** | `packages/session/src/api/apiSession.ts` | `updateAgentState()` Socket.IO 同步 |
| **CLI** | `packages/node-core/src/rpc/RpcHandlerManager.ts` | RPC 方法注册与分发 |
| **CLI** | `packages/node-core/src/claudeSdk/prompts.ts` | PLAN_FAKE_REJECT / PLAN_FAKE_RESTART 常量 |
| **daemon** | `packages/daemon/src/web/routes/permissions.ts` | approve / deny HTTP 路由 |
| **daemon** | `packages/daemon/src/sync/rpcGateway.ts` | RPC 调用 CLI |
| **daemon** | `packages/daemon/src/sync/syncEngine.ts` | 中间层，委托 rpcGateway |
| **daemon** | `packages/daemon/src/socket/handlers/cli/sessionHandlers.ts` | 处理 `update-state`，广播 SSE |
| **daemon** | `packages/daemon/src/socket/handlers/cli/rpcHandlers.ts` | 处理 `rpc-register` |
| **Web** | `packages/web/src/core/data/api/client.ts` | API 客户端：approve / deny |
| **Web** | `packages/web/src/core/providers/SSEProvider.tsx` | SSE 接收，更新 session 缓存 |
| **Web** | `packages/web/src/domain/chat/reducerTools.ts` | 从 agentState 提取权限映射 |
| **Web** | `packages/web/src/features/chat/tool-card/PermissionFooter.tsx` | 通用授权 UI + ExitPlanMode 特殊按钮 |
| **Web** | `packages/web/src/features/chat/tool-card/AskUserQuestionFooter.tsx` | AskUserQuestion 选项 UI |
| **Web** | `packages/web/src/features/chat/tool-card/RequestUserInputFooter.tsx` | RequestUserInput 输入 UI |
| **Web** | `packages/web/src/features/chat/blocks/toolCallBlock.tsx` | 工具调用块，判断 pending 状态渲染 Footer |
| **Web** | `packages/web/src/features/composer/ElicitationFormCard.tsx` | MCP elicitation 表单卡片（场景五，schema 四类型映射） |
| **Web** | `packages/web/src/pages/session/ComposerInfoPanel.tsx` | elicitation 请求区挂载（过滤 + 渲染，直接消费 agentState.requests） |
| **测试** | `packages/cli/tests/fixtures/elicitation-mcp/server.ts` | E2E 测试 MCP（trigger_elicitation 工具，响应回显断言闭环） |
