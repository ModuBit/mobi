---
name: mask-unify-verify
description: 全站浮层 mask 单源走查——六类浮层入口/探针断言/antd 特异性实锤/毛玻璃收窄后的断言口径
metadata:
  type: recipe
  last_verified: 2026-11-22
---

# 浮层 mask 统一走查

单源在 `packages/web/src/styles/mask.css`：`--mobi-mask-bg`（light oklch(16% 0 0 / 0.34) / dark oklch(0% 0 0 / 0.52)）+ `--mobi-mask-blur`（4px，仅图片全屏预览消费）。改观感只动这两个变量；新增浮层组件禁止自定 mask 底色。

**毛玻璃收窄定稿（2026-11-22 五段演进）**：① 全站统一时加过 blur(8px) → 用户真机反馈观感不好 → 收窄到**图片全屏预览唯一保留**。② 「先正常 mask 后突然变毛玻璃」→ antd 基础档 `transition: backdrop-filter slow` + `.ant-image-preview-mask-blur` 增强档中途异步挂载 → 修 = 全档钉单源值（增强档 (0,4,1)）+ `transition: none`。③ 「毛玻璃也该渐变」→ blur 锚 fade 类挂对称 backdrop-filter transition。④ 减淡 8px→4px。⑤ **Android Chrome 真机截图实锤：动画期间（容器 opacity<1）backdrop-filter 不渲染、结束瞬间突现**（桌面 Blink 无此限制，探针数据全部正常——**移动端与桌面渲染差异必须真机验**）→ 终稿方案 = **渐显分摊**（antd.css「预览渐显分摊」段）：容器 opacity 钉 1，mask/body/close/footer 四个直接子元素各自 opacity 渐变，blur 恒定由 mask 自身 opacity 承载渐变感（模糊视觉强度 = opacity × blur）。**三个连环坑（全部探针实锤）**：(a) 容器 opacity 钉 1 会吞掉 rc-motion 的完成信号（useStatus.js 判 `event.target !== element` 即 return，只认容器自身 transitionend）→ active 类挂死、状态机卡死 → 修 = 容器加不可见 bg 微变（alpha 0.01↔0；**0.001 在 Chrome 8-bit alpha 存储下归零信号失效**）驱动真实 transition；(b) Chrome 按「值变化帧已存在的旧声明」决定是否插值——transition 声明必须放在**前一阶段**（start/leave 阶段就声明，active 帧才插值）；(c) antd 打开预览会聚焦 close 按钮 → `:focus-visible` 的 `transition: outline-offset 0s, outline 0s` 以 (0,3,0) 压过 (0,2,1) → close 瞬跳 → 子元素规则带容器常驻 fade 基类提到 (0,3,1)。**探针口径**：容器 opacity 恒 1 + mask/close/footer 同一时间轴 0→1（逐帧同值）+ body scale 0→1 + blur 恒定 b4 + fade 类正常摘除 + Escape 后 DOM 移除。**rc-motion 三路径**：首挂载 appear、重开 enter、关闭 leave——锚 fade 类的规则必须三路径全覆盖。**待真机验证**：Android Chrome 上「元素自身 opacity<1 + backdrop-filter」是否正常渲染（子元素渐显方案的根基假设，桌面已验、安卓真机待用户复测）。

## 六类浮层的走查入口与断言

| 浮层 | 入口 | mask DOM | 断言 |
|---|---|---|---|
| BottomSheet | settings/skills 点 skill 行 | `[class*="_mask_"]` | bg 单源值 + **bf none** |
| shadcn Dialog（AdaptiveDialog） | 侧栏工作区行 ⋮ 菜单 → 编辑工作区（WorkspaceFormModal） | `[class*="_overlay_"]` | 同上 |
| antd Image preview | 会话消息图片缩略图点击 | `.ant-image-preview-mask` | bg 单源值 + **blur(4px) 恒定**（渐变感由 mask 自身 opacity 承载）+ 容器 opacity 恒 1 + mask/close/footer 同轴渐变 |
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
