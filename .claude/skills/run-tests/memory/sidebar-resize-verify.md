---
name: sidebar-resize-verify
description: 桌面侧栏可调宽受信 CDP 验法——慢拖/甩动/rAF 零布局读取采样/tooltip 穿透/偏置抓手×滚动条/WCO 划词浮层与 seed 坑；code-review 修复复验（捕获收回/同帧按键/动画中途抓取/像素级四边探针/旧代码对照）
metadata:
  type: recipe
  last_verified: 2026-12-06
---

# 侧边栏拖拽调宽验证

## 受信手势驱动（独立 headless Chrome + CDP）

合成 pointer/mouse 事件测不出阻力区手感、`:focus-visible` 焦点环、真实拖拽选区副作用与滚轮命中——用独立 headless Chrome（`--headless=new --remote-debugging-port=9411 --user-data-dir=/tmp/e2everify/chrome-sidebar`）直连 CDP `Input.dispatchMouseEvent`（`mouseMoved`/`mousePressed`/`mouseReleased`/`mouseWheel`）与 `Input.dispatchKeyEvent`。

- **慢拖 / 1:1 跟手 / 阻力区 / 收起线**：分段插值 `mouseMoved`（如 14–16 步 × 14ms）→ 越过 100px 立刻检查 `data-framed`（取景框切平铺）与展开按钮尚未出现 → 拖回 100px 外侧回展 → 松手落定为收起。
- **快速甩动**：4 步 × 8ms 共 32ms 急拖 220px 松手（向左甩直接收起；向右甩落定在合法整数宽、不误收起）。
- **逐帧采样纪律**：rAF 回调里**禁止读 `getBoundingClientRect()`**（强制样式重算造成测量污染）；只记帧时间戳或样式值，几何断言放离散停点。
- **CSS transition 落定**：hover/Tab 聚焦后握把 `.grip` 的 opacity / transform 与其两端短线走 transition（分隔线本体恒透明、不再变色），立即读 `getComputedStyle` 会拿到起始值（如 `opacity: "0"`）——断言前必须等 `≥ 320ms`；短线专项见 [divider-tails-probe](divider-tails-probe.md)。

## 三个回归探针（2026-12-04 票 03 实踩并修复）

