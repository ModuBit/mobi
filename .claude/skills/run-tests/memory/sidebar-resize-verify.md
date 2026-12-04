---
name: sidebar-resize-verify
description: 桌面侧栏可调宽受信 CDP 验法——慢拖/甩动/rAF 零布局读取采样/tooltip 穿透/偏置抓手×滚动条/WCO 划词浮层与 seed 坑
metadata:
  type: recipe
  last_verified: 2026-12-04
---

# 侧边栏拖拽调宽验证

## 受信手势驱动（独立 headless Chrome + CDP）

合成 pointer/mouse 事件测不出阻力区手感、`:focus-visible` 焦点环、真实拖拽选区副作用与滚轮命中——用独立 headless Chrome（`--headless=new --remote-debugging-port=9411 --user-data-dir=/tmp/e2everify/chrome-sidebar`）直连 CDP `Input.dispatchMouseEvent`（`mouseMoved`/`mousePressed`/`mouseReleased`/`mouseWheel`）与 `Input.dispatchKeyEvent`。

- **慢拖 / 1:1 跟手 / 阻力区 / 收起线**：分段插值 `mouseMoved`（如 14–16 步 × 14ms）→ 越过 100px 立刻检查 `data-framed`（取景框切平铺）与展开按钮尚未出现 → 拖回 100px 外侧回展 → 松手落定为收起。
- **快速甩动**：4 步 × 8ms 共 32ms 急拖 220px 松手（向左甩直接收起；向右甩落定在合法整数宽、不误收起）。
- **逐帧采样纪律**：rAF 回调里**禁止读 `getBoundingClientRect()`**（强制样式重算造成测量污染）；只记帧时间戳或样式值，几何断言放离散停点。
- **CSS transition 落定**：hover/Tab 聚焦后分隔线背景与 `.grip` opacity 走 transition，立即读 `getComputedStyle` 会拿到起始值（如 `opacity: "0"`）——断言前必须等 `≥ 320ms`。

## 三个回归探针（2026-12-04 票 03 实踩并修复）

1. **Tooltip 穿透分隔线**：悬停侧栏超长标题行等 tooltip 弹出（`[role="tooltip"]` 落在 `x=240..480`），断言气泡本体与 `[data-radix-popper-content-wrapper]` 的 `pointerEvents === 'none'`；在该 y 高度扫 `elementFromPoint(sr + dx, y)`（`dx ∈ [-1, 0.5, 5, 10]`）全命中 `[role="separator"]`，并直接按住向右拖宽，断言 `window.getSelection().toString().length === 0`。
2. **偏置抓手 × 侧栏 overlay 滚动条**：1440×600 短视口下点「展开显示」让会话列表溢出；在列表区 y 扫 `dx ∈ [-8, -5, -3, -2, -1, 0.5, 5, 10, 11, 13]`——应仅 `[-1, 10]` 命中分隔线，`x-2..x-8` 放行滚动条；在 `sr - 3` 派发 `mouseWheel(deltaY: 160)` 断言 `scrollTop > 0`；分别从 `sr - 0.5` 与 `sr + 10` 起拖均能正常调宽，且 `localStorage['mobi-ui'].state.sidebarWidth` 为整数（`clampSidebarWidth` 取整）。
3. **WCO 38px 顶栏模拟下 fixed 划词浮层**：在承载 `Layout` 的外层 `100dvh` flex-column 容器首位插入 `height: 38px; flex: none` 占位条后，**必须重新测量目标段落文字坐标**（不要假设 y 恒 +38——此前点「添加到对话」会改变 composer 高度引发重排），再用受信划词断言 `[data-testid="quote-selection-popover"]` 与 `[data-quote-layer="comment"]` 均为 `position: fixed` 且 `gapAboveSel` 与普通模式误差 `0px`。

## 坑

- **工作区会话默认折叠（只显前 5 条）**：Store 种 21 条会话后侧栏不会立刻出滚动条，需先点击「展开显示」按钮展开全部行。
- **Store seed agent 消息须带非空 `localId`**：`blocks/index.tsx` 把 `block.localId` 作为 `data-quote-message-id` 锚点值；user 行 `localId` 须传 `null`（防入 queued 轨道），而 agent 行 `localId` 传 `null` 会导致缺少 `data-quote-message-id`、划词不弹引用浮层。
- **CDP `send` 加 15s 超时**：页面整页跳转销毁执行上下文时 `Runtime.evaluate` 可能永不回包导致脚本挂起。
- **`evalJs` 不要返回 DOM 节点**：`window.__node = document.querySelector(...)` 在 `returnByValue: true` 下报 `Object reference chain is too long`，末尾加 `; true`。
- **AppSidebar 移动端自然卸载**：切 `<768px` 时 `AppSidebar` 内部原有 `if (isMobile) return null`，所以节点复用断言要分开测——设置全屏接管往返断言 `[data-perf-region="sidebar"]` + `#app-content > *` 同实例；移动端往返断言 `#app-sidebar` 面板 + `#app-content > *` 同实例且 `sidebarWidth`/`sidebarExpanded` 不丢。
