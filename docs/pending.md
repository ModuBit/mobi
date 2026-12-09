# 待确认逻辑

记录暂时跳过、稍后需要深入梳理的逻辑。

> 已完成/已失效条目定期清理，历史内容见 git log。**条目编号保留不复用**（代码注释、memory 中有 `#40` 式引用）。

---

## 8. Snapshot 全量推送的带宽优化

> ✅ 2026-09-09 已交付（票 01-03 全部完成，fist-milestone 分支）：CLI→hub 与 hub→web 两段 delta 化，链路无 diff（CLI 从 buffer 状态变迁直接产 op）。E2E 实测 cli→hub 增量均 ~176B/帧 vs 全量追赶 ~2.1KB/帧；断线恢复矩阵（SSE 重连/CLI socket 重连 forceFull/legacy 混版本）全过。流量观测常驻 `MOBI_SNAPSHOT_STATS=1`（hub 日志 `[snapshot-stats]`）。spec 见 `.scratch/snapshot-delta/spec.md`。以下为原始记录。

**相关文件**：

- `packages/session/src/claude/utils/streamSnapshotSender.ts` — Snapshot 生成与发送
- `packages/web/src/ui/base/markdown/Markdown.tsx` — 前端逐字揭示渲染

**现状**：

- CLI 每 500ms 发送一次完整累积内容的 snapshot（非 delta），保证断线重连/刷新后内容完整
- 典型场景（5000 字符回复、20 个 snapshot）实际传输量约为增量的 20 倍
- 本地/局域网场景下带宽开销可忽略，可靠性收益远大于传输成本

**待优化场景**：

- Hub 部署到云端或同时有大量客户端连接时，重复传输会成为瓶颈
- 超长回复（5 万字符+ tool output）累积传输量可达 MB 级别

**优化方向（delta + checkpoint）**：

- 常规 snapshot 发送增量 delta（仅新增内容），客户端本地累积拼接
- 每隔 N 次（如 5 次）发送一次全量 checkpoint，用于客户端校验和断线恢复
- 客户端断线重连时，从最近 checkpoint 恢复后继续接收 delta
- 增加客户端累积状态管理和 delta 校验逻辑，复杂度中等

**优先级**：

- 低优先级，当前本地/局域网场景无需优化
- 当 Hub 上云或多客户端并发时再实施

---

## 15. 工作区列表分页/限制展示数量

**现状**：

- `SidebarWorkspaces`（PC）和 `MobileMenuDrawer` 内嵌工作区列表（Mobile）均全量展示所有工作区折叠组
- 工作区组本身是折叠的（只显示一行标题），占用空间小
- 工作区数量从会话 path 聚合而来，当前场景下一般 3\~8 个，不会无限增长

**潜在问题**：

- 引入 Workspace 实体（#14）后，用户可能手动创建/关联大量工作区
- 长期使用后历史工作区积累可能超过 20+，导致列表过长

**优化方向**：

- 默认展示最近活跃的 N 个工作区（如 10 个），其余折叠到"更多工作区"入口
- 或引入工作区归档机制，归档后不在主列表展示
- 待 Workspace 实体落地后根据实际数据量决定

---

## 16. 通知角标跨端同步

**相关文件**：

- `packages/web/src/core/data/stores/notificationBadgeStore.ts` — 角标状态（一期前端本地）
- `packages/daemon/src/notifications/` — 通知中心（未来扩展点）

**现状（通知重设计一期）**：

- ready/permission 角标仅在前端本地 store 维护（`sessionId → {ready, permission}`）
- 进 session 详情页时清零；跨设备不同步
- 多设备场景：设备1 收 toast 产生角标，设备2 不知道；用户在设备2 上看不到角标

**后续方向**：

- Hub 维护每个 session 的未读 ready/permission 计数（runtimeState 同模式）
- 前端通过 SSE / session 查询获取，跨设备一致
- 进详情页时上报"已读"，Hub 清零
- 代价：Hub 写入 + 清理逻辑，约中等复杂度

**触发条件**：多设备使用成为常态、用户反馈角标不一致时实施

---

## 26. 评估是否换掉 `@socket.io/bun-engine`（触发式，非现在）

**背景**（2026-06-25）：上传流式管道（#23）定位到 `@socket.io/bun-engine` 0.1.1 的发送方向二进制附件 bug（`parser.encodePacket` 用 `Buffer.isBuffer` 判断，对 `Uint8Array` 走字符串拼接 → cli `parse error`）。已用 `bun patch` 修复（`patches/@socket.io%2Fbun-engine@0.1.1.patch`：`Buffer.isBuffer` → `ArrayBuffer.isView`，对齐官方 engine.io-parser）。

**为何现在不换**（触发式评估，不是立即行动）：

- patch 是 **1 行 + skill 维护流程**（upgrade-deps 第七步覆盖移除/迁移/重做），维护成本近乎零
- 「维护不活跃」对 patch 反而**有利**：它不更新 → patch 绑定 0.1.1 永远有效；真正风险是 bun-engine **别的 bug** 没人修，而非 patch 本身
- 换方案代价高于收益：
  - `@rvncom/socketio-bun-engine`（社区 fork）：从**官方包**换到**单人维护 fork**，信任降级，未必更稳
  - 默认 engine.io + ws：失 Bun 原生 WS + 重新引入 ws-on-Bun 兼容性赌注（这正是 bun-engine 当初要规避的）+ 全链路 E2E 回归（terminal/session/machine/upload 全走 socket）

**GitHub 现状**（2026-06-25 查证）：

