---
last_verified: 2026-12-06
---
# 分栏目标宽度验证（会话页检查器 + 检查器内文件树）

探针在 `.scratch/split-target-width/e2e/`：`verify.mjs`（26 条断言，受信 CDP 输入 + 页内只读逐帧采样；去掉两处声明后 12 条转红）、
`shots.mjs`（PC 双主题 × 四态截图）。素材：`split-layout-migration/e2e/03/setup-material.sh` → `04/setup-material.sh`（先 03 后 04）。

## 口径变化（2026-12-06 起）

会话页检查器、文件视图 / 审查视图的文件树是**定宽面板**：侧栏开关、窗口缩放、拖外层分隔线都不再改它们的宽度。既有探针里
「按比例推算检查器宽」的断言要按新口径读——检查器宽 = 目标宽度（没调过 = 首次落定的对半像素值），不随容器等比缩放。

## 能用的配方

- **「宽度不变」用逐帧采样**：页内起 rAF 循环读 `getBoundingClientRect().width`（`sampleDuring(exprs, action)`），Node 侧同时发输入；
  恒定 = 最大值与最小值之差 ≤ 0.5。只比落定后的两个值测不到拖拽期间的漂移。
- **窗口缩放**：`Emulation.setDeviceMetricsOverride`（探针 Chrome 自带 `ctx.viewport(w, h)`）。
- **受信双击**：`Input.dispatchMouseEvent` 的 `clickCount` 1 → 2（按下 / 松开各两次）。
- **慢拖**：松手前停 220ms（快拖到限值松手 = 甩动收起，见 `session-split-verify`）。
- **占满态下点不到侧栏开关**：检查器最大化后主布局头部的「展开侧边栏」被盖住（`elementFromPoint` 命中核对失败）——占满期间的
  容器变化用窗口缩放来造。占满 = 聊天归零、检查器占满**分栏组**，侧栏照旧在外，不是占满窗口。
- **设计「不让位」的断言前先算「目标宽 + 对栏下限」放不放得下**（让位是规格内行为，不是回归）：
  1600 视口检查器 678 时窗口缩到 1280，聊天只剩 360 → 检查器让 2px（要不让位用 ≥ 1320）；
  文件树 300 + 主栏下限 320 = 620，检查器拖窄到 577 → 文件树让到 257。
- **分栏状态跨浏览器 profile 保留**（store 在服务端）：探针开头把起点摆正——先点「恢复」再点「打开文件面板」，再点一次「恢复」。
- **会话素材的文件在折叠目录里**：点目录行（`[role="treeitem"]` 文本 = 目录名）即展开，`src` → `auth` → `feature-01.ts`；
  点完文件后停靠树默认收起，要再 `openDockedTree(ctx)`。
- 环境启动必须 `env -u MOBI_API_URL …`（见 `env-bootstrap`「宿主 env 泄漏盖过 profile」）。
