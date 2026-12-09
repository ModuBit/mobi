---
name: background-task-handoff-verify
description: 运行中的任务转后台验证：foreground 注册时机、SDK 定向回执与同一任务终态
metadata:
  type: recipe
  last_verified: 2026-12-09
---

# 正在跑的任务转后台验证

- 用隔离 profile 和 `e2e-bootstrap.sh` 启动真实 Mobi，只把模型换成本地流式桩。浏览器登录、建有实际目录的工作区并发送探针消息。**验产品入口时 CLI 包装器只旁录 stdin/stdout，禁注入控制帧**：点桌面原工具行和 390px「运行中任务」图标，按同一 `request_id` 对账产品的 `{subtype:'background_tasks', tool_use_id}` 和回执。2026-12-09 桌面 Bash、窄屏 Agent 各发一次请求，保持同一 `task_id/run_id` 到正常终态；Agent 两处同步且面板 `1/1`。检查放行前续聊需留够门闩时间，手机视口按 Enter 可能只换行，点「发送」。在实现前用的旁路注入方案只是原生控制探针，不算产品按钮验收。
- **Bash 要等 `task_started`**：Shell 命令进入循环并写出独立就绪文件，不等于 CLI 已注册前台任务。CLI 2.1.337 隔离实测，在注册前发会得到 `backgrounded:false`；注册后定向请求才能看到同一 `task_id/run_id` 的 `task_updated.patch.is_backgrounded:true`。命令用独立放行文件保持运行；浏览器先发送下一轮并收到回复，再放行命令，用执行标记断言没重跑，刷新检查完成通知。
- **造出前台 Agent**：CLI 2.1.337 的 Mobi 桌面宿主入口（`claude-desktop-3p`）下，用两个新会话做对照，权限模式选「请求批准」（回环桩不处理 Auto 分类）。默认 Agent 工具 schema 不提供 `run_in_background`，桩硬填 `false` 仍从后台启动。仅对隔离的 Claude 子进程设置 `CLAUDE_CODE_FORK_SUBAGENT=0`，同一 `general-purpose` 工具 schema 出现该字段，传 `false` 后实测 `task_started.is_backgrounded:false`。这个开关仅用于造样本，不是产品配置建议。
- **先看到前台，再发控制请求**：回环模型先扣住子代理结束帧；等原生前台 `task_started` 和桩就绪后发按工具调用 ID 定位的控制请求。Agent 和 Bash 都验证 `backgrounded:true`、同一任务的状态更新和正常终态，下一轮回复在放行之前已到浏览器，刷新后保留完成提示。判断是否重启任务用 `task_id/run_id` 和启动帧，不把桩看到的模型请求重试当作任务重启。
- 之前验证的 harness Skill 用项目 `SKILL.md` 的 `context: fork`、由真实 `Skill` 调用；回环环境的 `local_agent` 前台样本四次 `backgrounded:false` 后正常完成，不能外推官方直连。本轮不再验证 Skill。
