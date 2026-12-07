---
name: session-split-verify
description: 会话页「聊天 ↔ 检查器」双可收起分栏的受信 CDP 验法——节点定位与几何口径、快拖到限值会触发甩动收起、两条既有契约的逐帧探针（含负对照）、划词引用浮层受信拖选、终端闸门采法（fiber 取 xterm 实例 / fit 口径 / 截图污染）、键盘全项、移动端哨兵必须 production 构建、侧栏分组折叠致会话项命不中、新旧对照法（提交后临时换回旧实现跑同一脚本）
metadata:
  type: recipe
  last_verified: 2026-12-06
---

# 会话页分栏（聊天 ↔ 检查器）验证

SplitLayout 迁移票 04 落地：会话页桌面分支由 `pages/session/WorkspaceSplitter` 直接组装 uiarc resizable-panels 分栏组（**两栏都可收起**、`restoreTab=false`、第三档 `subtle`），移动端走 `MobileSlideSplit`。驱动与手势纪律见 [sidebar-resize-verify](sidebar-resize-verify.md)，树分栏的验法见 [file-view-split-verify](file-view-split-verify.md) / [review-view-split-verify](review-view-split-verify.md)——本文只记会话页特有的东西。探针在 `.scratch/split-layout-migration/e2e/04/`（`drag` / `entries` / `contracts` / `terminal` / `keys4` / `visual4`，公共步骤 `common4.mjs`），CDP 端口固定 9411 **只能串行**。

## 入口与几何口径

- 素材：`e2e/04/setup-material.sh` → ids 在 `~/.mobi-e2e/e2e-material/session-split/ids.json`（`sessionId` 带真实消息，`otherSessionId` 用来验切换会话往返）。
- 视口 1600×1000：侧栏 242、分栏组 1357、**两栏总宽 1356**（不含 1px 分隔线）。聊天下限 360 / 收起线 180；检查器 240 / 120。
- **会话页根就是分栏组**：`[role="group"][aria-label="聊天与文件面板分栏"]`；首子元素 = 聊天面板，下一个 = 分隔线（`aria-label="聊天"`），再下一个 = 文件面板。**收起态分隔线没有 `role`**——别用 `[role="separator"]` 选，按「聊天面板的下一个兄弟」定位。
- 落定判据用 `settle`（宽 / 透明度 / 锁宽连续稳定）：收起动画头几帧面板还宽于下限，透明度一直是 1，拿「透明度回到 0 / 1」判会误判。
- 侧栏按钮：展开钮在内容区头部、收起钮在侧栏头部（**不在 `#app-content` 下**）——按 `aria-label` 全局找可见的。

## 快拖到限值 = 甩动收起（探针辅助函数的坑）

`setChatWidth`（16 步快拖）只能短距离用。松手时组件按速度做短动量投影（`project(v) ≈ v × 0.1ms`，约 1000px/s 投 100px），**一口气拖 756px 落到下限再松手，会被判成「朝限值方向快甩」直接收起相邻栏**——这是设计行为（朝右快甩收起检查器）。要走到限值上的静止布局：每步 ≤ 12px、步间 20ms，**松手前停 180ms 让速度样本出清**（`visual4.mjs` 的 `dragSlowTo`）。
帧节奏探针的拖拽起点同理：上一段松手后的回弹没落定就取分隔线位置 → 没按到、采不到 `data-resizing` 帧（`first = -1`）。取点前先 `settle`。

## 两条既有契约的逐帧探针（`contracts.mjs`）

旧 `SplitLayout.test.tsx` 两条用例断言的是旧实现的样式声明，换实现后不迁 jsdom，改由受信 E2E 锁行为：

- **契约一**（检查器收起时聊天内容随容器实时重排）：检查器收起态下开合主布局侧栏（受信拖拽 16×10px / 展开钮 / 收起钮三种来源），`sampleFrames` 逐帧读「聊天面板宽 vs 分栏组宽、内层宽 vs 面板宽、内容列左右留白」。**负对照**：内层临时 `style.width` 钉成定宽 → 判红（差 241px），还原后判绿——证明探针能红。
- **契约二**（开合动画期间两栏协调裁剪）：面板宽 > 2px 的可见帧里内层宽恒定、偏离锚点 0、透明度单向不回退；对侧逐帧跟随（差 0）。拖拽落定的采样要覆盖「阻力区 → 预览 → 松手 → 弹簧」整段（`sampleDuring` 2800ms）。
- 换边占满路径：聊天占满态没有「最大化」按钮，走「检查器占满 → 收起文件面板 → 打开文件面板回到占满」，此时**两栏都锁宽**（`clipped` 的 `neighbor: null`）。
- `sampleFrames` **每帧返回 `{t, v}`**，`v` 才是样本；要和动作并发：先起采样 promise、`sleep` 一段 lead、再执行动作。

## 划词引用浮层三态

