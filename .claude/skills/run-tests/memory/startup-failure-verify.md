---
name: startup-failure-verify
description: 启动失败——坏全局配置、缺恢复记录、检查前后两条路径与重复提示
metadata:
  type: recipe
  last_verified: 2026-12-09
---

# 启动失败验证

- 用 [[env-bootstrap]] 起隔离 HOME / `CLAUDE_CONFIG_DIR`，真实 Agent SDK / CLI，回环模型桩。以 CLI 包装器用 tee 旁录 stdout、stderr，不替换帧，不打印环境或完整参数。解析 `--resume ID` 和实际 SDK 使用的 `--resume=ID`。浏览器正常建工作区、发一轮、点会话菜单「休眠」。记录 Mobi ID、库中 `metadata.nativeSessionId` 和对应 `.jsonl` 路径。
- 模拟记录启动前不存在：把**隔离** transcript 移到配置树外保存，再在原浏览器会话发送下一条。断言 CLI 不带 `--resume`、Mobi ID 不变、原生 ID 改变、旧聊天仍可见、恰好一条继续提示、新消息触发一次模型请求。
- 模拟记录检查后消失：先让 transcript 保持可见；包装器只在收到目标 `--resume` 时，在 `exec` 真实 CLI 前移出该记录。旁录确认先有真实 `resume_target_not_found`，随后新进程不带 `--resume`；失败帧不冒充正式轮结果，仅记一条 `resume-history-unavailable`。连续造两例会各留一条，刷新两条都在、不新增。用 `json_extract(content,'$.content.data.type')` 对账 SQLite，别漏消息信封的 `content` 层。
- 配置损坏：另存隔离 `$CLAUDE_CONFIG_DIR/.claude.json` 原件，再以不完整 JSON 替代，从浏览器发新会话首条消息。卡片仅一张，无通用进程退出行或覆盖命令；有 `invalid_config_file.backup_path` 就显示候选，移开 `backups/.claude.json.backup.*` 后再发新会话验证「未找到备份」。备份文件是隐藏文件（`ls -a` 才能看到），保留 `.claude.json.corrupted.*` 可验证坏文件留档不是恢复备份。检查刷新后卡片仍在，两次失败都不触发模型。别执行原始错误里的覆盖命令。
- SDK 0.3.337 / CLI 2.1.337：两类样本开关未设和设 `CLAUDE_CODE_STARTUP_FAILURE_RESULTS=1` 都有真实结果。`query()` 先 yield 错误结果再抛，`startup()` 握手未完成时只抛带 `startupFailureReason` 的异常。用 `json_extract(content,'$.content.data.startup_failure_reason')` 检查原生结果落库；同时对账 CLI 旁录、浏览器与回环请求次数，不能把旧页面仍有历史当作恢复成功。
