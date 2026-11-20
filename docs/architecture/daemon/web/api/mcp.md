# MCP 管理 API

**文件**: [`packages/daemon/src/web/routes/mcp.ts`](/packages/daemon/src/web/routes/mcp.ts)

MCP server 的管理面：配置清单（读面）、拨测状态（状态面）、增删改（写面）、OAuth 授权（授权面）。协议单源在 [`@mobi/shared`](/packages/shared/src/mcp.ts)（清单 + 写面请求）与 [`mcpStatus.ts`](/packages/shared/src/mcpStatus.ts)（状态三相）；域实现按票拆分：

| 模块 | 职责 |
|------|------|
| [`mcp/mcpScanner.ts`](/packages/daemon/src/mcp/mcpScanner.ts) | 读面扫描：三档来源合并，同名冲突 local > project > user 取生效定义 + 冲突标记；批准态（approved/rejected/pending）全仓唯一判定点 |
| [`mcp/mcpProber.ts`](/packages/daemon/src/mcp/mcpProber.ts) | 拨测：一次性 headless SDK query，在流开启期首个模型回帧处就地采样 `mcpServerStatus`（流读完再调必得 Query closed）；缓存键 = CLI 版本 + 三档文件内容指纹 |
| [`mcp/mcpWriter.ts`](/packages/daemon/src/mcp/mcpWriter.ts) | 写面编排：一律包装 `claude mcp` CLI 不直写 CC 文件；edit = remove + re-add（CC 官方语义，清除已存 OAuth 授权），校验先于 remove fail-fast |
| [`mcp/mcpOAuth.ts`](/packages/daemon/src/mcp/mcpOAuth.ts) | OAuth 流生命周期：pending 流注册表（expiring-registry）、TTL 10min、同 server 顶替杀旧、60s sweep 兜底；构造纯函数，孤儿清扫经显式 `start()`（daemon web 装配期调用） |
| [`mcp/oauthProbeSession.ts`](/packages/daemon/src/mcp/oauthProbeSession.ts) | 长驻 probe 会话 + 方案 C 兜底（`claude mcp login --no-browser` 的 PTY 包装，Authed 后须补回车才落盘 token） |
| [`mcp/mcpDeps.ts`](/packages/daemon/src/mcp/mcpDeps.ts) | 依赖注入形状（cliRunner / prober / spawnSession 等各有生产 + 测试双 adapter） |

## 端点

| 方法 | 路径 | 说明 |
|------|------|------|
| `GET` | `/api/mcp/servers?workspaceId=global\|<id>` | 配置清单（尾部恒量追加系统名单 mobi-core / mobi-apps） |
| `GET` | `/api/mcp/status?workspaceId=...[&refresh=1]` | 拨测状态（三相协议，前端轮询） |
| `POST` | `/api/mcp/servers` | 新增（mode=form 走 `mcp add`；mode=json 走 `mcp add-json`） |
| `POST` | `/api/mcp/servers/:name/remove` | 删除 |
| `POST` | `/api/mcp/servers/:name/edit` | 编辑（remove + re-add） |
| `POST` | `/api/mcp/servers/:name/authenticate` | OAuth 发起（方案 D）：spawn 长驻 probe 会话 + `mcpAuthenticate`，redirectUri = 本 daemon 回调 URL 含 flow 键 |
| `GET` | `/api/mcp/oauth/callback` | IdP 302 落点（**免鉴权**——浏览器重定向，凭据 = flow UUID；命中喂回同一会话，未命中 200 过期页不 500） |
| `POST` | `/api/mcp/servers/:name/login`、`/login/pasteback` | 方案 C 兜底：`claude mcp login --no-browser` + paste-back |
| `POST` | `/api/mcp/servers/:name/clear-auth` | 清除授权（`mcpClearAuth` logout 语义） |

错误翻译规则：validate 失败 → 400，CLI/SDK 失败 → 502（message 透传 stderr 原文）。OAuth 四端点的同款骨架由 `postAuthAction` helper 单源收口。

## scope 视角与写面 cwd

- `global` 视角只扫 user scope；workspace 视角扫该 workspace 的 project + local + user 三层（扫描根 = 主 folder）
- 写面 scope 只有 user / local（`.mcp.json` 是 repo 文件，mobi 不直写 project 档）；local 落盘 cwd = 目标 workspace 主目录（CLI 把 local 定义落到 `projects[cwd]`），user scope cwd 无关
- server 名校验（charset + 保留名黑名单）单源在 shared `validateMcpServerName`，daemon 写面与 web 表单两端共用

## 拨测状态三相

```json
{ "phase": "pending" }
{ "phase": "resolved", "probedAt": 1700000000000, "servers": [{ "name": "x", "scope": "user", "status": "connected", "tools": [] }] }
{ "phase": "error", "error": "..." }
```

五态（SDK `McpServerStatus.status` 原样透传）：`connected / failed / needs-auth / pending / disabled`。缓存直至配置指纹变化或 `refresh=1` 强制重拨，无自动轮询；管理页无「重连」按钮（pending #132）。

## OAuth 流生命周期

- 发起与喂回必须**同一 query 实例**（PKCE code_verifier 在该 CLI 进程内存）——probe 会话常驻至流终结
- pending 流 TTL 10min：expiresAt 惰性判定为主 + 单发 timer 驱动 + 60s sweep 兜底（`recurringTask` 原语）；到期 = 杀 probe + 清托管目录
- 同 server 重发顶替杀旧流（旧 verifier 随进程亡）
- daemon 重启孤儿回收三防线：管道断裂自退（stdin EOF ~2s）+ pidfile + `ppid==1` 判定按 pid 精确杀（防误杀并存 daemon）；清扫时机在 `startWebServer` 装配期显式 `start()`
- 托管目录：global 视角用 node-core `managedProbeDir` 原语的共享托管区（区根永不删，子目录 dispose）；workspace 视角用用户 cwd（原语 unmanaged 形态，无删除入口）
