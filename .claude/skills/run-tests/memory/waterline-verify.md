---
name: waterline-verify
description: 上下文水位/usage E2E 验证——发消息→DB 断言 assistant usage 与 contextUsage→圆环 aria-label 双端断言
metadata:
  type: recipe
  last_verified: 2026-12-15
---

# 上下文水位验证（usage 注入 / contextUsage / ContextRing / ⚡命中率）

验证链路：stream_event 捕获注入 → assistant 消息 usage 落库 → launcher 实时上报 → runtimeState.contextUsage → web 圆环 + turn 概要。

## 步骤

1. 按 [[env-bootstrap]] 起环境、[[login]] 登录、建项目发消息（demo 目录）。prompt 让模型跑 1-2 个读类工具（如 `ls` + `Read`），产生多条 assistant；Change Title 常率先弹审批，点「Allow this session」减少后续弹窗
2. **turn 概要**：turn 结束 take_snapshot，断言 `N tokens · ⚡N%`（⚡只在有 cache 数据时出现）；详情行含 Total Input (incl. cache) / Cache Hit
3. **DB 断言**（e2e 库 `~/.mobi-e2e/mobi.db`）：
   ```bash
   sqlite3 ~/.mobi-e2e/mobi.db "
   SELECT json_extract(content,'$.content.data.message.usage.input_tokens'),
     coalesce(json_extract(content,'$.content.data.message.usage.cache_read_input_tokens'),0),
     json_extract(content,'$.content.data.message.usage.output_tokens')
   FROM messages WHERE session_id='<sid>'
     AND json_extract(content,'$.content.data.message.usage') IS NOT NULL ORDER BY position_at;"
   ```
   断言：in/cc/cr 非零、逐条单调递增；`sessions.runtime_state` 的 `contextUsage.totalTokens` = **最后一条主线 assistant 四项和**（in+cc+cr+out，瞬时水位），**绝不等于** result 累计（概要里更大的那个数）
4. **圆环双端断言**：PC 的 20px SVG 隶属原生按钮（名称含「上下文水位」与占比），用受信 Tab 聚焦、Enter 打开；手机的 14px SVG 仍只装饰，标题按钮的可访问描述含占比，工作区仅在名片内显示。两端打开后都对账按钮的 `aria-controls` 与浮层 ID。具体触区与窄屏走查见 [[chat-verify]]。
5. **压缩防重（不用模型）**：只在隔离浏览器的 `initScript` 暂挂该夹具的 `POST /api/sessions/:id/messages` 中 `/compact` 请求（Axios 走 XHR），保持运行态未回报。在手机点一次压缩，重新打开名片，断言按钮禁用；用本地桩发 `loadend` 回 200，仍禁用且请求计数为 1。桌面独立用量入口走同一活动时序，回 500 后应重新可点。终态事件的解锁和同页切断点由会话详情回归测试覆盖；CDP 从触屏改为桌面会重载页面，不能用来验证同页共享锁。隔离库原会话若已被 daemon 缓存，改库后仅重载浏览器读不到新用量；换一个首次访问、入库时已自带 `contextUsage` 的夹具。

## 坑
- e2e 走网关渠道（模型选择器 glm-5.2）时 result.modelUsage 的 key 仍是 CLI 请求名（claude-sonnet-4-6），窗口大小取自该模型（200k），非网关上游
- 两把尺子：turn 概要 tokens = result 累计（流量）；圆环 % = contextUsage/maxTokens（水位）。断言时别混

## 类目细分（breakdown，2026-09-04 新增）

contextUsage 现可携带 `breakdown`（getContextUsage summary 口径）。E2E 断言扩展：

```bash
sqlite3 ~/.mobi-e2e/mobi.db "SELECT json_extract(runtime_state,'$.contextUsage.breakdown.categories'), json_extract(runtime_state,'$.contextUsage.breakdown.autocompactBufferTokens') FROM sessions WHERE id='<sid>';"
```

- Popover：从上面的端别入口打开 → 方格网 + 类目列表（CC 序：System prompt → System tools → MCP tools → Memory files → Skills → Messages → Free space → Autocompact buffer）；MCP/Memory/Skills 行可点击展开逐项明细
- 口径注意：类目数字是**本地估算**，各类目之和可能 > totalTokens（total 是实测 usage 锚定）——圆环 % 与方格网占比不是同一把尺子，勿互推

## 新版默认压缩窗口

- 用 [[env-bootstrap]] 的隔离 HOME 和回环模型桩，以未改帧的 CLI 旁录器区分 `getContextUsage` 控制响应和 `result.modelUsage`，等首轮收尾再比 SQLite、圆环和详情。Opus 5.5 的默认组在启动摘要仍是 1M，首轮后才收到 `autocompactSource=experiment`；只截启动摘要会漏掉新版默认。小用量桩得到 400K 窗口及 367K 触发点，约 275K 的用量桩触发 `loadRaise`，不要断言只要选 1M 模型就一定是 400K。
- 同版本控制组可仅在隔离子进程传 `CLAUDE_CODE_AUTO_COMPACT_WINDOW=550000`（`env`，触发点 517K）或 `DISABLE_AUTO_COMPACT=1`（窗口 1M，压缩行和 SVG `line` 均无）。三个数分别对 `modelUsage[主模型].contextWindow`、`rawMaxTokens`、`autoCompactThreshold`；UI「剩余」用窗口减当前占用，不是距触发点。不要用摘要的估算 `totalTokens` 替代主线 assistant usage；回环日志可另断言摘要未请求 `/v1/messages/count_tokens`。
