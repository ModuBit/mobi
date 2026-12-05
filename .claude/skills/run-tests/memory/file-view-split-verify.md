---
name: file-view-split-verify
description: 文件视图「编辑器 ↔ 文件树」可收起分栏的受信 CDP 验法——桌面打开链路、加宽检查器、虚拟列表选行、拖拽方向、收起态探测点、键盘方向语义、分隔线命中区间模型（浏览器开区间）、CSS Modules 哈希类让注入样式失效、移动端完整链路与「弹层已关闭」判据
metadata:
  type: recipe
  last_verified: 2026-12-06
---

# 文件视图分栏（CollapsibleSplitLayout）验证

SplitLayout 迁移票 02（`25a61017`）落地：检查器「文件」视图桌面分支由 `RatioSplitLayout` 换成 `ui/base/layout/CollapsibleSplitLayout`（uiarc resizable-panels 封装，右栏可收起、`restoreTab=false`、第三档 `subtle`）。驱动与手势纪律见 [sidebar-resize-verify](sidebar-resize-verify.md)，短线 / 第三档样式判据见 [divider-tails-probe](divider-tails-probe.md)——本文只记这个消费方特有的东西。

本机脚本 `.scratch/split-layout-migration/e2e/02/`（`.scratch` 受 gitignore，换机需重建）：`common.mjs`（打开链路 + `treeState` + 慢拖 / 快甩 / 受信 Tab）、`tree.mjs`（23 项：拖拽 / 双向阻力区 / 预览与反悔 / 落定 / 按钮恢复 / 树状态保留）、`keys.mjs`（17 项：嵌套命中区 + 负对照 / 甩动 / 键盘全项 / Tab 序）、`visual.mjs`（29 项：四态样式 × 双主题 / 逐帧 / reduced-motion / 双击复位 / 收起不占宽 / 移动端）。共用 9411 端口，顺序跑。

## 桌面打开链路（`common.mjs` 的 `openFileViewWide`）

会话路由 `/sessions/<id>` → `button[aria-label="打开文件面板"]`（已展开时不渲染）→ 空态动作卡按钮 `textContent.trim() === '打开文件'`（已有页签时走「+」`aria-label="新建"` 菜单）→ 点树里的文件 → `button[aria-label="从文件树打开"]`。

- **默认检查器不够宽**：默认展开是对半分（1600 宽视口下 678px、1760 下 758px），内嵌分栏的默认份额 20% 折出来不足文件树下限 200，区分不开「默认份额」与「最小宽度」。把**会话页自己的分隔线**（`[role="separator"][aria-label="聊天"]`，1px，双可收起分栏组提供；某一栏收起时它没有 `role`）向左慢拖加宽检查器：拖拽距离 `−(聊天宽 − 360) − 4`、20 步 × 20ms，聊天栏落到下限附近、检查器 = 视口宽 − 603（1600 下 996px、1760 下 1156px；实现在 `common.mjs` 的 `widenSessionInspector`）。**别一口气拖到限值再松手**——松手时的速度投影会判成朝限值方向快甩、收起相邻栏；越过去则是阻力区，过收起线（180）聊天栏直接收掉（[session-split-verify](session-split-verify.md)「快拖到限值 = 甩动收起」）。**带「默认份额」断言的探针要 1760 宽视口**：1600 下两栏总宽 995 × 20% = 199 < 200，前提不成立（2026-12-05 票 05 回归实测：`tree.mjs` / `visual.mjs` / `review.mjs` / `visual3.mjs` 判红 6 处全是这个前提，改 1760 后转绿）。
- **文件树是 antd 虚拟列表**：首屏只渲染 ~29 行（390 宽下 26 行）。`demo.ts` 在桌面首屏内、`hello.txt` 不在——找行先看首屏实际渲染了谁。点行要点**最内层文本元素**（`children.length === 0 && textContent.trim() === 名字`，取最后一个），`scrollIntoView` 后取中心。滚动后要展开目录：挑**滚动后仍在视口内**、`aria-expanded="false"` 的第一个（滚动前记下的行滚出虚拟窗口后 DOM 里没有）。
- **树的 header 按钮两种状态同一个 `aria-label`**（一直是「从文件树打开」），状态看 `aria-expanded`。
- **页面上的分隔线**：侧栏（`aria-label="侧边栏"`，1px）、会话页（`aria-label="聊天"`，1px，`data-visibility="subtle"`；票 04 起由双可收起分栏组提供，某一栏收起时对应分隔线没有 `role`）、文件视图（`aria-label="文件内容"`，1px，`data-visibility="subtle"`）。文件视图分栏组根 `role="group"` + `aria-label="文件内容与文件树分栏"`，inline `--handle-hit-before/after: 6px`。

## 节点与状态读取

`HOLDER = [data-testid="file-tree-holder"]` → 树面板 `parentElement.parentElement` → 分隔线 `树面板.previousElementSibling` → 编辑器面板 `分隔线.previousElementSibling`。`inert` 落在面板的内容层（`.content`），不在面板节点上；收起态标志：树面板 `data-collapsed="true"`、分隔线 `data-collapsed="after"`、holder `aria-hidden="true"`。

- **收起态分隔线探测点不能用 `dividerLeft + 0.5`**：`restoreTab=false` 时它 `flex-basis: 0`、本体与 `::before` 都 `pointer-events: none`，那个点落在分栏组外（`elementFromPoint` 为 null）。按样式断言 + 「编辑器最后一个像素」受信点击不展开。
- **拖拽方向**：`dx` 为负 = 树变宽。把树设到目标宽 `dx = treeW - target`；「编辑器 N px」的目标宽 = `editorW + dividerW + treeW - N`（两栏总宽 − N），别拿树宽去减编辑器差值（会把树直接拖过收起线）。

