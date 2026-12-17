# Daemon（单机自足服务器）

daemon 侧的领域语言：会话实体的持久化与多端同步。

## Language

### 进程拓扑

**daemon**:
单机自足的服务器进程——原 hub（Web + Socket.IO + SQLite）与 runner（spawn 管线）合并后的唯一常驻服务（machine 层已随 ADR 0011 彻底移除）。每台机器一个 daemon，承载 Web 服务与会话子进程 spawn / 跟踪。
_Avoid_: hub（历史名，文档不再用）、中心服务器（多机语义已废）

**宿主**:
daemon 进程内 spawn 并跟踪会话子进程的一方（原 runner 职责，同进程化后并入），代码承载为 `ExecutorHost` 接口 + `LocalExecutor` 实现（`packages/daemon/src/executor/`）。「宿主通道」「宿主端口」中的宿主均指它。
_Avoid_: runner / machine（进程角色与路由概念均已废，单机世界无路由标识）

**宿主通道**:
会话子进程回连 daemon 的独立 loopback listener：只绑 `127.0.0.1`，端口 = 主端口 + 10000（`MOBI_HOST_PORT` 覆盖），承载 `/cli` Socket.IO namespace 与 `/cli/*` HTTP 路由。不经 frp 暴露，外网物理不可达（主端口对这些路径 404）。
_Avoid_: CLI 端口、内部端口（不指明 loopback-only 与独立 listener 语义）

### 会话实体

**会话行**:
daemon 中一个 mobi 会话的持久化实体。一个会话行的生命周期内可以跨多个 native session（如 /clear 换链、fork 激活换链），归属关系靠消息行的 metadata 维系。
_Avoid_: session（与 native session 口语混用）

**native session**:
Claude Code 侧的会话链（一个 transcript 文件）。会话行经 metadata.nativeSessionId 绑定当前链；/clear 前的旧链仍在盘上但不等于会话行的当前链。
_Avoid_: 原生会话

**消息行**:
归属唯一会话行；metadata.nativeId 是其在 native transcript 上的锚、metadata.nativeSessionId 记录所在链。去重键是会话行 + localId，范围限单会话行。
_Avoid_: message（与 native transcript entry 混用）

### 临时敏感信息（设计术语）

**临时敏感值**:
用户交给 Mobi、在有限时间内供命令使用的敏感信息。凭证只是其中一种；它不是发给模型的消息内容。
_Avoid_: 把所有值都称为凭证、表单答案、环境变量名

**敏感信息申请**:
会话向用户请求提供并允许使用某项**临时敏感值**的交互。每项申请属于发起它的工具调用；提供一个值可以同时满足仍在等待同一**敏感值引用**的申请，不会恢复已结束的申请。
_Avoid_: 问询答案、单次命令审批

**使用许可**:
用户允许同一 Mobi 实例中自己可操作的所有会话，在可用期内使用指定**临时敏感值**的许可，不归发起申请的**会话行**独占。
_Avoid_: 单会话授权、保存敏感值

**敏感值引用**:
在运行配置或工具结果中指代**临时敏感值**的非敏感标识。同一个引用在同一可用范围内，同一时刻只指向一个可用值；知道引用不等于拥有**使用许可**。
_Avoid_: 敏感值本身、授权令牌

**可用期**:
在 Mobi 中，尚未取得**临时敏感值**的命令可以使用它的时间段；不等于该信息在外部系统中的有效期。

**移除敏感值**:
用户提前结束**临时敏感值**的**可用期**。只阻止后续取得该值，不影响已经取得该值的命令，也不吊销外部凭证。
_Avoid_: 停止命令、吊销凭证

### 会话保留

**会话状态**:
会话行的持久保留状态，三态：`online`（会话子进程附着，含空闲与执行中）、`dormant`（无进程可唤醒）、`archived`（休眠 + 从主列表隐藏 + 禁收发）。按事件迁移、心跳不写；「正在执行回合」是瞬时事实，不进此状态。
_Avoid_: running（有歧义：轮次结束待输入也算 online）、close/closed（概念整体作废）、把 lifecycleState 当用户可见状态

**休眠**:
把会话子进程停下、进程内状态落盘、可随时唤醒的动作；会话仍留在主列表。
_Avoid_: 关闭、停止

**归档**:
休眠 + 从主列表隐藏的收纳动作；归档期间不可查看内容、不可收发消息，取消归档后回到休眠态。
_Avoid_: 与休眠混称（归档必然先休眠，休眠不一定归档）

