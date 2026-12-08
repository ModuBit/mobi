---
name: tab-menu-verify
description: 检查器页签菜单（PC 右键 / 手机长按 / 键盘呼出）验证 recipe——受信右键与受信触摸长按的 CDP 发法、页签状态存服务端要先收干净、长按松手补发 mousedown 抢焦点 / scrollWidth 含 transform / 呼出键漏给浏览器 三类坑的判据
metadata:
  type: recipe
  last_verified: 2026-12-08
---

# 检查器页签菜单验证

页签菜单是 `TabStripTab` 的 `menu`（右键贴鼠标落点、触屏长按贴页签并压暗其余内容、键盘 ContextMenu / Shift+F10 贴页签），
菜单本体是自管 `DropdownMenu` 的**锚点形态**（`anchor` 入参，没有触发器）。单测覆盖不了的三类东西只有真浏览器能验：
受信输入的来源分流（鼠标 / 手指 / 键盘）、焦点去向、portal 事件沿 React 树冒泡到页签条。

探针脚本在 `.scratch/tab-close-menu/e2e/`（`.scratch` 受 gitignore，换机需重建）：`lib.mjs`（登录 / 进会话 /
`resetInspector` / `buildTabs` / 受信点击·右键·触摸 / 状态读取 `TABS`·`MENU`）、`pc.mjs`（右键 + 键盘 + 回归 + 未保存确认 + 终端清理）、
`mobile.mjs`（长按全链路 + 浅色主题 + 底部确认框）。各用独立调试端口（`E2E_CDP_PORT=9471` / `9472`）：

```bash
E2E_SID=<会话号> E2E_CDP_PORT=9471 bun .scratch/tab-close-menu/e2e/pc.mjs
E2E_SID=<会话号> E2E_CDP_PORT=9472 bun .scratch/tab-close-menu/e2e/mobile.mjs
```

底座复用 [[sidebar-resize-verify]] 的 `cdp.mjs`（`.scratch/sidebar-resize/e2e/code-review-fixes/scripts/cdp.mjs`）。

## 受信输入的发法

- **右键**：`Input.dispatchMouseEvent` 的 `mousePressed` / `mouseReleased` 都带 `button: 'right'`（按下时 `buttons: 2`）。
  macOS 上 `contextmenu` 在按下时派发。DevTools MCP 的 `click` 只会左键——验右键必须走独立 Chrome + CDP。
- **触屏长按**：先 `Emulation.setDeviceMetricsOverride { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }` +
  `Emulation.setTouchEmulationEnabled { enabled: true }`，再 `Input.dispatchTouchEvent`：`touchStart` → 按住 700ms → `touchEnd`（空 `touchPoints`）。
  长按这样发**是可靠的**（pointer 事件带 `pointerType: 'touch'`）；要发位移就在中间插 `touchMove`。
  桌面 Chrome 的触摸模拟**不长按派发 `contextmenu`**（真机 Android 会）——两条呼出路径（计时器 / contextmenu）只各验到一条，见下「未验」。
- **横向滚动页签条**：手搓 `dispatchTouchEvent` 驱动不了滚动（[[inspector-tabstrip-verify]] 同坑），用
  `Input.synthesizeScrollGesture { x, y, xDistance, yDistance: 0, speed, gestureSourceType: 'touch' }`（`xDistance` 正值 = 往回滚）。
- **按之前核对命中**：`elementFromPoint` 落在目标上才发（`lib.mjs` 的 `trustedClick`），失败时把命中栈打出来——
  页签条溢出时目标多半已经滚出视口。

## 起点必须收干净：页签状态存在服务端

会话的页签（含选中、检查器展开态）跨**整页 reload**、跨**浏览器 profile** 保留——每次探针新起一个 Chrome 也能看到上一轮剩下的页签。
不收干净的话每轮起点不同，「+」「打开文件」入口都对不上。`resetInspector`：有页签就右键第一个 →「关闭所有」→ 展开成空态。

素材会话：`POST /api/workspaces` 建 `~/.mobi-e2e/e2e-material/<名>/repo` 工作区（响应形状是 `{workspace:{id}}`）→
`POST /api/sessions/spawn` **带 `workspaceId`**（漏了产游离会话，见 [[feedback_create-session-workspace-id]]）。

## 五个只有真机才现形的坑（都已修，探针里有对应断言）

1. **菜单里的按下拖动点着了页签条的拖拽滚动**：面板 portal 在 body 下，事件却沿 React 树冒泡回 `Viewport` 的 `onPointerDown`。
   判据：菜单项上按住横拖 45px，`data-dragging` 逐帧采样出现 `true`、松手选不中菜单项。修在 `tabStrip.tsx`：视口只认落在自己 DOM 里的按下。
