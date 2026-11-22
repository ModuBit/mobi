---
name: mermaid-render-verify
description: mermaid 代码块渲染验证——seed 带 mermaid fence 的 assistant 消息、naturalWidth/renderedSize 双探针、2026-11-20 双 bug（裸 br XML 非法 + width=100% 气泡塌 0）诊断与修复
metadata:
  type: recipe
  last_verified: 2026-11-20
---

# mermaid 渲染验证

## 场景

验证聊天消息里 mermaid fence 的渲染（`MermaidDiagram` → data URL `<img>`）。免真实对话：seed assistant 消息直接落库。

## seed 带 mermaid fence 的 assistant 消息

1. curl `POST /api/auth {accessToken}` 拿 cookie；建工作区 `POST /api/workspaces`（响应包一层 `{workspace:{id}}`）；`POST /api/sessions/spawn`（响应 `{type:'success', sessionId}`——**不是** `{session:{id}}`）
2. 发一条「只回复两个字：好的」拿**真实 assistant 帧模板**（`content.data.message` 形状别手造）
3. python sqlite3 抄模板行改 `message.content[0].text = '```mermaid\n<图>\n```'`，INSERT 带 `position_at`/`seq=max+1`（坑见 [[tool-chip-align-verify]]：readfile 是 BLOB 须 CAST，直接参数化写 TEXT 则无此坑）
4. **seed 两张并排**：一张纯 ASCII 单行 label、一张用户实拍原样（中文+emoji+`<br/>`）——一次加载分辨「库级失败」vs「内容相关失败」
5. 打开 `/sessions/<sid>`（SPA：先 `new_page` 到登录页，登录后点侧栏会话或 evaluate `location.href`）

## 渲染探针（判据分层）

```js
// 层1：图片加载（data URL SVG 被 XML 解析）
imgs.map(i => ({ natural: i.naturalWidth+'x'+i.naturalHeight, complete: i.complete }))
// naturalWidth=0 + complete=true = SVG XML 非法被拒；DOMParser(svg,'image/svg+xml') 看 parsererror 定位行列
// 层2：布局（气泡宽 vs img 宽——气泡塌 0 时 rendered 0×0 但 natural 正常）
getBoundingClientRect 逐层父链查宽度从哪层塌（.ant-bubble-body flex → content → x-markdown → img）
```

- `new Image()` + onload/onerror 独立加载可排除 DOM 环境干扰
- `decodeURIComponent(src.slice('data:image/svg+xml,'.length))` 解出 SVG 原文分析

## 2026-11-20 双 bug（已修，回归测试在 tests/components/MermaidDiagram.test.tsx）

1. **裸 `<br>` XML 非法**：mermaid v12 `securityLevel:'strict'` 下 label 经 DOMPurify 按 HTML 语法序列化，foreignObject 里换行是裸 `<br>`（void 元素无斜杠）；data URL SVG 按第 XML 解析 → `Unexpected closing tag: p != br` → 整图加载失败。**带 `<br/>` 多行 label 的图全炸，单行 ASCII 图能渲染**——「每次都渲染不出来」的真相（模型画图惯用 `<br/>`）。修 = `mermaidRender.ts` `selfCloseHtmlVoidElements`
2. **根 `width="100%"` 气泡塌 0**：无固有宽的 SVG img + 气泡宽度由内容定 + img `max-width:100%` 依赖父宽 = 双向死锁，仅 mermaid 气泡 bodyW=0。修 = `pinSvgRootWidth`（换成 viewBox 宽）

诊断捷径：bun 直跑 `mermaid.parse` 验语法需 jsdom（DOMPurify 初始化要 window，报 `addHook is not a function` 即缺 DOM 非语法错）。