1. **Tooltip 穿透分隔线**：悬停侧栏超长标题行等 tooltip 弹出（`[role="tooltip"]` 落在 `x=240..480`），断言气泡本体与 `[data-radix-popper-content-wrapper]` 的 `pointerEvents === 'none'`；在该 y 高度扫 `elementFromPoint(sr + dx, y)`（`dx ∈ [-1, 0.5, 5, 10]`）全命中 `[role="separator"]`，并直接按住向右拖宽，断言 `window.getSelection().toString().length === 0`。
2. **偏置抓手 × 侧栏 overlay 滚动条**：1440×600 短视口下造列表溢出——**工作区分组默认折叠**（`WorkspaceGroup` 只自动展开含活跃会话的分组；「置顶」「最近」同理），折叠区内的高度为 0 + `overflow: hidden`，`getBoundingClientRect` 仍给出坐标但 `elementFromPoint` 命中祖先，受信点击必然落空——**点击前先核对 `elementFromPoint(中心) === 目标 || 目标.contains(命中元素)`**。三步前置：① 受信点击分组标题（`#app-sidebar button[aria-expanded="false"]` 按工作区名筛，别拿第一个——「置顶」「最近」也带 aria-expanded）；② 「展开显示」每次只多露 5 条，循环点到没有为止，列表变长后先把滚动容器 `scrollTop = scrollHeight`（否则链接被裁在滚动区外）；③ 滚动容器 = `#app-sidebar` 内 `overflowY: auto` 且 `scrollHeight > clientHeight` 的元素。然后在列表区 y 扫 `dx ∈ [-8, -5, -3, -2, -1, 0.5, 5, 10, 11, 13]`——应仅 `[-1, 10]` 命中分隔线，`x-2..x-8` 落在会话列表上；在 `sr - 3` 派发 `mouseWheel(deltaY: 160)` 断言 `scrollTop > 0`；分别从 `sr - 0.5` 与 `sr + 10` 起拖均能正常调宽，且 `localStorage['mobi-ui'].state.sidebarWidth` 为整数（`clampSidebarWidth` 取整）。负对照：`HANDLE.parentElement.style.setProperty('--handle-hit-before', '6px')` 后扫描与滚轮应失效。现成脚本 `.scratch/split-layout-migration/e2e/01/hit.mjs`（9 项断言）+ `seed-hit.ts`（24 条会话，可重入）。**E2E 环境重建后素材会丢**，重跑报「展开后会话列表没有溢出 / 找不到长标题会话行」就先 `bun seed-hit.ts && bun seed-tooltip.ts`；素材工作区名是「E2E Demo · 命中区素材」，别和环境自带的演示工作区「E2E Demo 工作区」同名——`hit.mjs` 按折叠态分组标题的文字找素材，同名可能命中只有一条会话的演示分组（2026-12-05 实踩）。**`[-1, 10]` 是整数采样点口径**：亚像素坐标会多出不到 1px（侧栏 `-1.75` 也命中），浏览器命中区间是两端开区间——扫描外沿前先读 [file-view-split-verify「分隔线命中区间模型」](file-view-split-verify.md)。
3. **WCO 38px 顶栏模拟下 fixed 划词浮层**：在承载 `Layout` 的外层 `100dvh` flex-column 容器首位插入 `height: 38px; flex: none` 占位条后，**必须重新测量目标段落文字坐标**（不要假设 y 恒 +38——此前点「添加到对话」会改变 composer 高度引发重排），再用受信划词断言 `[data-testid="quote-selection-popover"]` 与 `[data-quote-layer="comment"]` 均为 `position: fixed` 且 `gapAboveSel` 与普通模式误差 `0px`。

## tooltip 穿透分隔线（独立脚本）

`.scratch/split-layout-migration/e2e/01/tooltip.mjs` + `seed-tooltip.ts`（一条游离的长标题会话，进「最近」分组——该组无活跃会话时同样默认折叠，先点标题展开）。CDP 受信悬停标题行即可弹 AppTooltip（无需合成 PointerEvent）。气泡贴分隔线左缘起、向右铺 240px：盖住分隔线与右侧 10px 命中区，**左侧那 1px 不在气泡下**——断言「横跨」别写成要盖到 `sr - 1`。气泡本体与 `[data-radix-popper-content-wrapper]` 均 `pointer-events: none`；负对照给容器内联 `pointer-events: auto`，气泡下三点即被挡（命中元素是气泡内的 DIV，不一定带 `[role="tooltip"]`，判定用 `wrap.contains(el)`）。

## code-review 修复的受信复验（2026-12-04）

驱动库形态：`launch()` 起 `--headless=new --remote-debugging-port=9411` + 临时 `--user-data-dir`，按 PID 清理；`send` 等 15s 超时，`post` 不等回包。

