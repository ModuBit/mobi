# Session（会话宿主）

会话宿主侧的领域语言：会话控制方向、锚点、轮次变更。

会话宿主 = 会话子进程内运行的 mobi 代码（`packages/session/`）。daemon 启动宿主，宿主经宿主通道回连 daemon。Claude Agent SDK 运行在宿主内；Claude Code 运行在 SDK 启动的独立子进程中。会话恒为 remote（Web 驱动），local 模式已退场（ADR 0013）。

## Language

### 会话控制方向

**remote 模式**:
远程控制——会话经 daemon 由 Web 端驱动；会话宿主通过 SDK Query 与无终端界面的 Claude Code 子进程交互。**当前唯一模式**。
_Avoid_: headless 模式（旧口头称呼）

**TUI 接续（mobi fork）**:
把 Web 会话的上下文复制成一个独立的本地 Claude TUI 会话（`claude --resume <nativeId> --fork-session`）；两条分支此后互不影响，终端分支不写 mobi 数据库、不出现在 Web。见 ADR 0013。
_Avoid_: 接管（那不是 fork，会与原会话共享 transcript）

### 预热池（设计术语，尚未上线）

**待命宿主**:
为新建会话提前启动、尚未完成**移交**的会话宿主。即使已经**认领**，移交前也仍归预热池回收。
_Avoid_: 空会话（已创建但尚无消息的会话不是待命宿主）

**认领**:
将待命的 Claude Code 子进程绑定到这次新建会话所选的工作区和配置。认领成功不代表会话已**移交**。
_Avoid_: 创建成功、脱池

**移交**:
**认领**成功后，正式接管会话的决定已持久化。**待命宿主**自此脱离预热池，daemon 退出不再触发它的回收；Claude Code 子进程仍随会话宿主回收。
_Avoid_: 把收到网页响应或会话行出现当成移交完成

### 锚点

两个锚点同源（都取自消息的 native uuid），方向相反：rewind 从锚点**向前丢弃**，fork 从锚点**向前保留**。

**Rewind 锚点**:
rewind 的回退目标——用户消息的 nativeId，激活时换算为其前最近一条 assistant entry（resumeSessionAt 保留锚），截断重启只保留该锚（含）之前的历史。
_Avoid_: 直接把用户消息 uuid 当 resumeSessionAt（会保留该条导致重发重复）

**分叉锚点**:
fork 的分叉基点——agent 回复消息的 nativeId，激活时直接作截断式 fork 的 resumeSessionAt（含该条），分叉会话的历史锁定在点 fork 时刻的锚点，不受 parent 后续变化影响。
_Avoid_: 分叉点（口语）、fork 点

### Query 重启

**Restart module**:
remote 模式中 Query 重启的单一状态所有者。rewind 与 output style 切换只向它提交重启意图；它统一管理异步准备占位、待执行单槽、消息队列清理与退出哨兵配对，launcher 负责消费和完成请求。
_Avoid_: 让 handler 或 launcher 直接读写 pending / in-flight 标志，或者自行清队列并注入哨兵。

### 权限审批

**权限审批（Permission Approval）**:
工具执行前向用户征求许可的请求——SDK 经 canUseTool 回调到会话宿主，宿主落 pending 卡片等用户裁决。裁决语义按权限模式分流：`shouldBypassApproval` 收口「模式驱动的免审放行」判定（策略模型的演进点：替换其内部判定，调用方不动）。
_Avoid_: 自动审批/AutoApproval（auto 是 SDK 模型分类器审批档的专名，不可挪用）、把 MCP elicitation 混入（那是征询不是审批）

**问询（Question Tool）**:
agent 向用户征答的表单工具（AskUserQuestion / RequestUserInput）——不是权限请求，放行等于替用户答题，任何模式（含 YOLO）都不自动放行。与权限审批共用 canUseTool 入口但语义分道，由问询判定先行分流。
_Avoid_: 当作特殊工具的审批处理、YOLO 代答

**YOLO 档（bypassPermissions 的用户语言）**:
工具执行免审：凡走到权限审批的工具一律放行（静默）。SDK 声称 bypass 下不回调 canUseTool，实测对部分工具（如 MCP 工具）仍回调——免审放行正是兜住这个缺口。边界：免审不免答（问询照弹）。
_Avoid_: 用「不问」概括（dontAsk 也是不问但语义是直接拒；bypass 是不问直接放——命名与表述都取 bypass 语族）

