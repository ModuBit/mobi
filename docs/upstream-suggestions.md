# Upstream Suggestions 台账

SDK / Claude Code 升级附带的新能力挖掘记录（`/upgrade-deps` 第八步产出）。

字段：功能名 / 出处 / 对 mobi 的价值 / 建议落地位置 / 优先级 / 状态 + 来源版本区间。采纳后立项跟进在 `docs/pending.md`，终态后回写此处状态。

## 2026-12-07 升级挖掘与能力追溯

追溯范围：Agent SDK **0.3.323–0.3.337**、Claude Code **2.1.323–2.1.337**；实际升级跨过 SDK 0.3.329–0.3.337。来源：[SDK changelog](https://github.com/anthropics/claude-agent-sdk-typescript/blob/main/CHANGELOG.md)、[Claude Code releases](https://github.com/anthropics/claude-code/releases)。2.1.324 只查到 SDK 的 parity 记录，没有独立 CLI 发布条目，不补推断。

以下按主题列候选，不是实施清单。**优先级是建议，状态是事实或验证边界**；有产品价值但上游只开放了特定入口的，也保留并标明限制。常规修复、纯终端样式调整和 Mobi 已随升级直接获得且无需接入的行为，不另立建议。

### 执行效率与任务控制

| 功能名 | 出处 | 对 Mobi 的价值 | 建议落地位置 | 优先级 | 状态 |
|---|---|---|---|---|---|
| **Code Mode（脚本编排工具调用）** | [Claude Code 2.1.323](https://github.com/anthropics/claude-code/releases/tag/v2.1.323) 首发；[2.1.332](https://github.com/anthropics/claude-code/releases/tag/v2.1.332) 修 SDK/headless 中断恢复；[官方支持范围](https://code.claude.com/docs/en/code-mode) | 批量读、查、筛选不必每步来回问模型，只送必要结果，有机会降低输入 token 和耗时 | 先验 session 的 `startup` / `query` 是否启用 `REPL`，再验 Web 子调用、审批和恢复；同任务对照测收益 | 高 | **暂缓**，见 [pending #136](pending.md#136-code-mode脚本编排工具调用暂缓接入2026-12-07)。SDK 0.3.337 / CLI 2.1.337 回环环境开关前后均无 `REPL`；官方直连及收益未测。不做 UI、不默认开启 |
| 工作流内只停止一个 agent | CLI 2.1.333 支持停止单个工作流 agent，其余继续；官方终端 `/workflows` 可选择目标 | 大型审查或迁移中只停卡住的分支，不丢其他成果 | 并入下一项：按 `task_progress.workflow_progress` 的子代理 `agentId` 控制，须以真实进度确认目标停止，不以 RPC 成功代替 | 中 | **已并入第 3 项，不单独立项**；已接入任务面板，回环 E2E 确认仅取消 A，B 正常完成，A 显示「已停止」且整次运行仍可 `completed` |
| 统一查看仍在运行的后台工作 | CLI 2.1.329 `/tasks` 汇总 shell、monitor、MCP、agent、workflow 和计划任务，纳入会话级任务与 `/loop` 唤醒 | 用户离开聊天再回来，能看清哪些工作还在跑、哪些可以单独停止 | 复用 daemon runtime → Web 现有任务面板；首版只补当前会话正在跑的 Workflow，一次运行占一条，阶段和子代理按需展开；待触发的 `/loop` 及历史不算运行中 | 中 | **Workflow 已接入**（SDK 0.3.337 / CLI 2.1.337，隔离浏览器 E2E）：刷新后能读到运行状态和阶段/子代理进度，单停只取消目标，整停取消两支并收到 `stopped`。MCP 回环未触发 `mcp_task`，未纳入；真实 provider 未验 |
| 后台 Shell 超时与子代理限额等待 | CLI 2.1.336 新增 `BASH_DEFAULT_BACKGROUND_TIMEOUT_MS`，为 SDK 和云会话单独延长后台命令的默认时限；retry watchdog 可限制部分子代理等额度的时长 | 长测试可单独放宽后台时限，不拖长前台等待；子代理限额等待可另作验证 | 现有 `settings.cli.json` → `claudeEnv` 可透传，无须新增配置入口；若要在 Web 区分超时与手动停止，须保留 SDK 的终态摘要 | 中 | **后台 Shell 已实测；裁决：保持默认值**（SDK 0.3.337 / CLI 2.1.337，隔离回环）：不传单次 `timeout`，未设变量时在 30 分钟停止，临时设后台默认 40 分钟时同一命令在 30 分 45 秒自然完成（未测 40 分钟边界）。两组默认前台等待均约 120 秒，到点原进程转后台继续跑。显式短超时与默认超时均实测停止 Shell 及子进程。单任务回放中，Mobi 在 `task_updated: killed` 后清掉活动条目，未投影随后 `task_notification` 的超时摘要。retry watchdog 未测 |
| 子代理进度摘要的成本开关 | SDK 0.3.323 明列 `CLAUDE_CODE_DISABLE_AGENT_PROGRESS_SUMMARIES`（0.3.318 已可用）；CLI 2.1.328 / 2.1.330 / 2.1.335 有多种终端渠道降成本说明 | 给大量并发子代理任务留出省 token 的选项，同时保留需要远程进度的默认体验 | session 进度配置；按 provider 对照摘要请求数、用量和缺失后的 UI | 中 | **本轮跳过**：保留 Mobi 已启用的摘要，不做开关或成本对照；终端降成本是否覆盖 SDK 未验证 |
| 中断来源诊断 | SDK 0.3.335 `Interrupt` hook；CLI 同版 mod `session.stop` 新增 `source` / `via` | 排查是谁发起中断，以及 Claude Code 为什么结束主对话轮 | 会话日志分别记 `[interrupt] mobi.request`（停止档位）与 `[interrupt] claude-code.observed`（`source` / `reason` / 可选 `via`）；不改变停止回执、界面或后台任务终态 | 中 | **已接入日志**：隔离浏览器点击停止，实测两条日志分别记 `stopKind=turn` 和 `source=user reason=stop via=client`；原轮中断、次轮正常完成。`user` 不代表用户亲点；`system` 及缺省 `via` 只覆盖单测，未做真实来源对照 |
| 恢复后旧任务关闭的原因 | SDK 0.3.337 `task_notification.reason=unfinished_at_resume` 和可选 `task_type` | 恢复时收掉上一进程遗留的运行中任务，不把补记终态当作本轮手动停止 | daemon 的 Workflow 终态匹配：只收掉能确认属于上一进程的旧条目，不拿无 `run_id` 的通知结束当前 run；复用现有终态流程，不改界面 | 中 | **后端已修，隔离 E2E 通过**（SDK 0.3.337 / CLI 2.1.337）。Shell、Workflow 都在恢复时收到 `stopped / unfinished_at_resume`，无 `run_id`，仅 Workflow 有 `task_type=local_workflow`。真实帧回放确认两者均能收尾；浏览器发消息唤醒换进程的旧会话，SQLite 有旧 Workflow 的恢复终态且活动条目清除，原任务入口消失、下一轮回复正常。新 run 保护由回归测试覆盖 |
| 工具和 hook 的进行中描述 | SDK 0.3.323 长 hook 发 `tool_progress`；0.3.333 Bash、PowerShell、Agent、Monitor 心跳新增 `description` | 中途连接时看清正在执行的动作；运行描述不等于阶段进度 | 工具心跳按原调用关联，校准耗时；不同的描述进入现有运行提示，不替换原卡标题；hook 仅验证 | 中 | **工具心跳已修**（SDK 0.3.337 / CLI 2.1.337，隔离回环）：真实 Bash 在 Web 重连后同进程继续执行、同文案心跳正常到达。另在试验边界只替换真实 Bash 心跳的 `description`，桌面浏览器确认新文案只进尾部提示，原 Bash 卡保留，完成后提示消失。前台 Agent 的 30/61 秒真实帧回放能校准同一卡片；本次默认后台 Agent 和 Monitor 未收到此类心跳，靠 `task_started` 关联原工具。PowerShell 工具已实际调用，本机缺 `pwsh`，未能验证运行期心跳。**Hook 仅验证**：两种慢 hook 约 30/60 秒发心跳、无 `description`，打开 `includeHookEvents` 才看到独立的成功、失败和取消。真实 `PreToolUse` 的心跳先于批准和 Bash 启动，经 Mobi SSE 到达但不覆盖 Bash 提示；既有「正在执行命令」由原工具调用触发，不代表 hook 已结束。未接 hook 状态/UI，未测 Claude 进程重启。 |
| Shell 耗时与前台子代理输出 | SDK 0.3.334 `task_notification.duration_ms`；0.3.331 补前台子代理 `output_file` | 工具完成后能区分实际执行耗时与聊天总耗时 | 工具原卡显示 Shell、前后台 Agent 的完成耗时；无权威数值则不补算 | 中 | **耗时已接入**：前台 Shell 取执行完成回调，转后台时不拿交接耗时当最终值；后台 Shell / Agent 取终态通知，前台 Agent 保留工具结果值。隔离浏览器验证前后台 Bash、后台 Agent 原卡有值且刷新保留；前台 Agent 用真实结果回放，PowerShell 无 `pwsh` 未实测。**不接输出文件入口**：前台 Agent 终态已实测到路径，未证明文件可持续读取 |
| 跨会话待投递的状态和结果 | CLI 2.1.332 增加 held 消息的 Always deliver 选项；2.1.333 提示未答过期 | 发送方可区分已进对方收件箱、待放行、放行、拒收和过期；不把进收件箱当成对方已读 | 原生 `SendMessage` 原卡；先核实原生系统记录，再按 `msg_id` 对账。Mobi 自有通道和接收策略不变 | 中 | **已接入，隔离浏览器 E2E 通过**（SDK 0.3.337 / CLI 2.1.337，仅模型用回环桩）：直收显示收件箱；策略拒收、暂扣后权限模式匹配放行、暂扣后过期都原位更新，刷新保留。逐字提交真实放行通知的文本，原卡与附注均不变，真实通知随后才更新。现有 SDK `informational` 横幅没有 `msg_id`，仍保持原样；可以精确关联的 `msg_id` 在 hook 正文，必须与原生系统行对账。未验终端手动拒绝与跨机器 |

### MCP、Skills 与插件

| 功能名 | 出处 | 对 Mobi 的价值 | 建议落地位置 | 优先级 | 状态 |
|---|---|---|---|---|---|
| **MCP 提供的 Skills** | [CLI 2.1.332](https://github.com/anthropics/claude-code/releases/tag/v2.1.332) beta，官方命令菜单以 `server:skill` 展示 | 让连接器提供的技能可发现、可调用，还能看清它来自哪个服务器 | session `supportedCommands()` → node-core capability catalog → Web `/` 菜单；和磁盘技能启停分开 | 高 | 待验证；先查是否已透传、能否调用、断开后是否撤下 |
| 技能内联命令执行前检查 | SDK / CLI 0.3.332 / 2.1.332 `PreSkillShellCommand`；CLI 2.1.325 已调整计划任务中技能审批 | 区分「调用技能」和「允许它在加载时执行命令」，给远程用户可见的检查点 | session 进程内 hook → 现有权限或诊断链；先确认回调能控制什么 | 高 | 待评估；不假定现有 Bash 工具卡会自动接到这一请求 |
| MCP 连接拒绝原因与工具缺失解释 | [CLI 2.1.329](https://github.com/anthropics/claude-code/releases/tag/v2.1.329) `/mcp` 显示拒绝连接的 HTTP MCP 服务端 JSON-RPC 错误；[2.1.323](https://github.com/anthropics/claude-code/releases/tag/v2.1.323) 显示因 schema 被 API 拒绝而跳过的工具数量与原因 | 区分「服务没连上」和「已连接，但部分工具不可用」 | **不接入连接拒绝原话**：现有详情已显示。**接入工具跳过诊断**：详情在可用工具下展示数量、名称及原因，保留「已连接」。只提取本轮可确认的诊断，不下发原始日志 | 中 | **已接入并通过浏览器验收**（SDK 0.3.337 / CLI 2.1.337）。① 普通 HTTP 服务在初始化返回 JSON-RPC 错误，失败原因仍逐字显示。② 真实管理拨测发现参数名 `bad field` 不合规：保持已连接，`valid_tool` 可用，详情列出 `candidate_tool` 被跳过及原因；修正参数后点「重新检查」，工具恢复且旧提示消失，正常对照服务不出现提示。桌面和 390px、明暗两档通过，不发模型请求或调用工具，私有日志随本轮目录回收。仅在 macOS/Linux 的 CLI 2.1.337 上为普通非插件 HTTP 服务启用；浏览器跑的是 macOS |
| MCP 管理策略变化提示 | SDK 0.3.326 `managed_mcp_arrived`；2.1.326 CLI 提示用户 MCP 停载与重启需求 | 告诉用户工具是被组织配置停载，不是普通断线或凭据过期 | session informational → daemon MCP 详情 → Web 提示 | 中 | 待验证事件字段与生命周期；不擅自修改组织配置 |
| 插件更新的忙碌保护与首次加载状态 | SDK 0.3.325 `reloadPlugins({ refuseIfBusy })`；CLI 2.1.335 SDK 首次下载可能尚未载入、2.1.337 改善外部安装后加载 | 避免在工具运行中热切换，也不把「装了」误报成「当前会话已生效」 | session Query 控制 → daemon 插件管理 → Web 显示安装与载入两态 | 中 | 待验证；首次启动、重载、下次启动分别测 |
| 插件兼容性、依赖与组织锁定 | CLI 2.1.323 `engines["claude-code"]`，2.1.331 `optionalDependencies`，2.1.335 `requiredByOrganization`；SDK 0.3.325 `plugin_errors.managed_lock` | 安装失败或禁用受限时给出版本、依赖或组织原因，不反复尝试同一个操作 | 版本不兼容接入 Web 插件详情，按需读实际 CLI 诊断；不改启用意图 | 中 | **版本不兼容提示已接入，个人安装已通过隔离浏览器验收**（macOS，CLI 2.1.337；桌面及 390px、明暗）。Git 来源样本要求 `>=99.0.0`：新安装退出 1，报所需和实际版本；模拟已装后遇到旧 CLI，`plugin list --json` 仍显示 `enabled: true`，但报告 `engine-range-unsatisfied`，SDK 同时报错且未加载命令。Mobi 列表不跑 CLI；详情保留启用意图并显示实际版本和要求，正常对照不提示。CLI 实测会把同 ID 的错误挂到其他安装副本，不能明确归属时不提示；同范围的本地目录插件有 `engine-range-exempt` 且继续加载。**组织限制暂缓**：`managedSettings.blockedMarketplaces` 实测可令命令消失，但无对应 `plugin_errors`，不能据此推断锁定；宿主 `enabledPlugins: false` 未生效。`requiredByOrganization`、`managed_lock` 和可选依赖未实测、未接入 |
| Git 地址直接安装插件 | CLI 2.1.337 `/plugin install <git address>` | 用户可从明确仓库地址安装，不必先配置 marketplace | 若产品采纳，daemon 调官方安装入口，Web 展示来源和安装确认 | 中 | 需产品决策；当前明确有终端入口，不能当作 Web 已支持 |

### 权限、配置和可观测性

| 功能名 | 出处 | 对 Mobi 的价值 | 建议落地位置 | 优先级 | 状态 |
|---|---|---|---|---|---|
| **可处理的启动失败提示** | [SDK 0.3.325](https://github.com/anthropics/claude-agent-sdk-typescript/releases/tag/v0.3.325) 为已有 `config_file_invalid` 增加 `invalid_config_file`（损坏文件与可选备份）；[0.3.331](https://github.com/anthropics/claude-agent-sdk-typescript/releases/tag/v0.3.331) `sideload_flags_disabled`；[0.3.334](https://github.com/anthropics/claude-agent-sdk-typescript/releases/tag/v0.3.334) `resume_target_not_found`、`consumer_terms_review_in_terminal`、`consumer_terms_accept_on_web` | 区分配置损坏、会话记录找不到、组织拒绝外带配置和账号条款待确认；让用户知道该修什么，而不是反复重试 | 配置损坏合并为一张卡，给出文件和备份线索，不自动改文件；普通恢复找不到记录则告知旧上下文未加载，在同一个 Mobi 会话继续新的原生对话，不清历史。组织限制和条款不接 | 高 | **已接入、隔离浏览器验收通过**（SDK 0.3.337 / CLI 2.1.337，回环模型）。① 损坏全局配置：有备份与找不到备份均只显示一张卡；有备份样本刷新后仍保留，详情无覆盖命令，两次失败均未请求模型。② 记录在本地检查前不存在、或检查后由 CLI 在预热时明确拒绝：各落一条继续提示，同一 Mobi ID、新原生 ID、旧聊天仍可见；新消息各获一次模型回复，刷新既不丢失提示也不新增。已交付给旧 SDK 后不自动重放；fork、rewind 不沿普通恢复降级。组织限制和条款未验证 |
| **权限规则没保存时给明确回执** | [SDK 0.3.333](https://github.com/anthropics/claude-agent-sdk-typescript/releases/tag/v0.3.333) 补发规则保存失败；[CLI 2.1.332](https://github.com/anthropics/claude-code/releases/tag/v2.1.332) `/permissions` 可拒绝重启时无效的规则 | 区分「这次工具已获准」和「以后还会不会再问」；配置文件未写入不等于本次调用失败 | 只把 `permission_rule_not_saved` 放进聊天历史，显示普通中文系统说明和已知配置路径。不挂工具卡，不重复发顶栏，不改审批与兜底 | 高 | **已接入，隔离浏览器验证过实时显示和刷新回看**（SDK 0.3.337 / CLI 2.1.337，项目本地规则、Bash、回环模型）。保存失败时工具照常成功，聊天中留一条提示、无重复页头横幅；同进程下轮未再问，休眠唤醒换进程后重新审批。恢复写权限后批准，规则实际写入且不新增提示。仅允许本次在下轮和重启均再次审批。原生警告没有 `tool_use_id` 或结构化规则清单。未验其他规则范围与混合批次，不据此移除双轨兜底 |
| **Auto 没完成审查与明确拒绝分开显示** | SDK 0.3.337 `permission_denials[].auto_mode_unchecked`；独立 SDK 路径的未检查可产生 `is_error: true` 并抛错 | 审查未完成和审查后明确拒绝都没执行工具，但需要不同的解释；不能把未审查一概当成回合失败 | 在原工具行显示两种状态，按同一 `tool_use_id` 对账；详情保留原文，不改变权限、执行和回合终态 | 高 | **已接入，隔离浏览器验收通过**（SDK 0.3.337 / CLI 2.1.337，Bash、回环分类器桩）。桌面深色与 390px 浅色走查确认折叠工具行能区分「Auto 已拒绝」与「Auto 未完成审查」，刷新保留；未审查也在已打开的会话里实时出现。展开和移动端详情仍有英文原文。两组工具均未运行；原生与 SQLite 的 `result.is_error` 均为 `false`，没有额外回合异常卡。`no_check_in_session` 和实际回合错误通过回归用例验证，未在 Web E2E 触发；未调用真实分类器 |
| 会话配置、组织 hook 和 hook 执行失败提示 | SDK 0.3.325 `hook_no_verdict`，0.3.329 `managed_hooks_not_loaded`，0.3.330 `settings_not_in_effect`；0.3.328 为 MCP hook 增加 `onFailure: "block"` | 让用户知道设置没生效或检查没完成，而不是把工具继续执行当作检查通过 | session 按提示类别归一化，Web 状态/诊断显示；强制阻断策略仍由部署方配置 | 高 | 待评估；没有 verdict 不等于拒绝，也不等于检查通过 |
| 宿主代答的权限分类与实际模式回执 | SDK 0.3.336 `decisionClassification: "config"`；0.3.332 `setPermissionMode` 可返回当前模式 | 日志不会把配置放行写成用户亲自批准；切换不符时有可核对事实 | session 权限处理和运行时配置；先核对回执缺省及失败，不直接拿回执替代产品状态 | 中 | 模式切换已兼容，分类与诊断待评估 |
| 已恢复会话中的延后工具是否续跑 | SDK 0.3.328 `CLAUDE_CODE_DISABLE_DEFERRED_TOOL_RESUME` | 让宿主判断恢复会话是否该继续之前没跑完的工具，而不是让用户以为只恢复了对话 | session 恢复策略；分别验证休眠唤醒、普通恢复和回退 | 中 | 需产品决策；不建议全局关闭既有续跑行为 |
| 原生会话的归档与详情读写 | SDK 0.3.325 `archiveSession` / `unarchiveSession` / `archived`；0.3.326 `/core` 导出 `getSessionInfo` | 对接外部 Claude 会话时区分原生已归档和 Mobi 已归档，减少两边列表不一致 | daemon 会话目录与原生会话桥接 | 中 | Mobi 已有自己的归档；需先决定是否做跨产品同步，不整体替换 |
| 会话路由记录 | SDK 0.3.337 transcript/session store `api-request-route`，fork 会复制 | 判断历史会话可能走过哪个 provider，辅助排查恢复和收费口径，不从模型名猜 | session transcript 诊断或 Web 会话详情；只显示可确认的历史线索 | 中 | 回环已看到该帧；不是逐请求账单，也不应暴露凭据 |
| 模型上下文与自动压缩解释 | CLI 2.1.323 未识别模型窗口默认变化，2.1.325 扩大最大窗口设置覆盖；SDK/CLI 0.3.334 / 2.1.334 部分 1M 模型自动压缩默认接近 400K | 解释「模型标称 1M，为什么提前压缩」，避免误导网关模型 | 复用 session context usage → Web 上下文提示；分别读模型上限、有效窗口和触发点 | 高 | 部分接入；有现有水位与显式刻度，默认阈值和滚动发布不得写死 |
| 限额精度、计价分档与追踪 | SDK 0.3.335 `get_usage.utilization_precise`；CLI 2.1.334 拓展 `modelPricing` 的缓存写入/长提示分档；2.1.331 增加 GenAI 用量 trace 属性 | 更准确解释限额、缓存价格和实际请求用量，不误称为账单 | session/provider 用量采集 → Web 用量；OTel 单独评估，不默认采集正文 | 中 | 待验证各字段来源与 provider 支持，不能互相换算 |
| Mods 的状态、结构事件和工具审计 | CLI 2.1.332 `rewritten_by_plugin`（SDK 0.3.332）；2.1.333 named rows、transcript 状态、`session.load` 和工具 traits | 工具卡只把可确认的变更当成实际 diff | 按单次调用展示可信原生差异；无可信数据就不展示，不用入参、现时文件或整轮净差异补画。其他 Mod 能力暂不接入 | 中 | **单次可信差异已接入，整轮审查链不变**（SDK 0.3.337 / CLI 2.1.337，隔离回环）：同轮两次 `Edit` 改同一行，磁盘为 30→60→90；桌面工具卡和刷新后的 390px 工具卡分别显示 30→60、60→90，桌面详情保留真实行号；两端整轮审查都是 30→90，归档记两次写入。缺少差异、暂存及明确改写后的出站规则由回归测试覆盖；未运行实际结果改写 Mod 或并发写入。 |

### 有上游能力，但本轮不建议直接接入

| 功能名 | 出处 | 对 Mobi 的价值 | 建议落地位置 | 优先级 | 状态 |
|---|---|---|---|---|---|
| CLI 自动图表与 claude.ai 产物发布 | [CLI 2.1.330](https://github.com/anthropics/claude-code/releases/tag/v2.1.330) 内置 easel；[2.1.323](https://github.com/anthropics/claude-code/releases/tag/v2.1.323) Artifact 附件支持 DOCX、[2.1.333](https://github.com/anthropics/claude-code/releases/tag/v2.1.333) 附件上限 20→32 MiB；[2.1.336](https://github.com/anthropics/claude-code/releases/tag/v2.1.336) 列表补最近打开时间 | 指标查询结果下直接显示真实时间序列，不用另发一条画图请求 | 自动图表单独迭代：以上游支持的格式为覆盖基线，优先解析完整结果并关联原工具调用，复用本地图表；识别不了且确需画图时评估模型兜底，不从截断文本猜数据 | 低 | **对外分享本轮跳过；自动图表后续单独迭代（用户裁决），见 [pending #138](pending.md#138-mcp-工具结果自动绘图与模型兜底)**。CLI 2.1.337 离线对照有 11 种指标输入形状自动生成 SVG；普通表格样本可主动绘图、不自动识别，完整覆盖基线见 #138。静态核对：图在原工具行的界面渲染钩子生成，普通自动分支不把图作为独立 SDK 消息发出；SDK 0.3.337 公开类型未见该绘制接口，Mobi 也未接。隔离真实 Mobi（`claude-desktop-3p`、回环模型、本地指标 MCP）对账：6 点与 100 点均以 `tool_use_result.structuredContent` 完整通过 SDK、SQLite 与浏览器历史 API，是 MCP 原始数据而非 easel 输出；两份原生回执离线交给 easel 均能画。该会话未列出 easel 工具，成功样本没有 SVG、绘制事件或独立图表数据。未用合资格账号实测开启后的官方界面通道。按[官方指南](https://code.claude.com/docs/en/artifacts.md#availability)，云端发布依赖账号条件且 SDK 默认关闭；DOCX 是附件上传，不是页面发布。未上传或发布 |
| 企业账号、Gateway 与云 Connector 管理 | CLI 2.1.330 企业登录，2.1.335 `mcp add --web`，2.1.336 组织策略、代理与身份提供者扩展 | 有企业组织、SSO 或云 Connector 需求时减少配置割裂 | daemon provider/认证与 MCP 管理；先确认目标用户和已有账户流 | 低 | 受企业/收费计划和产品端限制；不是本地 MCP 能力的通用升级 |
| 运行中的任务转后台 | [CLI 2.1.337](https://github.com/anthropics/claude-code/releases/tag/v2.1.337) 列出 Desktop、云和 Remote Control 的 Skill 支持，第三方 provider 除外；Skill 可用 `background: false` 禁止转后台 | 已开始的长命令或子代理任务继续运行，主对话可先处理其他问题 | Bash、Agent 的原工具行与「运行中任务」条目共用图标入口；由 `Query.backgroundTasks(toolUseId)` 控制原任务，不改 Agent 默认启动方式 | 低 | **前台 Bash / Agent 已接入，Skill 暂不做（用户裁决）**。SDK 0.3.337 / CLI 2.1.337，隔离回环：桌面原工具行点 Bash，390px 任务面板点 Agent；浏览器操作经产品 API 发出各一次定向控制，同一原生 `task_id/run_id` 转到后台并正常完成。Agent 转移后原行显示后台状态，面板计数为 `1/1`。默认 Agent schema 不含 `run_in_background`，硬传 `false` 仍直接后台；仅在隔离子进程设 `CLAUDE_CODE_FORK_SUBAGENT=0` 后用 `false` 获得前台样本，未改默认设置。之前的 SDK 控制对照已验证两组在原任务结束前可继续聊天。此前 harness `Skill`（`context: fork`）样本未转成；官方直连和 PowerShell 未实跑 |
| `getCcrEvent().processing_at` | SDK 0.3.331，browser SDK/CCR 事件 | 可测云端中继何时开始处理 | 仅云端中继诊断 | 低 | Mobi 当前本地 Query 路径不能把它当排队计时来源 |

---

## 2026-10-09 升级挖掘（来源：agent-sdk 0.3.284~0.3.295 / CC 2.1.284~2.1.295）

> 2026-10-09 晚：#108 竞态已定位修复，SDK 已恢复 `^0.3.295`，下列条目可直接评估落地。

| 功能名 | 出处 | 对 mobi 的价值 | 建议落地位置 | 优先级 | 状态 |
|---|---|---|---|---|---|
| `background_tasks_changed` 条目新增 `subagent_type` | SDK 0.3.293 | 任务面板直接区分 subagent 类型，免与 `task_started` 配对拼接 | `claudeRemoteLauncher.ts` 后台任务集合 → web TaskPanel | 中 | 已落地（2026-10-28 eb628b43：主链路原已通，补齐 taskInfo 缓存层采集与补建回填） |
| 子代理消息 `agent_id` + task 事件 `parent_task_id`/`run_id` | SDK 0.3.292 | agent drawer 消息归属链（子代理消息 ↔ 任务）、resume 后区分同一任务的多次 run | `claudeRemote.ts` 消息/任务事件消费 → AgentDrawer | 中 | 不采纳（2026-10-28 评估：抽屉按 toolUseId 归属已闭合、任务面板平铺无树概念、task_id upsert 已覆盖 resume；引入仅加冗余映射层） |
| SendMessage `tool_use` 输入新增 `recipient_kind`、`approve` 恒为 boolean | SDK 0.3.292 | 跨会话投递卡片免从 raw input 猜收件人类型 | ToolCallBlock（SendMessage 工具卡） | 低 | 不采纳（2026-10-28 评估：卡片只显示收件人名，routing.target 权威回执已够，无类型展示需求与猜类型逻辑） |
| result 新增 remote-session 延迟字段（`first_text_post_queue_wait_ms` 等） | SDK 0.3.287 | StatusBar 轮次计时可区分「排队等待」与「生成」两段 | `claudeRemote.ts` result 消费 → StatusBar | 低 | 不采纳（2026-10-28 实证：仅 claude.ai 中继形态下发，本地库 4572 条 result 帧零出现；排队语义已有 queued_turn_count/stillQueuedCount 覆盖） |

---

## 2026-10-28 升级挖掘（来源：agent-sdk 0.3.304~0.3.312 / CC 2.1.305~2.1.312）

> 2026-10-28：SDK 已升至 ^0.3.312（changelog 检查 + E2E 回归过），上节「待升级」条目的帧/字段现已可用，可开始评估落地。

| 功能名 | 出处 | 对 mobi 的价值 | 建议落地位置 | 优先级 | 状态 |
|---|---|---|---|---|---|
| `command_lifecycle` started 帧新增 `wakeup_source` / `scheduled_for`（capability `lifecycle_wakeup_source_v1`） | SDK 0.3.307 | 休眠/唤醒特性可观测：区分「调度唤醒」与「任务唤醒」，唤醒原因进 UI | session 帧消费（claudeRemote）→ web 会话状态行/任务面板 | 中 | 已立项（2026-10-28，用户拍板；capability 本地形态广播已实证；spec/两票在 `.scratch/wakeup-source-observability/`，跟进 pending #128） |
| `ModelUsage` 拆分 `cacheCreationEphemeral5mInputTokens` / `cacheCreationEphemeral1hInputTokens` | SDK 0.3.311 | 成本显示按缓存生命周期细分（5m/1h 价差大），turn 概要与 costUsd 更准 | turn 概要渲染（web）+ usage 聚合（runtimeState） | 低 | 不采纳（2026-10-28 评估：CLI costUSD 已按分档费率计价，mobi 显示的成本已准确且不自算；字段仅对自算成本/构成展示有用，两者皆无） |
| AskUserQuestion 每问 `annotations.unanswered`（`skipped`/`replied_in_chat`/`dismissed`，capability `ask_user_question_unanswered_v1`） | SDK 0.3.312 | 问答卡可显示「已跳过/已关闭」终态，免猜无答复原因 | web AskUserQuestionFooter | 低 | 已立项（2026-10-28，用户拍板；语义=mobi→CLI 答案载荷，只做 skipped；spec/两票在 `.scratch/askuserquestion-unanswered/`，跟进 pending #127） |

另：0.3.309 `extractFromBunfs` 改为按字节校验复用 + 独立临时目录——mobi 编译态直接受益（SDK 升级后不再复用陈旧提取二进制），无需 mobi 侧动作，已随本次升级生效。