- **捕获被收回（真实 lostpointercapture）**：Chrome 在捕获元素变 `display:none`（拖拽中途切移动端视口 / 进设置接管）时**不收回**指针捕获——隐藏后的 pointerup 仍投递给分隔线、正常收尾，新旧代码都不锁死，这个场景验不到 `lostpointercapture` 处理器。要触发浏览器原生事件：按住拖拽中页内调 `handle.releasePointerCapture(pointerId)`（pointerId 在 document 捕获阶段的 pointerdown 监听里记）；`lostpointercapture` **延迟到下一个指针事件**才派发，随后把指针移到内容区再松手。旧代码表现：`data-resizing` 卡 `"true"`、内容区 `pointer-events: none`、面板冻在中途宽，直到再次按住分隔线才被顺带解开。
- **同输入批次时序（move 后同帧按键）**：两条 `Input.dispatch*` 用 `post` 连发，Chrome 在同一输入批次依次派发、其间不跑动画帧；rAF 计数器在 document 捕获阶段给两个事件打点，`frames` 相等即证明同帧。Escape 停追赶弹簧靠它复现：旧代码随后 1s 内层 `flex-grow` 198→0、侧栏内容 opacity→0（面板被 CSS 钉宽钉住、内容却整块消失）。
- **展开动画中途抓取分隔线**：读宽再按下有 ~30ms 往返，尾段前每毫秒走 0.5px 必然落空（落点进了侧栏面板，`activeElement` 不是分隔线）。确定性打法：展开动画终点固定 240 且无过冲，等 `style.flexGrow > 236 && 锁宽仍在` 后直接按 x=245——命中区 `[w−1, w+11]`（整数坐标口径）恒覆盖该点；按下前 `elementFromPoint` 核对命中 separator。键盘路径（无 `data-resizing`，旧锁宽真正可见的缺陷）在 Chrome 下到不了（点击按钮会夺焦点），用 `handle.focus()` 代替 Safari / Firefox(mac) 的焦点保留，再发受信按键。
- **像素级四边探针**：`Page.captureScreenshot` 的 PNG 用 `node:zlib` 手解（IHDR 的 bitDepth 在偏移 8、colorType 在 9、interlace 在 12），窗口四边第 0/1 像素 vs 沿法线向内 6px 逐点比对；参考色必须取空白处（x=30 会落在导航图标上）。设置接管 1px 细线暗色是 `#131316` vs `#1a1a1e`、亮色 `#f0f0f4` vs `#f9f9fb`——目检截图容易漏，像素比对零容差。
- **旧代码对照（证明探针能红）**：`cp` 备份 → python 精确替换（`assert count == 1`）→ 等 HMR ~2s → 跑探针 → `cp` 还原 → `diff -q` 确认逐字一致；整体回退用 `git show HEAD:path > path`。禁 `git stash`（共享工作区）。

## 坑

- **工作区会话默认折叠（只显前 5 条）**：Store 种 21 条会话后侧栏不会立刻出滚动条，需先点击「展开显示」按钮展开全部行。
- **Store seed agent 消息须带非空 `localId`**：`blocks/index.tsx` 把 `block.localId` 作为 `data-quote-message-id` 锚点值；user 行 `localId` 须传 `null`（防入 queued 轨道），而 agent 行 `localId` 传 `null` 会导致缺少 `data-quote-message-id`、划词不弹引用浮层。
- **CDP `send` 加 15s 超时**：页面整页跳转销毁执行上下文时 `Runtime.evaluate` 可能永不回包导致脚本挂起。
- **`evalJs` 不要返回 DOM 节点**：`window.__node = document.querySelector(...)` 在 `returnByValue: true` 下报 `Object reference chain is too long`，末尾加 `; true`。
- **AppSidebar 移动端自然卸载**：切 `<768px` 时 `AppSidebar` 内部原有 `if (isMobile) return null`，所以节点复用断言要分开测——设置全屏接管往返断言 `[data-perf-region="sidebar"]` + `#app-content > *` 同实例；移动端往返断言 `#app-sidebar` 面板 + `#app-content > *` 同实例且 `sidebarWidth`/`sidebarExpanded` 不丢。
- **登录提交按钮文案随界面语言**：E2E 环境默认中文「连接」（`/connect/i` 匹配不到会卡在登录）；输入框是 `#token`。
- **收起态分隔线不带 `role="separator"`**（`restoreTab=false` 摘掉无障碍角色）：定位用 `#app-sidebar` 的下一个兄弟节点。
- **整页 reload 后 1.8s 内容区可能仍在加载 chunk**：走查截图等 ≥4s 或等加载态消失，否则截到的是占位 spinner。
