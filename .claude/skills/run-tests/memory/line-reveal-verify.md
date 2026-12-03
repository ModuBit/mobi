---
name: line-reveal-verify
description: mobi:// file/open 行定位（五形态）E2E 验证 recipe：气泡链接点击 → inspector CodeMirror 停在目标行；断言用 sed 对账而非注释标签
metadata:
  type: recipe
  last_verified: 2026-12-03
---

# file/open 行定位验证（五形态 :N/:LN/&line=/#N/#LN）

协议在 shared `actionUri.ts`（优先级 path 后缀 > query > fragment，非法行号容错照开）；
web 链路 ActionLink → workspaceStore.openFileTab(line) → tab.pendingLine（consume-once）→
FileContentView → CodeEditorView revealLine（选中+居中滚动+focus，highlightActiveLine 高亮）。

## E2E recipe

1. 素材文件造在会话 cwd 内（如 `~/workspace/demo/demo.ts`），**注意 heredoc 容易漏行**——
   行号注释标签≠实际行位置，断言一律先 `sed -n 'Np' 文件` 取实际内容再对账（本条实踩：
   漏写两行后「行 25」注释实际在第 23 行，探针读到「行 25」恰是定位正确的证据而非错位）。
2. spawn 会话后 `POST /api/sessions/:id/messages` 发 markdown 消息，内嵌两种形态链接：
   `[t](mobi://file/open?path=demo.ts&line=23)` 与 `[t](mobi://file/open?path=demo.ts#L40)`
   （消息会转发给 CLI 烧一个小回合——e2e 环境无所谓）。
3. 浏览器等 `a[href^="mobi://file/open"]` 渲染后 `dispatchEvent(click)`（ActionLink 拦截）。
4. 断言：轮询 `.cm-activeLine` 出现，其 `textContent` === sed 对账的第 N 行内容。
   同文件已开状态点第二条链接 = 重开重定位链路（dedupe 刷 pendingLine + consume）一并覆盖。
