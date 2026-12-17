# WebServer 架构

**文件**: [`packages/daemon/src/web/server.ts`](/packages/daemon/src/web/server.ts)

HTTP 服务器，使用 Hono 框架。

## 路由结构

路由按客户端分类：

| 路由前缀 | 客户端 | 认证方式 | 用途 |
|---------|--------|---------|------|
| `/cli/*` | CLI | Access Token | CLI 初始化、查询（Session CRUD） |
| `/api/*` | Web | JWT | Web 端操作（会话管理、消息、权限、Git 等） |

详细端点：

| 路径 | 认证 | 说明 |
|------|------|------|
| `/health` | 无 | 健康检查 |
| `/socket.io/*` | [按命名空间](./auth.md) | Socket.IO（见下方说明） |
| `/api/auth/*` | 无 | [登录、验证](./auth.md) |
| `/cli/*` | [Access Token](./auth.md) | [CLI 专用 API](./cli/cli.md) |
| `/api/events` | [JWT](./auth.md) | [SSE 事件推送](./api/sse-events.md) |
| `/api/sessions/*` | [JWT](./auth.md) | [会话管理](./api/sessions.md) |
| `/api/workspaces/*` | [JWT](./auth.md) | [工作区管理](./api/workspaces.md) |
| `/manifest.webmanifest` | 无 | PWA Manifest |
| `/api/messages/*` | [JWT](./auth.md) | [消息管理](./api/messages.md) |
| `/api/permissions/*` | [JWT](./auth.md) | [权限操作](./api/permissions.md) |
| `/api/temporary-secrets/*` | 同源登录 Cookie | [临时敏感信息与申请](./api/temporary-secrets.md)，不提供明文读取 |
| `/api/files/*`、`/api/web-tools` | [JWT](./auth.md) | [宿主文件域](./api/web-tools.md)与 Web 工具配置 |
| `/api/git/*` | [JWT](./auth.md) | [Git 与文件操作](./api/git.md) |
| `/api/push/*` | [JWT](./auth.md) | [推送订阅](./api/push.md) |
| `/api/mcp/*` | [JWT](./auth.md)（回调端点免鉴权） | [MCP 管理](./api/mcp.md) |
| `/api/plugins`、`/api/plugins/skill-detail` | [JWT](./auth.md) | [插件定义清单与 Skill 只读正文](./api/mcp.md#清单与拨测) |
| `/*` | - | 静态资源（Web UI） |

## 路由注册顺序

```mermaid
flowchart TB
    request[请求] --> match{路径匹配}

    match -->|/health| health[健康检查]
    match -->|/socket.io/*| socketio[Socket.IO 引擎]
    match -->|/api/auth/*| auth[认证路由]
    match -->|/cli/*| cli_auth[Access Token 认证]
    cli_auth --> cli{CLI 子路由}
    cli -->|/cli/sessions| cli_sess[会话 CRUD]

    match -->|/api/*| jwt[JWT 认证中间件]
    jwt --> submatch{子路由}
    submatch -->|/api/events| sse[SSE]
    submatch -->|/api/sessions| sessions[会话]
    submatch -->|/api/workspaces| workspaces[工作区]
    submatch -->|/api/messages| messages[消息]
    submatch -->|/api/permissions| permissions[权限]
    submatch -->|/api/temporary-secrets| temporarySecrets[临时敏感信息]
    submatch -->|/api/files| files[文件域]
    submatch -->|/api/git| git[Git]
    submatch -->|/api/push| push[推送]
    submatch -->|/api/mcp| mcp[MCP 管理]

    match -->|/manifest.webmanifest| manifest[PWA Manifest]
    match -->|其他| static[静态资源]
```

## 两个核心函数

| 函数 | 作用 |
|------|------|
| `createWebApp()` | 创建 Hono 应用，配置路由；可选第二参 `WebAppAssembly`（如 `onMcpOAuthLifecycle` 出口——测试装配不传即不触发） |
| `startWebServer()` | 启动服务器，分发请求；装配期显式调用 MCP OAuth 生命周期 `start()`（孤儿 probe 清扫） |

## 请求分发逻辑

```mermaid
flowchart LR
    request[请求] --> path{路径判断}
    path -->|/socket.io/*| socketio[Socket.IO 引擎]
    path -->|其他| hono[Hono 应用]
```

## 静态资源

两种模式：
1. **开发模式**：从 `web/dist` 目录读取
2. **编译模式**：从内嵌资源读取

## Socket.IO 命名空间

| 命名空间 | 认证 | 使用者 |
|----------|------|--------|
| `/cli` | Access Token | CLI 客户端 |
| `/terminal` | JWT | Web 终端 |

认证逻辑在 [`packages/daemon/src/socket/server.ts`](/packages/daemon/src/socket/server.ts)，通过 Socket.IO 中间件实现。
