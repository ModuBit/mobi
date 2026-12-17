# session

会话宿主：与 Claude Code 会话进程共处的一切——claude/（remote 主循环、SDK 消息装配、rewind/compact/output style 等 utils）、agent/（会话工厂与生命周期）、api/apiSession（CLI↔hub 会话通道）、mcp/（会话侧 MCP 工具族与进程内 transport 装配）、modules/{sandbox,watcher} 与 common/{permission,remote,session,idleTimer}、webtools/server（web 工具 server 组装，registry 在 node-core）。local 模式已退场（ADR 0013）。web 终端 pty（TerminalManager）19 票起归 daemon 包。

依赖方向：只依赖 `@mobi/node-core` 与 `@mobi/shared`，禁止依赖 daemon / cli / web（daemon ⟂ session）。

## 关键入口

- `src/claude/runClaude.ts` — 会话进程主入口（cli `commands/claude.ts` 经 `@mobi/session/claude/runClaude` 动态 import）
- `src/claude/utils/crossSessionDelivery.ts` — 原生 SendMessage 发送端通知：按 SDK hook 的 prompt ID 对账原生记录，确认系统来源后才上报状态
- `src/api/apiSession.ts` — CLI↔hub 会话通道（ApiSessionClient.create）
- `src/api/temporarySecrets.ts` / `src/mcp/temporarySecretTools.ts` — 临时敏感信息的原工具等待与元数据回执；明文不经会话通道
- `src/modules/sandbox/sandboxSecretsRun.ts` — 聊天 `!` 命令在原沙箱中的专用管道交付
- `src/mcp/mobiAppsServer.ts` / `mobiCoreServer.ts` — 会话侧 MCP 工具族

## 测试

- 框架：vitest
- 运行：`bun run test:session`（根目录）
- tests 不入 tsc program（tsconfig 只 include src，与 cli 时代语义一致）

## 编码规范

→ [docs/conventions/](../../docs/conventions/)（14 票文档路径同步）