**删除**:
不可恢复的清理动作：会话行、消息、native transcript 与干净 worktree 一并移除；脏 worktree 保留并告知。
_Avoid_: 归档（归档可逆、不回收磁盘）

**退出态**（lifecycleState='exited'）:
会话子进程每次退出时写入的内部事实，与用户可见的会话状态无关。存量行的旧值 `archived` 读时按 `exited` 处理。
_Avoid_: 与「会话状态」的 archived 混用

### 消息投递

**投递队列**:
人（Web 用户）发出的消息在会话内的待泵区——等 agent 空闲才被取走，取走前可取消或回填编辑。**队列是人的排队区**，不是通用投递通道。
_Avoid_: 消息队列（与 SDK input stream 混称）

**入队**:
消息落库时被标记为 `queued` 并进入投递队列。**只有人发出的消息入队**；会话之间投递的消息不入队——落库即终态，由 daemon 经 RPC 直推给目标会话，因此不可取消、不可编辑，也不会在 Web 上呈现排队态。
_Avoid_: 排队、进队列

**跨会话消息**:
一个会话投到另一个会话的消息。与人发言同形（role=user、正文包 `<cross-session-message from-name="…">` 信封），收件方据此用同一来源回复；mobi 自发投递的那一类另把发件方会话 id 记为 meta 一等字段 `fromSessionId`（CC 原生 peer 消息只有名字，反查不到会话、也无消息身份）。当前来源有二：Claude Code 原生（走本机 UDS，mobi 只观测）与 mobi 自发（`send_message_to_session` 投递，落库不含信封）。
_Avoid_: thread（orca 式的独立线程实体，本仓库不引入——会话自身即线程）、会话间消息

### 分叉

**分叉会话**:
从 parent 会话某条 agent 回复分叉出的独立会话行：建行时复制锚点所属 turn（必要时延伸到该 turn 的 result 行），激活后拥有自己的 native session，与 parent 互相独立。
_Avoid_: fork 会话（口语可，正式文档用「分叉会话」）

**parent 会话**:
分叉来源会话。分叉激活后 parent 的任何变化（继续对话、rewind）不影响分叉会话已锁定的历史。
_Avoid_: 源会话

**待激活态**:
分叉会话已建行（含复制消息行与预生成 native id）但 CC transcript 尚未物化；用户发出首条消息时激活。放弃 = 删除该会话行。
_Avoid_: 空会话、pending fork（内部代号可用）

**分叉创建**:
`SessionForkStore.createFork(parentSessionId, anchorNativeId)` 是创建规则的权威入口：模块自行校验 parent 与锚点资格、解释上下文边界和 turn 范围、生成 native id，并在单事务中建行和复制消息。`SyncEngine` 只负责 namespace 访问协调与成功后的缓存/SSE 衔接。
_Avoid_: 由调用方传入 parent 行、turnStartSeq 或预生成 native id（会绕开分叉资格与范围规则）

### 流式消息同步

**快照同步**:
agent 回复生成期间，会话子进程、daemon 与 Web 之间传递并衔接当前消息内容的同步过程。完整快照是可独立解释的版本基线，快照增量只描述相对某个基线的后续变化。
_Avoid_: 消息同步（范围过宽）、流式转发（忽略基线与追赶语义）

**运行状态投影**:
daemon 将已持久化的消息内容按到达顺序归约为 `runtimeState`（todos、tasks、teamState、backgroundTasks、foregroundTasks）的过程。`SessionMessageRuntimeProjector` 是规则、跨消息配对状态和持久化顺序的权威入口；Socket handler 对这部分只负责校验、鉴权、调用与发布。
_Avoid_: 重建完整消息（投影只生成当前摘要）、在 Socket handler 内直接合并 runtimeState

**前台任务**（foregroundTasks）:
Agent 类工具在前台执行中的清单，由 daemon 从消息投影维护（tool_use 入、tool_result 出、轮次 result 到达清扫孤儿）。与「后台任务」（backgroundTasks，会话子进程上报通道）相对；与「任务列表」（tasks，TaskCreate 条目）无关。等待审批与执行中统一视为运行中，无状态字段。
_Avoid_: 前台 Agent 面板数据（那是消费方视角）、运行中任务（面板标题，涵盖前台 + 后台两类）

**消息事实处理**:
daemon 对会话子进程上报的 `pushed`、`bound`、`attached`、`acked`、`lifecycle`、`withdrawn` 事实做字段收窄、幂等或单调落库，并生成领域 publication 的过程。`SessionMessageFactsProcessor` 是这些规则及连接级 native session 上下文的权威入口；Socket handler 只校验批次外层与访问权，并把 publication 翻译成 room / SSE 通知。
_Avoid_: 在 Socket handler 内按 fact kind 直接写库、把 Socket/SSE 对象传入事实处理模块