2. **外点关闭不通知 `onClosed`**：`onCloseAutoFocus` 里 early return 写在通知前面 → 调用方永不卸载，隐形代理 `[data-dropdown-anchor]` 留在页面里。
   判据：关菜单后等「`[role="menu"]` + `[data-dropdown-backdrop]` + `[data-dropdown-anchor]` 三个都没了」，单看菜单消失会漏。
3. **菜单开着再按呼出键，漏给浏览器**：Chrome 弹自带的右键菜单。**判据很顺手**：headless 下页面 `visibilityState` 随之变 `hidden`
   （rAF 停、动画事件不派发 → Radix `Presence` 卸不掉，`data-state="closed"` 的面板一直挂着）。修：`onPanelKeyDown` 里 `preventDefault`。
4. **菜单关掉选中项左边的页签，页签条往外滚 33px 再弹回**：选中块 FLIP 带着 transform 飞，`scrollWidth` 把它算成「右边还有内容」；
   焦点回到选中项触发带进视口，正好撞在飞行里。判据：给 `Viewport.scrollBy` 打桩抓调用栈（`revealTab ← onFocusCapture`）+ 逐帧记 `scrollLeft`。
   修：溢出量改按页签列表的排版盒算（`scrollRange`），不看 `scrollWidth`。× 关闭同页签不滚（没有焦点落上去）——正好当对照组。
5. **长按出菜单，一松手菜单没了**：松手时浏览器补发兼容鼠标事件，`mousedown` 把焦点挪到页签上（`tabIndex=-1` 挡不住鼠标聚焦）；
   装的 `@radix-ui/react-menu` 2.1.25 **非模态菜单也会因焦点移出而关闭**。判据：事件时间线 `touchend → mousedown → focusout@menu → focusin@tab → 关`。
   修：`useLongPress.onMouseDown`（长按生效后那一下不改焦点）。

## 其它容易白跑一轮的点

- **编辑器有 3s 防抖自动保存**：验「未保存确认」时，两笔编辑到点「关闭所有」要压在 3s 内，隔久了第一个文件已经存盘、不再问。
- **`keepMounted` 面板**：别的页签的 `.cm-content` 还在 DOM 里（`display:none`），取编辑器要 `checkVisibility()` 过滤。
- **tooltip 的文本是重复的**（`src/c.tssrc/c.ts`）：断言用 `includes('src/c.ts')`，别带斜杠整串比。
- **BottomSheet 的盒子探出屏底 160px**（设计如此）：`[role="dialog"]` 的矩形底 > `innerHeight` 不是越界，看按钮所在的可视部分。
- **颜色比较**：设计 token 是 hex / oklch，computed 是 `rgb()`——造一个隐形探针元素让浏览器把 token 也算一遍再比。
- **给滚动入口打桩时描述符取 `Element.prototype` 上的**（`scrollLeft` 不在 `HTMLDivElement.prototype` 上），取错会让 rAF 采样自己先抛、还把页面搞坏。
- **headless 页面 `hidden` 时 rAF 不跑**：逐帧采样拿到 0 帧，先看 `visibilityState`（多半是呼出键漏给了浏览器）。

## 已知既有行为与已修记录

- **已修（2026-12-08）· 相邻页签之间直接移过去，后一个页签的路径提示不出现**：
  根因是全受控 `Tooltip` + `AppTooltip` 各自挂了 0ms 计时器，相邻移动时 Radix 晚响的那枚带着旧 `open=false` 闭包派发 `tooltip.open` 广播，把自己刚打开的面板关掉。已在 `Tooltip.tsx` 加回声关闭守卫并配单测（`tests/ui/Tooltip.test.tsx`）+ 真浏览器双向滑移探针（`verify-followup.mjs`：a→b→c→b→a 不离开页签条）。
- **已改（2026-12-08）· 多文件未保存确认**：改为一次汇总清单（VS Code 关闭全部样式，底部始终 3 按钮：全部不保存 / 取消 / 全部保存），不再逐个弹框。
- 桌面 Chrome 触摸模拟下长按不派发 `contextmenu`，所以「contextmenu 抢在计时器前头」「Android 补不补兼容鼠标事件」两条没验到。

## 未验（仪器盲区）

- 真机长按的**震动**与手感、iOS 的长按呼出（`-webkit-touch-callout`、系统选区）、Android 真机的 `contextmenu` 路径——需要 adb 真机
  （`adb shell input swipe x y x y 800` 可发受信长按，见 [[inspector-tabstrip-verify]]）。