受信拖选即可弹出：CDP 鼠标按下 → 8 步移动 → 松开，等 `[data-quote-layer="popover"]`（`position: fixed`）。规则单源 `features/chat/quoteLayerPlacement.ts`（gap 8px、水平取选区中心、越出视口钳 8px）。
- **贴边选区按视觉行定位**：文本节点被行内代码 / 链接切碎，不能按节点末尾——取段落 `Range.getClientRects()` 的行框，`document.caretRangeFromPoint(line.right − 1, y)` 落到行尾再往前 3 字。
- 「检查器占满」态聊天栏 inert、宽 0，浮层无从触发——票面写「三态」，实际可验的是双开与聊天占满两态，如实写进票面。

## 终端闸门（`terminal.mjs`）

- **取 xterm 实例走 React fiber**：`container = .xterm.parentElement.parentElement`，沿 `fiber.return` 向上遍历各层 `memoizedState` hook 链，找同时有 `terminal` 与 `fitAddon` 的对象（TerminalView）。之后 `terminal.cols / rows`、`fitAddon.fit()` 都拿得到。
- **fit 口径**：`cols = floor((trunc(终端元素父级计算宽) − 滚动条宽 14) / 单元宽)`——**不减父级的 8px 内边距**（FitAddon 只减终端元素自身内边距与滚动条）。画面对不上一律用 `stty size`（受信键入：点终端正文 → `Input.insertText` → Enter 的 keyDown 带 `text:'\r'`）和 xterm 的 rows/cols 交叉验证。
- **像素比对前先排污染源**：① 截图时鼠标还停在刚点的按钮上，tooltip（「收起文件面板」）会盖进终端区——截图前把鼠标移到聊天区并等 tooltip 收起；② 右侧滚动条带 14px 会自动淡入淡出，两张截图相位不定——比对区右缘减 `scrollbarW + 2`；③ 光标行去掉。差异先用 `diffpng`（列 / 行分布）定位再下结论。
- **三种动作的已知形态**（新底座的模型，如实记录不是缺陷）：按钮收起全程锁宽，列数不变；**展开起步 2–3 帧**（面板宽 ≤ 40px、透明度 ≤ 0.17）画面仍是收起期间的列数——收起期间内容层停在下限宽（240px → 26 列），锁宽生效后终端下一帧才重新 fit；判「坐定」用**画面宽**而不是 `cols`（xterm 先改 cols、晚一帧才重排 DOM）。拖拽调宽列数单调、锚位不动；**拖窄时画面领先容器一帧**（ResizeObserver → 下一帧 fit，TerminalView 本票未改）。拖拽收起检查器：刚进阻力区的 2 帧是 fit 滞后帧，其后列数不变。
- **最大化 / 恢复（闸门点名的三种动作之外，实测有模型差异；用户 2026-12-06 亲眼看后裁决保持现状——这是已定的行为，不是待修项）**：新底座只锁「被收起 / 展开的那一栏」，最大化时检查器是不锁宽的变宽侧——终端列数 79 ↔ 159 逐帧重算（约 25 个取值）。旧 `SplitLayout` 的 `RightClipInner` 没有宽度过渡、瞬间取满宽，只重排 **1 次**。`maximize-churn.mjs` 用 64 行长度递增（5 → 320 字符）的素材逐帧数「可见行文本指纹变化的帧」：**新 24–25 帧 / 旧 1 帧**（回滚缓冲区到上限 1052 行时同量级——差别在视觉不在帧节奏）。**答「掉不掉帧」只认 `terminal.mjs` 的 pacing 段**（只记时间戳的采样器：最大化 / 恢复 / 展开 / 收起各 50 帧 / 833ms、中位 16.7ms、最大 16.8ms、>25ms 0 帧）；`maximize-churn.mjs` 每帧强制排版读几何，它报的帧间隔（22–32ms、偶见 59ms）含采样器自身开销，别拿来答流畅度。换实现遇到这类**模型差异**要带逐帧数据 + 新旧实测交给用户裁决，不自己判「应该没事」。

## 新旧对照：临时换回旧实现跑同一脚本

对照需要旧文件在场：旧实现已在票 05 删除，删前最后版本在提交 `eb647732`。**要换入四个文件**——`ui/base/layout/` 的 `SplitLayout.tsx`、`splitLayoutUtils.ts`、`clipConstants.ts`（后两个是它的依赖，随票 05 一起删了，只换 `SplitLayout.tsx` 会解析不到 import）与依赖它的 `pages/session/WorkspaceSplitter.tsx`，逐个 `git show eb647732:<路径> > <路径>`。**先提交再换**；跑完 `WorkspaceSplitter.tsx` 用 `git checkout -- <路径>` 还原，`layout/` 下重新出现的三个文件按确切路径 `rm`，`git status --short` 确认工作区干净。2026-12-06 按此法在删除后复跑一轮：旧 1 / 1 帧，与删除前的对照一致。脚本要两版通用——定位只用两版都有的东西（`.xterm`、标题栏按钮 `aria-label`），别依赖新底座的分栏组节点（`common4.mjs` 的 `GROUP` / `splitState` 在旧实现下取不到）。固定延时的「中途截图」抓不到差异所在的前半段（截图耗时不定），对照结论以逐帧采样为准。

