# Claude Agent SDK 0.3.323–0.3.337 升级分析

本次锁定 **0.3.337**，随包 Claude Code **2.1.337**；原基线是 **0.3.328 / 2.1.328**。0.3.323–0.3.327 是当前版本之前的五个已发布版本，0.3.328 是基线本身，0.3.329–0.3.337 才是本次新跨过的九版。

来源：[Agent SDK 官方 changelog](https://github.com/anthropics/claude-agent-sdk-typescript/blob/main/CHANGELOG.md)、[Claude Code 官方 releases](https://github.com/anthropics/claude-code/releases)、npm 最新版本及 Agent SDK `claudeCodeVersion`。两条发布轴分别判断 SDK 接口和实际运行的 Claude Code 行为；0.3.324 只有 parity 说明，未查到对应独立 CLI release，不推断额外改动。

## 逐版：已在原基线中生效

| Agent SDK | 变化与 Mobi 影响 |
|---|---|
| 0.3.323 | 长 hook 开始发 `tool_progress`，修 SessionStart 首消息丢初始化选项、fork/读取的 compaction 边界及 MCP 移除重加卡认证。`PreToolUse` 已放行但权限检查异常时回到 `canUseTool` 或拒绝。属于基线回归，不是本次功能。 |
| 0.3.324 | SDK 仅标注与 Claude Code 同步；对应独立 CLI notes 未查到。 |
| 0.3.325 | 新增归档 API，忙时拒绝 reload，hook 无 verdict 给提示，修 SDK MCP deny。sandboxed Bash 不再隐式自动批准；`applyFlagSettings` 原子拒绝非法值。Mobi 既有归档入口与权限策略不因这版自动改变。 |
| 0.3.326 | 新增 MCP `initialize` 下发方式；修启动 hook、空回复的 `resumeSessionAt`、移除运行中 MCP 后的调用。首次 reconnect 修法使用字符串请求 ID。 |
| 0.3.327 | 回撤上述 reconnect 修法，请求 ID 还原数字；拒绝不可序列化启动参数与非数组 hooks；agent 自身 `mcpServers` 的 SDK server 弃用，Mobi 的顶层装配不在弃用面。 |
| 0.3.328 | `mcp_tool` hook 支持失败阻断，新增禁用 deferred tool 恢复的环境变量，修 inline agent 优先级及打断后误报任务；`PermissionRequest` 重写命令按重写后的命令授权，`canUseTool` 接口未改。 |

## 逐版：本次新跨过的版本

| Agent SDK | 变化与 Mobi 影响 |
|---|---|
| 0.3.329 | reload 清掉禁用/卸载插件遗留 MCP；修长会话 replay、握手内存及 rewind 与消息并发。CLI 同期修清 OAuth 后刷 token 又登入的竞态。Mobi 自有管理 API 与 OAuth Query 增补声明仍保留。 |
| 0.3.330 | 改用新的数字 ID 分配修 MCP reconnect 结果丢失或错投；修 `continue` 下 Bash env 和 fast mode 初值。非法 JSON settings 明确报错，设置未应用给警告；需区分用户配置错误和 SDK 启动失败。 |
| 0.3.331 | Write/Edit 回执反映 `updatedInput`，修禁用 checkpoint 及恢复文件失败时的 rewind；修大型 `listSessions()`，前台 subagent result 补 `output_file`。Mobi 不因此扩大 rewind 的准入条件。 |
| 0.3.332 | `setPermissionMode` 返回控制回执，Mobi 原 `Promise<void>` 编译失败，已在调用边界 await 后丢弃回执、保留拒绝传播。新增 `PreSkillShellCommand` / `rewritten_by_plugin`，auto mode 调整某些插话的用户来源识别；合成输入不能按真人输入处理。CLI 同期涉及 MCP skills beta、长 hook/MCP 输出与 SSE 重连。 |
| 0.3.333 | 外部 MCP 下发默认改 `initialize`；新增 `tool_progress.description` 和持久化权限规则失败信息，修 Bun 下子代理历史/fork 与并行结果。Mobi 默认走新版；如用 `MOBI_CLAUDE_PATH` 指向早于 2.1.326 的 CLI，升级该 CLI 或撤销覆盖，勿假定仍兼容。 |
| 0.3.334 | 修进程内 MCP 同 ID 请求互相提前结束；新增结构化启动失败原因和 shell 任务耗时。部分 1M 模型的 auto-compaction 改为约 400K（分批，第三方路径已有），不能据此改写 Mobi 的上下文容量判据。另修动态 prompt 缓存边界和 CLI 输出超限后压缩。 |
| 0.3.335 | 新 `Interrupt` hook 注明来源、原因和可选入口；SDK `interrupt()` 也可能被归为 `user`，不能直接当作人工审计证据。usage 多了精度信息，Agent tool result 不再前置工具清单；PDF Read 页图从工具结果或同步等完的 PostToolUse 取，不再依赖事后扫描 `file.outputDir`。Mobi 的浏览器 PDF worker 是独立链路。 |
| 0.3.336 | 权限判断新增 `config` 来源，后台 agent 失败保留正文；CLI 修刚发即停时用户消息丢失及 HTTP MCP 工具发现延迟。Mobi 的本地已受理标记与原生 ack 仍不能混为一谈。 |
| 0.3.337 | 恢复时关闭遗留任务新增 `unfinished_at_resume`，视任务类型带 `task_type`；原生 transcript 多 `api-request-route` 且 fork 复制；auto mode 未检查动作可能出错并 throw；修输出前打断 follow-up 时的 replay 回显，rewind 失败文案去前缀。CLI 另修 fork 后 `/loop` 与 2.1.333 工具列表启动回归。 |

## 对 Mobi 的结论

- **MCP 是最大的运行时变化。** 0.3.326 初修、0.3.327 撤回、0.3.330 重新修复、0.3.333 切默认下发、0.3.334 修进程内碰撞。Mobi 顶层 `mcpServers` 的传递形状仍有效；外部 stdio、HTTP、SSE、OAuth 和重连时的请求/结果身份是不同验收分支，不能用一次初始化代替。`mcp_servers_applied` 只说明 CLI 收到配置，不说明服务器已连通；用 `initialize` 送达的配置不会自动被 Claude Code 自己拉起的子会话继承。不要为兼容旧 CLI 把 `argv` 设成全局默认，外部 MCP 的 env/headers 会出现在命令行。
- **权限是本次明确的源码破坏面。** `packages/session/src/claude/types.ts` 的 Query 形状允许 SDK 返回回执，实时配置和 `PermissionHandler` 两处保留原来 await 的时序；未把新回执变成产品状态。Plan→批准→实际模式、用户与合成插话、auto 拒绝的回落分别验收。
- **流式、持久化和恢复要分开看。** 未在此区间的说明看到 assistant partial 装配契约改变，继续沿用 `assistantPartialAssembler.ts` 的主消息 ID 累积与子代理透传。用户回显修复对应的是原生 echo/ack；`sessionMessageFactsProcessor.ts` 到数据库与 SSE 的补写链路仍有独立责任。rewind、resume、fork 不是同一条回归。
- **hook 与任务的新字段不是已交付功能。** 已有通道能识别 `tool_progress`、`task_notification`，新增描述/遗留原因未接 UI。`Interrupt` 也未替换当前主动停止、后台任务与快照的编排。
- **另外两件套。** API SDK `1.3.0 → 1.17.0`（往前复核 0.136.0、0.137.0、1.0.0、1.1.0、1.2.0）；API 日期迁移 `2026-10-21` 已发生在 1.0.0，Mobi 的直接消费为 `ContentBlockParam` type-only，不把其流式、重试或 Managed Agents 更新算作这次会话收益。Sandbox runtime `0.0.81 → 0.0.83`（另看 0.0.76–0.0.80），新增重点是 Windows MXC/配置与 SOCKS/可选 MITM；Mobi 当前不配置这些能力，有沙箱实测才可确认启用，不能以无沙箱降级代替。

## 依赖兼容性边界

- `bun outdated --recursive` 仅余三项：TypeScript `6.0.3`（`typescript-eslint 8.74.0` 的 peer 上限 `<6.1.0`）、Marked `16.4.2`（与 XMarkdown 2.10.0 共用同代扩展接口）、Tavily `1.0.0`（1.1.0 自带 `import("kerberos")`，macOS 单文件编译实测不能解析；1.0.0 复编通过，不给所有安装引入原生可选代理依赖）。
- XMarkdown 撤掉 2.9.0 补丁，仍显式启用 `streaming.incremental`；Ant Design X 的全量 Prism 分支在 2.10.0 仍可达，补丁随迁移。生产 `esm-*` 两个相关命名 chunk 均小于 1 KB，未重现旧的约 609 KB 全量 chunk。
- React-PDF 实际使用 `pdfjs-dist 6.5.438`，worker 同锁；TipTap/ProseMirror 未拆套，`prosemirror-view` 仍为 `1.42.9`。OpenUI 生成物同步；实际解析 Zustand `5.1.0`，超出 headless 声明的 `^4.5.5`，上述浏览器冒烟不是完整兼容性证明。

## 已验证和未验证

- **源码态浏览器**：临时 HOME、回环地址模型桩，使用真实 SDK/Claude Code 2.1.337。经 UI 登录、建工作区、发消息；Markdown 代码高亮和 OpenUI 内容在桌面/移动视口显示。单个 assistant 消息的 `thinking` 和 `text` 都进入 SQLite，刷新后能展开并读到 thinking 正文。独立 PDF 素材的 worker 同时渲染 canvas 与文本层。此结果不代表模型服务或生产真机验收。
- **编译态**：macOS ARM64 完整 `build:exe` 产物在独立 HOME 中通过 `smoke.sh --binary`；transcript 核实 2.1.337，含模型桩返回的 assistant 文本和新 `api-request-route` 记录；Hindsight 两个技能都从编译资产释放。
- **Hindsight 0.8.2 → 0.9.1**：七个 dist 逐字节等于发布包，三 hook 与超时不变；fake memory E2E 22/22（挂载、请求/token、配置分档及新旧会话设置隔离），不证明真实服务的 retain/recall。
- **自动门禁**：六包 typecheck、ESLint 零警告、lint:deps 和冻结安装通过。根 manifest/lock 变更命中全量路由，六包合计 8,944 通过、11 跳过。最后的 Web 全套使用 `bun run test:web --maxWorkers=2 --testTimeout=45000`（4,410 通过、1 跳过）；默认并发首轮有 CSSOM/时钟断言失败及超时，未把首轮记为绿。定向复跑八个 Web 文件 130/130。
- **SDK 直测**：回环模型桩下，`setPermissionMode('default')` 收到 `{ mode: 'default' }`；进程内 MCP 和外部 stdio 各一次工具调用均成功回传。外部 stdio 实测 `mcp_servers_applied: true` 时仍可为 `pending`，等到 `connected` 后才调用。为固定测试模型可见的工具表，该用例关闭了 deferred tool search，不代替 Mobi 默认延迟发现路径或 Web Plan 审批验收。
- **Sandbox runtime**：macOS 上通过 Mobi 的包装器跑临时文件测试；确认命令被实际包裹，允许文件写入成功，拒绝文件返回 `Operation not permitted` 且未创建。未测联网规则、SOCKS/MITM 或 Windows MXC。
- **Web Plan 审批**：批准后在同一轮继续执行。选手动审批时，后续 `Write` 再弹确认，允许本次后写入成功；选自动接受编辑时，同一个 `Write` 不再询问且写入成功。两条路径均核对了文件内容、工具回执和 SQLite 中的实际权限模式。审批卡在桌面与移动视口走查。
- **Auto 权限直测**：以本地模型和分类器桩驱动真实 SDK/CLI。明确拒绝只拦该工具，整轮仍可正常结束；`no_verdict` / `no_check_in_session` 则出现 `subtype: "success"` 但 `is_error: true` 的结果，随后 SDK 抛出 `error_result`。临时文件未被修改。这不验证真实分类器的判定质量或 Web 的具体呈现。
- **休眠、恢复与分叉**：Web 手动休眠后发送消息，唤醒沿用原生会话 ID，回环模型请求确认历史被带回。就历史锚点创建分叉后，子会话用新原生 ID，模型请求仅携带锚点之前保留的上下文和新消息，未带父会话后续回合；子 transcript 可见 `api-request-route`。
- **回退**：经 Web 验证「仅回退对话」和「恢复代码并回退」。仅回退时保留前缀、软删后缀、回填原消息，刷新后旧回复消失，新回合不带已回退的旧上下文；首次回退落定时曾看到旧回复短暂残留，未对照旧 SDK 判断是否为本次回归。文件分支先审批创建临时文件，再回退到创建前：文件确实被移除，对话后缀软删，未刷新即可看到旧回复消失、输入回填和分隔线。
- **打断**：首块输出后停止，结果落库为 `aborted_streaming`，刷新保留截断提示，下一轮正常续聊。另测请求发出但首 token 未到时停止：唯一可见用户行已获原生 ack，最终标为 `cancelled`，不重复、不撤回。尚未覆盖更早的「尚未提交给 SDK」窗口。
- **外部 MCP 重连与 OAuth**：独立回环探针 10/10。HTTP GET 流断开后可自动重开；服务端丢失 HTTP session 后由下一次工具调用触发重建。旧版 SSE 在空闲期自动重建。两种传输都验证了服务恢复后的显式重连，且以新连接的实际工具回包为准。Mobi 实际 OAuth 路由的回调和手动粘贴均完成 PKCE S256 换证，新 CLI 进程携有效 Bearer 调用工具；清除授权回到 `needs-auth`。错误 state/code、拒绝、未知或重复回调均未完成登录。
- **未覆盖**：真实云模型及 Hindsight retain/recall、第三方实网 OAuth、OAuth 的整套 daemon/Web UI 和 macOS Keychain、SSE OAuth 与 `Last-Event-ID` 补播、外部 stdio 重连、Windows/Linux 编译与启动。回环结果不替代这些验收。

## 新功能引入建议（未实施）

| 建议 | 出处 | 用户价值 | 落地位置 | 优先级 / 状态 |
|---|---|---|---|---|
| 区分可处理的启动失败原因 | SDK 0.3.334：结构化启动失败 | 区分恢复目标不存在和组织/凭据配置约束，给可执行提示而非一律重试 | session 启动错误 → daemon → Web 会话错误提示 | 高 / 待评估 |
| 展示恢复后结束旧任务的原因 | SDK 0.3.337：`unfinished_at_resume` 及可选 `task_type` | 不把旧进程遗留任务的关闭误读为本轮手动停止 | session 事件转换 → daemon runtime → Web 任务面板 | 中 / 待评估 |
| 在已有工具卡展示进行中描述 | SDK 0.3.333：`tool_progress.description` | 断线回来仍知道长工具正在做什么 | session 进度消息 → Web 工具卡，只关联已有 `tool_use_id` | 中 / 待评估 |
