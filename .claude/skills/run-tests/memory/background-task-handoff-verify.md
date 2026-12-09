---
name: background-task-handoff-verify
description: 运行中的任务转后台验证：foreground 注册时机、SDK 定向回执、同一任务终态、交接标记 fromForeground 与「后台运行中」只标交接
metadata:
  type: recipe
  last_verified: 2026-12-09
---

# 正在跑的任务转后台验证

- 用隔离 profile 和 `e2e-bootstrap.sh` 启动真实 Mobi，只把模型换成本地流式桩。**验产品入口时 CLI 包装器只旁录 stdin/stdout，禁注入控制帧**：按同一 `request_id` 对账产品的 `{subtype:'background_tasks', tool_use_id}` 和回执。检查放行前续聊需留够门闩时间，手机视口按 Enter 可能只换行，点「发送」。在实现前用的旁路注入方案只是原生控制探针，不算产品按钮验收。
- **造数与驱动全走产品 API，浏览器只用来看和点**（2026-12-09 复验走通，约十条命令）：`POST /api/auth {accessToken}` 换 cookie jar 后，`POST /api/sessions/spawn {directory, permissionMode:"default"}` 建会话（`directory` 必须是规范路径 `/private/tmp/...`，写 `/tmp/...` 会被判在家目录之外），`POST /api/sessions/:id/messages {content, localId}` 发探针。权限选「请求批准」（回环桩不处理 Auto 分类）；输入框里带 ⌘ 的「Auto」是推理档位，不是权限档。只读探针 `GET /api/sessions/:id` 的 `runtimeState.foregroundTasks / backgroundTasks` 判前后台清单。
- **先看到前台，再发控制请求**：回环模型先扣住子代理结束帧；等原生前台 `task_started` 和桩就绪后再发按工具调用 ID 定位的控制请求。**Bash 要等 `task_started`**：Shell 命令进入循环并写出独立就绪文件，不等于 CLI 已注册前台任务。CLI 2.1.337 隔离实测，在注册前发会得到 `backgrounded:false`；注册后定向请求才能看到同一 `task_id/run_id` 的 `task_updated.patch.is_backgrounded:true`。实测帧序：`task_started(is_backgrounded:false)` →（点击）`background_tasks_changed` → `task_updated(patch.is_backgrounded:true)` → `tool_result` → `task_notification(completed)`。判断是否重启任务用 `task_id/run_id`、启动帧和命令执行标记，不把桩看到的模型请求重试当作任务重启。
- **「后台运行中」只标真正从前台转过去的任务**：交接时后台条目带 `fromForeground: true` 并落库，原工具行的小闪电（`aria-label="后台运行中"`）只认它。断言点：点「转到后台」（`aria-label="转到后台"`）后 250ms 内原位出现闪电（手机 390 宽实测按钮与闪电矩形完全相同）、`backgroundTasks[].fromForeground` 为 true、整页刷新后仍在、原生 `task_notification(completed)` 后消失。负例：默认后台的子代理（`hasForegroundOption:false`，`task_started` 直接 `is_backgrounded:true`）后台条目没有 `fromForeground`，原工具行不出现闪电，面板仍计 `执行中 1/1`。
- **桩的固定 ID 会挡第二次同标记**：模型桩每次用同一个 `toolu_bgprobe_<key>`，同一会话再发同一标记会命中上次的工具结果而直接回文字——复跑换新会话。重跑前删掉上一轮的 `ready-*` / `release-*` 文件，否则命令立刻结束。curl 的 cookie jar 带 `#HttpOnly_` 前缀，Python `MozillaCookieJar` 读不出来（401），轮询继续用 curl。
- **收尾**：按 `run.pid` 发 TERM，bootstrap 会清数据目录；两个会话宿主进程会短暂成为孤儿，给它们的 `tap.mjs` 包装器按 PID 发 TERM 后自行退出（只终止命令行里带本次隔离目录名的 PID）。全局 `pgrep -f` 会误伤生产会话。
- **造出前台 Agent**：CLI 2.1.337 的 Mobi 桌面宿主入口（`claude-desktop-3p`）下，默认 Agent 工具 schema 不提供 `run_in_background`，桩硬填 `false` 仍从后台启动。仅对隔离的 Claude 子进程设置 `CLAUDE_CODE_FORK_SUBAGENT=0`，同一 `general-purpose` 工具 schema 出现该字段，传 `false` 后实测 `task_started.is_backgrounded:false`。这个开关仅用于造样本，不是产品配置建议。交接标记的判定对 Bash / Agent 是同一段投影，单测用实录帧序覆盖了 Agent；2026-12-09 复验只在浏览器里走了 Bash。
- **同一子代理被再次唤醒**（本地库实录 7 例）：前台启动并结束后，新的 Agent 调用恢复它时沿用 `task_id`、换 `tool_use_id`，后台 `task_started` 直接 `is_backgrounded:true`。这是新一次运行，后台条目照常建立且不带 `fromForeground`。回环桩造不出这条路径，靠投影器单测。
- harness（`run.sh` / `model.mjs` / `tap.mjs` / `claude-probe.sh`）留在 `/tmp/mobi-handoff-fix.4qBQEV/`（临时目录，重启后可能不在），换新目录复制四个脚本即可复用；帧与回执在同目录 `frames/`。
- 之前验证的 harness Skill 用项目 `SKILL.md` 的 `context: fork`、由真实 `Skill` 调用；回环环境的 `local_agent` 前台样本四次 `backgrounded:false` 后正常完成，不能外推官方直连。本轮不再验证 Skill。
