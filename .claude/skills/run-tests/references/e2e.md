# E2E 测试指南

> **操作 recipe 与踩坑记录已迁至 `../memory/`**（每次 E2E 前先读 `memory/MEMORY.md`，照已知 recipe 走）。本文件只保留**稳定的原则、流程与命令参考**——不重复 memory 的内容，避免两处失同步。

## 核心原则

**E2E 测试 = 模拟真实用户行为。所有操作必须通过浏览器完成。**

禁止的行为：
- ❌ 用 curl/脚本直接调 daemon API 创建会话、注入数据
- ❌ 用 `evaluate_script` 修改前端状态或 localStorage
- ❌ 跳过浏览器 UI，绕过正常用户操作流程
- ❌ 把调试排错当成 E2E 测试（数据没出现时应该排查代码，不是注入数据）

正确的行为：
- ✅ 通过浏览器 UI 登录、创建会话、发送消息
- ✅ 等待真实响应，验证页面上的实际渲染结果
- ✅ 用 `take_snapshot` / `take_screenshot` 观察页面状态
- ✅ 遇到数据缺失时，回到代码排查问题，修复后重新走完整用户流程

## 什么时候需要 E2E

由 [run-tests 验收档位与执行流程](../SKILL.md#验收档位)决定。轻量档只走一次相关主路径；标准档的页面走查和交互验收也以该处为准。本页只说明环境、操作与清理。

## 1. 环境准备

可以复用本次验证可用、归属明确的隔离环境；不要复用生产或删掉其他会话的测试环境。没有可复用环境时，确认端口和数据目录归属后用脚本清理本轮残留并启动（**禁止手动 `nohup bun run dev` / `kill`**）：

```bash
bash .claude/skills/run-tests/scripts/e2e-cleanup.sh
nohup bash .claude/skills/run-tests/scripts/e2e-bootstrap.sh >/dev/null 2>&1 &
```

就绪判断：轮询 `~/.mobi-e2e/ready.flag`（**不要等脚本退出 / stdout echo**，bootstrap 常驻 `wait` 不退出）：

```bash
for i in $(seq 1 30); do test -f ~/.mobi-e2e/ready.flag && echo "READY" && break; sleep 2; done
```

超时（~60s）无 ready.flag → 启动失败，查日志 `~/.mobi-e2e/logs/`（daemon.log 等；历史 -hub.log / -runner.log 归并 daemon 桶）。

> 启动细节、profile 检查、端口隔离表、故障恢复、常见误判 → 见 `memory/env-bootstrap.md`

## 2. 浏览器操作

只用 Chrome DevTools MCP 工具操作浏览器（不要用 `analyze_image` 等访问 localhost）。

> 连接 / 复用 / 僵尸进程清理 → 见 `memory/browser-connect.md`
> 登录、创建会话、对话验证、输入框操作 → 见 `memory/` 对应文件

## 3. 清理

验证完成后：

1. `list_pages` 找到本轮新开的测试页 → `close_page` 关闭；复用的页面按原用途留存。
2. 只清理由本轮启动且确认归属的环境；默认 profile 用 `bash .claude/skills/run-tests/scripts/e2e-cleanup.sh`，复用或他人正在使用的环境不清。

## 自动化 E2E 脚本（无浏览器）

部分特性有可重复的自动化脚本（环境已 bootstrap 后一键跑，无需浏览器）：

- 记忆主线：`bash .claude/skills/run-tests/scripts/e2e-memory.sh`（fake 服务桩四场景；recipe 见 `memory/memory-verify.md`）
- 可用性冒烟：`.claude/skills/run-tests/scripts/smoke.sh`（见 SKILL.md「可用性门」）
- 临时敏感信息（macOS API 集成，不需预启环境）：`bun .claude/skills/run-tests/scripts/e2e-temporary-secrets.mjs` 验证真实聊天 `!` 的注入、沙箱与停止；加 `delivery` 单独检查整批取值与 daemon 重启。脚本自建隔离 daemon、临时 HOME 和回环模型桩，不使用真实值或线上模型。

## 配置

E2E profile 配置位于 `~/.mobi/profiles/e2e.env`，定义了端口、数据目录和 API Token（`e2e-test-token-mobi`）。token 用途与诊断命令见 `memory/pitfalls-general.md`。
