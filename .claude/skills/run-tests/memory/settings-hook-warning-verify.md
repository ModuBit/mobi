---
name: settings-hook-warning-verify
description: 无效设置条目与工具 Hook 超时；原生桌面入口对照、实时横幅与审批后落盘
metadata:
  type: recipe
  last_verified: 2026-12-09
---

# 设置跳过与 Hook 无结论核验

- 走 [[env-bootstrap]] 的隔离 HOME、真实 SDK/CLI、回环模型，两个项目各按配置前置条件创建。SDK 旁录器不改帧。如果用 macOS sandbox-exec 把写入限制在本轮临时目录，除了 `TMPDIR`，还要给 CLI 的 `CLAUDE_CODE_TMPDIR` 指向同一隔离树；否则 Bash 即使获准也会尝试在 `/private/tmp/claude-<uid>` 下建临时子目录，失败与 Hook 无关。
- **跳过条目**：隔离项目 `.claude/settings.local.json` 的 `permissions.allow` 混入非字符串值，同一文件加有效 `SessionStart` 以写临时标记。比对标记、正常回合、原生与 SQLite。SDK 0.3.337 / CLI 2.1.337 的 Mobi 桌面入口无此警告；独立流式 SDK 用同一设置只换入口对照，`claude-desktop-3p` 不发，`sdk-ts` 发 `settings_not_in_effect` 且正文有文件和字段。原始帧就没有时不是 SSE 或历史过滤；不为验证去换产品入口。
- **Hook 超时**：在另一隔离项目用 `PreToolUse` 匹配 `Bash`，同步命令先写「已尝试」标记，再短睡超过 Hook 的超时。新会话选「请求批准」，模型让 Bash 复制临时文件。验页头原文可展开、未批准前只有尝试标记没有输出、SQLite 的 `hook_no_verdict` 含 `tool_use_id` 与 `timed_out: true`。仅允许本次之后复制确实落盘且原生工具/回合成功，刷新后工具和回复仍在，页头和聊天历史均无该警告。390px 已走查，不外推到 `onFailure: block` 或组织管理 Hook。
