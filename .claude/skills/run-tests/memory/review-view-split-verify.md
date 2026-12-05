---
name: review-view-split-verify
description: 审查视图「变更文件清单 ↔ 文件树」可收起分栏的受信 CDP 验法——独立 git 仓库造 ≥50 行素材、打开链路、节点读取、审查树只认行首箭头、键盘焦点起点与失焦点选择、antd Tree 内核随宽度重渲的事实、移动端弹层链路
metadata:
  type: recipe
  last_verified: 2026-12-06
---

# 审查视图分栏（CollapsibleSplitLayout）验证

SplitLayout 迁移票 03 落地：检查器「审查」视图桌面分支由 `RatioSplitLayout`（已删）换成 `ui/base/layout/CollapsibleSplitLayout`，面板配置与文件视图相同（清单 320 不可收起、树 200 可收起、默认 80 / 20）。驱动、手势纪律、分隔线命中区间模型、四态视觉判据、移动端「弹层已关闭」判据全部同 [file-view-split-verify](file-view-split-verify.md)——本文只记审查视图特有的。拖拽流畅度的采法与长帧归因见 [drag-fluency-probe](drag-fluency-probe.md)。

本机脚本 `.scratch/split-layout-migration/e2e/03/`（`.scratch` 受 gitignore，换机需重建）：`setup-material.sh`（造素材）、`common3.mjs`（打开链路 + `reviewState`）、`review.mjs`（26 项：拖拽 / 双向阻力区 / 预览与反悔 / 按钮恢复 / 树的滚动、展开、筛选状态保留）、`keys3.mjs`（18 项：嵌套命中区 + 负对照 / 甩动 / 键盘全项 / Tab 序）、`fluency.mjs`（35 项）、`visual3.mjs`（29 项）、`collapse-click.mjs`（3 项：收起态真点清单最后一个像素）。共用 9411 端口，顺序跑。

## 素材（要 ≥50 行才验得了流畅度）

`~/workspace/demo` 的变更行数不够。`setup-material.sh` 在 `~/.mobi-e2e/e2e-material/review-split/repo` 建独立 git 仓库：4 个目录 × 14 个 `.ts` 基线提交 → 全部修改（56 个 M）→ 再放一个未跟踪目录 × 8。经 API 建专用工作区并 spawn 会话（带 `workspaceId`），id 写同目录 `ids.json`。可重入（已有基线提交则 `git reset --hard` + `git clean -fd` 后重放）。完全不碰 demo 目录。

- 「未提交」档把**整个未跟踪目录折叠成一行 A 条目**（`src/notifications/`，+0 −0）——git status 目录级条目的既有口径，所以清单是 56 + 1 = 57 行、树是 61 行。
- 默认档是「上一轮」，无轮次的会话里是空态。切档：`[data-testid="review-scope-switch"]`（按下时打开）→ `[role="menuitem"]` 里文字为「未提交」的那项。

## 打开链路（`common3.mjs` 的 `openReviewWide`）

会话 → `button[aria-label="打开文件面板"]` → 空态动作卡按钮 `textContent.trim() === '审查'` → 切「未提交」→ 等 ≥50 行 → 把会话页分隔线向左慢拖加宽检查器（默认对半分时默认份额 20% 不足树下限 200，区分不开「默认份额」与「最小宽度」；配方与视口要求见 [file-view-split-verify](file-view-split-verify.md)「默认检查器不够宽」——拖 `−(聊天宽 − 360) − 4`，别一口气拖 700；实现在 `common3.mjs` 的 `widenInspector`）。文件树按钮 `[data-testid="review-tree-toggle"]`：**`aria-label` 随状态在「变更文件树 / 收起文件树」间变**，状态看 `aria-expanded`。

## 节点读取

`HOLDER = [data-testid="review-tree-holder"]` → `.parentElement`（面板的 `.content` 层，`inert` 落这里）→ `.parentElement` = 树面板 → `.previousElementSibling` = 分隔线（`aria-label="变更文件清单"`）→ `.previousElementSibling` = 清单面板。分栏组根 `role="group"` + `aria-label="变更文件清单与变更文件树分栏"`。

## 审查树（antd Tree）的交互事实

- **切换展开只认行首 `.ant-tree-switcher`**：没开 `expandAction="click"`，点目录标题只选中不切换。
- 清单行 `[data-testid="review-file-row"]` 是手风琴行头（`.ant-collapse-header`，自带 `role="button"`）的**子元素**。收起态「分隔线不拦截点击」可以真点清单最后一个像素（分栏组右缘往里 0.5px、某行的垂直中心）：指针移过去后行尾悬停按钮不在这半像素上，点击落到行头本体、手风琴展开一行——按「同一个 `.ant-collapse-item`」判归属，别拿 `row.contains(target)`。
- 筛选改变树形时 `expandedKeys` 被组件重置为全展开（按设计）。筛选框 `[data-testid="review-tree-filter"]` 可能是包装元素，取其中的 `input`。
- 没开虚拟滚动（61 行全渲染），但内核仍是 `@rc-component/virtual-list` 的 `RawList`：它用 ResizeObserver 监听容器盒子，`setSize({ width, height })` 每次都是新对象——**面板宽度一变它就重渲**。所以拖拽调宽时树内核逐帧重渲（dev + profiler 下每帧 JS 中位 ~4ms），与分栏底座无关（旧 `RatioSplitLayout` 下同款，CPU profile 对照过）；`DiffTreePanel`、清单行、`GitReviewView` 本身在拖拽期间不重渲。

## 键盘焦点起点与失焦点

- **焦点起点 = 点树顶筛选框 → Shift+Tab 一次**到分隔线。清单侧每行有行头 + 2 个行内按钮，从那边走要按一百多次。
- **给分隔线失焦不能点清单行**（点行头会展开、行尾悬停有「复制 / 在标签页中打开」）。用聊天区里没有可交互祖先的空点：`elementFromPoint` 网格扫描，排除 `button / a / input / textarea / select / [role="button"] / [role="tab"] / [tabindex] / [contenteditable]` 与审查视图自身。
- 整圈 Tab 判圈从检查器 header 的「折叠全部」按钮（`[data-testid="review-collapse-all"]`）出发，本页一圈 211 个可聚焦点。

## 移动端 390×800

`ctx.viewport(390, 800)` → 整页导航到 `/sessions/<id>` → 展开（同上按钮）→ 空态卡「审查」→「未提交」。「没有分栏」的判据同文件视图，再加两条：没有 `[data-testid="review-tree-holder"]`、没有 `aria-label="变更文件清单与变更文件树分栏"` 的分栏组。弹层链路与关闭判据同文件视图；Escape 后焦点回到树按钮（截图里按钮带 focus 环是正常现象），清单上某一行的 hover 态是 headless 鼠标停在上一次点击位置的残留。