**消息受理**:
daemon 对会话子进程上报的终态消息行的落库受理：nsid 补写（连接级上下文经注入 enricher）、position 锚定（positionBeforeResultId → 归属 result 行 position_at − 1）、上下文边界指针推进、流式快照清理，以及运行状态投影的编排；rewind 软删（幂等重放判定 → 消费受理上界 → 软删除）同由其 `rewindTruncate` 受理。`SessionMessageIntakeProcessor` 是这些规则的权威入口，以惰性 publication 产出；Socket adapter 只做载荷校验、访问权判定与 publication 翻译（CLI 房间广播 + message-received / session-updated SSE）。
_Avoid_: 在 Socket handler 内内联落库规则（规则必须有主）、把受理与「消息事实处理」混称（事实是消息行的后续状态流转，受理是首次落库）

### 消息出口

**出口剥离**:
消息行离开 daemon 供 web 消费时，按工具策略对 tool_result 重内容做的展示层瘦身——文件类工具结果替换为占位、其余工具截断，Task 族与失败结果豁免。消息行在存储中始终是完整事实层；剥离只作用于消费边界、不可变命中才拷贝，不改存储事实，可随时调整或回退。
_Avoid_: 数据删除（存储未动）、脱敏（目的不是安全）、内容裁剪（不指明发生在消费边界）

### goal 投影

**goal 投影（Goal 投影）**：
消息受理点从 attachment.goal_status 原始行派生 runtimeState.goalStatus 的投影——进行中（met:false）写入完整 GoalStatus，达成（met:true）删字段不驻留（吊顶即清）。载荷口径 shared 单源（parseGoalStatusAttachment / GoalStatusSchema，web 聊天流标注同口径）；呈现收敛在 daemon 派生 + web 渲染，session 零 goal 语义（原始行透传自 mods-goal-channel 通道）。
_Avoid_: 在 session 侧做 goal 语义转换、让达成态驻留 goalStatus（吊顶永挂）、字段口径在 web 另写一套

### 本机执行

**会话执行访问**:
daemon 内本机执行消费面的单一入口（`SessionExecutionAccess`）：session 寻址族（按会话行解析 cwd 后落执行层：文件读写/上传替换/审查六方法）、host 直调族（web 端点自带 cwd/homeDir 的纯转发）、web 工具配置族。web 路由直接消费它；SyncEngine 只保留真编排（spawn/resume/wake/fork/rewind/dormancy），不再做透传。寻址规则（ADR 0006）：session 寻址、本机执行、无条件单路径，cwd 缺失显式报错、不回退会话 socket。
_Avoid_: 在 SyncEngine 上加回透传方法（透传链正是深化候选②要消灭的）、在路由里自行查会话行解析 cwd（寻址规则单源在 module）

**会话追踪表**（`SessionTrackingTable`）:
executor 侧会话行的单一持有者（架构评审候选⑧）：表行与 spawn 等待端（awaiter）按 pid 同生共死收编同体——webhook 登记/回填/resolve、failAwaiter（exit/error 先于 webhook）、remove、prune、唤醒去重、追踪补登全部经表方法；纯函数族（sessionTracking/spawnDedup）保持独立签名由表转发。
_Avoid_: 绕开表直接操作 Map 或手写 awaiter delete 配对（此前 6 处配对散在闭包各路径）、给表加业务编排（spawn 编排在 spawnSession.ts）

**spawn 编排**（`spawnSession`）:
daemon spawn 会话子进程的编排主体（架构评审候选⑧）：模块级函数 + 全副作用经 SpawnSessionDeps 注入（fs/spawn/worktree/isProcessAlive/追踪表/结果上报），测试假件驱动（dedup/目录文案树/worktree 清理时机/webhook 等待七场景）；errno 文案树与 webhook 失败消息是导出纯函数。startExecutor 只剩装配。
_Avoid_: 往编排里加闭包自由变量（新状态进追踪表）、绕过 deps 直接 import 副作用件（假件驱动即失效）

### CLI socket

