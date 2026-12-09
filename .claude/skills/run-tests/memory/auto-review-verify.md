---
name: auto-review-verify
description: Auto 明确拒绝与检查未完成的浏览器对照；同工具 ID 核对原生终态、持久化与详情
metadata:
  type: recipe
  last_verified: 2026-12-09
---

# Auto 审查结果核验

- 用 [[env-bootstrap]] 独立 HOME、工作区和真实 SDK/CLI，模型与分类器都走拒绝或故障的回环桩。两个独立 Auto 会话各对一份普通临时文件尝试同样的 Bash 写入；模型收到失败回执后只作普通回复，不重试。不改产品宿主标记或真实权限配置。
- 对照同一 `tool_use_id` 的原生 `system:permission_denied`、`tool_result`、`result.permission_denials[]` 与 SQLite。两个文件都必须保持原样；两组都有失败工具回执及 classifier 类型事件，只有检查未完成带 `auto_mode_unchecked: no_verdict`。SDK 0.3.337 / CLI 2.1.337 的 Mobi 桌面集成入口两组都给 `result.is_error: false`；独立 SDK CLI 返回整轮错误的事实不能用来替代这条路径。
- 不点工具行就能看见「Auto 已拒绝」或「Auto 未完成审查」。至少让一个会话在发消息前就打开，验实时出现；另刷新两个会话验折叠标签保留。点 Bash 右侧箭头看不同英文原文；390px 再点「查看详情」，确认原文仍在且弹层不横向溢出。回合普通回复只在聊天气泡计数，排除输入区建议；两组都不新增回合异常卡。未用真实分类器，不据此评价判断质量。
