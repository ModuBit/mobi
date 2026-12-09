# Mobi 的 Claude Agent SDK 能力审计与升级记录

**当前审计基线：Agent SDK `0.3.337` / 随包 Claude Code `2.1.337`（2026-12-07）。** 本文合并了原 `0.3.218` 使用审计（2026-07-29 初稿）和 `0.3.323–0.3.337` 升级报告。旧审计的结论按当前代码重新归类；找不到充分证据的保留为待核实，不沿用「尚未接入」的旧判断。

- [当前接入面](#当前接入面)：Mobi 现在怎么用 SDK。
- [旧审计补充观察](#旧审计补充观察)：既有接入的补充说明。本轮候选和裁决只在[上游建议台账](../upstream-suggestions.md#2026-12-07-升级挖掘与能力追溯)维护。
- [0.3.323–0.3.337 升级记录](#upgrade-0-3-337)：逐版变化、兼容处理和回归证据。

上游资料见 [官方文档索引](README.md)、[Agent SDK changelog](https://github.com/anthropics/claude-agent-sdk-typescript/blob/main/CHANGELOG.md) 和 [Claude Code releases](https://github.com/anthropics/claude-code/releases)。Agent SDK API、随包 Claude Code 的执行行为、Messages API 是不同接入面；一边发布不代表另一边已可用。

## 当前接入面

| 接入面 | Mobi 当前用法 | 代码或证据 |
|---|---|---|
| 启动与流式输入 | `startup()` 预热后接入 Query，另有 `query()` 路径；输入用 `PushableAsyncIterable`，与输出循环解耦。消息进入 Mobi 队列、推给 SDK、获原生 ack 是三个不同阶段。运行中的插话由宿主推入流，不单列为 SDK API。 | [`claudeRemote.ts`](../../packages/session/src/claude/claudeRemote.ts) |
| 流式输出 | `includePartialMessages` 开启；组装共享 `message.id` 的 partial，区分主会话和子代理，持续发布快照；生命周期与持久化由 Mobi 接管。`agentProgressSummaries`、`forwardSubagentText` 已开启，不再是候选功能。 | [`claudeRemote.ts`](../../packages/session/src/claude/claudeRemote.ts)、[`assistantPartialAssembler.ts`](../../packages/session/src/claude/utils/assistantPartialAssembler.ts) |
| 配置与在线控制 | Query 接工作目录、模型、权限、effort、fallback、附加目录、设置来源、子进程 env 及解析出的 CLI。运行时设置走 Query 控制；`setPermissionMode` 等待结果但不消费新版回执。 | [`claudeRemote.ts`](../../packages/session/src/claude/claudeRemote.ts)、[`runClaude.ts`](../../packages/session/src/claude/runClaude.ts) |
| 权限与用户交互 | `canUseTool` 处理允许、拒绝及 SDK 授权建议；分别接问答和 `ExitPlanMode`。Plan 批准先等模式切换，再在同一轮继续。MCP `onElicitation` 的表单进入审批链，URL 请求目前走拒绝兜底，不等同于 MCP OAuth 管理流程。 | [工具权限审批流](../architecture/tool-permission.md)、[`permissionHandler.ts`](../../packages/session/src/claude/utils/permissionHandler.ts)、[`claudeRemote.ts`](../../packages/session/src/claude/claudeRemote.ts) |
| Hooks 与提示词 | 只有 SDK 托管路径；`SessionStart` 走进程内 `Options.hooks`，用于原生 ID 和缓存信号，`UserPromptSubmit` 用于观察入站消息。旧 local HTTP hook server 和临时设置投递方案已退场。提示词用 `claude_code` preset + append，开启 snapshot；自定义内容不再整段替换 preset。 | [ADR 0013](../adr/0013-tui-continuation-via-fork.md)、[`claudeRemote.ts`](../../packages/session/src/claude/claudeRemote.ts) |
| MCP、插件与元数据 | 内置 `mobi-core` / `mobi-apps` 走进程内 MCP；保留第三方配置、连接与 OAuth。Tool Search 按需加载；Web 搜索/抓取通过 `toolAliases` 重定向。内置插件随宿主装配；`initializationResult()` 用于能力发现。 | [`claudeRemote.ts`](../../packages/session/src/claude/claudeRemote.ts)、[`featureFlags.ts`](../../packages/session/src/claude/featureFlags.ts)、[`bundledPlugins.ts`](../../packages/node-core/src/runtime/bundledPlugins.ts) |
| 恢复、回退、分叉与打断 | `resume`、`resumeSessionAt`、`forkSession` 与 checkpoint 已接产品；「仅回退对话」和「恢复代码并回退」都已实测。主动停止走现有的 Query 中断和宿主任务状态；`Interrupt` hook 只记录 Claude Code 的归因日志，不参与控制。 | [`claudeRemote.ts`](../../packages/session/src/claude/claudeRemote.ts)、本次[回归记录](#升级验证) |
| 输入建议与上下文用量 | `promptSuggestions` 已启用。轮内从已有 assistant usage 派生上下文水位；启动和正常轮次收尾另读 `getContextUsage({ detail: 'summary' })`，不在轮内轮询。 | [`claudeRemote.ts`](../../packages/session/src/claude/claudeRemote.ts)、[`contextUsageTracker.ts`](../../packages/session/src/claude/contextUsageTracker.ts)、[`claudeRemoteLauncher.ts`](../../packages/session/src/claude/claudeRemoteLauncher.ts) |
| 特殊命令 | `/clear` 和 `/compact` 有宿主编排；`!bash` 由 Mobi 本地执行，独立沙箱包装，可将输出注入上下文。它不是模型自发的 `Bash`，两条路径不可互推权限或沙箱状态。 | [`claudeRemote.ts`](../../packages/session/src/claude/claudeRemote.ts) |

## 旧审计补充观察

以下保留旧审计的接入现状和未核实项，不作为本轮候选清单。新增能力的评估和裁决以[上游建议台账](../upstream-suggestions.md#2026-12-07-升级挖掘与能力追溯)为准。

| 能力 | 当前状态与依据 | 补充说明 |
|---|---|---|
| 权限规则持久化/失败提示 | **规则已用，SDK 单轨待验证**：[`PermissionHandler`](../../packages/session/src/claude/utils/permissionHandler.ts#L302) 同时向 SDK 回传 `updatedPermissions`，并在宿主内存中保留工具名、Bash 字面或前缀规则。新版增加失败信息，不等于 SDK 单轨已能替代兜底。 | 用真实工具验证同轮、跨轮、重启后的规则作用域，再决定是否撤本地兜底或展示持久化失败。 |
| SDK 启动错误日志 | **历史改进项**：旧审计定位过「错误到达前端，但 debug 不落盘」的问题，并记载终态日志已提级。 | 保留为诊断经验，不把历史问题当成本次新发现；后续以真实失败、持久日志和 UI 三处核对。 |
| `SessionStart.source` / `transcript_path` | **部分使用**：`source` 已用于缓存信号观测；`transcript_path` 能否在全部路径替代本地定位，本次不下结论。 | 旧审计的 HTTP → 进程内 hook 迁移已完成；剩余价值是提高 transcript 定位准确性和解释恢复来源。 |
| `includeHookEvents` / `PreSkillShellCommand` | **待评估**：已装配进程内 hooks，不等于已把 hook 生命周期或技能内联命令审核接成 Web 能力。 | 分别审计可见性和执行前控制；不要以全量展示 hook 活动替代更有用的异常信号。 |
| `onElicitation` / `onUserDialog` | **分别处理**：已接 MCP 表单，URL 分支未接；[主会话](../../packages/session/src/claude/claudeRemote.ts#L1304)未注册 `onUserDialog` 或 `supportedDialogKinds`。 | 补 URL 交互或拒绝回退对话框可能改善失败体验，两项的权限归属和入口不同。 |
| 任务清单（`TodoWrite` / Task 工具） | **已用**：[daemon](../../packages/daemon/src/sync/sessionMessageRuntimeProjector.ts#L186)从 `TodoWrite` 工具入参更新 `runtimeState.todos`，Web 会话[消费该清单](../../packages/web/src/pages/session/ChatContainer.tsx#L378)；宿主也为新模型保底注入任务工具。 | 旧审计的「清单面板空转」不再成立；继续核对任务工具、运行时状态与 Web 呈现是否一致。 |
| 成本/用量（`result` / `usage_EXPERIMENTAL`） | **部分接入**：[`result.total_cost_usd`](../../packages/session/src/claude/utils/contextUsageCalc.ts#L122)进入 `contextUsage.costUsd`；Web 常规界面展示上下文水位、[轮次用量和缓存明细](../../packages/web/src/features/chat/TurnResultMeta.tsx#L87)，未展示会话累计美元。 | 可在现有数据上评估费用展示；先区分估算、已计价和未报告，不重复造账。 |
| `skills`、`reloadSkills()` / `supportedCommands()` | **管理已用，热加载部分接通**：[技能管理](../../packages/daemon/src/web/routes/skills.ts#L131)写入对应归属层；会话通过 [`supportedCommands()`](../../packages/node-core/src/claudeSdk/capabilityCatalog.ts#L90)读目录，收到变更信号或观察到原生 reload 命令刷新。未找到主会话直接调用 `Query.reloadSkills()` 或传 `Options.skills`。 | 管理页写盘、刷新目录和当前 Query 真正重载是三件事，先核对生效时点再提改造。 |
| `sandbox`（模型发起的 Bash） | **Mobi 未主动配置 `Options.sandbox`**：[主 Query](../../packages/session/src/claude/claudeRemote.ts#L1273)会加载用户/项目/本地设置，不能据此断言实际会话无沙箱；已实测的是 Mobi 自己的 `!bash` 包装器。 | 若要统一隔离策略，先验证权限、平台依赖、失败行为与既有设置的关系。 |
| 1M 上下文 | **按模型与 provider 核实**：旧审计里的 `context-1m-2025-08-07` 是历史候选，不能当作今天的启用方式。 | 区分模型最大窗口、实际可用窗口和提前压缩阈值，不凭旧 beta 名称加开关。 |
| `enableFileCheckpointing` / `rewindFiles()`、`forkSession` | **已用并验证**：Web 两种回退、分叉锚点和子会话上下文均有回归证据。 | 从引入候选移除，只保留兼容性和交互问题跟踪。 |
| `promptSuggestions` / `forwardSubagentText` | **已用**：`claudeRemote.ts` 已开启，旧建议不再立项。 | 继续按消息量、呈现和持久化质量判断，不重复接入。 |
| `getContextUsage()` | **仅在启动和正常轮次收尾读取 `summary`**：中断或手动压缩的轮次不走正常收尾探针。按 [SDK 参考](https://code.claude.com/docs/en/agent-sdk/typescript.md)，`summary` 使用上次用量和本地估算，不发送 token-count API 请求。 | 旧实测的额外 API 请求来自完整探针，不能外推到 `summary`；不恢复逐消息调用。 |
| `maxTurns` / `maxBudgetUsd` / `taskBudget` | **旧候选，接入和接口稳定性待核**。 | 分别评估轮次/资金护栏与模型的 token 节奏提示，不把 advisory budget 当作硬上限。 |
| `toolAliases` / `setMcpPermissionModeOverride` | **前者已用、后者待验证**。Web 工具别名已用于 Mobi 自有路由。 | 按 MCP server 收紧权限与工具改名是不同需求；前者不证明现有权限粒度足够。 |
| `reinitialize()` / `seedReadState` | **旧候选，待核**。 | 分别核实能否改善握手恢复、读状态补种；不能用 SDK API 名称推断 Mobi 当前恢复路径需要替换。 |
| `plugins` / `sessionStore` | **前者已用于内置插件；后者为旧候选，待核**。 | 外部存储镜像与现有 SQLite/原生 transcript 的责任不同；先明确持久化需求再决定是否接。 |
| `outputFormat` / `excludeDynamicSections` | **旧候选，待核**。 | 前者适用有固定产物结构的子流程，不建议全局套到聊天；后者先确认缓存瓶颈和 SDK/版本支持，不假设能提高现有命中率。 |

### Code Mode 技术背景

[官方使用文档](https://code.claude.com/docs/en/code-mode.md)说明，开启后 Claude 可用本地 `REPL` 运行生成的 JavaScript，在一段脚本里串并行调用工具、按结果分支和筛选，只把必要输出交还给模型。它不是用脚本调度子代理的 Workflow，也不是 Messages API 在服务端容器里执行的 [Programmatic Tool Calling](https://platform.claude.com/docs/en/agents-and-tools/tool-use/programmatic-tool-calling)。同模式恢复和 Auto 对脚本的审批也不能套用普通工具调用的结论。接入状态与验证结论见[上游建议台账](../upstream-suggestions.md#执行效率与任务控制)。

### 落地前的核实规则

- 对照官方文档和安装包，复核接口签名、默认值、模型/provider 限制与实验状态。仅因不推荐接入，不能从清单隐藏该能力。
- 流式、权限、hook、恢复等运行时能力，以隔离环境中的真实 SDK/CLI 和产品链路为准，不把类型通过、启动成功或回环探针当成真实在线支持。
- 评估输出上墙时先确认 Mobi 有没有使用该能力的其他路径，特别是 SDK 默认、Mobi 显式启用、平台已有呈现三者。

<a id="upgrade-0-3-337"></a>

## 0.3.323–0.3.337 升级记录

本次锁定 **0.3.337 / 2.1.337**；原基线是 **0.3.328 / 2.1.328**。`0.3.323–0.3.327` 是当前版本以前的五个已发布版本，`0.3.328` 是基线，`0.3.329–0.3.337` 才是本次新跨过的九版。发布记录和 npm latest、Agent SDK `claudeCodeVersion` 交叉核对；`0.3.324` 只查到 SDK parity 说明，不推断单独的 CLI 改动。

### 已在原基线中的版本

| Agent SDK | 变化与 Mobi 影响 |
|---|---|
| 0.3.323 | 长 hook 开始发 `tool_progress`，修 SessionStart 首消息丢初始化选项、fork/读取的 compaction 边界及 MCP 移除重加卡认证。`PreToolUse` 已放行但权限检查异常时回到 `canUseTool` 或拒绝。[随包 Claude Code 2.1.323](https://github.com/anthropics/claude-code/releases/tag/v2.1.323) 首发实验性 Code Mode；版本已进入基线，不代表 Mobi 已启用。 |
| 0.3.324 | SDK 仅标注与 Claude Code 同步；对应独立 CLI notes 未查到。 |
| 0.3.325 | 新增归档 API，忙时拒绝 reload，hook 无 verdict 给提示，修 SDK MCP deny。sandboxed Bash 不再隐式自动批准；`applyFlagSettings` 原子拒绝非法值。Mobi 既有归档入口与权限策略不因此改变。 |
| 0.3.326 | 新增 MCP `initialize` 下发方式；修启动 hook、空回复的 `resumeSessionAt`、移除运行中 MCP 后的调用。首次 reconnect 修法使用字符串请求 ID。 |
| 0.3.327 | 回撤上述 reconnect 修法，请求 ID 还原数字；拒绝不可序列化启动参数与非数组 hooks；agent 自身 `mcpServers` 的 SDK server 弃用，Mobi 的顶层装配不在弃用面。 |
| 0.3.328 | `mcp_tool` hook 支持失败阻断，新增禁用 deferred tool 恢复的环境变量，修 inline agent 优先级及打断后误报任务；`PermissionRequest` 重写命令按重写后的命令授权，`canUseTool` 接口未改。 |

### 本次新跨过的版本

| Agent SDK | 变化与 Mobi 影响 |
|---|---|
| 0.3.329 | reload 清掉禁用/卸载插件遗留 MCP；修长会话 replay、握手内存及 rewind 与消息并发。CLI 同期修清 OAuth 后刷 token 又登入的竞态。Mobi 自有管理 API 与 OAuth Query 增补声明仍保留。 |
| 0.3.330 | 用新的数字 ID 分配修 MCP reconnect 结果丢失或错投；修 `continue` 下 Bash env 和 fast mode 初值。非法 JSON settings 明确报错，设置未应用给警告；需区分用户配置错误和 SDK 启动失败。 |
| 0.3.331 | Write/Edit 回执反映 `updatedInput`，修禁用 checkpoint 及恢复文件失败时的 rewind；修大型 `listSessions()`，前台 subagent result 补 `output_file`。Mobi 不因此扩大 rewind 的准入条件。 |
| 0.3.332 | `setPermissionMode` 返回控制回执，Mobi 原 `Promise<void>` 编译失败，已在调用边界 await 后丢弃回执、保留拒绝传播。新增 `PreSkillShellCommand` / `rewritten_by_plugin`，auto mode 调整某些插话的用户来源识别；合成输入不能按真人输入处理。CLI 同期涉及 MCP skills beta、长 hook/MCP 输出与 SSE 重连，并修 Agent SDK 和 `claude -p` 的 Code Mode 会话在脚本执行中被停止后，恢复可能丢失最后一条回复。 |
| 0.3.333 | 外部 MCP 下发默认改 `initialize`；新增 `tool_progress.description` 和持久化权限规则失败信息，修 Bun 下子代理历史/fork 与并行结果。Mobi 默认走新版；如用 `MOBI_CLAUDE_PATH` 指向早于 2.1.326 的 CLI，升级该 CLI 或撤销覆盖，勿假定仍兼容。 |
| 0.3.334 | 修进程内 MCP 同 ID 请求互相提前结束；新增结构化启动失败原因和 shell 任务耗时。部分 1M 模型的 auto-compaction 改为约 400K（分批，第三方路径已有），不能据此改写 Mobi 的上下文容量判据。另修动态 prompt 缓存边界和 CLI 输出超限后压缩。 |
| 0.3.335 | 新 `Interrupt` hook 注明来源、原因和可选入口；SDK `interrupt()` 也可能被归为 `user`。usage 多了精度信息，Agent tool result 不再前置工具清单；PDF Read 页图从工具结果或同步等完的 PostToolUse 取，不再依赖事后扫描 `file.outputDir`。Mobi 的浏览器 PDF worker 是独立链路。 |
| 0.3.336 | 权限判断新增 `config` 来源，后台 agent 失败保留正文；CLI 修刚发即停时用户消息丢失及 HTTP MCP 工具发现延迟。Mobi 本地受理与原生 ack 仍不能混为一谈。 |
| 0.3.337 | 恢复时关闭遗留任务新增 `unfinished_at_resume`，视任务类型带 `task_type`；原生 transcript 多 `api-request-route` 且 fork 复制；auto mode 未检查动作可能出错并 throw；修输出前打断 follow-up 时的 replay 回显，rewind 失败文案去前缀。CLI 另修 fork 后 `/loop` 与 2.1.333 工具列表启动回归。 |

### 接入与依赖兼容性

- **MCP**：`0.3.326` 初修 reconnect、`0.3.327` 撤回、`0.3.330` 重修、`0.3.333` 切默认下发、`0.3.334` 修进程内碰撞。Mobi 顶层 `mcpServers` 的形状仍有效。`mcp_servers_applied` 只说明 CLI 收到配置，不表示已连通；`initialize` 下发的配置不会自动被 Claude Code 自己拉起的子会话继承。不把 `argv` 设为全局回退，否则外部 MCP 的 env/headers 会出现在命令行。
- **权限**：`packages/session/src/claude/types.ts` 允许 Query 返回控制回执，实时配置和审批继续等待调用完成，不将回执变成产品状态。Plan 实际模式、合成输入来源与 Auto 拒绝分别看待。
- **流式与恢复**：本区间未见 assistant partial 装配契约变更；继续由 `assistantPartialAssembler.ts` 装配。原生 echo/ack 与 `sessionMessageFactsProcessor.ts` 的数据库/SSE 补写是独立责任。回退、恢复、分叉需要分别验收。
- **API SDK**：`1.3.0 → 1.17.0`，另复核 `0.136.0`、`0.137.0`、`1.0.0`、`1.1.0`、`1.2.0`。API 日期迁移 `2026-10-21` 已在 `1.0.0` 生效；Mobi 直接消费为 `ContentBlockParam` type-only，不把该包的流式、重试或 Managed Agents 更新算成会话收益。
- **Sandbox runtime**：`0.0.81 → 0.0.83`，另看 `0.0.76–0.0.80`。新增重点是 Windows MXC/配置与 SOCKS/可选 MITM；Mobi 当前不配置这些能力，不能以无沙箱降级代替实测。
- **未上最新版的依赖**：TypeScript `6.0.3`（`typescript-eslint 8.74.0` peer 上限 `<6.1.0`）、Marked `16.4.2`（与 XMarkdown 2.10.0 共用同代扩展接口）、Tavily `1.0.0`（1.1.0 的可选 `import("kerberos")` 使 macOS 单文件编译失败；1.0.0 复编通过）。
- **补丁与套件**：撤掉 XMarkdown 2.9.0 补丁，仍显式启用 `streaming.incremental`；Ant Design X 2.10.0 仍能引入全量 Prism，因此迁移补丁，生产 `esm-*` 两个相关 chunk 均小于 1 KB，未重现约 609 KB 的全量 chunk。React-PDF 与 worker 同锁 `pdfjs-dist 6.5.438`；TipTap/ProseMirror 未拆套，`prosemirror-view` 仍为 `1.42.9`。OpenUI 生成物已同步；实际 Zustand `5.1.0` 超出 headless 声明的 `^4.5.5`，冒烟不代表全面兼容。

### 升级验证

以下是本次升级已取得的证据，不是合并文档时重新执行的测试。

- **自动门禁**：根 manifest/lock 变更触发六包全量，**8,944 通过、11 跳过**；全仓 typecheck、ESLint 零警告、lint:deps 和冻结安装通过。Web 全套最终用 `bun run test:web --maxWorkers=2 --testTimeout=45000`，4,410 通过、1 跳过；默认并发首轮有 CSSOM/时钟断言失败及超时，未记作通过。八个 Web 文件定向复跑 130/130。
- **源码态浏览器**：临时 HOME、回环地址模型桩、真实 SDK/CLI。UI 登录、建工作区、发消息；桌面/移动视口确认 Markdown 高亮和 OpenUI。SQLite 同时有 assistant thinking 与 text，刷新能展开 thinking；真实 PDF worker 同时渲染 canvas 与文本层。
- **编译态与 Hindsight**：macOS ARM64 `build:exe` 产物在独立 HOME 通过 `smoke.sh --binary`，transcript 确认 2.1.337、assistant 文本和 `api-request-route`，两个技能都被释放。Hindsight `0.8.2 → 0.9.1` 的七个 dist 与发布包逐字节相同，三个 hook 与超时不变；假服务 E2E 22/22，覆盖挂载、请求/token、配置分档与新旧会话设置隔离，不代表真实 retain/recall。
- **SDK 基础探针**：`setPermissionMode('default')` 返回 `{ mode: 'default' }`；进程内 MCP、外部 stdio 各一次调用回传。stdio 的 `mcp_servers_applied: true` 与 `pending` 可以同时成立，待 `connected` 后才调用。探针关闭了 deferred tool search，不代替默认发现路径或 Web Plan 审批验证。
- **Sandbox runtime**：macOS 上通过 Mobi 包装器实测：命令确实包裹，允许写入成功，禁止写入返回 `Operation not permitted` 且未创建文件。未测联网规则、SOCKS/MITM、Windows MXC。
- **Web Plan 与 Auto**：Plan 批准后同轮继续，手动审批档的 `Write` 再询问，自动接受编辑档不询问；核对文件内容、回执、SQLite 权限模式，桌面与移动视口均走查。独立 Auto 探针中，明确拒绝只挡工具，整轮可正常结束；`no_verdict` / `no_check_in_session` 是 `subtype: "success"` 但 `is_error: true`，随后 SDK 抛 `error_result`。**后续 Mobi 对照**（同版 SDK/CLI、桌面集成入口、隔离分类器桩）：明确拒绝和 `no_verdict` 均生成按 `tool_use_id` 关联的 `system:permission_denied` 和失败工具回执，原生及 SQLite 的 `result.is_error` 均为 `false`，只有未审查样本有 `permission_denials[].auto_mode_unchecked`。两组都未写文件；接入前的 Web 对照中，两组均显示正常回复与红色工具行，只在展开工具或进入详情后看见不同英文原因，刷新保留，没有回合异常卡。二进制对桌面集成入口的流式输出跳过未审查动作升级整轮错误的分支。未验证真实分类器判定质量、Web 上其他未审查原因或真的带 `is_error: true` 的样本。
- **设置跳过与 Hook 无结论**：隔离 Web 使用同版 SDK/CLI。项目本地 `permissions.allow` 中的非字符串值被跳过，同文件 `SessionStart` 的临时文件标记仍写成；Mobi 正常回复，原生帧与 SQLite 都没有 `settings_not_in_effect`，页头和刷新后的历史都无此诊断。独立 SDK 只换入口对照：`claude-desktop-3p` 不发，`sdk-ts` 发 `warning`，正文点明文件与跳过的 `permissions.allow`，两组都正常结束。另一个会话中，`PreToolUse` 超时后原生及落库的 `hook_no_verdict` 含 `hook_event`、`tool_use_id`、`timed_out: true`，不阻断继续；Web 实时页头显示原文，刷新不再显示，工具行和回复仍在。超时后仍由正常审批挡住写入，点「仅允许本次」后临时文件才复制，工具与整轮均成功。未实测组织 Hook 与 MCP `onFailure`。
- **模型窗口与自动压缩摘要**：真实 SDK 0.3.337 / CLI 2.1.337、Mobi 桌面集成入口、Opus 5.5，四个 Web 会话的回环模型只提供受控用量，未修改 CLI 控制回执或数据库。两条默认路径启动摘要均为 `rawMaxTokens=1000000`、`autoCompactThreshold=967000`、`autocompactSource=model-default`；首轮结束后轻载变为 `400000/367000`（`experiment`），高负载变为 `581572/548572`（`experiment`，`autoWindow=400000`，`loadRaise` 记录从 `400000` 到 `581572`）。显式窗口为 `550000/517000`（`env`）；关闭自动压缩时摘要为 `1000000`、`isAutoCompactEnabled=false`、无阈值。四组 `result.modelUsage` 的模型窗口均为 1M；SQLite `contextUsage` 和浏览器百分比、详情数值与该轮摘要对账一致。回环只收到四次生成请求，无 token-count 请求。未触发实际压缩，未验证在线分批策略。
- **休眠、恢复与分叉**：Web 手动休眠后发消息唤醒，保留原生会话 ID，模型桩请求确认历史回带。历史锚点分叉后子会话使用新原生 ID，只带锚点前保留内容及新消息；子 transcript 可见 `api-request-route`，未用帧数量证明具体复制来源。
- **回退与打断**：「仅回退对话」保留前缀、软删后缀并回填；首次落定曾短暂见旧回复，刷新消失，新回合上下文不带已回退回复，未对照旧 SDK 归因。「恢复代码并回退」实测把先经审批创建的临时文件移除，对话后缀软删，未刷新可见旧回复消失、回填和分隔线。首块后停止落库 `aborted_streaming`，刷新仍有截断提示，下一轮可续聊；请求发出但首 token 前停止时，唯一用户行已获原生 ack，标记 `cancelled`，不重复、不撤回。未覆盖更早尚未提交给 SDK 的窗口。
- **外部 MCP 重连和 OAuth**：回环探针 10/10。HTTP GET 流断开可重开，服务端丢 session 后下一次调用触发重建；旧版 SSE 能空闲自动重建；两种传输均验证显式重连与真实工具回包。Mobi OAuth 回调及手动粘贴均完成 PKCE S256 换证，新 CLI 带有效 Bearer 调用工具，清除授权回 `needs-auth`；错误 state/code、拒绝、未知或重复回调均未完成登录。
- **其余未覆盖**：Code Mode、真实云模型和 Hindsight retain/recall、第三方实网 OAuth、整套 OAuth daemon/Web UI 与 macOS Keychain、SSE OAuth 和 `Last-Event-ID` 补播、外部 stdio 重连、Windows/Linux 编译和启动。不能用回环结果替代。