## 看用户肉眼实际看到什么：screencast 触表（`view-smoke.mjs`）

「须真机确认」的动效别只交逐帧数字。`Page.startScreencast`（`format: 'jpeg'`、`everyNthFrame: 1`）在受信点击前开、1.3s 后 `Page.stopScreencast`，每帧 `Page.screencastFrame` 带 `metadata.timestamp`，回 `Page.screencastFrameAck` 才来下一帧；headless=new 下帧间隔恒 17ms。帧落盘后用 PIL 按「点击后 0 / 40 / 80 / … / 420ms」挑帧、裁内容区、缩 0.5 拼触表，一眼看完整个动画（2026-12-06 实录：最大化 / 恢复全程终端文字逐帧重新折行；终端贴底，行数每变一次整块文字就上下跳一下——最大化上移、恢复下移）。两个坑：`ctx.onEvent` 返回的是监听集合本身（不能注销），监听只挂一次、用变量指向「正在录的那一次」；`common4.mjs` 模块顶层读票 04 素材的 `ids.json`，全新环境里 import 即抛——冒烟脚本改用 `02/common.mjs` 的 `center` / `trustedClick`。

## 键盘（`keys4.mjs`）

焦点起点 = 受信点击聊天输入框（`textarea, [contenteditable="true"]`，无副作用），Tab 5 次到分隔线；若先进入了文件面板说明没经过它。Home → 聊天下限 360，再按 ← 收起聊天；End → 检查器下限 240，再按 → 收起检查器；Enter → 收起聊天（左栏）。方向键步长经百分比折算有 ±0.04px 误差，断言给 0.5 容差别用严格相等。
收起态整圈 Tab：从输入框出发按元素身份判圈（46 次），两种收起态都没经过分隔线；`restoreTab=false` 时键盘收起后焦点仍停在已 `aria-hidden` 的分隔线上（上游行为，侧栏同款，浏览器无告警）。

## 「有尺寸」≠「看得见」

检查器**带着页签**收起后，标题栏按钮的 rect 仍有宽度（内容层 `inert`、被 0 宽面板裁在分栏组右缘之外，内层停在下限宽 240）——按「rect.width > 0」判按钮是否显示会误判。可见性按几何判：`rect.left ≥ 分栏组右缘`。空态检查器没有标题栏，所以早前的探针没暴露这一点。

## 侧栏会话项命不中

E2E 库里工作区分组可能处于**折叠态**（服务端状态，会话行被 `overflow: hidden` + `grid-template-rows: 0px` 裁掉，rect 有坐标但 `elementFromPoint` 命不中）。受信点击前核对命中，不过就先点开分组头（`button[aria-expanded="false"]`）。

## 移动端（`visual4.mjs` 的移动端段，production 构建）

- **哨兵必须在 production 构建上验**（dev 的 StrictMode 把 effect 跑两遍，一次展开推两条哨兵）：`bun run build:web` → 打 E2E daemon 的 `http://localhost:2224`（读 `packages/web/dist`）。
- 登录 cookie **不分端口**（dev 5175 登录过，2224 直接是已登录态，落到 `/sessions/new`）；localStorage **按 origin 隔离**——切主题要先导航到 2224 再写。
- 「后退」用浏览器级的 `Page.getNavigationHistory` + `Page.navigateToHistoryEntry`，不要脚本 `history.back()`；触摸点按用 `Input.dispatchTouchEvent`（touchStart → touchEnd，浏览器自己合成 click）。
- 移动端节点：聊天滚动区往上第一个「绝对定位、且父元素恰有两个绝对定位子元素」的祖先 = 左栏，它的下一个兄弟 = 右栏（`transform: translateX` 切换）。
- 验三条路径都逐帧有中间态：点「打开文件面板」滑入、展开时后退滑出（路由不变、哨兵消费）、点「收起文件面板」滑出（哨兵被组件弹掉）；随后再后退应**离开**会话页（证明没有残留哨兵）。滑出后再后退要等路由真的切走，别用固定延时。
- 中间帧计数公式要与方向无关（滑入是 390 → 0、滑出是 0 → 390）。

## 探针运行期间别改源码

vite HMR 会在动画中途插入一次模块重载：实测改一行组件头注（注释）时终端探针的「展开起步滞后帧」从 3 帧变成 4 帧、面板宽 40 → 110px（主线程多了长任务，弹簧按时间走、fit 没跟上）。跑探针时只写文档和 `.scratch`，源码改动等跑完再做。
