---
name: workflow-task-verify
description: Workflow 浏览器验收：回环模型桩、真实 SDK 事件、单停/整停和刷新恢复
metadata:
  type: recipe
  last_verified: 2026-12-07
---

# Workflow 任务面板 E2E

- **隔离**：用 `env -i` 和临时 HOME，给 e2e profile 分配独立 Web/daemon 端口与 token，走 `e2e-bootstrap.sh`。给会话传 `ANTHROPIC_BASE_URL` 指向本地模型桩、假 key、不继承真实环境；只有模型回复是桩，Workflow/SDK/daemon/浏览器都是真实代码。
- **模型桩**：收到点名 Workflow 的对话，在模型请求确实包含该工具时回一次 `tool_use`，两个 `parallel` 子代理各要求一个唯一标记。桩按子代理请求中的标记识别，返回 SSE 开头后暂扣结束帧（以独立回环控制端点放行），并记录请求取消。关掉 prefix stagger 可立即观察两个请求。重启桩时 `message.id` 与 `tool_use.id` 仍需在同一会话中唯一。
- **审批**：无法用普通文本桩模拟 Auto 分类器。浏览器用「请求批准」，从审批卡点「仅允许本次」；首轮 auto 的 `permission_denied` 不是 Workflow 不可用。
- **断言**：点 `执行中 1/1` → 点 Workflow 行 → 两个子代理都出现但计数仍为一。刷新整页后重开面板确认阶段和 ID 对应的行。停止 A 时，界面先等待更新、再标「已停止」，桩只收到 A 的 cancel；放行 B 后，B 正常完成，SQLite 的 `task_notification` 是 `completed`。独立再跑一次，整停后两条请求都取消，终态 `stopped`，后台条目清除。SQLite JSON 路径用 `json_extract(CAST(content AS TEXT), '$.content.data.subtype')`，否则 BLOB 取不到事件。
- **旧进程丢失后的恢复**：两支请求仍扣住结束帧时，先核对隔离 SQLite 的 `backgroundTasks` 是 `running`、原生 transcript 已写任务。用该库的 `metadata.hostPid` 与独立端口的 daemon PID 对账，再按父子关系只终止这一次的 CLI 与 SDK 子进程（SIGKILL 模拟无终态退出）；桩应收到两支 cancel。刷新等侧栏标「休眠」，发送一条不会触发 Workflow 的续聊消息唤醒。确认同一个 Mobi 会话 PID 变化、旧 task_id 收到无 `run_id` 的 `unfinished_at_resume`、SQLite 后台条目删除且 `执行中 1/1` 消失；后续回复正常。
- **主题与交互**：媒体模拟只改系统偏好，若页面已有显式主题，从侧栏设置菜单点「浅色模式」并核对 `document.documentElement.dataset.theme`。暗色移动 `390×844` 和桌面分别截图；停止与确认用真实浏览器输入，不用 DOM 合成事件代替停止确认。停止控件中心用 `elementFromPoint` 确认未被浮层覆盖。
