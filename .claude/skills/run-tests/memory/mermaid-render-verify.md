---
name: mermaid-render-verify
description: mermaid 代码块渲染验证——seed 带 mermaid fence 的 assistant 消息、naturalWidth/renderedSize 双探针、2026-11-20 双 bug（裸 br XML 非法 + width=100% 气泡塌 0）诊断与修复
metadata:
  type: recipe
  last_verified: 2026-12-15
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

## 聊天图表放大预览

- 用隔离环境中的宽幅横向图做浏览器夹具；不需要调用外部模型。预览入口按「放大查看图表」定位，对话框按「Mermaid 图表」定位。
- 打开后对照缩略图与预览的 `img.src`，确认是同一份 SVG；用 `offsetWidth` 与 `getBoundingClientRect().width` 对照缩放前后，避免把宽幅图「能打开」误判为「能读」。390px 视口下，两次点击放大实测从 390px 到约 878px。
- 拖动后读取预览图 `DOMMatrix` 的平移分量；关闭后检查预览消失、焦点回到原图，重开时缩放回 1。深浅两档都应保留图本身的浅色画布。
- DevTools 元素拖动验证的是鼠标拖拽；触屏视口不等于已验证双指手势。

## 聊天流式预览

- 按 [[workflow-task-verify]] 的隔离 profile + 回环模型桩走真实 SDK、daemon 和浏览器；浏览器通过 UI 创建会话并发消息，别用静态历史消息代替流式。桩把回复切成「两节点合法图 + 换行 → 半截标签 `B --> C[Half` → 补齐标签并增加节点 + 换行 → 闭合围栏 + 后续正文」，每段停约 4 秒，给快照和逐字揭示留时间；围栏闭合后稍等再发 `message_stop`。负例省略补齐，直接闭合围栏。390px 手机视口中点「发送」，Enter 只会换行。
- 提交前挂只读 `requestAnimationFrame` 探针，在该条模型回复内记录 `img.mermaid-diagram` 的 `naturalWidth` / 布局宽度、解码后的 SVG 节点标签、是否出现 `Parse error`、停止按钮是否仍在。桌面正例：首图可见后半截阶段无丢图帧、无报错，围栏闭合前已经新增节点。手机负例：旧图一直可见到错误围栏闭合，错误首次出现时回复仍在流，页面无 Mermaid 自己插入的错误 SVG。两个视口均截图核对；未闭合中断和最终消息先到但揭示尚未追上的边界由 `MarkdownMermaidStreaming.test.tsx` 覆盖。

## 2026-11-20 双 bug（已修，回归测试在 tests/components/MermaidDiagram.test.tsx）

1. **裸 `<br>` XML 非法**：mermaid v12 `securityLevel:'strict'` 下 label 经 DOMPurify 按 HTML 语法序列化，foreignObject 里换行是裸 `<br>`（void 元素无斜杠）；data URL SVG 按第 XML 解析 → `Unexpected closing tag: p != br` → 整图加载失败。**带 `<br/>` 多行 label 的图全炸，单行 ASCII 图能渲染**——「每次都渲染不出来」的真相（模型画图惯用 `<br/>`）。修 = `mermaidRender.ts` `selfCloseHtmlVoidElements`
2. **根 `width="100%"` 气泡塌 0**：无固有宽的 SVG img + 气泡宽度由内容定 + img `max-width:100%` 依赖父宽 = 双向死锁，仅 mermaid 气泡 bodyW=0。修 = `pinSvgRootWidth`（换成 viewBox 宽）

诊断捷径：bun 直跑 `mermaid.parse` 验语法需 jsdom（DOMPurify 初始化要 window，报 `addHook is not a function` 即缺 DOM 非语法错）。
