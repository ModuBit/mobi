---
name: harness-terminal-verify
description: 用户 Shell 回执、沙箱拒绝、模型最终停止原因与浏览器错误卡分层验收
metadata:
  type: recipe
  last_verified: 2026-12-10
---

# 会话终态与用户 Shell 验收

- 用独立 HOME、端口、假 API key、回环模型和标准 bootstrap（见 [Workflow 验收](workflow-task-verify.md)）。先完成一条正常模型对话，让 `!bash` 验收走已接通 SDK 输入的路径；命令通过 `/api/sessions/:id/messages` 发送，建会话必带 `workspaceId`。
- 命令回执在 Web 工具行下默认折叠，直接按诊断正文找可见 DOM 会超时。退出码用同一条结果的双出口核对：消息 API 里的 `tool_result.is_error`、输出及退出码，与回环模型收到的 `<bash-input>` / `<bash-stderr>` 对账。分别测非零退出和「只写 stderr、退出 0」。
- 沙箱拒绝用**隔离数据目录**的 `sandbox.json` 造初始化失败（`enabled: true` 且 `filesystem.denyWrite` 类型非法），写入后开新会话，不能沿用已初始化的宿主。发送一条只会在临时工作区写标记文件的命令：验证标记未生成、失败回执写入、模型没有收到该命令，前后各一条普通对话正常完成。
- API 的一次 `refusal` 不等于 SDK 整轮以 `refusal` 结束：已观测到 Claude Code 发出继续一次的系统提示，下一次模型请求 `end_turn` 后，最终 SDK 回执也为 `end_turn`。不要在中间帧断言出现终态错误卡。浏览器渲染可在两轮真实回复完成后，仅在隔离 SQLite 中给两个最终 `result` 分别注入 `refusal` / `max_tokens`（`content` 先 `CAST AS TEXT`），再冷打开会话。桌面和移动均须看正文保留、对应错误卡与概要分开、拒绝卡无重试／唤醒。该注入验证的是 Web 消费契约，不代表真实 SDK 已发出这两种终态。
