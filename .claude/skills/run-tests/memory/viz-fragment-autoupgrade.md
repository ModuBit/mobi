---
name: viz-fragment-autoupgrade
description: viz fragment 离开气泡 inline 即裸渲染（样式全丢）——修复=daemon serve-file 按内容自动升档；探针与边界
metadata:
  type: recipe
  last_verified: 2026-11-23
---

# viz fragment 自动升档（inspector 预览裸样式问题）

## 机制（2026-11-23 定案）

viz 产物（`:mobi-artifact{mode=viz}`）是**裸 fragment**（无 doctype/head/style），`.card`/`.nav-pills` 等语义类与 `--viz-*` token 全靠 daemon `assembleVizDocument` 组装注入。此前只有气泡 inline 显式带 `?viz=1` 走组装档；inspector 预览（HtmlPreviewView→SandboxHtmlFrame 无 viz 标记）与复制链接直开走普通 serve-file → **裸 fragment 直出，连 Grid 布局都塌**（用户截图：左气泡有样式/右侧裸排版）。

## 修复：daemon 内容单点裁决（web 零改动）

serve-file 路由（sessions.ts）在 `viz=1` 显式档之后，由 `serveFileContent` 对非下载、无 `Range`、mime=text/html 且大小在 `VIZ_FRAGMENT_MAX_BYTES` 内的响应读一次全文。`tryRenderVizFragment` 用与显式档相同的 `validateVizFragment` 判定；通过即组装，否则原样发送已读字节。下载、范围请求和超限文件不走该探测。

`VIZ_TOKENS_CSS` 每项都带 `var(--mobi-*, light-dark(fallback))`——无宿主主题注入也独立可用（跟随系统档），inspector 不开 `--mobi-*` 注入可接受。

## 断言探针

```bash
# 无 viz=1 的普通请求应返回组装文档（含 --viz-bg + fragment 原文嵌入）
curl -b jar "http://localhost:2224/api/sessions/<sid>/serve-file/<path>.html" | grep -c -- --viz-bg
```

UI：文件面板树（ant-tree-list-holder 虚拟化，滚 scrollTop 到底后 .ant-tree-treenode 才渲染 v 开头条目）点开 HTML → `.html-preview-view iframe` contentDocument 断言 `style` 含 --viz-bg + `.card` 渲染。

## 测试（serveFile.test.ts bun 运行器）

mock 素材必须区分形态：完整文档（既有用例默认素材，原样流式断 body 逐字等）vs 裸 fragment（升档组：断 content-type 'text/html; charset=utf-8' + body 含 --viz-bg + 原文嵌入；download=1 不升档断原始字节；viz=1 显式档优先）。**坑：既有 mock 内容 'hello' 本身就是裸 fragment**——升档会改变其行为，素材必须换成带 doctype 的完整文档。

## 边界认知

- 普通预览只读一次；`Range: bytes=0-3` 只读取前四个原始字节，返回 206，不组装。
- 组装档响应 no-cache 无 etag（与显式 viz=1 一致，组装产物随运行时版本变化）
- lint 只覆盖 `packages/*/src`，tests 目录不在范围（daemon tests 里 `_id` unused-vars 写法与既有一致即可）
