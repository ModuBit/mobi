---
name: divider-tails-probe
description: 分隔线交互态指示（握把两端渐隐短线）受信 CDP 探针——三态隔离（hover/拖拽/键盘聚焦）、像素尺子按与静止色的差、rAF 看伸出时序、setEmulatedMedia 模拟 reduced-motion；CSS 特异性缺陷单测漏/E2E 抓的教训
metadata:
  type: recipe
  last_verified: 2026-12-05
---

# 分隔线短线（`dividerVisibility="interactive"`）验证

2026-12-05 交互态由「整条高亮竖线 + 握把」改为「握把 + 两端各 48px 渐隐短线」（`.grip::before / ::after`，长度 `--grip-tail`）。纯 CSS，jsdom 测不出层叠与动效——契约测试只锁规则文本，真值在受信探针：本机脚本 `.scratch/sidebar-resize/e2e/tails/tails.mjs`（`node tails.mjs`，产物 `/tmp/e2everify/tails/`，34 项断言，任一失败退出码 1；`.scratch` 受 gitignore，换机需重建）。核心流程回归与走查沿用 [sidebar-resize-verify](sidebar-resize-verify.md) 的 `g-regress.mjs` / `walk.mjs`。

- **定位**：`HANDLE = #app-sidebar` 的下一个兄弟；握把 `HANDLE.querySelector(':scope > span[aria-hidden="true"]')`；短线读 `getComputedStyle(grip, '::before' / '::after')`（`transform` 的 scaleY、`top`、`transformOrigin`、`backgroundImage`、`transition`）。
- **三态必须隔离着测**：拖拽后指针还停在分隔线上，直接 Tab + `focus()` 读到的是 hover 态——聚焦前先把指针移到内容区（x=1000）、断言 `!hover && 握把隐藏`，再受信 `Tab` 后 `handle.focus()`（末次输入是键盘 → Chrome 判 `focus-visible`；不中则 Tab 遍历兜底）。
- **像素尺子**：渐隐在浅色是变亮、深色是变暗——不要断言亮度的绝对方向，按「与静止色的亮度差」判（20px 处 > 40px 处 > 0，64px 外等于静止色）；对称性比上下同距离亮度差（≤6 / 765）；相邻列（取景框描边列 `dx=+1`）全程等于静止值 = 短线没盖到描边。截图 `clip` 以 @2x 设备像素取点：`pixel((x - clip.x) * 2 + dx * 2, h / 2 + dy * 2)`。
- **动效看时序**：rAF 里只读样式（`opacity` / `transform`），断言短线自身从 0 起步、握把从 0.6 起步、同帧落定（±1 帧）、全程 150–280ms、单调、单帧步进 < 0.3、落定后稳定；移开同理。
- **`transform` 矩阵数字解析必须认科学计数法**：Chrome 把逼近 0 的 scaleY 序列化成 `matrix(1, 0, 0, 5.5e-17, 0, 0)`，`/[-\d.]+/g` 会拆成 `5.5` 与 `-17`——落定前一帧被读成 5.5，统计出现「单帧步进 3.5、不单调」的假缺陷。用 `/[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi`。
- **reduced-motion**：`Emulation.setEmulatedMedia({ features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })`，撤销传 `features: []`；无过渡时 `transition` 计算值是字符串 `"none"`（不是 `"0s"`），有过渡时是简写全串（比时长用 `includes('0.2s')` 或读 `transitionDuration`）。
- **特异性能被 E2E 抓、单测抓不到**：上游 reduced-motion 规则不含伪元素，本地补的关闭规则若选择器比短线基础规则少一个 `:not(...)`，`transition: none` 被压住、写了等于没关——单测当时只断言「规则存在」放行了它。契约测试改为「关闭规则的选择器列表 === 基础规则的选择器列表」；测试里解析 CSS 要带 `@media` 条件（逐字符数花括号；`{` 处压栈后必须清缓冲，否则 `@media` 条件会拼到内层规则的前导上、被当成 `@` 规则丢掉）。
- **证明「落地 = 原型」**：方案对比阶段用注入样式渲染的选项图，与实现后探针截图 `cmp` 逐字节一致（浅 / 深两档）——比目检强，也顺带证明静止态未变。
- **`finally` 里 `process.exit` 吞异常**：脚本 `catch` 把 `error.stack` 记进报告，退出码 `failed.length || report.error ? 1 : 0`；否则中途抛错也是 0 退出。
