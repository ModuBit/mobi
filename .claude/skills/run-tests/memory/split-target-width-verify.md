---
last_verified: 2026-12-06
---
# 分栏目标宽度验证（会话页检查器 + 检查器内文件树）

探针在 `.scratch/split-target-width/e2e/`：`verify.mjs`（26 条断言，受信 CDP 输入 + 页内只读逐帧采样；去掉两处声明后 12 条转红）、
`verify2.mjs`（36 条：落定不跳、终端开着开关侧栏、键盘调宽、切换会话、让位期间拖到顶 / 按到顶、极窄窗口、审查视图抽验）、
`shots2.mjs`（PC 双主题 × 三态 × 四交互截图 + 移动端双主题；交互态验法见下）、`focus-scroll-probe*.mjs`（聊天滚动/聚焦取证）、
`prod-anim.mjs`（生产构建 `dist` 的开合帧时间与终端起步）、`dbg-cols*.mjs`（终端列数边界扫描）、`click-probe.mjs`（松手 click 归因）、
`regress.mjs`（迁移期 16 个回归探针串跑器，输出落在 `out/regress/<名>.log`）、
`review-fixes.mjs`（code-review 六条修复复验：重新挂载不落白 / 极窄窗口等比缩下限 / 焦点退役 / 移动端屏外栏 inert，带负对照值）。
素材：`split-layout-migration/e2e/03/setup-material.sh` → `04/setup-material.sh`（先 03 后 04）。

## 口径变化（2026-12-06 起）

会话页检查器、文件视图 / 审查视图的文件树是**定宽面板**：侧栏开关、窗口缩放、拖外层分隔线都不再改它们的宽度。既有探针里
「按比例推算检查器宽」的断言要按新口径读——检查器宽 = 目标宽度（没调过 = 首次落定的对半像素值），不随容器等比缩放。
（迁移期 16 个回归探针在最终代码上原样复跑通过，断言本身没按比例写，不需要改写。）

## 能用的配方

- **「宽度不变」用逐帧采样**：页内起 rAF 循环读 `getBoundingClientRect().width`（`sampleDuring(exprs, action)`），Node 侧同时发输入；
  恒定 = 最大值与最小值之差 ≤ 0.5。只比落定后的两个值测不到拖拽期间的漂移。
- **窗口缩放**：`Emulation.setDeviceMetricsOverride`（探针 Chrome 自带 `ctx.viewport(w, h)`）。
- **受信双击**：`Input.dispatchMouseEvent` 的 `clickCount` 1 → 2（按下 / 松开各两次）。
- **慢拖**：松手前停 220ms（快拖到限值松手 = 甩动收起，见 `session-split-verify`）。慢拖越过收起线一样会吸附收起——
  要验「拖不动 / 到顶」时位移别越过「对栏下限 − 100」。
- **切换会话**：点侧栏会话链接（`#app-sidebar a[href="/sessions/<id>"]`，分组折叠时先点开分组头，手法见迁移期 `04/entries.mjs`）。
  `Page.navigate` 整页跳转 = 刷新，分栏宽度不跨刷新保存（既有约定），别拿它验「切换会话后宽度保持」。
- **占满态下点不到侧栏开关**：检查器最大化后主布局头部的「展开侧边栏」被盖住（`elementFromPoint` 命中核对失败）——占满期间的
  容器变化用窗口缩放来造。占满 = 聊天归零、检查器占满**分栏组**，侧栏照旧在外，不是占满窗口。
- **设计「不让位」的断言前先算「目标宽 + 对栏下限」放不放得下**（让位是规格内行为，不是回归）：
  1600 视口检查器 678 时窗口缩到 1280，聊天只剩 360 → 检查器让 2px（要不让位用 ≥ 1320）；
  文件树 300 + 主栏下限 320 = 620，检查器拖窄到 577 → 文件树让到 257。
- **让位态下「到顶」分两个方向**：往定宽栏**更宽**的方向拖到顶 / 按 Home——落点还是让位上限，不算调宽，拉宽后回原目标；
  往**更窄**的方向按 End / 方向键——是主动调窄，记成目标宽（拉宽后保持）。写断言前先分清验的是哪一边。
- **极窄窗口**：768 以下是移动端布局（没有分栏组）；两栏最小宽之和放不下（侧栏 240 + 聊天 360 + 检查器 240 + 1 = 841 > 窗口宽）
  用 800 宽压——2026-12-06 code-review 修复后两栏按「分栏组内容宽 − 可见分隔线」等比缩下限、正好填满
  （800 宽实测 333.6 / 222.4 / 1 = 557 = 分栏组），不再各保 360 / 240 溢出 44px。断言写法见 `review-fixes.mjs` 的 R3。
- **重新挂载不落白（R1）**：会话页的 `expanded` / `inspectorWidth` 只在内存 store 里，刷新即回默认（检查器收起）。
  要造「检查器带已记目标宽重新挂载」：先双击分隔线把目标宽记成数字，再点侧栏切到**另一个真实会话**再切回（SPA 内跳转，不刷新）。
  另一会话必须经 `POST /api/sessions/spawn`（带 `workspaceId`）建、并写回 `ids.json` 的 `otherSessionId`——
  setup 脚本留下的旧会话号可能已不在库里（`sessions` 表查无此行时侧栏不渲染链接）。
- **受信回车要带 `text`**：`Input.dispatchKeyEvent` 的裸 `keyDown`（无 `text`）只跑 keydown 处理器，**不触发按钮的原生 click 默认动作**；
  验「Tab 到按钮再回车」须发 `{type:'keyDown', key:'Enter', code:'Enter', windowsVirtualKeyCode:13, text:'\r'}`。
  另：标题栏「收起文件面板」按钮指针点击不抢焦点（`activeElement` 是 body），焦点退役要验键盘路径（分隔线或 Tab 到的按钮）。
