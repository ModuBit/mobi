---
name: waterline-verify
description: 上下文水位/usage E2E 验证——发消息→DB 断言 assistant usage 与 contextUsage→圆环 aria-label 双端断言
metadata:
  type: recipe
  last_verified: 2026-12-09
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
4. **圆环双端断言**：PC 在输入栏查 `svg[role="button"]`（20px、名称 `N%`）；手机在标题胶囊内查 `header button svg[data-tone]`（14px，仅展示），用受信点击标题打开用量详情。具体触区与窄屏走查见 [[chat-verify]]。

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
