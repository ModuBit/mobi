# daemon

单机 daemon 在同一进程内提供 Web、Socket.IO、SQLite、SSE 与推送；会话 spawn、worktree 等由 `LocalExecutor` 所在的执行层承载。会话子进程经宿主通道（loopback-only 独立 listener，`/cli` socket + `/cli/*` HTTP，默认端口 = 主端口 + 10000）回连本进程。

依赖方向：只依赖 `@mobi/node-core` 与 `@mobi/shared`，禁止依赖 session / cli / web。

## 关键入口

- `src/daemonEntry.ts` — daemon 唯一入口（cli `commands/daemon.ts` 的 `start-sync` 经 `@mobi/daemon/daemonEntry` 动态 import 启动）：主端口 + 宿主通道双 listener 装配 + 同进程 runner 编排 + 写 `daemon.state.json`
- `src/server.ts` — 双 listener（主端口 Web + 宿主通道）装配
- `src/sync/initialSessionTitle.ts` — Web 首发命名规则，带首条消息创建与空白创建后发送共用
- `src/executor/` — 同进程执行器（spawn 管线 / controlServer / worktree / spawnDedup / doctor）
- `src/plugins/` — 插件只读定义清单：市场安装、技能目录和 Mobi 自带注册；插件、技能和 MCP 管理页共用，拨测只读取本轮私有快照。`pluginCompatibility.ts` 只在插件详情按需归因 Claude Code 版本拒绝，不改变清单或启用意图
- `src/skills/skillRemoval.ts` — 仅卸载选定作用域的 Claude Code 技能条目：链接只卸链接，保留共享源、其他 agent 条目和安装登记；共享技能根拒绝卸载
- `src/mcp/` — MCP 管理域：配置扫描、同轮逐行状态与工具跳过诊断、启动准入与进程回收、CLI 写面、OAuth 方案 D/C；见 [MCP 管理 API](../../docs/architecture/daemon/web/api/mcp.md)
- `src/temporarySecrets/` — 进程内临时敏感值、申请和内核身份验证；[Web 与本机交付契约](../../docs/architecture/daemon/web/api/temporary-secrets.md)
- `scripts/generate-embedded-web-assets.ts` — web 静态资产嵌入生成（build:exe 调）

## 测试

双运行器（`test` 脚本串联两者）：

- `tests/server/` — bun 内置运行器（原 hub 包测试，`--parallel`；602 起目录名定稿）
- `tests/executor/` 及其余 — vitest

运行：`bun run test:daemon`（根目录）。

## 编码规范

→ [docs/conventions/](../../docs/conventions/)（hub 侧见 [daemon.md](../../docs/conventions/daemon.md)）