**CLI socket 能力集**（`SessionSocketCapabilities`）:
socket 层消费的 daemon 侧会话能力的单一声明源（`socket/capabilities.ts`，架构评审候选⑥票①）：factsSink / emitCliNewMessage / onWebappEvent / hasActiveSseConnection / publishUiCommand / agentSessions 六项实体签名一份，`SocketServerDeps` / `CliHandlersDeps` / `SessionHandlersDeps` 三层只做 Partial/Pick/getter 投影——改一个能力签名从跨 4 文件变一处。factsSink 的载荷类型另有声明源 `sync/sessionFacts.ts`。组装层 socket server 先于 SyncEngine 创建（真环），惰性项在 SocketServerDeps 侧写 getter 投影、connection 时解包。
_Avoid_: 三层 deps 手写能力字段（漂移前科：emitCliNewMessage 链式投影 + factsSink 手写三遍丢字段）、绕过 capabilities 直接引 SyncEngine 内部类型当 deps

**会话治理登记簿**（`SessionRegistry`）:
session-alive 心跳搭车的治理快照（state/lastActivityAt/gateBlockers/rss/mode）的 daemon 侧登记处——纯内存不落库（daemon 重启即丢，进程存活探测兜底），stale 窗口 30s，session-end 即时离场。Governor 的预算数据面；当前只登记与查询，不做决策，**不参与 dormancy gate 判定**。
_Avoid_: 往 Registry 加落库或决策逻辑（决策归 Governor）、把 registry 快照当 gate 判据（gate 在会话进程本地）

**会话预算闸**（`SessionGovernor`）:
会话进程数的全局回收治理（executor spawn 管线前置位，dedup 之后）：cap = max(6, floor(总内存/3GiB))，可被 settings.sessionGovernor.maxActive 覆盖（钳下限）；记账 `effective = 活跃进程数（追踪表现读自愈）+ 在途 spawn − 逐出在途`。**user 来源（新建/resume/fork 激活/投递唤醒）到顶永不拒绝**——走逐出降级链：第 1 档 LRU（idle ≥120s）、第 2 档放宽（去时间门槛选 idle 最久）、第 3 档兜底放行（记 governor_over_cap，短暂超 cap 随会话结束回落）——cap 是「回收水位线」不是「准入墙」（单用户产品裁决）。warm/prewarm 到顶 yield（预热不是承诺）。**state=active（跑 turn 中）与 local 会话永不逐**（local 仅占名额、rss 不计汇总，总纲裁决 #12）。
_Avoid_: 让 Governor 判定 dormancy gate（gate 在会话进程本地）、给 user 来源加 yield/拒绝（单用户产品永不拒绝创建）、绕过 acquireSlot 直接 spawn（记账失真）、给 in-flight/逐出记账加落库（自愈源在追踪表与 Registry）

**会话苏醒**（`SessionReviver`）:
把一个非活跃会话行拉回活跃的单一编排点（`sync/sessionReviver.ts`）：access 校验、唤醒去重、resume 参数组装、already-running 语义、等待 active、mergeSessions 收敛都在这里。`intent`（activate / prewarm）是预算分级的唯一来源——映射到 Governor reason（user / warm）只此一处，**不进入跨进程协议**。手动恢复与发消息唤醒都走 activate；点开热身走 prewarm。warm 的防抖与遥测不属本模块（WarmOnOpenCoordinator 是前端信号适配器）。
_Avoid_: 在 syncEngine 或路由里另写一份 resume 组装、把预算语义放进 shared hostProtocol（协议层不承载 daemon 内部预算概念）、新增唤醒入口自己拼 spawn 选项

**点开热身**（`WarmOnOpenCoordinator`）:
点开休眠（pause 态）会话停留 ≥2s → 触发冷 resume 的防抖协调器——用户发首条消息时会话已就绪。信号复用既有通道（snapshot-resync = 打开，visibility 变化 = 滑走），不新建上报；预算走 acquireSlot('warm')，yield 即放弃（预热不是承诺）；冷 resume 复用休眠唤醒管线（wakeSession）。只热身 pause 态（active 不需要，stop/archive 终态不可 resume）。
_Avoid_: 给热身新建 web→daemon 信号通道（resync/visibility 已覆盖）、warm 排队或重试（下次打开重新计防抖即可）

### 退出清理

**退出清理链**（`QuitCleanup`）:
daemon 退出时的逐项清理编排——命名 handler 注册表（重复 name 注册期报错）+ 并发分批（≤4）+ 逐项计时 + **总时限（2s 预算，对齐 supervisor KILL_GRACE_MS 5s 的内部分配）到点放弃未完成者并落名单**，不阻塞退出。降载与进程级关停（executor/server stop）不在此注册表内，由 daemonEntry 编排：handlers → executor.stop → server.stop。
_Avoid_: 给单个 handler 设独立超时（总时限是唯一闸）、把进程级 stop 塞进注册表（编排序与注册表职责不同）