## 键盘

- **方向语义**：→ = 分隔线右移 = 左栏 +16 / 右栏 −16；← 反之；Shift ×4。`tapKey` 不带修饰键，Shift 自己派发 `Input.dispatchKeyEvent`（`keyDown` / `keyUp`，`modifiers: 8`，`windowsVirtualKeyCode` 39 / 37）。
- **焦点起点**：点编辑器正文（CodeMirror 可聚焦）→ 下一次 Tab 就是分隔线（从聊天区空白点起点要走二三十次且不确定）。
- **三态隔离**：键盘聚焦前先把指针移到聊天区并等 ≥ 900ms，否则 hover 态没退干净。
- **整圈 Tab 判圈按元素身份**（首个元素记在 `window.__e2eTabStart` 上，只做身份标记），别按 `标签|文字` 判——同名按钮会误判。本页一圈 34 个可聚焦点。
- **拖拽中 Esc**：`press` → 分步 `move(held)` → `postMove` + `postKeyDown('Escape')` 同批 → `release` → 补 `keyUp`。

## 分隔线命中区间模型（扫描「外沿」必读）

浏览器对分隔线的命中区间是**两端开区间 `(L − before − 1, L + after + 1)`**（L = 分隔线 `getBoundingClientRect().left`，宽 1px）。整数指针坐标下恰为 `[L − before, L + after]`，即 CSS 写的范围；但亚像素坐标会多出不到 1px：

- 6 / 6：`-6.5` 命中、`-7` 不命中；`6.9` 命中、`7` 不命中。
- 侧栏 1 / 10：`-1.75` 命中、`-2` 不命中——此前记的 `[w−1, w+11]` 是整数采样点口径。
- 纯净文档（`data:text/html`，无任何项目样式）里 1px 盒 + `inset: 0 -6px` 伪元素同样 `(−7, +7)`，是浏览器行为，不是我们的 CSS。

所以：内侧采样用整数偏移，外侧「不命中」采样取 ±(before+1) 的**整数点**；亚像素结果只记录不断言。负对照：内层分栏组根节点 inline `style.setProperty('--handle-hit-before', '1px')`（先记下原值，验完写回）。

**CSS Modules 类名带哈希**（`_handle_911mq_22`）：往 `<head>` 注入 `.handle::before {…}` 匹配不到任何东西，是空实验——临时改样式只能 inline 写在元素上，或改 CSS 变量。

## 视觉四态 × 双主题

- 样式读 `getComputedStyle`：线本体 `backgroundColor` 与 `--border` 的比较用「页面临时放一块 `background: var(--border)` 的元素读它的 `backgroundColor`」；握把 / 短线 transform 矩阵的 scaleY 是 `matrix(a,b,c,d,tx,ty)` 的第 4 个数（split 后下标 3）。
- **逐帧采样**：`sampleFrames` 不 await 先起（rAF 只读样式与宽度），紧接着发受信输入（移入 / Tab），再 await 采样；断言线本体全程一种取值、握把透明度 0 → 1 且有中间态。
- **「中间态 ≥ 3 帧」对长帧敏感**：握把透明度过渡 100ms 约 6 帧、起步几帧透明度 < 0.05 不计，一次 > 70ms 的页面停顿就能把中间态压到 1–2 帧（2026-12-05 回归里 light「键盘聚焦进入」偶发 1 帧，同轮 dark 与单跑复核都是 3 帧；停顿来源见 [drag-fluency-probe](drag-fluency-probe.md)）——偶发红先单跑复核，连跑仍红再查停顿来源，别直接放宽阈值。
- **主题切换**：`localStorage['mobi-ui']` 的 `state.theme`（`light` / `dark` / `system`）写回后整页导航。**新浏览器停在 about:blank 时没有 localStorage**（SecurityError）——先 `ctx.login()`。
- **双击要带 `clickCount=2`**：两次 `click()` 各是 1，不是双击；第二次 `press` / `release` 传 2。
- 截图放大看短线：`Page.captureScreenshot` 的 `clip: {x, y, width: 24, height: 140, scale: 8}`。

## 移动端 390×800

- **整页重进后 workspace store 不跨页保留**：检查器是收起的，每次都走完整链路——展开 → 空态卡「打开文件」→ 点**首屏可见的文件**（正则挑 `.ts/.md/.json`，`demo.ts` 不在首屏）。
- **「没有分栏」的判据 = 没有可见的分栏分隔线**：`[class*="_handle_"]` 里 `data-hidden` 且宽 0 的不算——主布局「侧边栏与内容区分栏」在移动端仍挂载。**`role="separator"` 不能用**：markdown 编辑器工具条的 antd Divider 也是这个角色（打开 `.md` 时页面上有 4 个）。
- **自管 Popover 关闭后内容仍留在 DOM**（树行 13 个、`checkVisibility()` 为真）：「已关闭」用 `aria-expanded="false"` + 弹层原中心点 `elementFromPoint` 不在 `.ant-tree` 内；`[data-state="open"]` 计数为 0 可作辅证。

## 已知行为（未改）

`restoreTab=false` 时经键盘 / 拖拽收起后，DOM 焦点仍停在已 `aria-hidden` 的分隔线上（上游行为，侧栏同款，浏览器无告警；Tab 可继续）。探针里顺手记 `document.activeElement`，无障碍告警走 `Log.enable` + `Log.entryAdded` 与 `Runtime.consoleAPICalled` 两条通道采集。