- **收起态分隔线不占宽的 1px**：`restoreTab=false` 的消费方，单栏占满的那一栏 = 两栏总宽 + 1（1357 vs 1356）。
  断言「两栏总宽」要减掉分隔线；单测的几何替身不会自动 +1，验恢复落点时手动摆（`WorkspaceSplitter.test.tsx` 的 `syncScreen`）。
- **分栏状态跨浏览器 profile 保留**（store 在服务端）：探针开头把起点摆正——先点「恢复」再点「打开文件面板」，再点一次「恢复」。
- **会话素材的文件在折叠目录里**：点目录行（`[role="treeitem"]` 文本 = 目录名）即展开，`src` → `auth` → `feature-01.ts`；
  点完文件后停靠树默认收起，要再 `openDockedTree(ctx)`。
- **会话素材必须经 API 创建**：直接往 e2e 库 `sessions` 表写的会话 daemon 不认（API 404、会话页空白、侧栏分组里不渲染）。
  缺素材时 `POST /api/sessions/spawn`（带 `workspaceId`，目录 `~/workspace/demo`），再把会话号写进
  `~/.mobi-e2e/e2e-material/session-split/ids.json` 的 `otherSessionId`（迁移期 `02/common.mjs` 读它，`04/setup-material.sh` 里写死的旧会话号别照抄）。
- 环境启动必须 `env -u MOBI_API_URL …`（见 `env-bootstrap`「宿主 env 泄漏盖过 profile」）。

## 收起落定后的锁宽（2026-12-06 起）

动画落定时**已收起**的可恢复面板不再释放锁宽，锁在它的恢复落点上（面板宽 0，内容层保持展开时的宽度）；展开落定才释放。
- 起因：开合提速后「打开文件面板」头 3 帧（约 50ms）面板已滑出 115–270px，里面的终端还是收起期间的 26 列窄画面、随后跳宽——
  终端的 fit 走 `ResizeObserver → 下一帧 rAF`，xterm 改完 cols 画面又晚一帧重排，滞后帧数与弹簧无关，面板走得越快露出来的越多。
- 单测里**不能再拿「锁宽被释放」当收起落定的标志**：用 `data-free` 摘掉（`ResizablePanels.animation.test.tsx` 的 `settled()`）。
- `04/terminal.mjs` 的 `stableCheck` 判起步滞后帧 ≤ 3 且面板宽 < 60、透明度 < 0.3——现在滞后 0 帧，27 条原样通过。
- **终端 78 列偶发已定因（零余量边界）**：单元宽 8.405063px，xterm 在宿主内占 14px → 79 列需要宿主 `clientWidth ≥ 678px`。
  边界扫描 677.5 → 78、678 → 79；落定宿主 678，余量 0。任何亚像素帧（677.5）都会算出 78、下一帧回 79。
  60 轮最大化/恢复 2623 次 fit 中 ≤78 列 0 次；锁宽修复后展开期内容层恒 678（`innerWidthSpan=0`），只能来自落定前的亚像素帧。
  再遇到先扫边界（`dbg-cols-boundary.mjs`：把宿主临时 `position:absolute` 扫宽度，扫完还原 inline style）。

## 交互态截图（2026-12-06 起）

- **悬停态**：headless 默认 `matchMedia('(hover: hover) and (pointer: fine)')` 可能是 false，必须先
  `Emulation.setEmulatedMedia({features:[{name:'hover',value:'hover'},{name:'pointer',value:'fine'}]})`，否则 `:hover` 样式不出现。
- **键盘聚焦态**：鼠标点击不触发 `:focus-visible`。先受信点中一个可聚焦锚点，再 Shift+Tab
  （`Input.dispatchKeyEvent` `key:'Tab', windowsVirtualKeyCode:9, modifiers:8`）直到目标分隔线拿到焦点（比对 `activeElement` 左缘 ±8px）。
  聚焦后把指针移到 (5,5) 并等 450ms：去掉锚点 tooltip、等握把淡入（`getComputedStyle(grip).opacity` 应到 1；刚聚焦时读数可能是过渡中间值）。
- **Shift+Tab 会滚动聊天列表**：沿途聚焦消息里的复制/分叉按钮时浏览器 `scrollIntoView`，聊天 `ant-bubble-list-scroll-box`
  的 scrollTop 会被拉到 0（贴底是 `scrollHeight - clientHeight`）。要让截图只差握把，聚焦落定后把该容器 `scrollTop = scrollHeight`
  还原视口，并在**同一次运行**里重拍静止态；跨运行重拍会带入亚像素/时间噪声，像素 diff 不可比。
- 像素比对只看分隔线 ±30px：静止 vs 悬停 305–317 px、静止 vs 聚焦 323–726 px（握把 + 两端短线），聊天区应为 0。
  截图脚本 `shots2.mjs`，产物 `out/shots2/`；聊天态修复版 `shots2-fix-chat-focus.mjs`。

## 生产构建手感

- E2E daemon 2224 直接服务 `packages/web/dist`；脚本里用 `script[src]` 是否 `/assets/*.js` 证明打的是生产构建。
- `prod-anim.mjs`：终端开着收起/展开，页内 rAF 采样 `[面板宽, 内容层宽, cols]`；实测 366–367ms、最大帧间隔 17ms，
  展开首帧（t≈28ms）内容层 678px / 79 列，`innerWidthSpan=0`、`colsSeen=[79]`。与 dev 构建早先的 148/252ms 不是同一量法，别直接比。
- 真机体感（触屏拖拽跟手、xterm 触摸滚动）headless 验不了，交付时如实标注。
