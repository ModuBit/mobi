---
name: render-loading-state-verify
description: 渲染中间态（占位/skeleton）的 E2E 验证 recipe：CPU 节流抓短窗口帧 + 探针 computed style 双主题；antd cssVar 挂 .ant-app 的探针坑
metadata:
  type: recipe
  last_verified: 2026-12-17
---

# 渲染中间态（占位 / skeleton）验证

验「loading 占位→内容替换」类 UI（mermaid 占位、openui fallback 等），占位窗口在正常环境只有百毫秒级，直接截图抓不到。

## 两个手法

1. **CPU 节流放大窗口**：`emulate cpuThrottlingRate: 20` → `navigate_page reload` → `evaluate_script` 轮询目标类（20ms 间隔，上限 400 次）→ 占位出现即 `scrollIntoView` + 返回 rect/ariaLabel → 紧跟 `take_screenshot`。20x 下窗口放大到秒级（实测 ~11s），真实消费点、真实色值、真实几何全可截。验证项：占位 rect 尺寸、`closest()` 断言在气泡/markdown 祖先链内、aria-label 文案。
2. **探针读 computed style**：`document.createElement` + 挂目标类，读 computed（backgroundImage/animationName/::before mask）。配 `emulate colorScheme` 或改 `localStorage['mobi-ui'].state.theme`（改后须 reload 才生效，theme 不由 prefers-color-scheme 直接驱动）做 light/dark 双档；`emulate prefersReducedMotion: reduce` 断言 `animationName: 'none'`；rAF 逐帧采 backgroundPosition（20 帧全不重复 = 动画真在跑无跳变）。

## 坑：antd cssVar 挂在 .ant-app，不在 :root

antd v5 cssVar 变量（`--ant-color-fill*`、`--ant-color-text*` 等）挂在 **`.ant-app` 组件根**（类形如 `css-var-_r_0_`），`:root`/`body` 上**读不到**。后果：

- 探针挂在 `document.body` 或 app 外 → computed 全落 fallback 值，**误判成「变量没注入」**
- 正确探针挂载点：`document.querySelector('.ant-app')` 内部，或直接断言真实消费点
- 全局 CSS（base.css 等）里用 `--ant-*` 变量的选择器，消费点只要在 App 树内即可达；带 fallback 兜底 app 外场景

## 素材快造（免模型回复）

用户消息同样走 markdown mermaid 管线：spawn 会话后 `POST /api/sessions/:id/messages` 发带 ` ```mermaid ` 围栏的文本即渲染（不依赖 assistant 回复）；` ```openui ` 围栏同理验 OpenUIBlock fallback→渲染。

## 流式揭示（drip）真机抓曲线

验「打字机渐进揭示」类效果（XMarkdown drip / openui 嵌套 markdown），不能用截图——要**时间序列**：

1. **先装持久采样器再发消息**（模型响应快，装晚了流式就结束；实测错过两次才学到）：
   `setInterval` 120-150ms，push `{t, lens: [...querySelectorAll('.openui-markdown-adapter')].map(el => el.textContent.length)}`；**取所有 adapter 而非 querySelector 第一个**（多卡场景第一个是旧卡）。配 `PerformanceObserver({entryTypes:['longtask']})` 收性能数据。
2. 让模型生成可流式的内容：提示词点名「只输出一个 openui 代码块，MarkDownRenderer 内 markdown 正文 N 字以上」——内容越长流式窗口越长（600-800 字 ≈ 15-25s 窗口）。
3. 判据：变化点（len 不重复采样）连续无跳变 = 揭示平滑；longtask count/totalMs/max 为主线程阻塞画像（openui fence 每帧全量 re-parse 是上游既有成本，drip 本身新增可忽略）。
4. jsdom 侧同类验证见 `tests/ui/MarkdownDocumentStreaming.test.tsx`：rAF + performance.now 双 stub + act 泵（只 stub rAF 不 stub 时钟 → tick 的 dt 恒 0，揭示永不推进，假绿）。
