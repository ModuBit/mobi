---
name: permission-rule-save-verify
description: 项目规则保存失败：同次放行、同进程继续、重启再问；原生警告实时与历史对账
metadata:
  type: recipe
  last_verified: 2026-12-09
---

# 权限规则保存核验

- 用 [[env-bootstrap]] 独立 HOME / 工作区、真实 CLI + SDK、回环模型，工作区预放 `fixture-input.txt` 和合法 `.claude/settings.local.json`（`{}`）。新会话选「请求批准」；模型发无害但要确认的 `Bash(cp fixture-input.txt fixture-output.txt)`，卡上选「当前项目允许（本地）」即原生 `localSettings` 建议。模型桩从后往前找最近的样本 user 输入或 tool_result；首轮末尾可能追加 system-reminder，不能只查 `messages.at(-1)`。回复可能同时出现在提示建议栏，判断完成用工具结果/落库，不按正文出现次数。
- 确认 pending 后、批准前，将**隔离**设置文件改为 0400，`.claude` 目录改为 0500（连目录一起锁，防临时文件+原子替换绕过单文件权限；进程不能是 root）。核对：复制执行成功、配置无规则、原生 `system:informational` 的 `tag=permission_rule_not_saved`、`level=warning`；原始帧只有正文路径，没有 `tool_use_id` 或规则清单。只旁录不替换 SDK 帧。
- Mobi 验收：数据库 `json_extract(content,'$.content.data.tag')` 只有一条对应原生通知；同一轮工具与最终回复之间是普通中文系统说明，带上已知路径，无英文页头、无「已停止执行」，刷新仍只一条。恢复实验文件 0600 / 目录 0700，不补写规则；同原生进程重复命令不再问。用会话「更多 → 休眠」后发消息换进程（刷新网页不是重启进程）；唤醒使用同一 native ID 却重新弹审批，此时批准落盘、不新增提示是正对照。
- 独立 SDK 三组：真 `canUseTool` 回传原生 `updatedPermissions`，写成功后重新起进程不问；写失败但进程还在不问，换进程才问；不传规则（仅允许本次）则跨轮就问。用实际配置文件、工具结果和 `canUseTool` 次数验，不以审批 HTTP 成功或「没有警告」证明已写盘。
