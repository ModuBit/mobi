---
name: mask-unify-verify
description: 全站浮层 mask 单源走查——六类浮层入口/探针断言/antd 特异性实锤/毛玻璃收窄后的断言口径
metadata:
  type: recipe
  last_verified: 2026-11-22
---

# 浮层 mask 统一走查

单源在 `packages/web/src/styles/mask.css`：`--mobi-mask-bg`（light oklch(16% 0 0 / 0.34) / dark oklch(0% 0 0 / 0.52)）+ `--mobi-mask-blur`（4px，仅图片全屏预览消费）。改观感只动这两个变量；新增浮层组件禁止自定 mask 底色。

**毛玻璃收窄定稿（2026-11-22 四段演进）**：① 全站统一时加过 blur(8px) → 用户真机反馈观感不好（小浮层背景大面积糊化读作脏玻璃）→ 收窄到**图片全屏预览唯一保留**（聚焦语义 + 静态层）。② 用户再反馈「先正常 mask 后突然变毛玻璃」突兀 → 实锤 antd 双重机制：基础档给 backdrop-filter 挂 `transition: backdrop-filter slow` + `.ant-image-preview-mask-blur` 增强档**打开动画中途异步挂载**致 blur 值中途跳变 → 修 = 全档统一钉到单源值（增强档用 (0,4,1) 规则）+ `transition: none`。③ 用户再反馈「灰色 mask 是渐变出来的，毛玻璃也应该渐变」→ 探针实锤 fade 动画挂在**父容器** `.ant-image-preview`（rc-motion 类 + opacity transition ~0.3s，mask 自身无 animation）→ 修 = blur 锚同批 fade 类挂对称 backdrop-filter transition（antd.css「fade 同步」段）：`-start` 钉 blur(0)（与 opacity 0 同帧起点）、`-active` 声明 `transition: backdrop-filter var(--ant-motion-duration-slow, 0.3s) var(--ant-motion-ease-in-out, ease-in-out)`、稳态落恒定规则，值连续无跳变。④ 同轮减淡 8px → 4px（与 antd 原生增强档同档）。**rc-motion 三路径坑（探针实锤）**：首次挂载走 `fade-appear(-start/-active)`、关闭后重开走 `fade-enter`、关闭走 `fade-leave`——锚 fade 类的规则必须三路径全覆盖，只写 enter 会漏掉首次打开（首挂载语义是 appear 不是 enter）。增强档形态要在每组规则里成对出现（特异性 (0,4,1) 才能压过恒定增强档规则）。逐帧验收口径：点开预览同帧启动 rAF 采样父容器 opacity + mask backdropFilter，断言 **blur 与 opacity 同帧起步（同 0）、同长（~0.3s）单调渐变、无中途跳变**；关闭对称渐回 0。当前断言：所有浮层 mask 断 `backdrop-filter: none`，唯 `.ant-image-preview-mask` 断 blur(4px) 稳态恒定 + 渐变三路径同步。

## 六类浮层的走查入口与断言

| 浮层 | 入口 | mask DOM | 断言 |
|---|---|---|---|
| BottomSheet | settings/skills 点 skill 行 | `[class*="_mask_"]` | bg 单源值 + **bf none** |
| shadcn Dialog（AdaptiveDialog） | 侧栏工作区行 ⋮ 菜单 → 编辑工作区（WorkspaceFormModal） | `[class*="_overlay_"]` | 同上 |
| antd Image preview | 会话消息图片缩略图点击 | `.ant-image-preview-mask` | bg 单源值 + 稳态 **blur(4px)** + 渐变三路径与父容器 opacity 同步 |
| antd Drawer | composer pills → 面板「清理」（ClearStateButton，**仅移动端**开 Drawer） | `.ant-drawer-mask` | bg 单源值 + bf none |
| antd Modal | 全站清零——规则纯防御（modal.confirm 命令式），验不到属正常 | `.ant-modal-mask` | — |
| SketchDrawer 移动 / PC 停靠 | composer + → 画板（切视口） | `[data-testid="sketch-mask"]` | 移动：bg 单源 + bf none；**PC 停靠：transparent + bf none**（只挡交互不改视觉） |

探针通用式：`getComputedStyle(mask)` 的 `backgroundColor` + `backdropFilter`；主题翻转靠 `localStorage.setItem('mobi-ui', JSON.stringify({state:{theme:...},version:0}))` + 整页 reload（见 design-walkthrough）。

## antd 特异性实锤（2026-11-22）

antd css-injs 对 mask 的规则是「`:where(hashId)` + **两级类**」形态，例：`:where(.css-…).ant-image-preview .ant-image-preview-mask`——`:where` 特异性 0 但两级类合计 **(0,2,0)**。裸 `html .ant-image-preview-mask` 只有 (0,1,1)，**压不住**（真机探针：preview mask 仍显 token 旧值 rgba(249,249,251,.65)）。规则必须带同构容器前缀提到 (0,2,1)：`html .ant-modal-root .ant-modal-mask, html .ant-drawer .ant-drawer-mask, html .ant-image-preview .ant-image-preview-mask`。antd.css 里新写 antd 组件覆盖规则时，先在 DevTools 看被压规则的完整选择器再定自己的特异性。

另注：`.ant-image-preview-mask-blur` 增强档 (0,3,0)（cover 遮罩语义）**会在打开动画中途异步挂载**（「先正常 mask 后突然变毛玻璃」的元凶之一，早期「全站不挂」的判断被用户实测证伪）——已被 (0,4,1) 恒定规则 + fade 类锚点规则的增强档形态双重接管，锚 fade 类时漏写增强档形态会让起点 blur(0) 被恒定规则拉回终态值。

## 素材坑

- **生产浏览器被 SW waiting 锁旧 bundle（2026-11-22 大坑）**：registerSW 是半自动更新——新 SW install 后只亮「新版本」按钮，用户不点就一直跑旧版；生产 CSSOM 里甚至查不到新规则。**在生产 tab 验证/复现用户问题前必须先 unregister SW + caches.delete + reload，并核对页面 `web-*.css` 文件名 = 磁盘 dist 最新产物**。教训全文见全局 memory `feedback_visual-effects-self-verify-real-bundle`。
- **动效验收素材必须真实尺寸**：8×8 测试图验图片预览动效 = 图片本体不可见 = 没验；用 sips/canvas 造 ≥1000px 真图，或直接在 composer 附件区用 ant-image 缩略图开预览（不必真发消息建会话）。
- **ClearStateButton 的 antd Drawer 只在移动端触发**（PC 是 Popconfirm 无 mask）——验 Drawer 须切移动视口。
- **dormant seed 会话发消息会复活成新 spawn 会话**（tag 变 UUID、原 tag 行消失）：seed 会话上发消息验证渲染时，成功后应按 DB 里 `status='online'` 的新行 id 导航，别守着 seed 的 id。
- **真实上传链路的 user 消息 wire 形态是 `role:'user'` + content blocks 直出**（非 CLI raw 信封）——手造图片消息想渲染 UserBlocksView 附件层，照 upload 后 DB 里的形状（`{"role":"user","content":[{type:'image',...}]}`）。
- composer 投图片最快路：DataTransfer + ClipboardEvent('paste') 投 image File（composer-rich-paste-verify），附件 chip 即现，发送后走真实上传链。
- bootstrap 清库后工作区也没了：先 `POST /api/workspaces`（primary folder 须在 home 内），再 `/sessions/new?workspaceId=<id>` 直达带工作区的新会话页（URL 参数形态 PC/移动通用）。