### 轮次变更

**轮次变更（Turn Diff）**：
一轮对话造成的文件变更事实——会话宿主在轮次结束时合成并落库的 custom 消息（shared「自定义事件」形态，name=`turn-diff`）。事实源按 v3 供数反转分层：归因主源 = turn 内工具层内容对累积（本会话 Edit 族，封口归档供历史轮回看）；实况兜底 = 相邻两轮快照之间的 git 差异（累积为空才回落）；非 git 目录退化为工具事件投影的近似口径。文件清单与增删统计只有一个权威口径，聊天卡与审查视图共用同一份事实。
_Avoid_: 逐次编辑流水（那是工具行粒度，不是轮次粒度）、双口径统计（卡片与审查的数字必须同源）、把快照 diff 当主源（并发会话/手改会互相归因）

**轮次快照（Turn Snapshot）**：
轮次边界上对工作区可追踪内容的一次 git 目录快照——只落 git 对象与引用，不产生提交、不进入分支历史、不触碰用户暂存区与工作区。轮次变更的实况兜底 = 相邻快照之差；快照引用按会话聚集、随会话生灭（会话删除即清理引用，未清理的引用只钉住压缩字节，无运行时成本）。
_Avoid_: 全文备份/内容快照（快照引用已有 git 对象，不复制文件内容）、影子提交（没有 commit）

**上一轮（Last Turn）**：
审查 turn 档的缺省语义 = 最新封口归档轮（供数器 `TurnAttributionProvider` 收口，归因口径）；归档未覆盖时回落快照链口径——store 的 `lastTurnDiff`（base = 链尾 -2、head = 链尾，引用与 per-file diff 一并返回）。链不足两颗（baseline 缺失/空仓库无链）= 拿不到上一轮（`null`，消费方各自降级：合成器退投影口径、审查档位置空）；空轮（两树内容无差异）= git 口径但零变更（空 files，不发卡），两者不是一回事。不存在 HEAD 兜底语义（`632048b2`：不裹挟历史未提交变更）。
_Avoid_: 各消费方自行从链推导「上一轮」（口径双写）、HEAD 树兜底（裹挟历史改动）、绕开供数器直查归档或快照链

### 进程内组件

**会话传输（SessionTransport）**:
CLI↔daemon socket 的连接生命周期 module——建连鉴权、断线重连（内置自动重连 + 服务端断开的手动兜底退避，loopback 口径 0.5s 起封顶 5s）、connect_error 节流落盘、ack 发送咽喉（emitWithAck 统一超时）、keepAlive 心跳。不含任何会话语义——唯一例外：keepAlive 搭车的治理快照（见「治理快照」）。
_Avoid_: 在协议层直接摸 socket（emit/timeout 散落）、把重连退避当远端 hub 时代口径调（1s→30s 已随单机化作废）

**治理快照（SessionGovernanceSnapshot）**:
随 2s volatile session-alive 心跳搭车上报的会话水位事实——state（active/idle）、lastActivityAt（LRU 排序键）、gateBlockers（休眠阻塞项快照，与 dormancy gate 同源）、rss（30s 粒度抽稀）。daemon 侧 SessionRegistry 登记供 Governor 预算决策；**不参与 gate 判定**（gate 只在会话进程本地求值）。volatile 丢拍无害（连续采样不是事件）。
_Avoid_: 给治理字段单开上报通道（必须搭车心跳）、让 daemon 侧快照反过来参与 gate 判定（推翻 dormancy spec 裁决）

**会话协议（SessionChannel）**:
CLI↔daemon 的会话语义 module——入站分流（用户消息入队 + seq 记账 + 断线 HTTP 补拉）、出站消息五族、流式快照三方法、事实与状态上报（单一 `report` 出口，kind 映射回各 socket 事件，wire 不变）、rewind 两段回报（可靠队列）、agent 编排 RPC、metadata/agentState 版本化 CAS。连接反应（补拉/重基线/存活上报）由它响应传输回调。
_Avoid_: 绕开 report 直接 emit 事实类事件、把传输保活语义（重连/心跳）写进协议层