- `socketio/bun-engine` 官方 issue 仅 [#8](https://github.com/socketio/bun-engine/issues/8)/[#9](https://github.com/socketio/bun-engine/issues/9) + 0 PR，无人报告此 binary bug
- 社区已有 fork [@rvncom/socketio-bun-engine](https://github.com/rvncom/socketio-bun-engine)（v1.1.5，含 bug fix + active maintenance）佐证 bun-engine 确有未修痛点
- socket.io 生态有大量同方向 binary 问题（[#3143](https://github.com/socketio/socket.io/issues/3143) server 收 Uint8Array 变 Object / [socket.io-parser #78](https://github.com/socketio/socket.io-parser/issues/78) binary 附件不解码 / [#4828](https://github.com/socketio/socket.io/discussions/4828) Bun 替换 ws 的行为差异）

**换方案的触发条件**（出现任一即重新评估）：

1. bun-engine 出了**别的、patch 修不动的 bug**（不活跃 = 没人修，致命）
2. `@rvncom/socketio-bun-engine` 证明**长期稳定 + 社区广泛采用**（从单人工作区变可信）
3. socket.io 官方**明确放弃** bun-engine
4. 工作区遇到 bun-engine 的**另一个阻塞问题**（那时一次性换掉，回归成本摊销）

**备选方案**（触发时评估）：

- A. 换 `@rvncom/socketio-bun-engine`（同 Bun 原生 WS 架构，迁移成本最低）
- B. 换默认 engine.io + ws（官方但失 Bun 原生性能 + ws-on-Bun 兼容回归）
- C. hub→cli 二进制段改 base64（绕过，膨胀 33% 仅内网段，半改善）

**优先级**：低，触发式。无触发信号则保持 patch 现状。

---

## 28. 中途采纳（agent 运行时新消息自动 interrupt、在 tool 边界采纳）

**状态**：❌ 2026-09-06 用户拍板不做（当前「轮次级排队」已够用，interrupt 编排复杂度不值）。以下调研记录留档，若未来体验反馈反转可重启。

**背景**：排队消息功能（本次实施）落地后，消息入队默认是「轮次级」采纳——等当前 agent loop 跑完（`ResultMessage`）才被 SDK 拉取。本项是再进一步的「tool 边界级」采纳：agent 运行时用户发新消息 → mobi 主动调 `queryRef.interrupt()` → claude 在下一个安全点（当前 tool 跑完）结束本轮 → 队列里这条消息立即被采纳，实现 Claude Code TUI 那种"自然对话、随时转向"的体感。

**为何 deferred**（2026-07-12 用户决策）：

- 本次先交付 hapi 同款的「轮次级排队 + 悬浮 + 取消」体验（gated pump + invokedAt + QueuedMessagesBar + byPosition），已能独立成立
- 中途采纳要在「消息入队」与「出队喂 SDK」之间编排 interrupt 时序（检测 running 状态、interrupt 异步生效、aborted result 触发、`still_queued` 回执对账、interrupt 超时兜底），复杂度中等偏上，单独做更稳

**技术机制**（已验证，待实施时直接用）：

- SDK 官方原生支持：`Query.interrupt()`（"Only available in streaming input mode"），文档把 "Queued Messages (process sequentially, **with ability to interrupt**)" 列为 streaming input 的核心收益
- v2.1.205+ 的 `interrupt_receipt_v1` 能力：`interrupt()` 返回 `SDKControlInterruptResponse = { still_queued: string[] }`（survive interrupt 的消息 UUID），用于取消竞态对账
- 关键约束（SDK 源码 `sdk.mjs` `streamInput` 验证）：SDK 对输入流是 **eager `for await`**，拿到消息微秒级写进 claude stdin、**不门控 loop 边界**。所以"tool 边界采纳"必须靠 interrupt 主动制造提前的 loop 结束，没有第三条路（详见 spec 调研结论）

**与本次功能的衔接点**：

- gated pump 已在 `result`（含 aborted result）统一触发拉取下一条 → interrupt 只是让 result 来得更早，pump 侧无需特判
- `MessageQueue` / `PushableAsyncIterable` / `queryRef.interrupt()`（`claudeRemoteLauncher.ts:88`）本次都已就位，升级时主要加「检测 running + 消息入队即 interrupt」的编排

**Stop 语义已定（选项 2，与 hapi 一致）**：用户点停止 → `interrupt()` 当前 turn → 队列里下一条照跑（不清队列）；hapi 用 `abortController.abort()`+重启 claudeRemote 实现，mobi 用更优雅的 `interrupt()`（不重启 SDK），语义等价。此语义在本次功能中即已生效（gated pump 在 aborted result 时拉取下一条），无需等本项。

**相关文件**（本次功能落地后）：

- `packages/session/src/claude/claudeRemote.ts` — `userInputLoop` / `sdkOutputLoop`（interrupt 编排注入点）
- `packages/session/src/claude/claudeRemoteLauncher.ts` — `queryRef.interrupt()`、`handleAbortRequest`
- `packages/node-core/src/utils/MessageQueue.ts` — 入队时机检测 running

**优先级**：中。本次轮次级体验上线后，若用户反馈"中途转向不够即时"再实施。

---

## 30. 流式逐字渲染仍有偶发不流畅

**背景**（2026-07-16）：流式逐字渲染经过深度修复（见 [docs/architecture/web/streaming.md](architecture/web/streaming.md)）——修复了 5 层叠加问题：① React StrictMode 下 cleanup cancel raf 但 `rafRef` 未归零导致 tick 永不执行；② CLI snapshot/full 的 localId 不一致（sdkUuid ≠ body.uuid）导致 TextBlock 重 mount；③ `isStreaming` 依赖未就绪的 isRunning；④ 首批 `useState(target)` 全显；⑤ full message 后 Markdown 用 content 覆盖 display。E2E 验证 reasoning 逐字渐增（`0→11→17→23→25`）生效。但用户真实环境测试反馈"略有点问题"，仍有偶发不流畅。

**可能残留**：

- 快模型（如 glm）text 一批 snapshot 就完整，snapshot 阶段极短，逐字不明显（非 bug，模型速度限制）
- 某些时序边界（如 snapshot 到达时 isSnapshot 尚未标记、或 isRunning 状态延迟）可能导致个别批次跳变
- 多批 snapshot 间的追赶节奏（速率自适应）可能需调优

**涉及文件**：

- `packages/web/src/ui/shared/useStreamingContent.ts` — 逐字揭示 hook
- `packages/web/src/features/chat/buildBubbleItems.tsx` — isStreaming 判定
- `packages/session/src/claude/utils/streamSnapshotSender.ts` — snapshot flush 节奏

**排查方向**：复现时按 [streaming.md 的调试方法](architecture/web/streaming.md#调试方法) 加 `[BB]`/`[SC]`/`[TICK]` log，依次确认 raf 是否执行（坑 1）、snapshot/full 的 block.id 是否稳定（坑 2）、streaming 是否 true（坑 3）。

**优先级**：中。核心机制已修复，残留为偶发体验细节。

---

## 32. Hub SIGTERM handler 偶发不触发（依赖 exit handler 兜底）

**背景**（2026-07-24）：生产 hub+runner 在 23ms 内同时收到 SIGTERM（进程组批量终止，见 exits.log）。最小复现实验证明 **Bun 能正常触发 `process.on('SIGTERM')` handler**（handler 执行 + exit code=0）。但 exits.log 显示 hub 那条记录是 `reason=error-exit signal=null exitCode=143`——即只有 `process.on('exit')` 兜底跑了，signalHandler 未执行。runner/cli 则正常走了 signalHandler（`reason=signal-term`）。

**现状**：已加 `installExitHandlers` 的 `onExitSync` 选项，hub 在 exit handler 里同步 `clearHubState` 兜底，避免幽灵 pid 残留。退出原因已由 `exits.log` 完整记录（含父进程谱系 ppid/parentCommand，见 P1-4）。

**未解**：hub 的 signalHandler 为何偶发不触发。怀疑信号到达时机与事件循环调度的交互（hub 长期 `await new Promise(()=>{})` 阻塞、或密集同步操作期间信号被延迟到默认退出路径）。需可重现案例才能深入。

**排查方向**：

- 用 `scripts/observe-sigterm.sh`（eslogger/dtrace）在进程外抓 SIGTERM 的发送者与时机，确认信号确实送达
- 在 hub 加一个 `setInterval` 周期性写心跳，对比信号到达与事件循环状态
- 排查 Bun 版本相关的信号处理已知 issue

**涉及文件**：

- `packages/shared/src/exitLogger.ts` — `installExitHandlers` / `onExitSync`
- `packages/daemon/src/index.ts` — `exitCtx` / shutdown
- `scripts/observe-sigterm.sh` — 外部观测脚本

**优先级**：中。兜底已就位，根因待复现。

---

## 41. 会话产出「知识化」——可检索的个人 coding 工作日志

**背景**：mobi 的 hub SQLite 里躺着每一次重构、每一次 debug、每一次架构决策的完整会话记录，但目前**用完即弃**——对话流走完就没人再看。这是 mobi 最大的未开发价值。

**痛点**：「上周 Claude 是怎么修那个 race condition 的？」「上次给那个模块加测试，它的思路是什么？」现在完全没法查，只能人肉翻会话。

**为何是 mobi 独有的机会**：CC TUI 是单会话、不留痕的；mobi 天然汇聚了用户所有会话的完整数据。这个数据资产别人没有，mobi 有，却没开发利用。把 mobi 从「远程查看器」升级成「个人 coding 工作日志/知识库」，是产品定位的质变。

**待探索方向**：

- 跨会话全文检索（会话内容 + 文件路径 + 工具操作）
- 会话摘要（每条会话自动生成「做了什么/改了哪些文件/结论」的结构化摘要）
- 按工作区/时间/关键词聚合的工作日志视图

**技术成本**：低。数据已在 hub（SQLite + 全量消息），缺的是检索索引 + 摘要生成 + 查询 UI。不涉及核心管道改动。

**优先级**：高。投入小、回报是产品定位跃迁，且具备数据独占性。

---

## 42. 多会话「指挥中心」视图

**背景**：重度使用的真实形态不是「一个会话」，而是**同时开多个 Claude 改不同模块**。但 mobi 的 UI 仍停在单会话心智——切进切出，看不到全局。hub 本就是中心化的，天然拥有跨会话视角，缺的是把这个视角做出来。

**痛点**：同时跑 3 个会话时，手机上无法一屏掌握——谁在跑、谁卡在审批、谁先完成了、谁的 context 快满了。得逐个点进去看。

**与既有探索的区别**：记忆中暂停过的 Task Rows 探索（`.mobi/uploads` 源码）是**单会话内**把扁平对话结构化成任务进度；本项是**跨会话**的全局编排视图，方向不冲突。

**待探索方向**：

- 全局会话状态看板（活跃/等待审批/已完成/context 占用，一屏概览）
- 跨会话事件流（按时间合并多会话的关键事件：完成、卡审批、报错）
- 会话间产出对齐（多会话改同一模块时的冲突预警）

**技术成本**：中。hub 数据已就绪，主要工作在 web 端新增跨会话聚合视图 + 查询。

**优先级**：中。差异化最强，但依赖「多会话重度使用」是否为真实场景——若平时只开一两个会话，优先级下调。

---

## 45. 工作区列表真分页（后端 cursor 分页）

**背景**（2026-08-14）：侧边栏「工作区」分区列表已做**前端分页**（`usePagedSectionList`：默认 5 个 + 展开剩余/收起），但数据仍是 hub `GET /workspaces` 一次性全量返回。

**触发条件**：工作区数量显著增长（几百+）时，全量拉取 + 全量内存排序（`getWorkspaces` 的 `MAX(s.updated_at)` 派生排序）成为负担，需要真分页。

**方向**：

- hub `GET /api/workspaces` 加 cursor 分页（参照 `paginateSessions` 的共享 CTE 分页方案：cursor + total + hasMore）
- 注意排序键是派生的「组内会话最新活动」（`COALESCE(last_active_at, p.updated_at)`），cursor 需锚定该排序值而非纯 id——换页期间会话活动导致的排序漂移要考虑（sessions 分页同款问题的工作区版）
- web `useWorkspaces` 迁移到 `useSessionIdsPages` 同款 infinite-query 工厂 + `usePagedSectionList` 的触底后端分页模式（现成骨架，替换数据源即可）
- `AssignWorkspaceModal` / 新建会话工作区下拉等全量消费方按需保留全量接口或提高单页上限

**优先级**：低。当前工作区量级（个位/十位）下无感知；等量级上来再做。

---

## 46. supervisor 已知边界

- ~~`supervisor.stop/shutdown` 仅发 SIGTERM，子进程挂起信号时 finish 永不完成~~（✅ 2026-08-16 已修）：`terminateProcess` 统一三处停止路径（stop/restart/shutdown）——SIGTERM + 5s 宽限期升级 SIGKILL；升级回调以 child 引用比对防误杀重拉的新进程，`handleExit` 清理定时器双保险。兼容性：正常优雅退出（远快于 5s）不受影响；e2e 脚本与 dev 直跑形态（`launch.json` 的 Hub/Runner Start-Sync 不走 supervisor）无涉；Supervisor 调试形态下断点暂停 = 挂起，SIGKILL 升级恰是预期行为。单测 +5 用例
- `cleanupOrphans` 按持久化 pid 探活击杀，存在 pid 复用误杀理论风险（有探活，窗口极小，维持记录）
- ~~`runSupervisor` 编排层零单测覆盖~~（✅ 已过时）：`tests/supervisor/` 5 个测试文件，`supervisor.test.ts` 注入式 fake 进程 20 用例覆盖状态机主体（stop/onEmpty/restart/shutdown 有序/backoff 竞态/SIGKILL 升级）；`index.ts` 编排层仍薄，维持
- B 路径 launchd/systemd 真机验证未做（需真机操作，维持）
- `hub start-sync` 直接调用时无端口范围校验（仅 service start/restart 经 parseHostPortArgs 校验）；start-sync 基本是内部路径（supervisor spawn / autoStartServer），低优维持
- ~~`hub start` 不读 profile 的端口配置~~（✅ 2026-08-15 已修）：desired state 兜底端口改为感知 profile env（`profilePortOrDefault`，supervisor 继承 CLI 的 `MOBI_LISTEN_PORT`），`mobi hub start --profile e2e` 不带 `--port` 也落在 2224。e2e bootstrap 脚本仍显式传 `--port` 作双保险

---

## 47. 桌面端应用（macOS）— 可行性结论与技术选型（2026-08-15 探索）

**背景**：探索 mobi 桌面化。需求已澄清：核心动机 = 本地一体化零部署 + 原生体验（Dock/通知/菜单栏）+ 降低分发门槛；CLI 留在系统终端（桌面 app 只承载 Web UI）；先只做 macOS；本地 hub 保留局域网多端访问（手机 PWA 不受影响）。

**核心结论**：**可行性高，mobi 核心改造量接近零**。mobi 二进制已是「hub + runner + Web 资产」自包含单体（bun `--compile`，\~93MB），supervisor 已解决「托管 hub+runner、崩溃退避重启」。桌面化的本质是给它套一个原生壳。

**架构（sidecar 模式）**：

```
mobi.app（dmg 分发）
├── 原生壳（Tauri 或 Electron）    ← 窗口、Dock、通知、菜单栏、自动更新
├── mobi 二进制（sidecar，现有产物） ← 启动时等价 mobi service start（复用 supervisor 探活/复用）
└── WebView                        ← 加载 http://127.0.0.1:<port>（现有 Web UI 零改动）
```

行为模型：打开 app = 自动 `mobi service start`（已运行则复用，supervisor IPC 探活可判断）；`mobi claude` / 浏览器 / 手机 PWA 全不受影响——同一个 hub 实例。关窗口可收进菜单栏，hub 继续跑。

**壳技术栈对比**（2026-08-15，Tauri 2 文档已核实 sidecar/updater 为一等公民）：


| 维度         | Tauri 2                                                   | Electron                      |
| ---------- | --------------------------------------------------------- | ----------------------------- |
| 安装体积       | \~110MB（壳只占 \~15MB）                                       | \~250MB+（Chromium \~160MB 叠加） |
| 运行内存       | WKWebView 共享系统 WebKit，\~150-250MB                         | 独立 Chromium，\~300-500MB       |
| 拉起 mobi    | Rust shell plugin spawn（几十行 Rust）                         | Node child\_process（TS 最顺手）   |
| 壳自动更新      | updater plugin（签名更新）                                      | electron-updater（最成熟）         |
| 签名公证       | 均需 Apple Developer $99/年，工作量相当                            | 同左                            |
| Web UI 兼容性 | ⚠️ WKWebView 的 SSE/Web Push 行为需实测（WKWebView 不支持 Web Push） | ✅ Chromium 与浏览器一致，零风险         |


**推荐**：Tauri（常驻菜单栏型应用对体积/内存敏感，Rust 代价集中在壳层一次性投入，估 &lt;1000 行）。**建议先做半天级 PoC**（壳 + 手动 `mobi service start` + WebView 加载现有 Web UI，验证 SSE/Socket.IO/cookie 登录在 WKWebView 的实际行为），通过则定 Tauri，不通过退 Electron。

**两个与壳选型无关的共同改造点**（真正要动 mobi 的地方）：

1. **通知桥**：Web 通知走 Web Push（PushService/NotificationHub），WKWebView/Electron 渲染进程都收不到——桌面端通知需 Web UI → 壳层事件桥（Tauri emit / Electron IPC → 原生通知）
2. **登录态注入**：app 自己拉起的 hub 应自动注入信任凭证跳过 JWT 登录界面（hub 侧能力，「零部署」体验的关键）

**mobi 二进制更新**：与壳无关——复用现有 `mobi upgrade`，或随壳捆绑新版。

**状态**：探索结论已记录，待决策是否启动（先 PoC 验证 WKWebView 兼容性）。

**优先级**：待用户决策。

---

## 48. CLI 二进制瘦身——claude 二进制去内嵌（统一回退链 + 双打包形态）

**背景**（2026-08-16）：CLI 二进制从 ~300M 涨到 372M，根因**不是业务代码**——是内嵌的 Claude Code 二进制（`packages/cli/tools/archives/claude-*.bin`，当前 272M）在膨胀。SDK 版本号是 `^` 浮动的，每次 `bun install` 悄悄升级 → 构建时 `downloadClaudeBinary` 拉对应版本 claude → 官方二进制本身逐版变胖（npm registry 实数据：darwin-arm64 从 2.1.218 的 243MiB 涨到 2.1.233 的 292MiB，15 版 +50MB）。体积构成：claude 272M + bun runtime ~90M + difftastic/ripgrep ~15M + JS/web assets 几 M。

**方案（已讨论定方向）**：`getClaudeExecutablePath()` 改为统一回退链，两种打包形态跑**同一份代码**：

```
1. MOBI_CLAUDE_PATH env（不变，escape hatch）
2. bunfs 内嵌命中？   extractFromBunfs → 真实路径（SDK 内容寻址缓存管复用）
3. 磁盘缓存命中？     ~/.mobi/cache/claude/<platform>-<version>.bin
                     existsSync + verifySha256(manifest checksum)
4. 下载               tmp+rename 原子落地 + sha256 校验
5. 失败 → undefined   （PATH 兜底，不变）
```

- **预带版**：链 2 命中，离线可用（现状行为）
- **Lite 版**：链 2 miss，走 3/4；下载一次后 3 永远命中，体验与预带版一致

**关键改动点**：

- `embeddedClaudeBinary.bun.ts`：`loadEmbeddedClaudeBinary` 未命中 feature 时**返回 undefined**（现抛错）；嵌入与否用编译期 feature `MOBI_EMBED_CLAUDE` 门控——lite 构建不传该 flag → `import ... with {type:'file'}` 分支被常量折叠消除 → **不要求 .bin 存在**（文件缺失时 bun build 直接报错，必须靠 feature 消分支）
- `build-executable.ts`：加 lite 开关（跳过 `downloadClaudeBinary`、feature flags 不含 `MOBI_EMBED_CLAUDE`），平台 feature 两种形态都传（选 difftastic/ripgrep target 用）；根 package.json 加 `build:exe:lite` 入口
- **版本 + checksum 编译期烧入**（最易踩坑）：下载分支需要 `manifest.json` 的版本与 checksum，lite 包运行机器上没有 node_modules，`readSdkVersion`/`readSdkManifest` 必须在构建期 define 烧死，不能运行时 read
- 下载逻辑搬到运行时模块：`scripts/downloadClaudeBinary.ts` 核心（URL 构建/stall 重试/sha256/tmp+rename）抽到共用模块，构建脚本与运行时 resolver 共用；其依赖 `claudeBinarySource.ts` 全是纯函数

**防重复下载机制**（三层，均有现成参照）：版本寻址路径 + sha256 校验（`downloadClaudeBinary` 现有缓存分支直接复用）；tmp+rename 原子写防并发半成品（进程内再加 promise 去重）；SDK `extractFromBunfs` 本身即内容寻址 + existsSync 短路的同款模式（且对非 `$bunfs` 路径原样返回，下载分支不会二次拷贝）。

**收益**：dist-exe 从 372M → ~100M；mobi 升级但 SDK 版本未变 → checksum 相同 → 不重新下载；离线/下载失败回退链不变。

**下载时机**：懒加载（首个 claude 会话前）为底线；体验更优是 `service start` 时后台预取 + 懒加载兜底（共享同一 promise）。

**相关文件**：

- `packages/node-core/src/claudeSdk/claudeExecutable.ts` — 回退链主体
- `packages/cli/src/runtime/embeddedClaudeBinary.bun.ts` — undefined 语义 + feature 门控
- `packages/cli/scripts/downloadClaudeBinary.ts` / `packages/cli/src/runtime/claudeBinarySource.ts` — 下载与校验逻辑复用源

**优先级**：待用户决策启动。

---

## 49. 插件化架构观察项——DeepSeek Harness / cordis 借鉴评估（2026-08-16）

**背景**：DeepSeek 开源 [dsh](https://github.com/deepseek-ai/deepseek-harness)（一切即插件，底层 [cordis](https://github.com/cordiverse/cordis)）。已读其架构文档与 cordis-primer，评估对 mobi 后续扩展特性（skill/MCP 管理、插件管理等）的借鉴价值。

**核心结论**：**思想可抄，框架不引入**。dsh 的插件化解决的是「自己就是 harness」的问题——模型适配器、工具注册表、agent loop 都自研所以都得可替换。mobi 的 agent loop / 工具协议 / skill / MCP 执行层都在 Claude Agent SDK 里，mobi 是 SDK 之上的控制面 + 远程 UI，没有自己的 agent loop 可插件化。且 cordis 与 dsh 均 developer preview、有 breaking changes，为一个不存在的扩展面引入重依赖是架构错配。

**值得借鉴的四个设计思想**：

1. **Seam 三分法**：可替换能力 = Service Definition（声明接口）+ Provider（实现）+ Consumer（使用方），三者一并设计才算 seam。mobi 已有事实 seam：gateway（CCR backend，当时的「核心接口 + 兜底换 backend + capability 声明」正是此思路）。做扩展特性前先问：是给 claude 配置做管理面（CRUD + 配置生成，无 seam），还是 mobi 自己插拔能力（自定义面板、通知渠道等，才需要 seam）
2. **注册皆可逆副作用**：每个注册（路由/监听器/定时器）必须有对应 disposer，teardown 自动撤销。hub 的 socket handler / SSE / DB watcher 可以此为编码规范（一个简单 effect 风格辅助函数即可，不需要 cordis）
3. **类型化事件 + 分发模式**：emit / waterfall（环绕中间件、可短路）/ parallel / serial。mobi 事件跨进程（CLI→hub→web），机制不能照搬，但事件域三分法可参考：session 事件 = 持久事实、agent 事件 = 实时协调、能力事件 = 策略挂载
4. **配置分层叠加**：profile → bundle → patch 逐层叠加、上层可整体替换下层条目。做 skill/MCP 管理时「默认 → 用户级 → 工作区级 → 会话级」分层配置模型直接可抄（Claude Code 自家 settings 同构）

**决策标准**（等第一个「真插件」场景出现再定）：

- 管理面需求（浏览/启停/配置已装 skill 与 MCP server）→ 纯 CRUD + 配置生成，不需要插件框架
- 宿主面需求（第三方给 hub 加 API 路由 / web 加面板 / 加通知渠道）→ 先手写 ~100 行内部插件注册表（install/register/dispose + 类型化 key），跑通 2-3 个真实插件后再评估 cordis

**实施前回头读**：dsh 的 [capability-seams](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/capability-seams.zh.md) 与 [extension-cookbook](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/cookbook/extension-cookbook.md)。

**优先级**：低，触发式。skill/MCP 管理特性启动时激活本条。

---

## 51. Web 工具配置页打磨项（2026-08-16；2026-08-17 review 修复后更新）

**背景**：自定义 Web 工具特性（toolAliases 替换内置 WebSearch/WebFetch）已落地，配置页 V1 固定取第一台在线机器。E2E 与最终审查遗留以下打磨点：

1. **多机选择器**：Web 工具卡片固定取第一台在线机器，多机环境下其余机器的配置在 UI 上不可达（hub 侧按 machine 路由的能力已就绪，纯前端工作）
2. **凭据清除通道**：协议已支持（null=清除），但 UI 仍未提供"清除凭据"入口——彻底删除已存凭据仍需手改 settings.json
3. ~~**禁用已选 provider 的预校验**~~：已实现（前端拦截 + 引导先清路由；allowClear 后 teardown 流程畅通）
4. **海外用户回退**：toolAliases 常驻注入意味着内置 WebSearch/WebFetch 在任何网络环境都被替换（未配 provider 即报错）。当前按"国内环境内置不可用"接受；若有海外使用诉求，需加"切回内置"选项

**优先级**：低。按需逐项处理。

---

## 52. Web 工具提交协议：在场性扩展到路由字段与 providers 条目（2026-08-17）

**背景**：凭据键已实现"在场性"语义（不在场=保持、null=清除、非空=覆盖），但 `searchProviderId`/`fetchProviderId` 与 `providers` 数组仍是**整体替换**语义——每个 UI 调用方必须全量重建配置（web 侧 `providersWith()` 回填所有 id + 路由字段），任何未来调用方（CLI 直连操作、第二个设置入口、快捷开关）漏掉回填就会静默清空机器上的配置。2026-08-17 code review 的 altitude 角度指出这是「客户端全量重建补偿写协议」的结构性问题。

**方向**：把在场性协议扩展到整个 submission——providers 条目不在场=保持该条目、路由字段不在场=保持现值、显式 null/空 providers=清除。runner 侧 `mergeProviderCredentials` 升级为完整配置 merge，web 侧删掉 `providersWith()` 回填逻辑、改为只提交变更的字段。

**前置**：协议变更是 breaking change（旧语义下「缺字段=清除」被部分调用方依赖，如 allowClear 路由清除靠缺字段实现），需要版本协商或兼容窗口；settings.json 拆分已完成（原 #50），迁移时机约束解除。

**优先级**：低。当前 web 是唯一写入方、`providersWith()` 已封装集中，风险可控；第二个写入方出现时升级为高。

---

## 53. 撤回刚发消息（发送后未响应时 Esc 回填输入框）

**状态**：✅ 2026-08-31 已实施（方案 A，随批次 A 停止×队列语义闭环，spec：`docs/superpowers/specs/2026-08-31-stop-queue-semantics-design.md`）。撤回走 `messages-facts` 的 `withdrawn` fact → hub 软删除 + SSE `message-withdrawn` → web 清窗 + 回填 composer，并带两段式复验（interrupt 返回后复验「无输出」，等待期出输出降级普通停止）。方案 B 保留为后续优化项，已知边界（resume 复活）不解决。以下为原始设计记录。

**背景**（2026-08-18 讨论）：对齐 CC CLI 的 Esc 行为——发出消息后、还没响应时停止，这条消息回到输入框，可改错字重发。用户诉求很具体：「发出去发现发错/错别字，紧急终止后想改重发」。

**最终语义**（三分支，统一进 Stop/interrupt，2026-08-18 定）：

```
interrupt（用户停止）
 ├─ queue 里有消息 → 正常 interrupt，队列下一条照跑        【现有 Stop 语义，零改动】
 └─ queue 里没消息：
      ├─ 最后一条 user 后已有输出 → 正常停止（生成到一半）
      └─ 最后一条 user 后无任何输出 → 撤回：软删除这条 + 回填 sender   【新增】
```

**为何不能硬套 rewind**：rewind 要重启 query（成本高）；且「未响应」场景里消息大概率已 push 但 CC 可能未落 .jsonl，走 rewind 是假锚点。故撤回是比 rewind 更前置、更轻的「软删除 + 回填」，不重启 query。

**实现方案（简单版 A，复用现有件）**：

- interrupt 复用现有 abort 链路（web `sessions.abort` → CLI `handleAbortRequest → queryRef.interrupt()`）
- 三分支判定在 **CLI** 做（queue 状态 + transcript 是否已输出，CLI 都是第一手真相）
- 「queue 空 + 无输出」→ CLI 上报 Hub 软删除最后一条 user（复用 `softDeleteMessagesFrom(seq)`）
- Hub 软删除 + 转 SSE → web 清窗 + 回填 sender（复用 rewind 的 draftRequest 机制）
- 判定细节：「queue 空」对应消息已 `collectBatch` 取出（in-flight 已 push）；「无输出」= 本轮尚未收到任何 assistant 消息（text/tool/stream_event）

**已知边界（resume 复活）**：软删除只清 Hub/Web，CLI `.jsonl` 里那条 user 还在 → 下次 resume 复活为「最后一条无回复消息」。CC CLI 无痕是因为「提交前拦截」（消息没进 transcript），mobi 隔着 SDK 是「提交后软删除」，无法零成本对齐。

**优化点（待做，方案 B）**：撤回时记录 pending 截断锚点，下次 resume 用现成 `resumeSessionAt` 顺带裁掉 `.jsonl` 残留行，做到 resume 无痕。当前不重启 query，下次自然 resume 时生效。

**相关文件**：

- `packages/session/src/claude/claudeRemoteLauncher.ts` — `handleAbortRequest`（三分支判定注入点）
- `packages/session/src/claude/claudeRemote.ts` — `sdkOutputLoop`（「无输出」判定）
- `packages/daemon/src/store/messages.ts` — `softDeleteMessagesFrom`（软删除复用）
- rewind 回填链路：`rewindStore.ts` / `draftRequest` / `collectRewindBatchText`

**优先级**：简单版 A 已实施（2026-08-31）；优化点 B 后续。

---

## 58. Supervisor 控制socket 存在性看门狗（unlink 幽灵防御）（2026-08-26）

**背景**：E2E 每轮清理（`e2e-cleanup.sh` 绕过 supervisor 强杀子进程 + `rm -rf ~/.mobi-e2e`）曾累积 10 个「幽灵 supervisor」——控制 socket 文件随数据目录被删后，supervisor 探活 connect 得到 ENOENT、指令送不到，事件循环靠控制 server listen 撑着永不退出，且对 `ensureSupervisorRunning`/`doctor clean` 完全不可见。已通过 **e2e 切换 start-sync 直跑形态**（不再经过 supervisor）+ **doctor clean 识别 supervisor 类型** 消除该场景；但生产 A/B 路径（`mobi service start` / launchd）仍存在理论性 unlink 幽灵风险（窗口小：需旧实例 >1s 无应答 + 新实例并发 bind 或外部删除 socket 文件）。

**方案方向**：runSupervisor 内启动低频看门狗（如每 5s `existsSync(configuration.supervisorSocketFile)`），文件消失 = 失去可发现性/可治理性 = 有序退出（走 finish(0) 收掉托管集）。语义：「socket 文件路径指向我」是 supervisor 存在意义的不变量。实现为依赖注入小模块放 `src/supervisor/`（参照 ppidWatchdog 形态），TDD 覆盖。

**相关文件**：

- `packages/cli/src/supervisor/index.ts` — runSupervisor 集成点
- `packages/cli/src/supervisor/control.ts` — socket 路径来源（configuration.supervisorSocketFile）
- `packages/cli/src/supervisor/ppidWatchdog.ts` — 同类看门狗的形态参照

**优先级**：低。触发条件苛刻且已有 doctor clean 兜底识别；若未来出现生产幽灵再实施。

## 59. 单段流式渲染的全量 re-parse 成本无上界（2026-08-26 code-review）

**背景**：流式渲染回退单段 XMarkdown（commit 5bd93406，替代双段拆分）后，每次揭示都是对**全文**的全量 parse + sanitize + 建树——XMarkdown 的流式优化只覆盖输入稳定层（useStreaming hook 的增量 token cache），不减少 parse 成本。`revealIntervalFor` 长度档位（≤4k 每帧 / ≤8k 32ms / ≤16k 48ms / ∞ 64ms）**只封顶揭示频率，不封顶单次成本**：单次 parse 随内容长度线性增长。

**影响**：>16k 字符的消息流式期间每 64ms 全量 re-parse 一次（~15 次/秒）；100k 字符的长回复流式期间主线程持续执行全量 parse+sanitize+建树，低端/移动设备可感卡顿。被删的双段方案把每帧成本压在 O(尾部稳定段外的增量)，此问题上界有限——回退单段是对该性能保护的回退（换取 append-only 结构稳定与其他渲染诉求的可扩展性，用户拍板）。

**方向**（待讨论）：

1. **库层增量 parse**：上游 @ant-design/x-markdown 支持稳定前缀缓存（按块级节点缓存已 parse 结果，只 parse 尾部未闭合块）——根治但依赖库演进
2. **Web Worker off-thread parse**：主线程只渲染，parse 移 worker——改动大，streaming 场景的 worker 通信节奏需设计
3. **条件性双段回归**：仅超长消息（如 >32k）启用稳定前缀拆段，正常长度保持单段——双段的复杂度只付给真正需要的场景
4. **加大超长档间隔**：>32k 再加档（如 120ms）——治标，压频率不压单次成本

**相关文件**：`packages/web/src/ui/base/markdown/Markdown.tsx`（单段渲染）、`packages/web/src/ui/shared/useStreamingContent.ts`（档位）

**相关 memory**：`xmarkdown-append-only-assumption`（库的流式管线假设）、`streaming-ux-smoothness`（单段决策过程）

**优先级**：中。日常长度（<16k）无感；长回复（>30k 字符的代码生成场景）真实可感。

---

## 61. SSE 通道拆分评估——已收束：定向「订阅语义升级」，物理拆分/WS 否决（2026-09-09 评估）

**评估结论**（2026-09-09，预防性架构评估，事实均经代码核实）：

- **现状**：web 全局一条 SSE 连接订阅 `all=true`（`SSEProvider.tsx`），所有会话的 `message-received`/`message-snapshot`（含 CLI 每 500ms 全量 snapshot）全部涌入。**单连接本身不是瓶颈，「后台会话内容白传」才是浪费**——web 对未打开会话的消息不建窗、UI 零消费。通知/角标走独立 `toast` 事件，与 message 事件无关，不受 message 类过滤影响。
- **方向 A（每会话拆一条 SSE）：否决**。HTTP/1.1 每 host 6 连接硬约束（移动 PWA 最先爆，API 请求排队）；多连接各自心跳/重连，网络切换时重连风暴；会话切换建连延迟。（注：hub 启用 h2 后连接数约束解除，见下方 h2 记录，但方向 C 不依赖 h2，仍为首选）
- **方向 B（升级 WebSocket）：否决**。web 无双向需求（发送全走 HTTP API）；需重做整套已验证的 SSE 健壮机制（90s 半死看门狗/指数退避/静默重连补拉/401 检测/cookie 滑动续期），成本周级收益错配。Socket.IO 留给 hub↔CLI。
- **方向 C（单连接订阅语义升级）：✅ 既定方向，暂缓实施**。`all=true` 拆为「全局事件照收 + message 类只发 web 上报的关注 sessionId 集合」。设计要点：
  - hub：`SSEManager` 加 `updateFocus(id, sessionIds)`（复用 `/visibility` 端点模式：subscriptionId 随 connection-changed 下发，web 已有 `subscriptionIdRef`），`shouldSend` 的 message 类判断改查关注集；建连初始关注走 query 参数
  - web：路由切换时 fire-and-forget 上报（当前 URL 会话即关注集）；focus ACK 后 `fetchLatestMessages` 增量对账（首拉竞态模式）
  - 多 tab：每 tab 一条连接一个 subscriptionId，关注集各自独立；上报缺失时服务端回退 `all=true` 兼容
  - 已知小损失：后台会话的 prompt_suggestion 拦截失效（可归入轻量信令解决）
- **触发条件**：维持——子代理可观测性落地流量上升、或多会话弱网实际卡顿时实施。**与 #8（snapshot delta 化）正交叠加**：#8 先做会缩小 C 的剩余收益，C 先做不影响 #8 收益；顺序建议 C → 观察流量 → 再定 #8。

**hub HTTP/2 能力记录**（2026-09-09 实测）：Bun 1.4.1+ 支持 `Bun.serve({tls, http2: true})`（同端口同 handler，TLS 走 ALPN 按连接协商、cleartext 走 prior-knowledge；1.4.2 实测均生效）。**暂不启用**，原因：① 浏览器仅在 TLS 上协商 h2，远端 hub 无证书无反代，开了对浏览器无效；② Bun h2 上 WebSocket 未实现（RFC 8441 extended CONNECT 待补），CLI Socket.IO 依赖经典 WS upgrade——ALPN 按连接协商 CLI 落 1.1 可避开但需实测；③ 需全量回归验证；④ 无当前痛点驱动。给远端 hub 上 TLS 时顺手开启即可。

**相关文件**：`packages/daemon/src/sse/sseManager.ts`、`packages/daemon/src/web/routes/events.ts`、`packages/web/src/core/providers/SSEProvider.tsx`

---

## 63. 配置资产管理面：MCP 管理 + skill/plugin 管理（2026-09-01）

**范围**：用户级「配置资产」的统一管理面——MCP 服务器、skill、plugin 三类资产的管理 UI 与生命周期控制。分散在三个上游能力上：

1. **MCP 运行时热管理**（台账 U-25 收敛后）：`mcpServerStatus()` 状态查询 + `reconnectMcpServer()` 重连对用户配置层 MCP 有效（连接层操作），价值真实——用户配的 MCP 连接失败（外部服务挂了/token 过期）目前 web 端完全不可见。`toggleMcpServer` 会话级启停不持久化、易困惑，暂缓；`setMcpServers` 只覆盖 dynamic 层（mobi dynamic 层只有 `mobi-core`/`mobi-apps` 基础设施），**无消费场景，明确不做**。
2. **MCP elicitation url 授权模式**（台账 U-26 拆出的另一半）：涉及 web→hub→cli 三端「打开授权页 + elicitationId 完成通知关联」链路，且有远程场景浏览器归属问题（用户在自己设备完成 OAuth，完成通知怎么回流 cli）。
3. **skill 管理 / plugin 管理**：reloadSkills 等场景（互链 #49 插件化架构观察）。

**为什么一批**：三类资产共享同一组设施——资产列表 UI、状态展示、启停/重连动作、cli Query 控制链路（hub socket RPC 转发）、配置读写与脱敏。割裂做会重复建设。

**前置核实**：实施前对照当前 sdk.d.ts 复核四件套契约（本批 U-14a/U-17 已发现台账字段被上游撤除的先例）。

**相关**：批次 C spec `docs/superpowers/specs/2026-09-01-permission-tool-mcp-fidelity-design.md` D2；台账 U-25/U-26；#49。

---

## 64. SDK `Query.reinitialize()` 场景观察（2026-09-01）

**结论**：台账 U-15（断线重放挂起审批）对 mobi **不适用**——mobi 审批经 `agentState.requests` 持久化（cli addPendingRequest → hub update-state RPC 落档 → web 首拉自恢复），web 刷新/重连不丢审批卡片；SDK 0.3.217 的迟连补收面向 Remote Control 路径，mobi 是 stdio host 单客户端，不走那条通道；`reinitialize()` 面向「SDK 传输中断恢复」，mobi cli↔SDK 进程内 stdio 无此场景（进程死 = Query 消亡 = 审批取消）。

**留观察**：后续若出现以下场景可重启评估——① cli↔SDK 引入跨进程/远程传输形态（如远程 runner 演进）；② 出现「SDK 侧传输重置但进程存活」的新链路。届时 reinitialize 是现成能力。

**相关**：批次 C spec D7 前置分析；台账 U-15。

---

## 65. `user_message_uuid` 错误归因回链（2026-09-01）

**能力**：SDK 错误 result 与 turn 首帧携带 `user_message_uuid`（sdk.d.ts:3211 确认在），把回复/失败绑定到触发它的用户消息；`refused_user_message_uuid` 同族（rewind 目标 + edit-and-retry composer 预填）。

**价值**：排队/并发场景下 web 错误提示标注「这条失败对应你发的哪条消息」。当前不做的原因：需要 user 消息 native uuid 与 mobi localId/nativeId 双轨全链路对齐，连通成本可能大于收益；错误归因暂无强烈实际痛点。

**重启时机**：出现「多排队消息下失败归因不清」的真实反馈，或做 edit-and-retry（refused_user_message_uuid 的 composer 预填是现成配套）时一并设计。

**相关**：台账 U-7。

---

## 66. 批次 F（成本与预算）整体搁置——与 gateway-ccr-backend 一并做（2026-09-02）

**范围**：台账批次 F 三条——U-6（`costBasis`/`canonicalModel`/`provider` 计价来源标注）、U-22（预算护栏）、U-10（`managedSettings.modelPricing`）。

**裁定**：

- **U-6 搁置**：估算标注单独做没有消费场景——`costBasis: 'managed'`（托管价）的消费场景随 gateway 落地才出现，届时与 U-10 组合设计（mobi 自声明价目表 → 标注才有「托管价」可信来源）。已核实 SDK 0.3.251 契约：`ModelUsage.canonicalModel?/provider?/costBasis?: 'list'|'managed'|'unknown'`，mobi 当前只消费 modelUsage 的 contextWindow 与 total_cost_usd，三字段零消费，接入时走 ContextUsage 透传链（cli `calcContextUsageFromResult` 按 requestModel 精确匹配主模型提取）。
- **U-22 预算限额逻辑不做**：maxBudgetUsd 语义已核实（sdk.d.ts:1643）——按官方牌价折算的**估算美元**（非真实账单，第三方网关有偏差）+ **per-query** 语义（mobi 每轮新 query，要做会话累计需「上限−已花费」逐轮换算）。价值不足以支撑换算链路 + 估算偏差的成本。gateway spend-limit（结构化警告）与 taskBudget（@alpha，token 预算）留 gateway 落地时再议。

**重启时机**：gateway-ccr-backend 推进时（当前卡点见 `.claude/worktrees/gateway/.scratch/gateway/HANDOFF-2026-08-11-slot-env.md`——CCR profiles[] RPC 读写丢失，卡 ③ 槽位 env 注入；CCR 已发 3.0.21/3.0.22 新版，值得先升级复测）。

**相关**：台账批次 F / U-6 / U-10 / U-22；memory `workspace_gateway-ccr-backend`、`workspace_gateway-ccr-port-model`。

---

## 67. `onUserDialog` CLI 系统对话框通道——缓至 dialogKind 扩面（2026-09-02）

**机制认知**（与权限审批/AskUserQuestion/elicitation 的四格区分）：

| 机制 | 发起者 | 传输 | mobi 状态 |
|---|---|---|---|
| `canUseTool` 权限审批 | CLI（工具要执行） | 控制通道 | ✅ 审批卡片 |
| **`onUserDialog`** | CLI（自身流程岔路口） | 控制通道 | ❌ 本条 |
| AskUserQuestion 工具 | 模型（对话中想问） | 消息流 + answers | ✅ 选项卡片 |
| `onElicitation` | MCP 服务器 | 控制通道 | ✅ 批次 C 表单卡 |

**契约**（sdk.d.ts:1613-1647 / 4221）：CLI 经 `request_user_dialog` 控制请求让 host 渲染阻塞对话框；双声明机制——`onUserDialog` 回调 + `supportedDialogKinds` 白名单，未声明的 kind **根本不 emit**（fail-closed），走默认行为。kind 为开放 string union（上游明示会新增）。当前唯一 kind：`refusal_fallback_prompt`（模型安全拒答 `stop_reason: "refusal"` 后，CC 自动在 fallback 模型重试之外、某些情况下询问用户）；未声明时默认 = 经典 refusal 错误结束 turn，**CC 的自动 fallback 重试不受影响**。

**缓的理由**：默认行为已可用，接入是罕见场景下「错误提示 → 可交互对话框」的升级，三端工作量（回调 + 白名单 + web 新对话框 UI + 回答回传）不划算。

**重启时机**：① 上游新增更多 dialogKind（对话框成为通用机制）——一个 UI 承载多场景时再接；② 出现「拒答后用户想参与决定」的真实反馈。

**相关**：台账 U-30。

---

## 69. 后台 MCP 任务 resource_links 文件引用渲染（挂起，与「聊天页打开文件」一并做）（2026-09-04）

**来源**：upstream-suggestions 台账 #6（SDK 0.3.259）。SDK 契约已核实——`SDKTaskNotificationMessage.resource_links?: SDKMcpResourceLink[]`（sdk.d.ts:5157）：仅 backgrounded mcp_task 完成时填充，CLI 在把最终结果渲染成模型文本前收集其中的 `resource_link` content block（该任务按引用返回的文件），经 `tool_use_id` 关联发起调用；`SDKMcpResourceLink = { uri, name, title?, description?, mimeType?, size? }`（≤50 条 / 64KiB）。后台任务 tool_result 是占位文本，真实结果经 notification 到达——这是 host 得知「那次工具调用产出哪些文件」的唯一位置。

**为何挂起**：mobi 现有 MCP 源（`mobi-core` 的 web_fetch）返回 markdown 文本不产 resource_link，全链路无真实数据可验证；且 web 缺「按 uri 打开文件」的通用通道（uri 是任意 scheme 的 MCP resource URI）。

**重启时机**：与「聊天页打开文件」特性一并立项。届时应连同前台 `tool_use_result.resourceLinks`（同规格字段，SDK 对普通 MCP 工具结果同样收集，mobi 目前也零消费）做统一的「工具产出文件引用渲染」，而非只做后台任务变体。

**落地四件套**：hub task_notification 提取存 backgroundTasks（当前 backgroundTasks.ts:303-378 只取 status/summary，resource_links 被丢弃）+ shared `BackgroundTaskItemSchema` 扩展 + web 任务卡片/面板渲染链接 + uri→文件的打开通道。

**相关**：upstream-suggestions 台账 #6；#63（配置资产管理面）。

---

## 70. 消息结构治理：role 划分与 content 表达（2026-09-06，高优先级）

**背景**：分叉会话特性设计自定义消息时暴露——现有消息结构（信封 `role` / `content.type` / block 形态 / category）多年增量演化后语义混杂、难以扩展。本次为「custom 消息内层怎么表达」反复拉扯，根因是底层模型没治理过。

**已知乱点**（初步盘点，治理时需全面梳理）：

- 信封 `role`（`'user' | 'agent'` 松散 string）语义漂移：既是来源标签又隐含展示形态，`shared/messages.ts:82` 已注明「role 不可信、判别在 content.type」——但真实原因从未理清成文
- `content.type` 取值空间无统一注册：`output`/`event`/`text` 等散落各处，web 归一化层 switch 分发与 shared schema 双源维护
- 用户消息有 AG-UI 对齐的 block schema（`userContentSchema.ts`），agent 消息是 CC 原始结构透传，自定义消息（ADR 0002）又是另一套——三套表达并存
- category（处置）/ role（来源）/ content.type（语义）三维度耦合处无文档，消费方各自取舍

**治理方向**：以 AG-UI 成熟模型为参照（mobi 用户消息已对齐其 block 模式），统一信封-内容-分发的分层契约；产出可能是新的 shared schema + ADR。与 ADR 0002（自定义消息首类型 `fork-source`）协同——治理先行可避免 fork-source 落成又一个特例。

**优先级**：高。消息结构是三端共用地基，每次新消息类型都在放大混乱。

## 71. mobi URI 协议后续迭代：file/open、message/send、agent 感知（2026-09-07）

**背景**：内部操作协议已落地骨架与第一期（ADR 0003、spec `.scratch/mobi-uri-protocol/`——URI 权威 + 动作注册表 + `session/open` 迁移 fork 溯源）。后续迭代按价值排序逐个注册新动作，协议本体不动。

**待做项**（按建议顺序）：

1. `file/open?path=…`：确保侧边面板打开 + 打开文件 tab（`workspaceStore.openFileInTab` 已有，补面板开合前置）；注册后可顺手做 pending #69（resource_links 文件引用渲染）与 Read 工具卡片路径点击
2. `message/send?text=…`：自动发送消息（快捷指令按钮场景）；risk='send'——内容必须完整可见，点击即确认
3. agent 感知注入：remote 会话系统提示注入协议说明（可用动作、格式、使用时机），让模型主动生成动作链接；做成分级开关默认开
4. 远期：PWA 跨端解析（通知点击走同一动作分发）、消息卡片（飞书式 action button 引用同一套 URI）

**依赖**：#70 消息结构治理与本协议正交但共享词汇演进（ref 已退场，动作链接是其唯一后继形态）。

## 72. 快照同步既存问题清单（SnapshotSync 重构 code-review，2026-09-10）

**背景**：SnapshotSync 收敛重构（77d97128 / 601807de）后的 code-review 发现以下**既存问题**（重构前后行为一致，非回归）。已修复项不在此列；此清单防止再次调查。

**待做项**：

1. **TTL 与 sweep 节流的竞态窗口**：`resync`/全量追赶可能在「已过期未扫除」（节流窗口 ≤ TTL/10 内）的缓存条目上重建游标，下轮 sweep 删掉后该流静默失联直到下一个全量帧。触发前提是流静默超过 TTL（默认 10 分钟），此时 CLI 恢复通常直接发新全量帧自愈——影响小（旧代码同存在），修法：追赶路径建游标前对 `entry.touchedAt` 做新鲜度检查。
2. **（低，理论化）namespace 解析失败静默黑洞**：事件无 namespace 且会话在内存与 DB 均不可见时，`shouldSend` 的 `!eventNamespace` 拒收所有连接、零日志。实际上 `getSession` 有 DB 回落（`sessionCache.getSession ?? refreshSession`）+ 构造期 `warmupCache` 预热 + socket 层 `resolveSessionAccess` 前置校验，正常路径构造不出该状态；若做，修法为 namespace 缺失时打一次告警日志。

**已接受、无需动作**（记录以免重复调查）：

- shape-drift 全量帧（信封不可导航但 rev 有值）冻结流式窗口直到下一个全量帧：hub 无内容可兜底，结构性无法自愈；已加「无 hub 基线不武装游标」守卫防止状态钉死（snapshotSync.ts resolveForSubscription）
- CLI 断连清该会话全部订阅游标：与旧行为等价（重连 forceFull 无条件重建游标），无真实退化
- `/snapshot-resync` 不再对快照基础设施缺失回 503：`snapshotSync` 已构造器必传，该条件结构性不存在
- resync 绕过 session 绑定（未绑定目标会话的订阅可被注入基线）：已于 2026-09-10 修复——`resyncSnapshots` 自带 `connection.all || connection.sessionId === sessionId` 校验（同 shouldSend 语义），红→绿测试锁定

## 73. foregroundTasks — 前台任务清单收敛进 DB（2026-09-11）

**背景**：「运行中任务」面板的前台 Agent 条目来自 web 端消息流现算，会话中断后挂僵尸条目、清理按钮无效（清的是 `backgroundTasks`，数据源错位）且空操作返回 `{"ok":false}`。清理 API 语义修复已独立交付（`{ok, changed}` 幂等语义 + `teamState` 白名单补缺）；前台任务收敛进 DB 为后续特性。

**方案共识**：`runtime_state.foregroundTasks` 由 hub 从消息投影维护（tool_use 入 / tool_result 出 / 轮次 result 兜底清孤儿），web 面板纯 DB 单源，清理按钮一键清两类。详见 spec：`.scratch/foreground-tasks/spec.md`（ready-for-agent）。

**/simplify + code-review 跳过项处理**（2026-09-11，code-review 后已解决/收窄）：

1. ~~Agent 工具判据多份拷贝~~：已下沉 shared `agentTools.ts`（`isAgentToolName` / `isBackgroundAgentInput`），hub 投影与 web knownTools 共用单源。
2. **session-scoped store 工厂（部分收口）**：已建 `createSessionScopedStore`，foregroundTasksStore / chatBlocksByIdStore 迁入；backgroundTasksStore（终态通知队列）、teamAgentsStore（三 Map 联动）因额外状态不适用工厂，维持手写——后续新增镜像 store 优先用工厂。
3. code-review 另修两个投影 bug：sidechain 消息混入前台清单（嵌套 subagent 双条目）、任务中途转后台前后台双渲染（前台条目随后台 started 移除）。均有红→绿测试锁定。

## 74. Bash 审批泛化粒度选项(2026-09-12,已评估暂缓)

**背景**:用户报告「选了本次会话允许/总是允许仍重复审批」。E2E 实锤两个根因:① 会话白名单是 cli 进程内存态,进程重启/native session 切换即丢;② SDK suggestions 为空时(实测 curl 场景即空),web fallback 把「本次会话允许」降级为「命令字面允许」,换参数即再弹。已交付②的文案诚实化(fallback 档按钮改「允许此命令」,不再冒充「本次会话允许」)。

**暂缓项**:Bash 审批的泛化粒度选项——弹窗在字面档之外追加用户可选的泛化档:「允许所有 `<prog>` 命令」(prefix rule `prog:*`,走既有 parseBashPermission 链路)、「允许 `<prog>` 访问 `<domain>`」(cli 新增 domain 级白名单 Set,ruleContent 编码约定如 `curl @httpbin.org`,cli 生成/解析单点)。触发条件:仅 Bash 审批 + suggestions 为空 + 单段命令(不含 `&&`/`;`/`|`);sudo/env 前缀不泛化;不自动选择,决定权在用户;与 SDK `suppressAlwaysAllowRule` hint 联动(hint 时隐藏泛化档)。

**已评估不采纳**:白名单持久化到 hub(根因①)——用户裁定不做。

## 75. resume 自动重跑被打断 turn + 「自动恢复」标识（2026-09-12，暂缓）

**背景**：CC 2.1.268 支持 host 在 resume spawn 时设 `CLAUDE_CODE_RESUME_INTERRUPTED_TURN`（+可选 `CLAUDE_CODE_RESUME_REASON`）让 CC 自动重跑上次被打断的 turn，重跑帧带 `resume_reason` 标记（upstream-suggestions ⑦）。mobi 未设该 env——进程崩溃后恢复即停，不会自动续跑；web 也无该字段消费（消息帧整体落库，字段已在 DB）。

**暂缓原因**：台账设想（自动恢复 badge）是重跑特性的附属品；mobi 未启用重跑则标记永不出现。启用与否是产品决策：自动续跑耗 token、工具副作用可能重复执行；且需先设计「上次是否 mid-turn 死亡」的检测（候选：cli exitLogger 的 exit records / hub 侧 running 状态），不能恒设（会改变所有 resume 的默认行为）。

**届时要做**：① mid-turn 死亡检测 + 按需设 env（默认开关策略待定）；② web normalize 读 `resume_reason` → 消息列表「自动恢复」badge（渲染极小）。

## 76. 图片/文档块的在线 URL 支持（跨会话投递目前会降级成文本）（2026-09-13，待做）

**背景**：`send_message_to_session` 的 content 支持 image / document 块，但**块里的 URL 不会被取回**。CLI 的 blocks→prompt 转换（`packages/node-core/src/utils/promptBuilder.ts` 的 `buildPromptFromBlocks` → `tryReadImageBase64`）只会 `readFileSync(source.value)`：`http(s)://` 与 `data:` 一律失败，图片降级成 `@值` 文本；document 更是无条件变成 `@值`。更糟的是 `data:` ——整段 base64 会以文本塞进 prompt，白烧 token。hub 侧的自足 URL 判据（`isSelfContainedUrl`）让这类块绕过同机器闸，于是投递报成功、对面拿到的却只是一段文本。判据本身不算错（这类块确实不依赖发件方机器上的文件），错的是「放行」不等于「图送到了」。

**当前处置**（2026-09-13）：工具描述与 hub 附件闸的失败文案都已如实写明「URL 不会被取回——给本机文件，或把 URL 写进正文」，不再推荐这么用；行为未改。同机器与跨机器都一样降级，不是跨会话独有。

**待做**：让 `buildPromptFromBlocks` 真能取回——https 走 fetch、`data:` 就地 base64 解码、`blob:` 视来源而定；取不到仍降级为 `@值`。注意这是 **web 普通用户消息也在跑的同一条路径**，影响面超出跨会话投递，且引入网络 I/O 到 prompt 组装里（需定超时/失败/大图上限），应单独立 spec 与 E2E。

## 77. agent 侧构造 image/document block 缺三个字段，报错还认不出来（2026-09-13，待设计）

**背景**：`send_message_to_session` 的 content 走 `UserMessageContentSchema`，而 image / document 块除了 `source` 还强制要 `FileRefFields` 的 **`id` / `filename` / `size`**（`packages/shared/src/userContentSchema.ts`，三个都不是 optional）。这条形状对 composer 是自然的——web 侧 `BlockFileRef` 由上传完成后的 `FileAttachment` 投影而来，浏览器天然知道 `filename`/`size`/`mimeType`，`id` 也在那边生成，`serializeSegments` 直接填齐。但 **agent 没有上传这一步**：`id` 是它编不出来的，`size` 要真实字节数，`filename` 要真名。

**实测现象**（2026-09-13 E2E）：探针只给 `{type:'image', source:{…}}` 时，工具返回 MCP 层的

```
-32602 Input validation error: … invalid_union
  [1,"id"]       expected string, received undefined
  [1,"filename"] expected string, received undefined
  [1,"size"]     expected number, received undefined
```

看着像 schema 坏了，实际是入参缺字段；**报错不告诉 agent「你少了什么、该怎么补」**。补上三字段（含真实 `size`）后一次通过。工具描述现在只说 "accepts the composer block forms"，没说还要这三个值——agent 想附文件时读完描述照做必然被拒，只能自己退回去 `ls -l` 取 size、再编一个 id。

**待设计**：这一块要重新做，方向是**跨机器附件先走一次上传**——由上传这一步产出 `filename` / `size` 与一个机器无关的引用 id（正是 composer 那份 `BlockFileRef` 的来源），agent 只需给本地路径就能拿到一个可用的块；顺带把 #76 的「对面拿不到图」一并解决（上传后是机器无关的引用，不再依赖发件方磁盘）。注意今天 `/upload` 这条 RPC 只按块写文件、回执里没有这些字段（composer 的 `id` 是 web 侧生成的），所以「上传产出这三个值」是**要新做的能力**而不是现成的。在那之前不放宽 schema（放宽会让「块里的路径」与「真实上传过的文件」两套语义混在一起）。

## 78. 标准化 mobi 的错误范式（2026-09-13，想重构，待设计）

**动机**：架构评审候选 #3 暴露了一个通用病——**跨层要判「故障的性质」时只能解析文案**。同一批里 `classifyRpcFailure`（hub 领域层匹配 `'RPC handler not registered'` / `/timed?\s*out/i`）就是标本：适配器改一个字，分类静默退化成 `other`，把内部措辞透给 agent。候选 #3 只修了传输故障这一个封闭枚举，范式本身没动。

**现状事实**（2026-09-13 核实）：

| 层 | 失败形状 | 位置 |
|---|---|---|
| RPC handler 内部 | `{ success: false; error: string }`（`rpcError(message, extras?)`） | `packages/node-core/src/handlers/rpcResponses.ts` |
| socket `rpc-request` 的 ack | `callback: (response: unknown) => void`——**完全无类型**，形状由各 method 自约 | `packages/shared/src/socket.ts` |
| 跨进程 spawn 回执 | `{ type: 'error'; errorMessage: string }` | `packages/shared/src/hostProtocol.ts` |

即 **mobi 没有通用 error code**。唯一的码化是 `AgentOpFailureReason`（`invalid-payload` / `handler-misconfigured` / `SocketErrorReason`），只覆盖 **mobi 自己产生的封闭失败集合**；上游来的失败一律自由文本，且是**有意**的——`AgentCreateSessionAck` 的注释写着「建会话的失败来自上游且是开放集合」。所以边界不是没划，是划在「自己产生的封闭集合 vs 上游的开放集合」。

**已经长出来的结构化先例**（可复用，别另起炉灶）：

- `AgentOpFailureReason`——自己产生的封闭失败枚举
- `RpcAcceptResult`（`shared/src/sessionConfig.ts`）——**业务拒绝不走 throw**，语义由结构承载（深化候选⑥）
- `AgentMessagePushResult`（`delivered` / `rejected` + reason）——逐目标的裁决
- `RpcFailure` + `RpcFailureKind`（`packages/daemon/src/sync/rpcFailure.ts`，2026-09-13 候选 #3 落地）——传输故障分类，**分类在产生它的那一层带上**，消费方只读；`unreachable` / `timeout` / `other` 就是标准化的第一批样本

**待设计要回答的问题**（不是清单，是必须拍板的）：

1. **码归谁**：自己产生的封闭失败可以编码，上游的开放失败一律自由文本——这条边界今天成立，标准化时要不要动？动了会不会逼着给无穷的上游失败编无穷的码？
2. **码与人话的关系**：一个码配一句？码稳定、文案可改？谁来保证「同一个码在不同出口说的话一致」（今天 `translateSpawnFailure` / `translatePushFailure` 是同一套分类、两套措辞，这是有意的，标准化时要不要保留这个自由度）
3. **跨进程兼容**：老 CLI/runner 不认新码时怎么降级（今天候选 #3 的答案：降级到「原样透出上游那句」，不损坏）
4. **谁消费码**：agent 的工具回执要的是**指令**（「别重试」「先 list_sessions」），人看的 UI 要的是文案，程序分支要的是码——三者是不是同一条错误对象上的三个投影？
5. **传输故障那一档还剩一个洞**：`spawnSession` 里只有 runner 的 `Session webhook timeout for PID N`（`packages/daemon/src/runner/run.ts:447`）还必须读文案——它是**跨进程散文**，判据现在收在适配器内的 `classifyTransportFailure`（rpcGateway）。彻底消灭它要给 `SpawnSessionResult` 的 error 支加结构化字段，**这是标准化的第二批样本**

## 79. 会话在「等就绪」期间死掉时，等待者只能等满预算（2026-09-13，待做）

**现象**：`SessionReceiveReadiness.clear()`（会话进程结束、hub 归档时把那条事实抹回「还没上报过」）**不叫醒等待者**——它只删掉自己映射里的条目，`waiters` 一个都不动。于是 `waitUntilCanReceive` 里的等待者会一直挂到超时：`create_session` 的 3s 预算（`RECEIVE_READY_BUDGET_MS`）照满算，可答案在会话退出那一刻就已经定了（这个会话再也不会就绪）。醒来后重读事实仍是 `undefined` → 返回 `timeout` → 映射成 `not-ready`，**结论是对的，只是慢**。

**什么时候撞上**：新建的会话在 spawn 回执之后、输入通道接上之前就死掉（启动失败 / 崩溃）。`clear()` 有两个触发点（session-end、hub 归档），都落在等待窗口内。

**这条今天只是慢，候选 #6 之后更显眼**：写端此前每轮收尾无条件报 `false`，于是「query 都没起来就收尾」的会话能靠那条 `false` 让等待**立刻**得到 `unavailable`（确定否定）。候选 #6 把写端改成「只在真的接通过之后才报 `false`」——这是为了不谎报「它曾经连上过」（见 `unreachableDeliveryMessage` 两分支）——那条捷径也没了，同一场景现在要等满预算。**ack 值不变**（`unavailable` 与 `timeout` 都映射成 `not-ready`），差的只是延迟。

**修法**：给 `clear()` 补上与 `set()` 同款的叫醒（先摘名单，再逐个 wake）。两个细节不能省：

1. **醒来后仍返回 `timeout`，不能返回 `unavailable`**——「抹掉」的语义是「没有定论」，而 `unavailable` 是确定的否定。会话确实退了这件事由别处说（session-end / 归档本身）。
2. **先摘再叫**，与 `set()` 同款：叫醒是同步调用，摘干净才不会有人被叫两次。

## 80. mobi 调度外部 agent（ACP）——目标已定向，审批归属未决（2026-09-13，待用户再想）

**目标（已定）**：让 mobi 里的 **Claude 会话能调度外部编码 agent**（Codex / Qoder）干活，即既有「多 agent 对话」的跨引擎延伸。用户已确认「在 mobi 里能用 Codex」是**手段**不是目的——所以不是「多一个引擎可选」，而是「Claude 能派活给别的引擎」。

**为什么是 ACP**：把 N 个适配器变成 1 个——适配 ACP 这份 spec，不是各家接口，复杂度不随 agent 数量增长。生态已到位（官方 agents 列表含 Codex / Qoder / Gemini / Cursor 等；`codex-acp` 已迁入 `agentclientprotocol` 组织共管；官方有 TS SDK `@agentclientprotocol/sdk`，不必手写 JSON-RPC）。OpenClaw 已用同一路线实现（`/acp spawn codex --bind here` + steer/cancel/resume，外部 agent 作一等会话、每个 spawn 作后台任务跟踪），用户记忆属实。

**被排除的路径**：`codex exec --json` headless（非交互、无中途审批，与需求冲突）；PTY 驱动 TUI；MCP 方向反了；Claude 也走 `claude-code-acp`（有损适配器，会丢掉 mobi 已有特性依赖的 SDK 能力——outputStyle / hooks / subagent / compact 生命周期 / 跨会话可见性）。

**已收敛的设计骨架**：
- 外部 agent 作 **sessions 表里的一行**（被工具族逼出来的结论，非选项——`list_sessions` 只读那张表）
- 接入点**只有一个**：runner 里按 `metadata.agentKind` 选 driver 的那行分支。Hub / Web / 消息管道 / 审批弹窗全复用
- **收割不需要反向通道**：mobi 从 ACP `session/prompt` 应答拿得到 `stopReason`，知道对方何时跑完 → 由 mobi 自己投递完成通知。指挥是拉不是推
- **client 侧比预想小得多**：`session/request_permission` 是唯一 baseline 方法，`fs/*` 与 `terminal/*` 全是**可选**（不声明即 UNSUPPORTED）——最初估的「8 个方法」把可选项当成了必选项。v0 client 可能只要 1 个方法 + 收 `session/update`
- 恢复照抄现有模式（`lifecycleState` + `nativeSessionId`→`--resume`）；mobi 握有消息历史，「replay 兜底」是现在就在跑的形态，不是要另建的

**未决（卡在这里）**：
1. **派活同步还是异步**（用户倾向异步/混合，未定）
2. **审批归属**——用户原意是「让 Claude 完全管理小弟们」，但自己提出了尖锐反问：*「如果是用户批，那不就是把完成的 ACP 当成 session 一等公民进入进来么？」* 用户批 = Codex 是一等公民；Claude 代批 = Codex 是下属（升级上报给上级）。**这个选择同时定义了 Codex 会话的产品身份**，是核心未决项
3. 服务谁（只有用户自己 / 所有 mobi 使用者）→ 决定要不要建通用能力声明机制
4. 试点哪个 agent（Codex / Qoder）
5. 收割原语的具体形状

**待验假设**：声明不支持 `fs/*` / `terminal/*` 时 Codex 还能不能干活（判断是能——它自己是独立进程，fs 那套是给编辑器用的；但得跑一次才知道。假设塌了 v0 大小要重算）。

**完整笔记**（事实 + 来源 + 骨架）：`.scratch/acp-external-agents/NOTES.md`

**优先级**：中高。**不着急写 spec**——用户要先想清楚上面的未决项。重启时机：用户想清楚审批归属与同步/异步两条。

---

## 81. effort 档位透出「auto」（2026-09-15，调研完成暂缓实施）

**背景**：CC 有 `/effort auto`（清除显式 effort、回到模型默认）。mobi 的 effort 选择（模型选项 Popover 内，`EffortPopoverContent`）只有 low/medium/high/xhigh 四档，没有 auto。本条是已核实完的事实与方案，重启时不必重新调研。

**已核实事实**（SDK 0.3.268 sdk.d.ts + 官方文档）：

- `auto` **不是模型/wire 值**——API 合法 effort 只有 `low/medium/high/xhigh/max`；「auto」的本质 = 不传 effort 参数（SDK 注释原话 `null when no effort parameter will be sent`），由 CC/模型默认兜底（CC v2.1.68 起 Max/Team 订阅默认 medium）
- **`ModelInfo.supportsAutoMode` 与 effort 无关**：SDK 里所有 "auto mode" 都指权限 auto 模式（auto-mode permission classifier，即 `CLAUDE_PERMISSION_MODES` 里的 `'auto'`），不要误用作 effort auto 门控。effort 能力字段是 `supportsEffort` + `supportedEffortLevels`
- **运行时清除是原生支持的**：切换走 `applyFlagSettings({ effortLevel })`（`runClaude.ts` LIVE_CONFIG_APPLIERS.effort），SDK 签名 `effortLevel: EffortLevel | null`，`null` = 清除回默认（`max` 也仅此通道会话级可用）
- **mobi 现状堵死了「默认」态**：`runClaude.ts` `currentEffort = options.effort ?? 'medium'` 把 undefined 强制成 medium，从未让「不传」发生——这是唯一真正的行为改动点
- `Settings.effortLevel`（持久化 settings）不含 max；启动 `Options.effort` optional，undefined = 不传

**方案**（定稿，待确认行为变化后实施）：

1. shared：UI 档位与 wire 档位分开——`EffortLevel`（wire 四档）不动，UI 选项加 `auto` 置顶；内部表示 `effort === undefined/null` = auto，不引入新 wire 枚举值
2. CLI：去掉 `?? 'medium'` 强制；`setEffort`/`applyLive` 支持 null → `applyFlagSettings({ effortLevel: null })`；spawn/RPC 类型 `effort?: EffortLevel | null`，`SESSION_CONFIG_FIELDS` 校验同步放宽
3. Web：`EffortPopoverContent` 加 Auto 档并按 `supportedEffortLevels` 过滤实体档位；先把 ChatComposer / NewSessionPage 两份重复的 `EffortDot`/`EffortPopoverContent`/`EFFORT_COLORS` 抽成共享组件
4. **待用户拍板的行为变化**：新会话默认从「强制 medium」改为「auto（不传，由 CC 默认兜底）」

**优先级**：低。功能不缺档位只是缺「回默认」，实施前需拍板第 4 点。


---

## 82. 桌面观看 UI 入口下线，恢复时按单机架构重做（2026-09-18 迭代 3 起点；2026-10-03 ticket-26 改判）

**现状**：

- 桌面观看/控制权功能本体已实现并 E2E 验证（迭代 1+2，commit `6a0f2a4`→`5178a06b` + `52ad0e9b`），但真机链路尚不稳定，用户决定先下线入口（`52ad0e9b` 之后一笔）
- 入口闸：`packages/web/src/domain/desktop/featureGate.ts` 的 `DESKTOP_ENTRY_ENABLED = false`——检视面板「+」菜单/空态卡片（`INSPECTOR_ACTIONS` 过滤）与侧边栏「远程桌面」分区均已隐藏；`/desktop` 与 `/settings/desktop` 直链仍可达（恢复验收用）
- **2026-10-03 改判（personal-agent-rewrite）**：多机数据面已删（ADR 0010），原观看流「cli 侧 attach 被控端 VNC、hub 观察端 observe」的跨机前提不复存在——**恢复时按单机新架构重做**（本机 daemon 直连本机/局域网 VNC，无 machine 路由），不是把旧链路翻闸放出；旧实现的归因注册表、控制权权威等架构评审结论（memory）可复用。**2026-10-06 注**：remove-machine 已把 machineId 契约/DB 清干净（ADR 0011），本项恢复不受影响，仍按新架构重做

**真机暴露的稳定性问题**：

- macOS 屏幕共享服务会僵死（launchd 接受 TCP 但永不发 RFB 版本串），全链路静默挂起无任何报错——观看页永远「正在连接」，用户无从归因（本次靠 hub stats `attachIn=0` + 5900 探针定位，重启屏幕共享恢复）
- 5K 分辨率首帧洪峰大（raw/hextile 数十 MB）：黑屏窗口数秒（已有 firstFrame loading 缓解体感），公网/弱网不可用——根治靠迭代 3 tile 图像协议（cli 抓屏 ScreenCaptureKit + JPEG tile + 三档画质，见 `.scratch/desktop/spec-iteration-2.md` Further Notes 与 memory）
- 上游僵死类故障缺可观测归因：hub 对「attach 已连但上游不吐字节」无超时无提示，应加握手超时（如 preauth 等版本串 N 秒未到 → 4004 归因「上游无响应」）

**恢复条件**：

- 迭代 3 tile 带宽方案落地 + 握手超时归因 + 锁屏取舍决策后，`DESKTOP_ENTRY_ENABLED` 翻 true 重新放出

**优先级**：中。入口隐藏期间不影响既有代码质量，恢复时按上面三步走。

---

## 83. ✅ 已解决：jsdom 30.1.0 × Bun 的 URL.createObjectURL 失配（2026-09-20 当日解决）

**根因**：jsdom 从未实现 `URL.createObjectURL`，vitest jsdom 环境里该 API 实际来自 Bun 宿主；Bun 的实现靠鸭子类型读 blob 内部槽（`_buffer`），jsdom 30.1.0 改 Blob 内部布局后对 jsdom File 抛 `Cannot read properties of undefined (reading '_buffer')`。曾波及 `AttachmentItem.test.tsx` 等 5 个用例。

**解法**：`tests/setup.ts` 显式桩化 `URL.createObjectURL`/`revokeObjectURL`（返回 `blob:mock-N` 伪 URL，与既有 localStorage/matchMedia/ResizeObserver 补桩同一惯例），与宿主运行时内部解耦；`jsdom` 恢复 `^30.1.0`。此后 jsdom/Bun 各自升级不再受此交互影响。

---

## 84. mcpServer.source 审批徽标——前提不成立，留重估条件（2026-09-20 评估不采纳）

**背景**：SDK 0.3.274 给 `canUseTool` options 加 `mcpServer: {name, source}`（`source === "sdk"` = host 自己注入的 server），MCP server 状态行同带 `source`。原始设想：审批面板给 mobi 自有工具加「Mobi 内置」徽标。

**不采纳理由**：

- mobi 自有工具（mobi-apps 全族 + mobi-core）经 `sessionTransports.ts` 的 `MOBI_PREAUTHORIZED_TOOLS` 全量预授权（ADR 0005 设计决策），**根本不出现在审批面板**——徽标无处可挂
- 外部工具的 server 身份已可从工具名 `mcp__<server>__<tool>` 前缀静态判别（自有 server 名是编译期常量），不依赖 SDK 新字段
- 收益≈零但跨 cli/shared/web 三包改动 + 测试

**重估条件**：将来若把某些 mobi 工具**移出预授权**（如 B 类高危操作要用户确认），`source` 字段即有真实用途，届时重评。

---

## 85. pasted_content 粘贴标注——收益在 CC 侧 transcript，mobi 用户不可见（2026-09-20 评估不采纳）

**背景**：SDK 0.3.277 给 `SDKUserMessage` 加 `pasted_content` 字段（用户粘贴而非键入的文本，附在键入 prompt 后），对应 CC TUI 粘贴折叠成 `[Pasted text #N]` 占位块的既有行为。

**不采纳理由**：

- 现状无痛点：粘贴文本作为普通文本完整传输/渲染/入上下文
- 收益不可见：字段只影响 CC 内部 transcript 的标注方式，mobi 用户看的是自己渲染的气泡（已完整展示）；上下文/token 计费不受影响
- 成本中等：composer 粘贴检测 + 键入/粘贴分段 + 消息构造改造 + 跨端渲染适配

**重估条件**：长粘贴文本出现上下文层面处理需求（CC 对 pasted 块有特殊压缩/缓存策略）时重评。

---

## 86. task_notification.reason="worker_restart" 归因标注——罕见路径，查库兜底已通（2026-09-20 评估不采纳）

**背景**：SDK 0.3.273 起 `task_notification` 可携带 `reason: "worker_restart"`（后台任务因 CC worker 进程重启被停，非正常完成/失败）。mobi 的 `backgroundTasks.ts` 终态映射忽略该字段，此类任务按 status（failed）落终态。

**不采纳理由**：

- worker 重启是 CC 异常恢复路径，常态运行几乎碰不到——为罕见路径在后台任务链路加字段不值
- 改动点敏感：终态分流（补建/豁免/knownTaskIds 三股交织）+ shared 类型 + web TaskPanel 三层
- 诊断兜底已存在：原始 task_notification 完整落库，`reason` 查库即得

**重估条件**：用户实际反馈「后台任务自己停了」且归因困难时，透传 reason 到任务卡片做归因标注。

## 87. code review 特性候选：会话级 git 变更面板（2026-09-20 死码清理时记录）

**来源**：清理「Git 查询链」死码时的保留讨论。用户提出未来做 code review 时可能需要 git 能力。

**已删除的实现**（可从 git 历史找回，删除前最后完整形态在 2026-06-20 之前）：

- hub：`web/routes/git.ts`（git-status / git-diff-numstat / git-diff-file / files / directory 五条路由）+ SyncEngine/rpcGateway 对应方法 + cli `handlers/git.ts`、`ripgrep.ts`、`directories.ts`
- web：`components/git/`（GitStatus + DiffView 面板）+ `useGitStatus/useGitDiff/useCommands` hooks

**为何不保留代码**：web client 调用路径与 hub 注册路径错位（`/git/status` vs `/git-status`），链路在接口层已经断裂——留存的是接错的骨架而非可恢复的功能；且旧形态是「文件树旁的 git Tab 轮询」，与 code review 所需的「围绕某轮会话改动的 diff」seam 位置不同。

**重估条件**：code review 特性立项时，按真实需求重建 git 数据链（候选形态：从消息流 Edit/Write 块聚合变更，或 hub 直调 git），不参考旧实现。

**✅ 关闭（2026-09-27）**：turn-diff 特性（ADR 0008 + `.scratch/turn-diff/` 票 01-07）已按真实需求重建 git 数据链——审查数据走 CLI machine 通道只读 git 查询（`GitReviewReader`），统计口径 = 快照 diff numstat；未参考旧实现，旧路由/面板形态未复活。

---

## 88. x-markdown 块级 memo——流式全量 re-render 的根治候选（2026-09-21 profile 实测后记录）

**来源**：Streamdown 迁移回滚（`d4d11cc3`）后的 x-markdown 性能治理线。prod profile（6x CPU 节流、2500 字长文流式）实测：每次揭示 XMarkdown 全量重建 React 元素树（createElement + diff）是长任务主要构成，2500 字时每步 ~50-100ms（真机折算 ~10-20ms，暂无感）。合批优化（`f0f5f580`，onScroll 冗余判定 + scrollTop 多读收敛）已交付，但树重建这一结构性成本仍在。

**目标**：已完成 markdown 块的 React 子树 memo 短路（props 不变即跳过 createElement/diff），每次揭示只重渲染尾部活动块——即 Streamdown 内建、ZCode 生产在用的形态。

**两条路径**：

1. **✅ 2026-09-21 源码实锤：上游已实现，等发版（最优解）**。ant x main 已合入 `streaming.incremental`（commit `313d3016`，2026-09-19；源码 `packages/x-markdown/src/XMarkdown/Section.tsx`——按源字符串 memo 的分段组件，streaming 时只有最后一段重 parse/sanitize/render，正是本条目标形态）。**尚未发版**：mobi 装的 2.9.0 dist 中 `incremental`/`typewriter` 零命中，`git tag --contains 313d3016` 为空。做法：盯 ant x releases，出 2.10.0 即升级 + `MARKDOWN_STREAMING_CONFIG` 加 `incremental: true`。利好：① mobi 脚注定义在渲染前已被 extractFootnotes 抽走，不会触发「链接引用/脚注定义停切」；② drip 在外层喂前缀，与 incremental 透明叠加，揭示层无需重写。同批还合入了 `streaming.typewriter`（官方 CPS 速率匹配逐字揭示，EMA chunk 间隔），未来可评估替换自研 useStreamingContent。升级注意 marked 被 x-markdown pin 需同动。
2. **✅ 2026-09-21 已落地：backport patch（先行生效）**。antx 源码（HEAD，含 incremental）经 utoo/father 正式构建，覆盖 npm 包产物 + `MARKDOWN_STREAMING_CONFIG` 加 `incremental: true`。**E2E 实测（6x CPU 节流、fresh session、3000 字长文流式）**：>100ms 长任务 304 个（原版 2.9.0）→ 4~7 个，长任务 p50 118ms → 54ms，~30 倍改善；渲染结构无回归。**2026-10-13 patch 入库**（`patches/@ant-design%2Fx-markdown@2.9.0.patch` + 根 `patchedDependencies`）——此前是机器本地覆盖 bun store，`bun install` 会还原，造成本机绿 / CI 红（`incremental` 不在 npm 2.9.0 的类型里）与产物分叉；入库后两处同源。升级/撤除/重做命令见 `.claude/skills/upgrade-deps/references/x-markdown-patch.md`（已记入 upgrade-deps skill），出 2.10.0 正式升级后撤除。
3. ~~推上游~~：已被 1 取代——不需要推，已经合了。
4. **mobi 侧双容器重试（放弃）**：`8182bf10` 做过 stable+tail 双段拆分，死于三观感问题（振荡闪烁/延续判定/间距断裂，回滚 `5bd93406`）。官方 incremental 在单容器内做，无这些先天缺陷，此路线彻底作废。

**参照系**：ZCode（~/workspace/github/study/ZCode）用 streamdown 2.5 内建块级 memo + 无动画 + 无逐字揭示，生产顺畅；但其为「无打字机」观感，与 mobi 逐字揭示卖点不同，不可直接照搬结论。

**触发条件**：~~真机可感知顿挫时立项~~ → 简化为「ant x 发 2.10.0 后顺手升级启用」，无需单独立项。

---

## 89. auto mode classifier 计费——gateway feature pass-through 后撤除 `CLAUDE_CODE_AUTO_MODE_SERVER=0` 保底注入（2026-09-28 记录）

**背景**：Claude Code auto mode 的安全分类器检查改由服务端顺带完成（不计费），但经 gateway/proxy（mobi proxy / CCR 链路）的会话因 gateway 丢弃/改写 `safeguards` 请求字段与 `safeguard_results` 响应键而到不了服务端检查，CC 退回自发 classifier 请求按 token 计费，并每次 fallback 重发一条 `system/informational`（warning）提示——SDK/stream-json 模式无法像终端那样 ack 静默 24h。文档：https://code.claude.com/docs/en/auto-mode-classifier-billing

**已做（临时）**：`buildClaudeFeatureEnv` 保底注入 `CLAUDE_CODE_AUTO_MODE_SERVER=0`（`packages/session/src/claude/featureFlags.ts`），classifier 恒为 CC 自发（计费不变）、提示永不出现；claudeEnv 可显式覆盖。

**待做**：gateway（CCR backend）集成时一并评估按 [feature pass-through](https://code.claude.com/docs/en/llm-gateway-protocol#feature-pass-through) 原样透传（含不认识的 `safeguards` 字段与 `safeguard_results` 键），透传达标后把保底注入撤除或默认置 '1'，会话恢复服务端检查（免计费）。注意：该 env 是 CC 官方标注的 temporary setting，可能在未来版本移除，撤除时机需复查文档。

**关联**：system informational 的 web 展示收窄（页头横幅 + level 分档）另行立项；web 端去重需 per content signature（SDK 模式无 ack 语义）。

---

## 90. checkpoint 回滚——审查能力的 restore 扩展（2026-09-29 审查 v3 规划时裁决不立项）

**背景**：ZCode 有完整 checkpoint 回滚链路（`gitCheckpointRepo.ts`：临时 index 快照 → write-tree/commit-tree → 隐藏 ref 挂锚；restore 前按 blob hash 逐路径冲突检测，worktree-only 写回不碰用户 index，rename 旧路径显式清理，restore 后校验）。mobi 审查 v3（.scratch/review-v3/）已把快照链改造成同构形态（临时 index 预热 + workspace pathspec），接缝已留。

**待做**：立项时照抄 ZCode 三方语义（声明基线 from / 目标 to / 磁盘实况），冲突不 force 拒绝写回；restore 入口放审查视图 turn 档（回滚本轮/回滚到某轮）。快照链当前只存 tree 引用（mobi 用 update-ref 挂 tree，ZCode 挂 commit）——restore 需要 blob 级内容可直接从 tree 读，无需改存储。

---

## 91. 审查视图文件内容搜索——ZCode fileChangeFind 同款（2026-09-29 审查 v3 规划时列 P2）

**背景**：ZCode GitPane 支持跨文件变更内容搜索（折叠文件批量预加载 diff 后全局命中、命中行高亮滚动，GitPane.tsx:326-382 + fileChangeFindSearch.ts），审查长文件列表时定位变更有用。

**待做**：mobi 审查视图（ReviewFilesResult + patch 通道）已有全部数据，缺的是前端批量拉 patch + 命中索引 + 滚动定位。注意 ZCode 的性能教训已在注释里：Review 打开同步挂载几百行致 600ms long task，虚拟化 + 只挂可视行（mobi 列表若未虚拟化先解决挂载成本）。

---

## 92. 全量 TurnDiffEvent 流式协议——每次 apply_patch 即发累积净 diff（2026-09-29 审查 v3 规划时列 P2）

**背景**：Codex 在每个 apply_patch 工具完成时即发 `TurnDiffEvent { unified_diff }`（tools/events.rs:668-671，累积净 diff + rendered_diffs 缓存），客户端实时渲染本轮 diff。mobi 票05（review-v3）用「web 侧消息投影」实现了轻量版实时文件列表，零协议改动；但实时**可展开 diff**（投影只有行数）需协议事件。

**待做**：若用户要实时 diff 展开，加 custom event（如 `TURN_DIFF_PATCH_EVENT`）随每次 Edit 族 tool_result 入流，载荷 = 该次 structuredPatch（增量即可，前端累积）；与权威 turn-diff 消息的归并关系需定义（Codex 是 tracker invalidate 后静默，mobi journal 供数可直接增量拼接）。

---

## 93. turn 档 hydration 展开上下文——B 方案裁剪掉的 A 方案，后悔了从这里捡（2026-09-30 已部分落地：hydration 特性交付）

> **2026-09-30 更新**：turn-archive hydration 特性已交付（.scratch/turn-archive-hydration/ 票 01-05，510b45e3..9c5d5bae）——归档条目带 ref 指向 `.mobi/turn-diffs/<sid>/<turn>/a|b/` 全文目录（turn 目录滚动留 1、session 留 30），oversized 历史轮读侧现场合成 patch + contents 通道全文（contentsOf），subagent（sidechain）编辑兜底采集，审查 UI oversized 行放开可展开。pierre loadDiffFiles 展开折叠上下文仍未接——上下文展开这半边想捡从这里继续。

**背景**：turn-archive B 方案（.scratch/turn-archive-b/）把归档全文砍掉，turn 档 diff 视图 = 纯 patch（无上下文展开/全文查看）。被裁掉的 A 方案 = 归档保留内容对全文（阈值 4MB 与传输闸 MAX_TEXT_BYTES 同源），撑 pierre hydration（loadDiffFiles 展开折叠上下文）+ contents 通道全文查看。

**代价回顾**：A 的归档体积 O(正常文件大小×2)/轮；lock 级文件靠 4MB 闸降级（存 patch+统计，contentGated 标）。四档（未提交/未暂存/已暂存/已提交）hydration 走 git show 不受 B/A 影响。

**若恢复**：turnArchiveStore 文件记录加回 beforeContent/afterContent（可空）+ contentGated 标；reporter 封口时全文还在内存（累积器），存全文 + 存 patch 二选一或都存；供数器 pairOf 恢复 contents 出口；DiffViewer turn 档恢复 loadDiffFiles hydration。数据结构变更见 .scratch/turn-archive-b/spec.md 的「A 方案备档」节。

## 94. ✅ 已解决：唤醒窗口入队消息永久悬空——已 collect 消息随轮次收尾被静默丢弃（2026-10-04 修复）

**根因**（CLI 消费链三处「shift 已发 pushed fact、消息只存在于局部变量、被静默丢弃」窗口）：
- `claudeRemote.ts` userInputLoop 的 `abortable(nextMessage(), signal, null)` 竞争：abort 赢时丢弃仍在途、随后被 shift 的消息；消息到手后 `signal?.aborted` 检查也直接丢弃（无 requeue）
- launcher `nextMessage` 内部队列等待不感知消费方收尾信号：被外层竞争抛弃的等待 promise 仍会在消息到达时 shift 并返回给无人消费
- claudeRemote initial 路径：消息 shift 后、`pushUserMessage` 前的 await（fallback 冷启动 `query()` 抛错等）走 catch，initial 随局部变量丢失

三处同违反一条不变量：**消息一旦被 collectBatch shift（pushed fact 已发、Hub lifecycle 推进为 pushed），必须进 SDK input stream 或暂存下轮投递**——丢弃即永久悬空（Hub 不再补投、CLI 队列已无此消息、CC transcript 零命中）。

**修复**（存活不变量三窗收口，暂存容器=launcher 跨轮存活的 pending 批次，原 mode 变更 stash 机制提升为字段）：
- `nextMessage` 契约扩展：接受可选收尾信号，队列等待经 `AbortSignal.any` 同时感知轮级 abort 与收尾信号
- shift 后发现轮次中止 → `holdForNextRound` 暂存、返回 null 让消费方干净结束
- userInputLoop 移除 abortable 竞争（信号直接传入 nextMessage）；消息到手但已 abort → `onCollectedMessageAbandoned` 交回暂存，不再丢弃
- claudeRemote initial 路径：`unpushedInitial`（声明在 try 外——catch 与 try 块是兄弟作用域）追踪未投递 initial，轮次异常时交回暂存

**验证**：新增 `packages/session/tests/claude/collectedMessageSurvival.test.ts` 3 例（inputLoop abort 丢弃→交回 / 正常路径回归 / initial fallback 冷启动失败→交回），红→绿；decoupledLoop 2 例更新至 nextMessage 新契约；全量门禁 + E2E wake 路径回归（kill→wake 5s 回复）通过。**注**：简单 kill→wake 场景连跑 4 轮未命中原始竞态（窗口窄），修复由代码分析定位 + 单测级复现锁定。

## 95. ✅ 已解决：生产库迁移 + 单机拓扑部署已执行（2026-10-05）

**执行记录**：由会话 CLI 以 setsid 原子脚本执行（用户授权，会话进程实测孤儿化不死、全程存活）。旧拓扑三进程（supervisor 61376 → hub 59986 + runner 86953）全停 → WAL checkpoint + 库备份（1.4G `mobi.db.bak-20261005`）→ migrate-personal-agent.ts 迁移（users 表已删、行数核对）→ 二进制替换（旧版备份 `~/mobi-old-binary.bak`）→ `service start` 起新拓扑。验证：health ok、2222 单 daemon 进程（40561 supervise → 40562 daemon start-sync）、auth + 工作区 API（5 工作区）全通过。日志 `~/deploy-prod-20261005-*.log`、结果 `~/deploy-prod-result.txt`。

**发现**：① 旧 runner 退出的会话进程是孤儿化（ppid=1）而非被杀——「停服即断线」不成立，托管会话可在部署中存活；② 唤醒把同会话 spawn 出第二进程（34560 孤儿 + 41723 新托管并存），wake-dedup 双进程缺口又一实例（spec 已定稿在 .scratch/wake-dedup/，待实施）；③ 脚本 `$LOG；`（变量后紧跟中文分号）set -u 下 unbound——deploy-artifact.sh 已记录过的坑重犯，中文邻接变量一律 `${}`。

## 96. ✅ 已解决：doctor clean 不识别 daemon 进程（2026-10-04 修复）

**修复**：`daemon/src/runner/doctor.ts` 分类规则加 `daemon start-sync`/`daemon start` 分支（源码直跑→dev-daemon、二进制→daemon），RUNNABLE_TYPES 同步纳入；`cli/src/ui/doctor.ts` 补 daemon/hub/supervisor 等缺失分组标签。单测 4 例（红→绿）+ 真机实证（e2e daemon 22214 识别进 Dev Daemon 分组）。**顺带发现**：smoke 脚本只优雅停 daemon、不清其 spawn 的会话进程（残留靠 doctor clean 兜底）——低优先，后续给 smoke 补会话清理。

原文：

**现象**：`packages/daemon/src/runner/doctor.ts` 的进程分类只识别旧形态（`runner start-sync` / `hub start-sync` / supervisor / runner-spawned-session / runner-version-check，RUNNABLE_TYPES 集合）。`mobi daemon start-sync`（ticket-22 后的标准 daemon 进程形态）不匹配任何分支，落 `user-session`（dev 模式落 `dev-related`）——两者均不在清理集合，`mobi doctor clean` 不会清理 daemon 进程。

**影响**：E2E/dev 场景手工拉起的 daemon（setsid/nohup）清理不到；旧形态识别兜底还在，生产 supervisor 托管的 daemon 不受影响（clean 按树清理）。

**修法方向**：分类规则加 `daemon start-sync` 分支并纳入 RUNNABLE_TYPES；doctor 子命令文档（`mobi doctor hub/runner`）的域描述亦需按单机语义复核。

## 97. personal-agent-rewrite 本期明确不做项（2026-10-03 ticket-26 记录，阶段⑥可选或另立项）

- **UDS 替代宿主通道 loopback TCP**：Socket.IO over UDS 需自研 engine 适配，工具链零支持；loopback 已满足外网不可达目标。见 ADR 0009 Considered Options
- **桌面壳（desktop app 壳）**：不在本期（用户原话），将来需要时另立项
- **测试框架统一**：bun:test（daemon hub 域）与 vitest（shared/node-core/cli/session/web）并存是裁决 Q7 的既定状态，不强行统一
- **configuration 单例合一**：settings.hub.json / settings.cli.json 拆分保留（写权限边界），不合并回单文件
- ~~**web 契约 machineId 字段清理**~~：**已由 remove-machine 特性完成（2026-10-06，推翻 D4=C）**——契约/DB/落盘全清，见 ADR 0011；真多机时按新架构重做，不复用旧契约

## 98. ✅ 已解决：web 终端每会话上限 3 未拦截——非当前缺陷（19 票已修，2026-10-04 E2E 实证关闭）

**定性**：现象记录于 2026-10-02 ③门 R10——当时终端走旧 CLI 转发路径（ticket-19 未实施）。④ 票 19（pty 迁入 daemon）引入 daemon 侧三层闸：socket 级（registry.countForSocket）、session 级（registry.countForSession）、manager 级（TerminalManager.maxTerminals），默认均 3（`MOBI_TERMINALS_MAX_TERMINALS` 覆盖）；单测已锁「达 session 上限（3）：第 4 个 terminalId 被拒」（terminalHandler.test.ts）。⑤门 R10 复核走「引用既有」未真验，#98 补记时未复核当前行为。

**实证（2026-10-04 E2E，socket.io-client 直连 e2e daemon 连开 4 个）**：#1-3 terminal:ready、#4 terminal:error "Too many terminals open for this session (max 3)"；关闭后槽位正确释放（复跑两轮行为一致）。前端 error 有消费（cachedTerminal terminal:error → error 态 + 红字写屏）。

**顺带观察（非缺陷）**：web 每终端独立 socket，socket 级闸在 web 拓扑下永不约束（每 socket 恒 1），session 级闸是实际生效层（socket 级保留作 API 层防御）；前端 openTerminalTab 无预拦截，第 4 个 tab 照开、错误以终端内红字呈现——如需「点 + 时禁用/提示」属 UX 增强，不在本项范围。

## 99. ✅ 已解决：slash 面板丢插件命令——CLI 补投链已备但 web 侧收不到刷新通知（2026-10-04 修复）

**调查结论**：pending 记录的「commands_changed 不触发补投」缺口已于 2026-09-25 `2e9dfeb8`（commands_changed 转能力发现通道）+ `7d397808`（节流 trailing 补发）修复——CLI 侧链路完整：commands_changed → 节流重跑 capabilityDiscovery → supportedCommands（REPLACE 语义）→ updateMetadata 回写 hub。**残余缺口在 hub→web 段**：web 只在 SSE `sdk-metadata-refreshed` 时失效 sdkMetadata query（SSEProvider），而该事件此前仅 hub 后台刷新路径（`applyRefreshedSDKMetadata`）发出；CLI `update-metadata` 写路径只发 `session-updated`——web 不 refetch，/ 面板持续旧命令直到页面重开（原现象「直到会话重启」的另一解释）。

**修复**（hub 写边界收口）：`handleUpdateMetadata` 成功且 metadata.sdkMetadata 子对象实际变更时补发 `sdk-metadata-refreshed`（复用既有 web 消费通道，零 web 改动）；变更判定导出 `sdkMetadataChanged`（含 undefined 语义，比较基准取写入前 raw stored 行，顺序无关等价闸防 refetch↔SSE 死循环，与 `applyRefreshedSDKMetadata` 同理）。覆盖 commands_changed 补投、outputStyle 切换、首轮能力发现等全部 CLI metadata 回写来源。

**验证**：sessionHandlers.test.ts 新增 3 例（有变→补发 / 无变（仅其他字段）→不补发 / 首写→补发）红→绿；全量门禁通过。

## 100. ✅ 已解决：R11 上传子项真机复验通过（2026-10-04 补验）

文件链路五端点（file-meta/read-file/save-file/list-directory/search-files）多轮 curl 实证通过；「上传」子项本轮 E2E 补验全链路通过：composer 附件按钮 → AttachPanel「文件」上传（附件卡 complete、无 error）→ 落盘 `<cwd>/.mobi/uploads/2026-10/<name>-<去重后缀>.<ext>`（内容逐字节完整）→ user 消息以 document block 落库（url 指向去重后相对路径、filename、size）→ 模型经 @ mention 读取并逐字回显首行。上传链路无缺陷。

## 101. ✅ 已解决：E2E bootstrap 自然退出不触发清理（trap 未挂 EXIT）（2026-10-04 修复）

**现象**：`e2e-bootstrap.sh` 的 `trap cleanup SIGINT SIGTERM` 只覆盖信号路径；daemon/web 任一子进程死亡导致 `wait` 返回、脚本**自然退出**时 cleanup 不执行——web dev server 残留监听 5175、数据目录整目录残留（2026-10-04 实测：TERM daemon 后 bootstrap exit 0，web 存活、`~/.mobi-e2e` 未删）。

**修复**：清理改挂 `trap cleanup EXIT`（信号分支 `trap 'exit 130/143' SIGINT/SIGTERM` 显式退出驱动 EXIT trap；cleanup 自带 CLEANUP_DONE 幂等闸）。实跑验证：TERM daemon → wait 返回 → 脚本自然退出 → EXIT trap 清理执行（web 停止、数据目录删除、exit 0）。

## 102. ✅ 已解决：loopback 健康检查/自访 HTTP 被本地代理劫持——restart 误报 + 会话 spawn 全挂（2026-10-05 修复）

**现象**（同一根因三症状，生产 daemon 自带代理 env 的 shell 重启后出现）：
① `mobi daemon restart` / `service restart` 恒报 "health check failed"——但 restart 实际每次都成功（旧 daemon SIGTERM 5ms 退出、新 daemon ~2.5s ready，CLI 却等满 30s `HUB_HEALTH_TIMEOUT_MS` 误报）；② CLI API 调用报 "Request failed with status code 502"；③ `/api/machines/:id/spawn` 报 "Session process exited before webhook for PID X (exit code 1). stderr: … 502"——session 进程向 runner controlServer 回调 `/session-started`（loopback axios）被劫持 502 后退出，**新会话无法 spawn**。

**根因**：用户 shell 常驻 `http_proxy=http://127.0.0.1:7897`（`https_proxy`/`all_proxy` 同）且**无 `no_proxy`**；supervisor/daemon/session 进程从 shell 继承后，所有 loopback HTTP（Bun fetch 吃代理 env、axios 同）都被本地代理劫持回 502（代理不回源 loopback）。健康门 `isUrlOk`（node-core httpHealth）、CLI axios 客户端、session webhook 三处全中。

**修复**：loopback 豁免收口在组合根——新增 `node-core/src/utils/proxyEnv.ts` `ensureLoopbackBypassesProxy()`（向 `no_proxy`/`NO_PROXY` 合并 `localhost,127.0.0.1,::1`，保留既有条目、幂等），CLI 入口（`cli/src/index.ts`）profile 加载后调用一次。所有 mobi 进程（supervisor/daemon/session 均经 CLI spawn）入口自愈，env 随 spawn 链继承；不影响出站 LLM 流量走代理。

**验证**：行为复现测试（bun 子进程 + 假代理：归一化前 loopback fetch 被劫持 502 → 归一化后直连 200；axios 同）红→绿；e2e 隔离 profile 带污染 env 实证 `service start`/`daemon restart` 秒级真通过（时序核实：旧 daemon 5ms 退出、新 daemon 17ms ready、健康门真过）；supervisor 进程 env 实证已归一化。Bun fetch 与 axios 均实证惰性读取 `no_proxy`（运行时改 env 即生效）。


## 103. webContract.test.ts 路由 stub 清单与 server.ts 实际路由脱节

**发现**（remove-machine 202-205 逐票实施时确认，205 Comments 在案）：`packages/daemon/tests/hub/web/webContract.test.ts` 的「HTTP routes snapshot」是在测试文件内**自模拟**注册路由（注释称「与 src/web/server.ts 实际注册保持一致」），并非扫描真实 server.ts——201-204 域重组（`/api/machines/:id/*` → `/api/sessions/spawn`、`/api/files/*`、`/api/sdk/host-metadata`、`/api/web-tools`、`/api/daemon/status`）后 stub 清单未同步，快照仍在锁旧路由面，契约快照已失真。

**建议**：改为从 server.ts 真实导出路由清单（Hono `app.routes`）生成快照，消灭「自模拟脱节」这类漂移；或至少在 404/603 收口票把 stub 清单同步到终态。当前不阻塞任何行为（旧路由已真删，web client 也已切新域）。

## 104. /simplify 跳过项（93 commits 审查，2026-10-07）

四角度审查（Reuse/Simplification/Efficiency/Altitude）落地 14 项修复后，以下 4 项因行为敏感/超范围跳过：

- **startedBy 开放字符串承载 kill 语义**：`executor/types.ts` 的 `startedBy: 'runner' | string` 开放字符串在 lifecycle/sessionTrackingTable/sessionTracking 三处比较判别行归属（kill-by-child vs kill-by-pid），其中 'runner' 已是死值、'backfill (...)' 靠注释维持语义。建议收窄判别联合或把 kill 策略收进 SessionTrackingTable.stopTarget；连带 stopSession 的 PID- 前缀解析/双键匹配内联也可一并收口。
- **resume 参数解析四处漂移**：session.ts consumeOneTimeFlags / claudeLocalLauncher extractSessionIdFromArgs（认 --continue/-c）/ sessionFactory extractResumeSessionId / claudeRemote resolveResumeSessionId 四份实现，旗标集已不一致（--continue 只有 local 认）。统一前需产品裁决各旗标语义。
- **VersionedUpdateSlot 首写丢字段风险**：`sessionChannel.ts` `handler(current ?? ({} as TValue))`——首次写入（current null）时 handler 收 `{}`，`({...m, sdkMetadata})` 形状的调用方会静默清掉其余 metadata 字段。建议 slot opts 加 `seed: () => TValue`。
- **socket handler 逐处 `as HandlerType` 强转**：agentSessionHandlers 等 raw-unknown + safeParse + cast 模式每 handler 重复，可沉到 `registerValidated(socket, event, schema, handler)` 装配 seam。

## 105. viteConfig.test.ts 对宿主注入的 MOBI_API_URL 环境变量敏感（2026-10-08 发现）

**现象**：在 mobi 宿主内跑 `bun run test:web`（agent-memory 票 01 全量验证时），`tests/viteConfig.test.ts` 失败——期望 `__MOBI_HUB_URL__ = http://localhost:2222` 实际 `http://127.0.0.1:12222`。净环境（`env -u MOBI_API_URL`）下 298/298 全过。

**根因**：`vite.config.ts` 读 `process.env.MOBI_API_URL`（宿主通道注入，spawn 的会话进程必然携带），而测试断言的是未注入时的默认值——在 mobi 会话内开发/跑测试必失败，CI 与终端直跑不触发。

**建议**：测试侧对 `MOBI_API_URL` 做 env 隔离（`vi.stubEnv` 置空后 import 配置，或 viteConfig 抽纯函数注入 base url）；属存量测试脆弱性，与 agent-memory 改动无关。

## 106. hindsight 召回 any 过滤会滤掉服务端 knowledge:* 分类 observation（2026-10-08 实测）

agent-memory 落地 omp any 配方（per-project recallOptions）时实测：服务端固化 observation 时会打知识分类 tags（如 `knowledge:feature-work`）且**不继承 retain tags**（`observation_scopes: per_tag` 实验证伪，两条实验记忆被合并、tags 为服务端分类）——固化丢 retain tags 是服务端行为，配置面无法解决。any 语义下「带不匹配 tag」的条目被滤：广谱扫描 18 条 observation 中 1 条（~6%），且是最相关那条。tags 过滤不支持通配（`knowledge:*` 被当字面量），tags_match 合法值仅 any/all/any_strict/all_strict/exact。

**定性修正（2026-10-08 上游核实，vectorize-io/hindsight #5007）**：`observation_scopes: "shared"` 是官方文档推荐的「对付易变 per-session tags」的解法——固化产物归 untagged 全局层是**设计语义而非 bug**；mobi 的 any 配方（tag 匹配 ∪ untagged）与该语义咬合，默认场景无需处理。**残留可做项**：① knowledge:* 分类条被 any 滤掉——上游支持 tag 通配后把 `knowledge:*` 加入召回白名单（`buildMemoryManagedConfig` 一处）；② tag 级硬隔离（全局池 + 读写按 tag 约束）仅 self-host 可达——consolidation strategies（按 tag scope 固化）或 #5048 per-caller tag scopes（2026-10-01 合入 main 的服务端扩展）；若未来 mobi 提供 self-host 记忆引导，可评估自动生成这两类服务端配置；Cloud 形态不开放，只能提 feature request。

**更重要的衍生影响（同日补充）**：固化丢 retain tags 意味着**项目隔离只在固化前窗口（~16 分钟）可靠**——固化后记忆变无 tag 全局层，其他项目会话经 any 语义照常召回，长期看所有项目固化记忆汇成全局共享池（omp tag 软隔离模式在 Cloud 固化行为下的天花板）。强隔离需求的现成正解是 `mapPathToBank` 真分库（设置页已支持）；tag 隔离定位为「默认软隔离 + 防误导入」，不承诺硬边界。

## 107. hindsight 记忆 tag 迁移封装（2026-10-09 实测定案，待需求触发）

**背景**：未来可能需要把某项目 tag 的存量记忆迁到另一个 tag（改仓库名、项目合并等）。已用 hindsight Cloud 实测定案，API 能力足够，mobi 侧暂不实现——出现真实迁移需求时再封装。

**实测结论**（2026-10-09，Cloud，测试 bank 已清理）：

- 同 bank tag 迁移可行：`GET /documents?tags=<old>` 列文档 → 逐文档改 tags → **recall 隔离即时翻转**（实测 old 2 条→0、new 0→4），无需重新 ingest、无需等 consolidation pass
- **文档写 `PUT /documents/{id}`，Cloud 实测 405，实际用 `PATCH`**（body `{"tags":[...]}` 全量替换，空数组=清空，省略=422）；OPTIONS `allow` 头只列 GET，不可信
- **无批量端点**，大量迁移靠客户端有界并发（8–16 路）；单次 PATCH 是纯元数据写（不重嵌入），分钟级可扫千级文档
- 大量的真实成本是 **re-consolidation 级联**：tag 变更会作废该文档的 consolidated observations 并排队重合并，共源的其他 documents 也被重置——共源密集的 bank 上队列可达文档自身 memory 数的许多倍；迁移纪律 = 低峰 + 限流 + 可重跑（tags 按集合比较，集合未变的 PATCH 幂等零成本）
- 迁移期间 recall 不停服（过滤读当前 tags）；被作废的 observation 在重合并完成前短暂缺席 recall
- 跨 bank（isolated 档之间 / normal→isolated）：`POST /banks/{id}/document-transfer/export` + import，后台操作、按目标 bank 模型重嵌入重算实体
- `GET /memories?tags=` 不是 observations 列表（恒 0 条）；tag 过滤生效面在 recall 层（`POST /memories/recall` body `{query, tags, tags_match}`）

**触发时做法**：封装 `mobi memory migrate-tag`（list-by-tag → 并发 PATCH → 轮询 operations 确认收尾）+ 设置页或 CLI 入口；mobi 一个 tag ≈ 一个项目的会话归档（几十到几百文档），逐个 PATCH 量级完全够用。实验脚本 `/tmp/hindsight-tag-mig-test.ts`（临时文件，重跑参考本条 API 面即可）。

## 108. ✅已修 claude-agent-sdk 0.3.295「首条消息双 CLI 进程」——根因是 create-then-wake 盲 spawn 竞态，非 SDK 行为（2026-10-09 定位并修复）

`/upgrade-deps` 升级 `@anthropic-ai/claude-agent-sdk` 0.3.283→0.3.295 时 E2E 实锤回归，定位后已修复，SDK 恢复 `^0.3.295`（下文保留原始复现记录供回溯）。

**复现**（e2e 环境，bootstrap → 建工作区 → 发首条消息）：spawn 只收到一次 `POST /api/sessions/spawn`，但 daemon 拉起**两个 CLI 进程**（相差 ~1s；第一个带 `--model/--permission-mode/--workspace`，第二个只有 `--mobi-starting-mode remote --started-by daemon --effort medium`），两个都连上宿主通道(12224)；用户消息卡 `lifecycle=queued` 永不消费，「立即提交」也无效，assistant 消息零落库；CC transcript（~/.claude/projects/）侧 turn 完整跑完。UI 侧并发出现乐观会话 id 与 DB 真实 id 分叉（URL 78ef7712 vs DB cb622132）。

**对照**：SDK 钉 0.3.283 同流程单 CLI 进程、消息即时流转（thinking/工具/usage/封口全落库、刷新持久化全过）。`@anthropic-ai/sdk` 0.132.1 与 `sandbox-runtime` 0.0.79 与 0.3.283 组合 E2E 通过，嫌疑收敛在 agent-sdk 0.3.284~0.3.295 区间（changelog 值得重点排查：0.3.286 省略 permissionMode 时交给 CC 默认（mobi 恒显式传，初步排除）、0.3.295 改为 `--flag=value` 传参、0.3.284+ 启动/ handshake 行为 parity 2.1.284~295）。

**根因（2026-10-09 定位）**：不是 SDK 行为变化，是 daemon 既有 **create-then-wake 盲 spawn 竞态**，SDK 0.3.29x 只是让 CLI 启动变慢从而必踩中——spawn 路由不等 CLI 活跃即返回；web 随即 POST 首条消息 → `wakeSession` 见 `session.active=false`（CLI#1 在途未握手）→ `resumeSession` 走「nativeSessionId 空 → 回退全新 spawn」拉起 CLI#2；去重闸 `findRunningResumeDuplicate` 只比对 resumeSessionId（新会话为空）→ 直通。0.3.283 启动快，握手赢过消息 POST，竞态不显。

**修复**：spawn 去重闸双键化——`findRunningDuplicate`（spawnDedup.ts）新增 mobi 会话行 id 比对键（webhook 回填 + `options.sessionId` 注册即盖戳覆盖在途窗口），`resumeSession` spawn 时携带 `sessionId`；命中 already-running 零等待，恢复交给既有 CLI 重连 + `handleSessionAlive` 补投。E2E 实证：0.3.295 + 修复后单 CLI 进程、消息即时流转、thinking/工具/落库/刷新持久化全过，SDK 已恢复 `^0.3.295`。

## 109. CC transcript 只增不减 → 永续会话不可行 + hindsight Stop hook 缺口重放问题（2026-10-09 跨 agent 调研）

**调研背景**：跨 agent 会话存储形态对比（CC / Codex / pi / DeepSeek Harness dsh），结论是 CC 的单文件 append-only transcript 在「长会话/永续会话」方向问题最大。

**CC 侧事实**：

- transcript 是裸 jsonl 单文件纯追加，**compact 不减文件**——只追加 `isCompactSummary` 行，上下文窗口变小了但磁盘上原文线性累积，永续会话下涨到爆炸
- **fork = CC 原生 forkSession 全量复制历史**（uuid 保留，PoC 实证）——不能当「续命」手段，fork 出的会话带着全部包袱
- CC 自身没有 compression（存储层）、分代（schema 版本迁移）、fork 种子（继承内容不复制父全量）任何一项

**对比参照**（同为 append-only 但工程化更完整）：dsh（deepseek-ai/deepseek-harness）`~/.dsh/sessions/<project>/<session-id>/v4.jsonl.zstd`——zstd 压缩 + 版本在文件名（format v0→v4 迁移管线写新代不原地改）+ fork 继承存头行 `session/end-seed` 种子而非全量复制 + session.lock 单写者锁；pi（badlogic/pi-mono）是唯一在**数据模型层**解决长会话的主流 agent：entry tree + SqliteSessionRepo，/tree /fork /clone 原生分支 + 内建 compaction。Codex rollout-*.jsonl 与 CC 同朴素。

**hindsight hook 侧的连带影响**：

- Stop hook 靠 cursor 文件（`/tmp/hindsight-claude-code/<sessionId>.retain.json`）做增量 retain，每次要**重读全量 transcript jsonl 过滤**（isMeta/isSidechain/isCompactSummary + stripInjectedMemory）——transcript 越大，每 turn Stop hook 读文件成本越大
- **中途关 hook 再开**：cursor 落在关闭点，重开后下一次 Stop 会把关停期间的缺口消息一次性全量投给 hindsight（大 payload + 重复提取费用）；删 cursor = 显式放弃缺口，无「跳过缺口」选项
- mobi 侧影响较低：mobi 会话消息已落自己的库（turn 封口/归档已交付），hindsight 只是旁路记忆层；**纯 CC 终端用户**（不经过 mobi）的永续会话意愿最受打击

**候选方向**（均未立项）：

1. **摘要重启**（正解，纯使用层）：不做物理永续，长会话定期让 agent 产出交接摘要，新会话首条消息 = 摘要 + hindsight recall 兜底历史——与 CC compact 语义天然契合，mobi 可做成「归档并重启」一键动作
2. **mobi 侧治标**：Stop hook 投喂前按 cursor + turn 归档裁剪投喂范围，规避全量重读；关停窗口的缺口给「跳过/补投」用户选择而非默认全量
3. **上游期望**（弱）：CC transcript 分代/压缩属 Anthropic 侧设计，不可期；dsh 的「种子 fork」是数据层正解形态，mobi fork 已是全量复制（PoC 在案），若未来做会话瘦身可参考

**2026-10-09 调研补充（官方文档 + GitHub + 社区，证实「不是只有我们遇到」）**：

- **官方立场**：Anthropic 工程博客《Effective harnesses for long-running agents》明说「compaction 不够」——单 context window 循环即使 Opus 也会失败（一次性铺太多 / 提前宣布完成），官方方案**不在 transcript 层**，恰是我们候选 1 的重装版：initializer agent（首窗口铺环境：features JSON 清单 + progress 文件 + git 初始 commit）+ coding agent（每窗口只做一个 feature、结束留 clean state：commit + progress 更新）。官方代码示例 anthropics/claude-quickstarts/autonomous-coding。
- **SDK/API 层**：平台侧三件套——compaction（服务端摘要重开）、context editing（客户端清 stale tool results，实测 agentic search +29%）、memory tool（文件式外置记忆，+context editing +39%）。 Cookbook 立场：compaction 管当前窗口、memory 管跨窗口，**正交组合**——与「CC transcript + hindsight 旁路」的 mobi 现状同构。
- **GitHub 实锤（同根因 issue 群）**：#21022（>50MB transcript 整载内存挂死，请求「auto-rotate sessions at configurable size + Continue in new session + links related sessions」——即摘要重启的官方化措辞）；#50998（长会话线性 token 膨胀，auto-compact 不救）；#26771（提议 compaction 摘要带 `[transcript:lines X-Y]` 索引引用以便按需回捞原文——与 mobi「裁剪投喂」思路同源）；#22467（要求 compact 后 verbatim 保留最近 N turn）。
- **社区收敛打法**：handoff/state 文件（任务边界让 agent 更新一个 md，aggressive /clear）；60% 上下文手动 /compact 带 preservation 指令（decisions/files/next/things-not-to-redo）；外部记忆层（mem0/ChatGPT observer 等）承载跨会话记忆，不让 compaction 当记忆系统。**没有任何一家在修 transcript 文件本身**——dsh/pi 的数据层方案（分代/压缩/entry tree）是异类，CC 生态的共识就是「transcript 无限涨 + 状态外置」。

**2026-10-09 补充②（#21022 的官方处理 = 未修复关闭）**：#21022 于 2026-03-06 被 github-actions bot 以「inactive for too long」关闭，stateReason=**NOT_PLANNED**，随后 7 天无活动自动锁帖；社区追问「是否已解决」无官方回应。关闭前评论还把问题面扩大：CC 启动时扫描 `~/.claude/projects/<project>/` 下全部 jsonl 建 resume 列表，147MB 文件导致 resume/甚至全新会话首条 prompt 都挂（挪走大 jsonl 立即恢复）。**结论：上游不会修，且大 transcript 的危害不止 hindsight Stop hook 变慢——CC 自身会挂死**，「归档并重启」的优先级因此比候选方向里写的更硬。

**transcript 瘦身工具生态与 mobi 可能的切入点（用户提出）**：社区已有 [Cozempic](https://github.com/Ruya-AI/cozempic)（pip 装，`cozempic treat current -rx aggressive --execute`）——对 CC jsonl 做 13 种**结构保留**的裁剪策略（>32KB mega-block 修剪、文档去重等），自动备份，`reload` 修完直接拉 `claude --resume`。证明「原地瘦身 transcript」可行且有人付费级使用。mobi 侧候选形态：CC mod/plugin 或 mobi 内建命令——按 cozempic 同款纪律（结构保留 + 备份 + 只删 tool_result/mega-block 不动 uuid/parentUuid 链与 isCompactSummary 锚）做「归档并重启」的存储侧配套；与候选 1（摘要重启）组合 = 官方 harness 模式 + 数据层瘦身的完整方案。实施前需先核实 CC 对 transcript 的读取假设（resume 回放、fork uuid 保留、mobi turn 归档 hydration 均锚定原文件——瘦身必须与 mobi turn-archive 兼容，见 turn-archive B 交付记录）。

**2026-10-09 补充③（Claude Mods 已 ship，写路径事件化——「sqlite 替换 jsonl」的可行性裁决）**：function hooks 已于 2026-10-01 以 **Claude Mods** 名义 ship 进 CLI/桌面端（9-03 提案 #91870 → 9-09 定名 → 10-01 可用；自定义 mod 仍 early access，默认关，`CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1`；官方 `/diff`、AGENTS.md loader、telemetry、org security 四个内置功能即 mods 实现，reference 见 code.claude.com/docs/en/plugins/mods/reference，v2.1.287）。用户设想「CC 无非读写 transcript，用 mods 换 sqlite」——**核实结论：存储引擎替换不可行（resume/fork 读 jsonl 的路径不在 mod 事件面），但写路径被事件化，能达成同等目的**：

- **`session.append`**（关键事件）：conversation 保留的每一行（prompt/response block/tool result/notice）**落盘前**可 `next({...e, message})` 改写 content——①写入时瘦身：tool_result 落盘前裁剪/摘要，jsonl 从不长大（比 cozempic 事后修剪更前置，直治 #21022/#50998 根源）；②逐行落 sqlite 镜像：jsonl 退化为纯 durability log（CC resume 用），查询/回捞/分析全走 sqlite
- **压缩策略 mod 化**：`session.compact` 事件（可 `{skip}`）+ `$.session.compact()` 方法 + `$.session.usage().context.percent`——「摘要重启」可做成 mod（阈值触发摘要→新会话）；`$.model.fork`/`$.model.complete` 支持后台 agent 做摘要
- **`$.session.messages()`** 读最近 4096 条；`$.store` 4MiB 跨会话 KV；classic hooks 以 `classic.*` 事件名全部可用（含 SessionStart/Stop/PreCompact 等）
- **限制**：`turn.step` 只能改 model/effort 不能改 messages（历史内容口子只有 session.append 写时与 prompt.context/section 注入）；hook 单事件 10s、`$.fs` 单文件 4MiB（大 jsonl 须 `$.process` 子进程）；写时改写有损且 resume 回放的就是瘦身后内容（纯 CC 是 feature，需文档明示）
- **定位**：目标用户 = mobi 覆盖不到的裸 CC 场景（与 hindsight hook 同一批人）；mobi 用户已有 daemon 层 DB 镜像。战略层面：mods 落地兑现了 9-04 对齐的预期（观测/拦截/渲染翻译层可被吃掉），mobi 押传输层/移动端不变；SDK 侧暴露面（sdk.d.ts/changelog）仍需另行核实才能进 mobi 集成路径

## 110. 沙箱 App 文件形态的渐进渲染（file watcher 流式预览）

> 2026-10-10 Intelligent UI 脑暴裁决（spec `.scratch/generative-ui/spec.md` v2 §5）：Sandbox App 层走文件形态（CC `Write`/`Edit` 自包含 `.html`），**v1 写完再展示**，渐进渲染暂缓。

**背景**：CopilotKit OpenIntelligentUI 实证沙箱 UI 可流式渐进（有序契约：height → placeholder → css → html → js，CSS 到齐前占位、HTML 渐进、JS 就绪才激活）。mobi 的等价物 = CC 写文件过程中 mobi watch 文件增量 → inline iframe 预览热刷新（dev-server 式体验）。基建基本现成：turn-file-changes、审查档、`buildReadFileUrl` etag 参数（src 直连内容不刷新的修复正是为此类场景）。

**触发条件**：Native UI + Sandbox App 两层落地后，真机用出「大 app 生成等待无反馈」的体感问题时再做。契约设计抄 CopilotKit `docs/architecture.md`（MIT）。

## 111. openui 封口 diagnostics 的 turn journal 落点

> 2026-10-10 票 01 实施发现：fenced `openui` 封口时 parser 结构化错误（`OpenUIError[]`，含 statementId/component/hint）当前只能 web 内联降级显示（警示条 + 非法语句丢弃、块不移除）。票面原定「diagnostics 落 turn journal」，但 web 侧无 turn journal 写通道（review-v3 journal 归因主源在 daemon 侧、CLI capture 写入，web 无 append API）。

**候选方向**：daemon 侧补一个 diagnostics 写端点（web 封口校验后上报）或 CLI 侧在封口归档时自行跑 parser 校验落 journal。触发条件：票 07 安全评审/真机使用发现内联提示不够（需要跨设备回看或归档检索）时再做。相关：`.scratch/generative-ui/issues/01`。

## 112. 生成文件无 CI 生成钩子（fileTypeIcons 缺口）

> 2026-10-10 票 02 实施发现：`*.generated.ts` 全局 gitignore，但 `packages/web/src/ui/base/display/fileTypeIcons.generated.ts`（436b3805 引入）既不入库也无任何 CI/构建钩子调用 `gen:file-type-icons`——干净 checkout 后 `bun run test`（FileTypeBadge.test）与 typecheck 都会因 import 缺失挂。本票的 `openuiCorePrompt.generated.ts`（票 08 更名，原 openuiCatalogPrompt.generated.ts）已走 gitignore 例外入库规避同类问题。

**治本方向**：CI `test`/`typecheck` job 加生成前置步（或根 `postinstall` 跑 gen 脚本），两个 gen 脚本统一挂载。

## 113. ✅ 已修：ThemeProvider 忽略 system 档——主题为 system 时恒落 light（2026-10-10 发现，2026-10-12 修复）

> shadcn 底座票 02 顺带修复（commit `8814020e`），此处防丢失记录。

**现象**：`packages/web/src/core/config/theme/ThemeProvider.tsx:30` 用 `theme === 'dark'` 判定暗色（`theme` 是 uiStore 原始值，可为 `'system'`），且 algorithm 取值同源于此判定——`theme: 'system'` 时恒走 defaultAlgorithm（light），系统深色偏好不生效。`data-theme` 属性倒是会同步 `'system'` 字面量。

**对照**：`uiStore.resolveTheme` 是现成的解析单源（matchMedia），消费方 `SandboxHtmlFrame` 等已正确使用；ThemeProvider 漏用。且 uiStore 无 matchMedia 变更监听——system 档下系统主题切换不会触发跟随（需订阅 `prefers-color-scheme` change），修复时一并考虑。

**修法方向**：ThemeProvider 改用 `resolveTheme(theme)` 派生 isDark；system 档跟随 = 在 uiStore 或 ThemeProvider 订阅 matchMedia change 触发重解析。

## 114. session 侧 idle 时钟把 ambient RPC 当活动（2026-10-10 架构评审深度角度发现）

> ✅ 2026-10-10 已修：`registerCommandHandlers` 的 refreshMetadata 注册带 `skipIdleTimerReset: true`（机制早已存在、零使用的死配置，本次接上唯一 ambient 成员——SWR 后台刷新）。红→绿接线测试在 `packages/node-core/tests/handlers/commands.test.ts`。其余 daemon→session RPC（permission/abort/rewind/config 族）均为用户显式动作，保持重置语义。

**现象**：`packages/session/src/api/apiSession.ts:114`（`setOnRpcCalled(() => this.idleTimer?.reset())`）对**所有** RPC 一律重置空闲计时——daemon 后台 capability 刷新（`syncEngine.ts:926` commands_changed → refreshMetadata RPC）打进来也 reset。后台刷新周期性发生时会话空闲倒计时被持续清零，与被修的「daemon 重启清零」是同类根因，极端下可致会话永不休眠。

**修法方向**：在 apiSession/idle 边界对 RPC method 分类（用户交互 vs ambient 簿记，如 refreshMetadata 类不触发 reset）——与 daemon `touchUpdatedAt` 的显式 opt-out 同构。属行为修复，需独立验证（复现：等后台刷新周期观察 idle 计时不归零）。

## 115. microcompact 文案「tokens」重复渲染（2026-10-12 分层治理票 01 发现）

**现象**：`domain/chat/eventFormatter.ts`（原 eventFormatter.tsx）microcompact case 中 `formatTokensCount(saved)` 产物已含「 tokens」后缀，拼接处又显式补一次 ` tokens`——用户看到「📦 对话已精简 · 45.0k tokens tokens」。存量行为（旧实现同样如此），票 01 以行为零变更为由原样保留并在代码注释标记。

**修法方向**：删拼接处的冗余 ` tokens`，同时更新 EventText.test.tsx 的 microcompact 断言（现为 `/45\.0k tokens/` 正则，双写时也通过）。属用户可见文案修复，红→绿各一步即可。

## 116. antd Space `direction` 弃用 warning（2026-10-12 分层治理票 02 E2E 发现）

**现象**：E2E 浏览器控制台唯一 error 级输出：`[antd: Space] direction is deprecated. Please use orientation instead.`。存量问题（antd v6 弃用提示），非票 02 迁移引入。

**范围**：`grep 'Space direction='` 命中 3 文件——`features/chat/userBlocks/UserBlocksView.tsx`、`features/terminal/VirtualKeyEditor.tsx`、`features/terminal/VirtualKeyPicker.tsx`。

**修法方向**：三处 `direction="..."` 改 `orientation="..."`，antd v6 语义不变，纯机械改名。

## 117. 记忆自动注入的默认档与成本模型待讨论（2026-10-12 实施中提出）

> 讨论项，勿当定论。当前已按「默认关」落地（见下方），但方案本身需要更完整的论证——尤其是「关掉是否伤了记忆特性的价值主张」。

**背景**：hindsight 插件的 `UserPromptSubmit` hook 每轮往消息里注入两段——`<hindsight_memory>`（reflect 合成的答案，实测 43～7694 字符）与 `<hindsight_knowledge_refresh>`（知识页目录 + 工具指南，源码注释自述 ~2KB）。注入在 2026-10-12 被暴露成 mobi 设置 `memory.autoInject` / `memory.pageRefreshEveryTurns`（写进 mobi 管理的 per-scope 配置文件透传给插件），并把默认**从插件默认 `reflect` + 每轮，翻转为 `none` + 从不**（mobi 语义 0 = 从不；写进配置文件时编码为 `-1` 哨兵，理由见 VENDOR-NOTES「配置契约」）。

**实测数据（2026-10-12）**：

- 注入频率：目录块默认 `pageRefreshEveryTurns=1` → **每轮**注入（`<hindsight_knowledge_refresh>` 恒在）；`<hindsight_memory>` 仅当轮 reflect 成功才注入
- 成本：作者注释实测「刷新频率 10→1 使命中率 15%→32.5%，代价是 ~2KB/轮，靠 prompt cache 摊薄」
- reflect 目前**持续失败**：qwen3.8-flash 的 thinking 模式 × 插件强制 `tool_choice=required` → HTTP 400（已用 `HINDSIGHT_API_LLM_EXTRA_BODY={"enable_thinking":false}` 修）；且 reflect 内部检索会撞上本地 reranker 的 ~90s → 超时降级。
- 故当前实际注入路径多为 `pages` 兜底（轻），`reflect` 合成很少真正生效

**待讨论**：

1. **默认该不该关？** 关 = 记忆变成纯 opt-in 工具（模型自己 `hindsight_*` 调用），开箱即用的「顺手召回」价值丧失；不关 = 每轮 token 成本。是否分档默认（normal/open 关、isolated 开）？
2. **默认是否该退一步选 `pages`**——保留「本仓有记忆可查」的信号（最轻），比 `none` 更符合记忆特性的卖点？
3. **成本模型**：目录块 ~2KB/轮是否值得？能否改成「首轮注入 + 之后只在有新页时注入」？
4. **reflect 的价值**：修复 reranker 后 reflect 能跑通的话，合成答案的收益是否值得每轮一次 LLM 往返？
5. 与 pending #118 联动：reranker 不解决，reflect 路径永远是失败的。

**相关文件**：`packages/shared/src/memorySettings.ts`、`packages/daemon/src/config/memorySettings.ts`（`buildMemoryManagedConfig`）、`packages/web/src/features/settings/sections/MemorySection.tsx`；插件侧 `packages/cli/plugins/memory-hindsight/dist/claude-hook.js`。

**注**：改动尚未上线（需重新构建二进制）；上线后所有既有 hindsight 会话从下个新会话起不再自动注入。

## 118. hindsight reranker 换云服务（2026-10-12 提出）

**现状/根因**：`deploy/hindsight/docker/.env` 现用 `HINDSIGHT_API_RERANKER_PROVIDER=local`（`cross-encoder/mmarco-mMiniLMv2-L12-H384-v1`）。本地 cross-encoder 是 recall 耗时的主因——实测 recall 46～72s，其中 **99.8% 是本地 rerank**（300 候选在 2 CPU 上跑 91.5s）。它会连带拖垮 reflect（内部检索撞 90s → 20s 超时 → 降级 fallback，见 pending #117）。

**改法**：切云端 reranker（DashScope `qwen3-rerank`）。配置项 `.env.example` 已预留：

```bash
HINDSIGHT_API_RERANKER_PROVIDER=alibaba
HINDSIGHT_API_RERANKER_ALIBABA_API_KEY=sk-你的DashScope-key
```

**坑（源码核实）**：

1. `engine/search/reranking.py` 里 `RERANK_URL = "https://dashscope.aliyuncs.com/compatible-api/v1/reranks"` 是 **硬编码**（写死在 alibaba provider 分支）——换 endpoint 或非阿里服务需改代码/看是否有可配 URL。
2. 需要一把 DashScope key（与 embeddings 同源可用同一把）。
3. 读路径变成**有网络依赖**：离线/DashScope 抖动时 recall 会失败，需确认插件的失败回退（本地 passthrough / 报错）是否可接受。
4. `HINDSIGHT_API_ENABLE_RERANKING=false` 是另一条路（RRF passthrough，91s→<0.3s），但**精度掉**且此刻 semantic 下限 0.3 成唯一闸——若要关 rerank，应同步上调 `min_scores.semantic`。

**收益（预期）**：recall 从 ~60s → 亚秒级；卸掉本地模型省 VM 内存 ~200–400MB；reflect 不再因 rerank 超时而失败。

**待验证**：云 rerank 的端到端延迟 / 计费 / 与本地版排序质量对比（真机跑同一批 query 对比 top-k 命中）。


## 119. snapshot 帧与落库广播的源头定序收口（2026-10-15 提出）

**背景**：web 端已修「turn 尾孤立工具块」（71ea0bc1）——full 落库广播先入窗口、终态全量 snapshot 帧后到时，落库行被打回 snapshot=true 坠到 turn-result 之后。web 侧 `resolveMessageCache` 已加两道迟到帧闸门（替换侧 + append 侧），正常流不受影响。

**遗留**：竞态本身在 session/daemon 侧未收口——`StreamSnapshotSender` 的 500ms interval flush 与 `markFullDelivered` 后的落库广播之间无全局定序，陈旧全量帧仍会被发出（web 现在丢弃，纯属防御）。若未来 web 端防线被重构掉（如窗口换 store），ghost 行会回归。

**改法（可选）**：daemon `snapshotSync` 在收到某 message 的 full 落库（message-received 发出）后，丢弃同 `sdkUuid` 的后续全量 snapshot 帧（增量帧已有 snapshotRev 链断保护，全量帧没有）。或 session 侧 `flush()` 增加 `fullDelivered` 守卫（`forceFullFlush` 已有同款注释防线，interval flush 路径没有）。

**验证**：修后在 E2E 人为注入「full 先到 + 全量帧后到」时序，确认两端均无 ghost 行。


## 120. openui 出口校验 + 自动修复（本地版 Autofix）（2026-10-19 提出）

**背景**：模型直接输出的 openui-lang 出现「N 处无效语句已被忽略」内联错误的概率偏高（2026-10-19 用户观察）。官方有两条产品线：Gateway（推理代理，流中校验，全量上下文过第三方——与 mobi 本地优先冲突，否决）与 Autofix（事后修复 API，只交生成文本 + ≤8K 对话片段）。方向裁决：**自建**，大方向已确认。

**方案骨架（已讨论，未定稿）**：

- 机制候选：CC Stop hook 封口校验——turn 结束扫最后 assistant 消息的 openui fence，`createParser(openuiSchema).parse()` 校验 `meta.errors`，有错 `decision: block` + reason 带错误清单（`statementId` + code + message，lang-core OpenUIError 本就为 LLM 反馈设计）→ 模型同循环内重写；重试上限 1 次，二次有错放行 + 现有内联提示兜底
- 校验器落位：session 侧 `createParser`（lang-core 纯 JS）；schema 走 generate-openui-prompt.ts 增产 `openuiSchema.generated.json`（`mobiLibrary.toJSONSchema()` dump，与 prompt/catalog 同一 library 单源，同步测试守门）
- 触发口径（首版建议）：只算 `meta.errors`（与浏览器内联提示严格对齐）；unresolved/orphaned 不算

**用户保留意见（未决，动工前必须解决）**：「又是自己扫 transcript，很不靠谱」——Stop hook 读 transcript 自行扫描这条路存疑，需要找不依赖自扫 transcript 的更可靠触发位（如 SDK 流式出口/落盘前的结构化消息管线），待用户再想。

**前置**：动工前先跑错误分布审计（拉生产 DB 近几日 openui fence 逐条 parse、按错误码/组件分类）——错误集中的模式可能指向 prompt 教学缺失（修 prompt 比修输出便宜），脚本雏形在 /tmp/openui-error-audit.mjs（消息信封三层套解析当时未调通，fences 提取为 0）。


## 121. deriveMapMode 对无 securityJsCode 的旧版高德 JS key 判 none（2026-10-19 code-review 提出）

**现状**：`packages/shared/src/mapSettings.ts` 的 `deriveMapMode` 要求 jsApiKey + securityJsCode 齐备才判 interactive。高德 2021-12-02 前申请的旧 JS key 无需安全密钥即可用，这类用户只填 jsApiKey → mode='none' → 交互地图永远显示「未配置高德地图 key」。

**未修原因**：改判 interactive 是产品决策而非纯修 bug——2021-12 后的新 key 无安全密钥时高德 JS API 必失败（INVALID_USER_SCODE），现状的 none 档给出明确配置指引，改成 interactive 会把「明确指引」换成「运行时失败降级卡」（InteractiveMap failed → URI 链接），两种体验各有代价。

**若要做**：deriveMapMode 放宽为 jsApiKey 在场即 interactive（失败降级卡兜底），同步改 daemon 三档推导测试与 Map 设置页文案；或设置页对「只填了 jsApiKey」给出安全密钥申请指引。


## 122. SparePool（票 3.2）维持搁置——ROI 数据不足（2026-10-20 讨论）

**结论**：维持搁置，不按 `.scratch/session-lifecycle-rewrite/iter-3-prewarm.md` 的 parked 壳方案开工。

**数据（生产库 2026-10-20 实测）**：

- 新建会话频率：近 21 天 24 个，≈**1.1 个/天**（每天 0–4 个）
- 创建 → 首条消息间隔（近 30 天 45 个）：<10s 8 / 10–60s 23 / 1–10min 13 / >10min 1

**机制事实**：新建会话是 `spawnSession → sendMessage → navigate` 两步串行（`packages/web/src/pages/NewSessionPage.tsx`），spawn 发生在用户点发送之后，等待感知明显。但 spare 的常驻成本是 236MB + 1 个 Governor 名额（票 3.1 实测 rss），对应每天约 1 次收益，闲置率 ≈99%。

**恢复条件**（任一成立再重开）：① 新建会话频率显著上升；② 冷启动分段 bench 证明 spawn 段在首字延迟中占比 >50%。测量方法：E2E 连续创建 10 次会话，记录 `POST /api/sessions` 的 p50/p95。

**若确认是痛点，优先廉价替代**：不做进程预热，改前端感知——点发送后立即进入聊天页、消息入队（daemon 已有 queued + `redeliverQueued` 机制），改动面远小于 parked 壳的 6 个子系统（协议 / executor / session / SparePool / Governor / 遥测）。

**关联**：同属「预先起进程换延迟」的 warm-on-open（票 3.3）已于同日暂停（`a6fefd71`，`WARM_ON_OPEN_ENABLED = false`），当前使用模式下该路线整体收益不足。


## 123. YOLO 下结构复杂的 Bash 仍弹审批——CC bypass 免疫层，后续引入二次裁决（2026-10-20 调研）

**结论（真机取证）**：mobi 的 YOLO 链路与 Claude Desktop 一致、无实现问题。会话确实处于 `bypassPermissions`（CC 每条 user 条目自带的 `permissionMode`、mobi DB `runtime_state`、CC 进程 argv 三处一致），单条 `chmod` / `mv` / `curl` 直接执行。但复杂命令形态会绕过 YOLO 弹审批。

**已复现的触发形态**（mobi YOLO 会话内，均真机弹卡）：

- `cd /tmp && mv ...`（复合 + `cd` + 写操作）
- `cd /tmp && curl ...`（复合 + `cd`）
- `TOKEN=$(...); if [...]; then ...; fi; curl ...`（命令替换 + 控制流）

**机制**：CC 2.1.304 的 Bash 命令静态分析返回 `behavior:"ask"`、`decisionReason.type:"other"` + `bashMissKind`（`cd-compound-write` / `cd-compound-read` / `cd-compound-redirect` / `shell-expansion` / `shell-operators` / `too-complex` / `semantics` / `multi-cd` / `process-substitution` / `cd-git-compound` 等），这一层不随 `permissionMode` 放行；`xGt` 表区分哪些类别在 bypass 下仍强制人工。Desktop 走同一套 SDK 参数（`permissionMode` + `allowDangerouslySkipPermissions` + `settingSources` + `canUseTool`），同一 CLI 机制下行为一致（桌面端未用同样命令实测复测，属代码等价性推演；CLI 版本 2.1.295/2.1.299 与 mobi 2.1.304 可能有细节差异）。

**后续能力（用户 2026-10-20 提出，暂挂）**：当会话处于 YOLO、CC 却因结构分析要求审批时，让 jev 再判断一次，判定放行或拒绝。

**已否决方案**：YOLO 下装 PreToolUse hook 无条件返回 allow——会误放高危命令，风险不可接受。

**待定问题**：

- jev 的具体形态（模型判定 / 规则判定）与判定输入（command + bashMissKind + 会话上下文）
- 哪些 `bashMissKind` 可进入二次裁决（建议只收窄到结构类，`dangerousRemoval` 等安全类不放）
- 判定失败/超时的默认档（应 fail-closed，保持弹卡）
- 放行需落审计日志，便于事后追溯

**关联文件**：`packages/session/src/claude/utils/permissionHandler.ts`（canUseTool 入口）、`packages/session/src/claude/claudeRemote.ts`（SDK options）。

---

## 124. forked command/skill 的实时步骤在 headless 会话里不可达（2026-10-23 实施票 01 时发现）

**背景**：`/code-review` 等 skill 在 CLI 2.1.304 下以 `parent_tool_use_id=forked-command-<name>` 的 sidechain 执行。票 01 已完成这部分消息的归组渲染（命令组、默认折叠、刷新保留、耗时计算），但**执行期间的步骤看不到**。

**实测**：E2E 中一次 61s 的 `/code-review`，21 条 sidechain 消息在结束那一刻（08:12:27）一次性落库；执行期间 UI 只有输入框上方的耗时指示，没有命令组、没有步骤。prod 会话同样是「task_notification → ready → init → 整段 sidechain 一次性落库」的形态。

**机制**：CLI 的 fork 执行路径把 assistant/user 消息累积在内存里（`te`），只在 `session.active` 为真时写入 transcript（`JTt`）；headless/SDK 模式下宿主拿不到实时流，只在结束时通过结果数组一次交付。Desktop 能看到实时步骤是因为它 tail CLI 的 transcript jsonl 文件，不是同一通道。SDK 侧也没有 `progress` / `agent_progress` 消息类型可供 mobi 消费。

**方向（未定）**：
- 方案 A：mobi 会话侧 tail 该会话的 transcript jsonl（已有 `bridge/tailReader.ts` 的增量读能力），只把 `parentToolUseId` 以 `forked-command-` 开头的行转换成消息推送；
- 方案 B：推动 CLI/SDK 暴露 fork 进度事件（`emitToolProgress` 目前只在进程内）；
- 方案 A 不依赖上游，但要处理与 SDK 事件去重（同一 uuid 两边都会到）、以及 transcript 位置发现（`~/.claude/projects/<encoded-cwd>/<sessionId>.jsonl`）。

**验收前提**：票 03 的「运行中逐秒」「中断」两态只有在实时链路打通后才可 E2E 复验。

---

## 125. forked skill 内的工具调用不触发权限审批（2026-10-23 票 04 实测，待确认是否预期）

**实测**：新会话权限模式显式设为「请求批准」（会话 CLI `--permission-mode default`），执行 `/code-review`，命令组内的 `Read` / `Bash` 工具全部直接执行，**没有任何审批卡**（主链与组内都没有）。

**影响**：票 04（审批重复）因此以「不重复」关闭——但「组内工具 + 待审批」这一状态在当前版本不可达，等于 forked skill 的工具调用绕过了人工审批。reducer 已把命令组子块的 `toolBlocksById` 合并回根上下文，将来若真的出现审批卡也不会重复。

**待确认**：这是 CLI 对 forked skill 的设计（fork agent 自动放行），还是 mobi 的 `canUseTool` 在 sidechain 上没接住？需要对照 Desktop 在「请求批准」下跑同一命令的表现。

---

## 126. 会话内后台任务 10 分钟上限（`CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS`，2026-10-23 查证）

**现象**：E2E 里面用 `run_in_background` 拉起的 daemon 约 10 分钟被停，通知文案「stopped after reaching its background time limit」。

**根因**：Claude Code CLI 在 headless（print）模式下的后台任务等待上限，取环境变量 `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS`，缺省 `600000`（10 分钟）。取证：CLI 二进制内 `function i_s(){return a.CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS??L0t}`、`L0t=600000`，与 `Dle.deadline` 文案同处。

**mobi 侧改法**：无需改代码——会话 CLI 由 daemon spawn 并继承 `process.env`（`packages/cli/src/commands/claude.ts:83` 的 `withBunRuntimeEnv()` 只叠加 bun 运行时变量），在 `mobi service supervise` 的启动环境里设置该变量即可（如 `7200000` = 2 小时）。

**顺带注意**：`setsid` 逃逸不了这层托管（实测 setsid 起的 daemon 同样被停），长驻 E2E 组件要么分段续拉，要么挂到 launchd/独立终端。


---

## 127. AskUserQuestion「跳过」标注（ask_user_question_unanswered_v1，2026-10-28 立项）

用户批准立项（upstream-suggestions 2026-10-28 台账逐条评估后拍板）。spec 与两票定稿在
`.scratch/askuserquestion-unanswered/spec.md`：approve 载荷加 `annotations[question].unanswered`
（只做 skipped——dismissed/replied_in_chat 无交互对应不做），session permissionHandler
「空 answers + 有 annotations → allow + updatedInput 携带」（原空答即 deny 废除于该分支），
capability feature-detect 老 CLI 维持强制全答。票 02 含真机 E2E（tool result 回显断言）。

**2026-10-28 两票已交付**（c20d2e32 通道 + 0792b4ec capability + 252ffde0 逐题前进按钮），
交互终稿：非末题未填「跳过」/已填「下一步」，末题未填「跳过并提交」/已填「提交」，
提交时未答题自动进 annotations。**待 E2E 真机验收**（2 问 1 未答提交 → tool result 回显）。

---

## 128. 唤醒原因可观测（lifecycle_wakeup_source_v1，2026-10-28 立项）

用户批准立项。spec 与两票定稿在 `.scratch/wakeup-source-observability/spec.md`：
CC 内建 ScheduleWakeup//loop/Cron 到点自醒的回合，web 消息流系统行呈现
「循环唤醒/定时任务唤醒」。票 01 前置 PoC 已完成（2026-10-28）：command_lifecycle 帧
CLI 层真实 emit 但 **SDK 白名单分发收不到**（sdk.mjs 零命中）——帧消费路线废弃，
改走 UserPromptSubmit hook `source` 字段（同枚举，mobi 已有进程内回调），代价
`scheduled_for` 降级不展示。

**2026-10-28 两票已交付**（10c4ce2b 上报通道 + runtimeState.lastWakeup；48350f06
session event 落库 + web divider 系统行）。

**2026-10-29 E2E 真机验收不通过——票 01 的 hook source 通道在 CC 2.1.312 上收不到信号**。
真机 5 轮唤醒实证（诊断日志 + transcript 对照），根因链完整：

1. **hook `source` 恒 undefined**：CC 2.1.312 的 UserPromptSubmit hook input schema
   声明了 source 枚举（`user/sdk/system/loop_wakeup/schedule_wakeup/poll_event`），
   但唤醒注入回合派发 hook 时 source 位置被压缩为恒 false 展开——**schema 有枚举 ≠
   实际派发**。人工消息同样 undefined（人工路径本就不带）。
2. **SDK 流不透传唤醒注入的 user 消息**：transcript jsonl 里唤醒 user 行带
   `wakeupSource:'loop_wakeup'` + `turnOrigin:'scheduled'` + `isMeta:true`（黄金证据），
   但 SDK for-await 流里该消息根本不出现（web 上唤醒回合只见 assistant 回复，无 user 行）。
3. **command_lifecycle 帧（wakeup_source 的正主通道）SDK 也不透传**：CC 侧
   `commandLifecycleForwarderInstalled` 已自动安装（init 帧 capabilities 广播
   `lifecycle_wakeup_source_v1` 实锤），CC enqueue 了帧，但 SDK 0.3.312 的
   SDKMessage union 没有该帧型——流侧收不到（与 PoC 结论一致，PoC 已废弃过一次）。

**现状**：票 01 的 hook 甄别代码保留（forward-compatible：CC 未来真发 source 即生效，
无害）；票 02 的 web 系统行渲染完好（数据源缺失而已）。**恢复条件：SDK 透传
command_lifecycle 帧（或 hook 真发 source）**——升 SDK 时查 changelog，
拿到流侧 wakeup_source 后全链路即通，无需重做设计。

**2026-10-29 已解——mods transcript tap 通道落地并真机验收通过**（8f459d05）：
mods session.append tap 观测落盘层（事件是序列化前输入 `{message,door,origin,uuid}`，
wakeupSource 事件层拿不到——生产端按 door:'prompt' 宽触发、消费端按落盘行
wakeupSource 权威判定，trigger/row 双匹配器契约单源在 shared/transcriptTap.ts）。
真机验收：真实唤醒 → 「循环唤醒」divider + lastWakeup 落库 + 消息流无注入 user 行。
SDK 流通道恢复后可与 mods 通道并存（幂等）。本条目事实层结论（三通道堵点）仍有效，
仅作历史档案。

---

## 129. 后台任务异常续跑的系统行标注（task_notification 档，2026-10-28 暂缓）

后台任务 failed/stopped 后 CC 自动注入续跑回合，web 看到回合凭空跑起来不知原因——
拟为 wakeup 系统行加第三档「后台任务失败，已自动继续」。用户裁决：**当前价值不高，
暂不做**（正常完成的高频续跑不标、只标异常档的收窄已定，但异常续跑场景本身低频）。

**PoC 已完成**（2026-10-28，headless 0.3.312 双对照，恢复时勿重跑）：

- 后台任务 settle（failed/completed 实测）**必触发续跑回合**；注入 prompt 是结构化
  XML 信封（`<task-notification>` 含 task-id/status/summary），status 三值枚举实锤
- 该路径 UserPromptSubmit `source` **缺省**（灰度）——票 01 的 source 通道收不到，
  信封文本解析是唯一实证判据（时间窗启发式作废）
- 注入回合在消息流**无 user 消息行**（stream user 帧只有 tool_result），系统行是
  唯一可交代来龙去脉的地方

**方案已定稿**（单票：信封解析 util + launcher 接线 + WakeupSourceSchema 加值 +
web divider 第三档两文案；通道层零新代码）——全文在
`.scratch/wakeup-source-observability/spec.md`「扩展」节。恢复时按该方案实施，
E2E 并入唤醒可观测真机批次。

---

## 130. 会话自动归档定时任务（随「自动化」档位一起做，2026-10-30 暂缓）

用户裁决：归档/删除/豁免先做，**自动归档等自动化档位一起实施**。方案已定稿，恢复时照此落地：

- **配置**：`settings.daemon.json` → `sessions.autoArchiveAfterDays`，缺省/0 = 关闭，最小 1；Web 设置页下拉（关/7/14/30/60/90），走 settingsWatcher 热更新
- **调度**：启动后 60s 首跑 + 0–60s 抖动，之后每 6h 一轮；单飞锁；`unref()`；配置变更只重排、不立即执行（防把 90 改成 1 时瞬间归档一大批）
- **候选**：`archived_at IS NULL` + `pinned = 0` + 粗筛 SQL `COALESCE((SELECT MAX(created_at) FROM messages WHERE session_id=s.id), s.created_at) < cutoff`；**禁用 `updated_at`**（改标题/写 runtimeState 会 bump，会话将永不被归档）；粗筛后逐条过内存判据（无活 CLI、无后台任务、无 queued 消息、无在途 fork）
- **执行**：逐条走 `engine.archiveSession(id)`（与手动归档同路径，天然先休眠），串行、每轮上限 50，失败记 debug 跳过
- **观测**：每轮一行 `[retention] auto-archive: candidates=n archived=m skipped=k`，不通知用户
- 前置：新增 `sessions.archived_at` 列（归档票内落地）

## 131. worktree 隔离流 + 事件类挂起通道（B5+B6 绑定立项，2026-11-06 暂缓）

Desktop 对照结论（REA Round 14/18，桌面 4.4212.0 静态实锤，笔记在
`~/workspace/rea-analysis/claude-desktop/notes.md`）。用户裁决：**有必要做但复杂，
暂缓**；B6（事件类通道）没有独立需求，与 B5 同票立项。

**B5 worktree 隔离流**（Desktop 全套五件 → mobi 裁剪范围建议）：

- 做：会话可选「隔离模式」——启动建 `.mobi/worktrees/<sid>`，system prompt 条件段
  告知 worktree 环境（Desktop 的 el()/wy()/Ty() 三段文案模式），结束保留 + 回收提示
  （脏判定三态复用 `daemon/worktree/status.ts`）
- 不做（初版）：共享 checkout 上 Edit/Write 硬闸（mobi 用户预期在自己目录干活）、
  PR 合回链路（依赖外部托管集成）、分支切换保护
- 待裁：隔离模式默认关/开

**B6 事件类挂起通道**（pendingSystemReminder 同构）——做 B5 时自然触发第一批需求：

- Desktop 事件四族全部长在 worktree 上：worktree 重建（同路径/异路径/分支重切三文案）、
  路径变更（旧路径失效 + `--resume` 可能丢 transcript 警告）、附加文件夹 worktree
  不可用（「不要读写其下路径」）、附加文件夹被剔除；另有 linked sessions 状态快照
  （文案明确标注 "status, not an instruction"）与跨界面收养 notice
- 设计直接抄 Desktop 四要点：挂会话字段 → 下条任意用户消息自动以
  `<system-reminder>` 前置注入；resume 时从 transcript 扫 `<system-reminder>` 块
  回填队列（即时状态类排除回放）；配套撤销机制（状态回滚时撤掉挂起提醒）
- 收编机会：落地时把跨会话信封 / quote 的注入时机顺手收编统一

## 132. MCP 启用/禁用归位到 project / session 管理页（2026-11-19 本期不做）

MCP 管理页（mcp-mgmt）立项讨论时裁决：**全局 MCP 管理页不做启用/禁用**——三档 scope
里只有 project 档有 CC 原生持久化语义，user 档只能 mobi 会话级补刀（语义降级），
放全局页既做不干净又误导；后续归位到 project 管理页（批准流）与 session 管理页（会话级
toggle）更合适。

机制事实（CLI 2.1.289 实测 + `~/.claude.json` 键实锤）：

- **project 档有真名单**：`projects["<cwd>"].enabledMcpjsonServers` /
  `disabledMcpjsonServers` 两数组，CLI 启动自查，禁用 = 往数组写名字；配套
  `claude mcp reset-project-choices`。UI 应呈现为批准流（⏸ Pending / ✘ Disabled）。
- **user/local 档无对应键**：`claude mcp` 子命令族无 enable/disable，`mcpServers`
  语义为存在即启用。可行绕法 = mobi 自记禁用清单 + 每次会话 init 后发 SDK 控制请求
  `mcp_toggle{serverName,enabled:false}` 补刀——会话级不持久，且**只对 mobi 起的会话
  生效**（终端 claude 不受控）。备选 `--strict-mcp-config` + 重组 `--mcp-config`
  副作用大（排除插件 MCP），物理删除+备份恢复有竞态，均不取。
- 对照：skill 启停写 `skillOverrides`（CC 原生全局键，所有入口生效）——MCP user 档
  缺的就是这个键。

后续做法建议：project 管理页做批准流（写名单）；session 管理页做会话级 toggle
（`mcp_toggle`，语义标注"仅本会话"）；user 档若最终要做，接受降级并明示生效范围。

## 133. .mcp.json 对话内批准门（2026-11-19 本期不做，含安全缺口记录）

MCP 管理页（mcp-mgmt）grilling 调研实锤的缺口：CC 的 `.mcp.json` 批准提示**只存在于
交互式终端**；`claude -p` / Agent SDK 会话（mobi 全部会话）官方文档明示 "loads
project-scoped servers **without asking**"。mobi 会话 settingSources 全加载 →
repo 里 `.mcp.json` 声明的 server 今天就是**静默加载直接跑**（stdio = 直接起本机进程）。

门是存在的、但要 mobi 自己装：SDK 每会话 `settings` 可携带
`enabledMcpjsonServers` / `disabledMcpjsonServers`（决定该会话启动加载哪些 `.mcp.json`
server；`enableAllProjectMcpServers` 为全批准开关）。可行设计草图：

- 会话启动发现有未批准的 `.mcp.json` server → 会话 settings 注入
  `disabledMcpjsonServers` 压制 → 聊天流弹批准卡（对齐权限审批卡形态）
- 批准 → 写 user `~/.claude/settings.json` 的 `enabledMcpjsonServers`（跨入口生效）
  或继续逐会话注入；拒绝 → 写 `disabledMcpjsonServers`
- 注意 workspace trust 交互：repo 内 settings 的批准在未信任目录会被忽略（文档实锤），
  mobi 落点应在 user 层 settings

无成熟对照可抄：Desktop 管理页只管自己的 `claude_desktop_config.json` 宇宙（见 #134），
其 Code tab 会话同为 SDK 宿主同样静默加载。归位：project 管理页批准流，与 #132 同批。

## 134. mobi 自有 MCP 配置宇宙 mobi_config.json（2026-11-19 立意记录，未立项）

用户方向：仿 Claude Desktop「管理页只管自己的 `claude_desktop_config.json`」模式，
mobi 建一层自有配置宇宙（`mobi_config.json` 或类似）。Desktop 先例的完整形态
（REA Round 19 实锤）：自有配置直写（setMcpServerConfigs）+ 主进程自连（凭据在
safeStorage/MSAL broker，CLI 子进程拿不到）+ 无损编辑（连接归它所有，不吞授权）+
拨测器状态 + 与 CC 文件宇宙经 `claude mcp add-from-claude-desktop` 桥接。

mobi 收益：无损编辑（CC 官方编辑语义 = remove+re-add，remove 连带删 token/客户端注册，
文档背书）、mobi 掌握控制权、为跨设备同步留路。待定问题：注入通道（`--mcp-config`
重组 vs settings 层）、scope 语义与 CC 优先级链（local > project > user > plugins >
connectors，mobi 层插哪）、凭据托管（mobi 无 safeStorage 等价物，OAuth token 仍归
CLI Keychain）。前置：#132/#133 批次落地后按需求强度再裁。

## 135. 通用定时器基建（2026-11-19 设计定调，随 mcp-mgmt 拆票一并落）

动机：daemon/node-core 常驻 interval 已 6 处各自实现同形状（sseManager 心跳 /
executor pruneStaleSessions / sessionGovernor 内存扫描 / syncEngine inactivity /
supervisor restart+kill timer / sdkMetadataRefresher 节流表清理），每处自管
setInterval + clear + unref + 错误隔离；MCP OAuth（TTL timer + sweep）与 #130 归档
还要再加。用户裁决：不做「一个通用 Timer」，**拆两层**：

1. **进程内周期任务原语**（~50 行，落 `packages/node-core/src/utils/`）：
   `recurringTask({ name, intervalMs, unref, tick, onTickError })` → 可 stop 句柄。
   统一三件事：unref 纪律、tick 抛错不掀翻进程（错误隔离 + 日志）、注册皆可逆
   （#366 句柄即 disposer）。**不含调度语义**——deadline 判定留在各自的事实源
   字段（IdleTimer 教训：事实源是字段不是 timer，timer 只做驱动）。
2. **持久化调度器**（自动化档位，#130 的家，独立 spec）：cron 解析 + SQLite 持久化
   + nextRun 计算 + 错过触发策略（补跑 vs 跳过，与进程内 timer 的本质分界）+
   时区 + 执行编排。是层 1 的消费者不是被统一对象。

共享核心：时间源注入（`now()` fake clock，`SupervisorDeps.now` 先例）供测试。
首个消费者：mcp-mgmt 票 07（OAuth pending TTL/sweep）；现有 6 处渐进迁移不强制。

## 136. Code Mode（脚本编排工具调用）暂缓接入（2026-12-07）

**裁决**：暂缓，不做 UI，不默认开启，不立产品接入项。来源见 [上游候选台账](upstream-suggestions.md#执行效率与任务控制)。

**已验证**：Agent SDK 0.3.337 / 随包 Claude Code 2.1.337。在隔离回环端点下，`query()` 和 `startup()` 均做开关对照；初始化工具清单与模型请求均未出现 `REPL`。这只说明该环境没有启用 Code Mode；官方直连及收益未验证，未调用真实模型。上游使用文档不支持网关，不以回环结果推断官方直连不能用。

**重启评估条件**：有独立的受支持模型和官方直连测试环境，或上游明确开放拟用的网关/宿主路径。先确认真实执行 `REPL`；再用同一只读批量任务对照结果正确性、模型请求数、输入 token 和耗时。只有收益成立，才评估 Web 子调用、审批、中断和同模式恢复。

## 137. 运行中的会话加载新插件受桌面宿主标记限制

**状态（2026-12-09）**：先记录限制，暂不实施。验证记录见[上游候选台账第 15 项](upstream-suggestions.md)。

**限制**：Mobi 用 `CLAUDE_CODE_ENTRYPOINT=claude-desktop-3p` 防止 Claude Code 清理历史 transcript。Claude Code 2.1.337 对这个入口不发外部安装的原生启用确认。隔离浏览器实测：终端装好插件，已结束一轮但进程仍在线的 Mobi 会话不弹确认，`/` 菜单也没有新命令。对照只在隔离子进程改用 `sdk-ts`：设置页收到确认，提交后同一会话的 `/` 菜单出现新命令并可执行，无需重启或手输 `/reload-plugins`。不能为了弹确认直接移除生产标记。

**后续验证**：先保留桌面标记，验证 SDK `reloadPlugins({ refuseIfBusy: true })` 在空闲会话可应用并刷新命令，在忙碌会话拒绝且不中断任务。通过后再评估两条入口：设置页安装后选会话应用；终端安装后由 Mobi 提醒一次，再选会话应用。只作用于选中的在线会话，不批量重载、不唤醒休眠会话；此备选路线不等同于恢复上游原生确认。

## 138. MCP 工具结果自动绘图与模型兜底

**状态（2026-12-09）**：用户裁决后续单独开迭代；当前只记录，不实施。目标是查完指标就在原工具卡下看到可信图表，不必再发一条画图请求。出处与 Mobi 隔离验证见[上游候选台账](upstream-suggestions.md#有上游能力但本轮不建议直接接入)。不涉及 claude.ai 发布或对外分享。

**上游覆盖基线**：对 CLI 2.1.337 的 Easel 解析器做了离线合成数据对照，以下 11 种输入形状均能自动生成 SVG：Prometheus 裸数组及标准响应；Datadog `pointlist`、聚合桶和表达式序列；Graphite、CloudWatch、Google Cloud Monitoring、AWS Cost Explorer、Grafana、通用命名序列。普通 JSON 记录、`columns`/`rows`、列式数组、Sheets 行表、JSONL、CSV、TSV、分号分隔表、Markdown 和 XML 行表在样本中可主动绘图，但不自动画。主动绘图另验过折线、竖柱、横条、迷你趋势线、占比条五种图型。这是上游解析器的覆盖基线，不是 Mobi 已支持的清单，也不代表各服务所有返回变体均已验证。

**自动路径**：启动迭代时按上游基线建立格式覆盖矩阵，尽量覆盖可可靠识别的实际返回，不限最初两个样本，也不把任意 JSON 当图表。优先解析原工具结果的完整结构化数据，按调用 ID 关联，复用并扩展 Mobi 图表渲染能力；真实时间间隔、缺测、单位和序列归属不能画错。结果被截断、含义不明或检验不通过时，不猜数据、不补点。

**模型兜底**：本地无法识别、但确实需要画图时，让模型把陌生结果整理成可验证的行列映射，而不是重抄数值；Mobi 按原调用取值、校验后渲染，无法核对则保留原结果。若兜底图仍须挂回原工具卡，优先评估在现有内置 MCP 增加一个薄的声明式绘图工具；若只需在助手正文出图，现有 OpenUI 即可。不另建 Easel server，不依赖 Claude Code 私有绘制通道。兜底触发条件与是否需要新增工具，留到独立迭代定稿；不为每个陌生结果自动再调用模型。

**启动后验收**：按格式用正反样本对账真实点值，验证同一工具调用不重复出图、刷新可回看且不重跑工具；同时验证陌生但可映射的数据能兜底、不可核对的数据不出图。