`ApiSessionClient` 是两者的装配门面：生命周期编排（IdleTimer/RpcHandlerManager/flush/close 次序）+ 对消费者的 EventEmitter 事件；37 个公开成员零迁移。

**会话运行（claudeRemote 单轮）**:
remote 会话单轮运行 module，interface = 轮次装配参数（RemoteRoundParams，含 rewind/fork 子对象）+ 消息源 + 事件汇三分组（深化候选④票①）。SDK options 装配、attach 编舞（预热/提前激活/fallback/截断四路径）、双循环协调都在其后。
_Avoid_: 给它加第 N 个回调参数（新事件进事件汇 interface）、把 launcher 的编排逻辑写进运行层

**事件汇（RemoteSessionEvents）**:
会话运行 module → launcher 的全部回调与能力回投，单一 listener 对象。字段名与历史回调名一致（零翻译），可选性是调用契约——缺省 onRewindRefusal 即「非 rewind 轮」的语义门控。
_Avoid_: 往轮次参数里塞 on* 回调、绕开 listener 直接透传散回调

**消息源（MessageSource）**:
本轮待投递用户消息的拉取与交回（nextMessage + onCollectedMessageAbandoned）。独立成组的意义是测试面——事件汇 fake + 可控消息源可直驱运行层，锁 attach 编舞（提前激活/fallback/rewind/fork 四路径）的对外可观察行为。
_Avoid_: 测试里构造整套 launcher 才能驱动 claudeRemote

**转换链（SessionStreamRuntime）**:
SDK 消息 → 落库行的转换装配 module（深化候选④票③）：converter（SDKToLogConverter）、出站排队（OutgoingMessageQueue 的 tool_use 配对延迟与 FIFO 仲裁）、流式快照发送器工厂三件单一归属。dispatch 的「result 先入列再触发轮次合成」顺序契约在此锁定（此前靠跨文件时序注释维持）；运行层经 `createSnapshotSender` 消费，不再借 converter。
_Avoid_: 在 launcher/运行层直接 new converter 或 OutgoingMessageQueue、把停止/撤回语义写进转换链（经 dispatchHooks 注入）

**轮次变更合成器（TurnDiffReporter）**:
轮次变更合成与 turn 封口归档（`turnArchive`/`turnFulltext`）在 `claudeRemoteLauncher` 主循环装配一次；合成消息经转换链入列（FIFO，卡片排在 result 与延迟中的 assistant 消息之后）。
_Avoid_: 把观测构造散到多个消费点；再加模式分支（local 已退场）

**SessionStart Hook**:
SDK 进程内回调（`claudeRemote`）；捕获 native session id 变化，绑定守卫见 `claude/utils/sessionIdBinding.ts`。local 模式与 HTTP hook server 已退场（ADR 0013）。

**mobi MCP Server**:
承载 `change_title` 等面向模型的工具的 MCP server；进程内 SDK server（mobi-apps / mobi-core），零端口零临时文件。

### goal 观测链（mods-goal-channel）

**Transcript Tap（mod 侧 tap）**：
mod（CC function hooks）侧的 transcript 观测契约——`session.append` 事件按 shared 契约单源（`TRANSCRIPT_TAP_SESSION_APPEND_RULES`，与 cli 插件资产 config.mjs 测试锁定等值）过滤后，把仅元数据信封 fire-and-forget 推给 per-session 信号桥。行本体永不过 tap——信号只当「去读尾部」的铃，载荷由尾扫从 transcript 读出。
_Avoid_: 在 tap 里转换行内容（session 零 goal 语义）、把 tap 信号当可靠通道（mod 出口丢信号由消费端补偿扫描兜底）、在 hooks 模块里用 process/node:fs（沙箱禁用）

**信号桥（Bridge）**：
per-session 的 HTTP-over-UDS listener（socketPath 经 `MOBI_BRIDGE_SOCK` env 注入 claude 子进程），信封 `{type, payload}` 按 type 分发给进程内订阅者。会话进程内唯一实例；启动失败 warn 后无桥运行——观测链路故障绝不影响会话本身。
_Avoid_: 往信封塞行内容（桥只传元数据信号）、多会话共享 socket、订阅者异常外溢（分发处吞掉并 warn）
