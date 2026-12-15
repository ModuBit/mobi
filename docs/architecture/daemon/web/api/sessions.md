# Sessions API

**文件**：
- [`packages/daemon/src/web/routes/sessions.ts`](/packages/daemon/src/web/routes/sessions.ts)
- [`packages/daemon/src/web/routes/serveFileContent.ts`](/packages/daemon/src/web/routes/serveFileContent.ts)（read-file / serve-file 共享的文件服务逻辑）

会话相关的 HTTP API，包括会话管理。工作区实体与按工作区查询会话见 [Workspaces API](./workspaces.md)。

## 路由总览

### Sessions 路由 (`/api/sessions`)

| 方法 | 路径 | 功能 | 要求 |
|------|------|------|------|
| GET | `/sessions` | 获取会话列表 | - |
| GET | `/sessions/:id` | 获取会话详情 | - |
| POST | `/sessions/spawn` | 新建会话，可在同一次创建中提交首条消息 | 工作区须属当前 namespace |
| GET | `/sessions/archived` | 归档会话全量（归档页数据源，归档时间倒序） | - |
| POST | `/sessions/:id/resume` | 恢复会话 | 未归档 |
| POST | `/sessions/:id/prewarm` | 提示 daemon 提前启动该会话 | 未归档 |
| POST | `/sessions/:id/upload` | 上传文件 | 未归档 |
| POST | `/sessions/:id/upload/delete` | 删除上传文件 | 未归档 |
| POST | `/sessions/:id/upload/replace` | 替换上传文件 | 未归档 |
| POST | `/sessions/:id/save-file` | 保存文件到会话 | 未归档 |
| POST | `/sessions/:id/abort` | 中止会话（body 可带 `stopKind`：`turn`/`turn-queue`/`turn-queue-tasks`，缺省 `turn`） | 会话活跃 |
| POST | `/sessions/:id/background-task` | 将当前会话的一条前台 Bash 或 Agent 任务转入后台 | 未归档 |
| POST | `/sessions/:id/rewind/dry-run` | rewind 预检 | 会话活跃 + 未归档 |
| POST | `/sessions/:id/rewind` | 执行 rewind | 会话活跃 + 未归档 |
| POST | `/sessions/:id/permission-mode` | 设置权限模式 | 未归档 |
| POST | `/sessions/:id/model` | 设置模型 | 未归档 |
| POST | `/sessions/:id/effort` | 设置推理档位 | 未归档 |
| POST | `/sessions/:id/fast-mode` | 设置 fastMode | 未归档 |
| PATCH | `/sessions/:id/runtime-state` | 清除 runtimeState 指定字段 | 未归档 |
| POST | `/sessions/:id/archive` | 归档会话（见「归档与保留」） | - |
| POST | `/sessions/:id/unarchive` | 取消归档（回 dormant） | - |
| PATCH | `/sessions/:id` | 重命名会话 / 归入工作区 | - |
| DELETE | `/sessions/:id` | 删除会话 | 会话非活跃 |
| GET | `/sessions/:id/slash-commands` | 获取斜杠命令 | - |
| GET | `/sessions/:id/skills` | 获取技能列表 | - |

「未归档」= 挂了 `requireWritableSession` 归档禁写闸（409 + `code: 'session_archived'`）；休眠会话可写配置（暂存 DB）。「会话活跃 + 未归档」= 归档 409 优先于 inactive 409（守卫选项 `{ requireActive: true, requireWritable: true }`）。

### GET /sessions — 获取会话列表

```json
// Response
[
    {
        "id": "sess-abc123",
        "namespace": "/Users/dev/workspace",
        "seq": 5,
        "active": true,
        "running": true,
        "runningAt": 1712000050000,
        "mode": "local",
        "metadata": {
            "sessionName": "feature-auth",
            "workingDir": "/Users/dev/workspace"
        },
        "permissionMode": "default",
        "createdAt": 1712000000000,
        "updatedAt": 1712000060000
    }
]
```

### GET /sessions/:id — 获取会话详情

```json
// Response
{
    "id": "sess-abc123",
    "namespace": "/Users/dev/workspace",
    "seq": 5,
    "active": true,
    "activeAt": 1712000060000,
    "running": true,
    "runningAt": 1712000050000,
    "mode": "local",
    "thinking": false,
    "metadata": { "sessionName": "feature-auth" },
    "runtimeState": { "model": "sonnet" },
    "permissionMode": "default"
}
```

### POST /sessions/spawn — 新建会话

支持在现有目录、工作区、模型、权限及其他启动选项之外，发送可选的 `creationId`（UUID）和 `firstMessage: { localId, content }`（用户消息块）。带首条消息必须带 `creationId`；空白创建可只带标识。旧客户端不传这两个字段仍可建会话。请求结构由 shared 的 `WebSessionSpawnRequestSchema` 统一定义。网页未获创建结果时，若用户没有改动草稿或配置，会以原请求重试；晚到的能力清单引起的默认值校正不会另建会话。

同一 namespace 下，用相同 `creationId` 和请求重试，返回已提交的会话 ID；若原会话行已在恢复时归并，则返回归并后的 ID。已提交的首消息不重发，原工作区即使已删除也能找回会话，不恢复旧绑定。首次创建指定的工作区不存在或不在当前 namespace 中，仍返回 404；空字符串 `workspaceId` 等同于未指定。带工作区的冷创建在提交前解析并冻结附加目录，主目录不存在时返回启动失败，不留会话或首消息。同一个标识不能换配置或消息，否则返回 409。会话、标识和可选首消息在同一个 SQLite 事务提交，随后由现有的 CLI 附着补投消费消息。宿主报到通知不是提交依据。不修改 SQLite 表结构。

带首条消息创建时，初始标题也随事务提交；空白创建则在第一条 Web 用户消息受理时命名。详见[首条 Web 消息与会话标题](../../sync/message-service.md#首条-web-消息与会话标题)。

### POST /sessions/:id/prewarm — 提前启动已有会话

无请求体，只通过路径传会话 ID。返回 `202` 空响应表示已收到提示，不表示进程已上线。daemon 重新核对会话状态；只尝试启动可接续的休眠会话或待激活的分叉。没有空余名额、工作目录不可用或宿主无法绑定原行时，不挤出其他会话、不创建目录或替代会话。正式发送仍独立先保存消息，再按原有路径唤醒或交给已启动的宿主。

### POST /sessions/:id/permission-mode — 设置权限模式

```json
// Request
{ "mode": "acceptEdits" }

// Response
{ "ok": true }

// Error (不支持的模式)
{ "error": "Permission mode not supported" }    // 400
```

### POST /sessions/:id/model — 设置模型

```json
// Request
{ "model": "opus" }

// Response
{ "ok": true }
```

**换模型会连带收敛 effort / fastMode**：daemon 按目标模型的能力位（`metadata.sdkMetadata.models` 的 `supportedEffortLevels` / `supportsFastMode`）把越界值改掉后再下发——当前档位不被支持时回落到该模型支持的最高档（如 `max` → `xhigh`），模型未声明 `supportsFastMode: true` 时把 `fastMode` 置 false。规则单源在 `@mobi/shared` 的 `reconcileSessionConfigForModel`，休眠会话的暂存路径同样经过它（唤醒时不会把越界值带上天）。

### PATCH /sessions/:id — 重命名 / 归入工作区

重命名（`name`）与归入工作区（`workspaceId: string | null`，null = 移回「最近」）共用一个端点，请求体至少携带一项。

```json
// Request（两个字段均可选，至少一项）
{ "name": "新名称", "workspaceId": "proj-uuid" }

// Response
{ "ok": true }

// Error
{ "error": "Invalid body: name or workspaceId is required" }   // 400
{ "error": "Workspace not found" }                             // 404（workspaceId 不存在或不属于当前 namespace）
{ "error": "Workspace access denied" }        // 403（工作区归属校验按 namespace）
{ "error": "..." }                                           // 409（rename 版本冲突）
```

注意端点**非原子**：`workspaceId` 先应用，`rename` 失败（如版本冲突 409）时归属已变更，不回滚。

### GET /sessions/:id/slash-commands — 获取斜杠命令

```json
// Response
[
    { "name": "/commit", "description": "创建提交", "argumentHint": "" },
    { "name": "/review", "description": "代码审查", "argumentHint": "" }
]
```

### POST /sessions/:id/background-task — 将一条前台任务转入后台

- 请求体只允许 `{ "toolUseId": "<工具调用 ID>" }`，ID 不能为空；形状不符或非 JSON 返回 `400`。`taskId` 不是请求参数。
- daemon 校验当前会话的 `runtimeState.foregroundTasks` 中是否有对应的、已确认的 Bash 或 Agent 任务。`200 { "backgrounded": false }` 表示未找到可操作的前台任务，或 CLI 确认它已不在前台；`true` 表示 CLI 已转入后台。
- 走会话访问和归档禁写守卫：无访问权限 `403`、会话不存在 `404`、已归档 `409`（`session_archived`）。CLI 或 RPC 故障仍返回错误，不冒充 `false`。
- 请求不会批量转后台，也不会直接改前台或后台列表；列表以 SDK 事件驱动的运行时投影为准。

### POST /sessions/:id/stop-task — 停止当前会话的后台任务

- 普通后台任务：`{ taskId }`。
- Workflow 整停：`{ taskId, workflow: { runId } }`；单停在 `workflow` 内再提供 `agentId`。`taskId` 始终是整次任务，`runId` 取自当前 `backgroundTasks`，不是工具结果中用于重跑脚本的 ID。
- `200 { ok: true }` 表示已受理。Workflow 和子代理的停止状态以 SDK 推送为准；请求体不合法返回 `400`，目标不再可操作返回 `409`。

## 归档与保留（session-retention）

会话三态：`online | dormant | archived`（`status` 字段）。归档是用户终态：休眠 + 主列表隐藏 + 禁收发；取消归档回 dormant（不自动唤醒、不恢复置顶）。

### POST /sessions/:id/archive — 归档会话

已附着或在线的会话先走休眠管线（dormancy gate 阻塞原样透出），再落 `archived`（同语句清置顶）并撤销仍在启动的宿主。尚未正式附着的宿主即使先前已 HTTP 报到，接入时也会因归档被拒绝。已归档幂等成功。

- `200 { ok: true }`
- `404 { error: 'Session not found' }` — 会话不存在（engine 判别联合 `reason: 'not-found'`）
- `409 { error, blockers: string[] }` — 前置休眠被 gate 阻塞（`reason: 'blocked'`），blockers 为逐项原因 code，web 按 `session.dormancy.blocker.*` 映射文案

### POST /sessions/:id/unarchive — 取消归档

回 dormant。`200 { ok: true }`；非归档行幂等成功；落库失败 `409`。

### GET /sessions/archived — 归档会话全量

`200 { sessions: Session[] }`（归档时间倒序）。归档页数据源，单页全量（无分页）。

### 守卫与广播语义

- 归档禁写闸 `requireWritableSession`：全部会话写端点（messages / upload / save-file / rewind / switch / 配置写 / runtime-state）对归档会话返回 `409 { error: 'Session is archived', code: 'session_archived' }`，web 按 code 映射文案
- `archive` / `unarchive` 的 `session-updated` 广播显式带 `affects: 'membership'`——改变主列表三分组成员，对端（第二标签页/设备）据此失效分组视图

## 权限模式

```mermaid
flowchart TB
    request[POST /sessions/:id/permission-mode] --> check{检查 flavor}
    check -->|不支持| err[400 Permission mode not supported]
    check -->|支持| validate{校验 mode}
    validate -->|不允许| err2[400 Invalid permission mode]
    validate -->|允许| apply[应用配置]
```

权限模式受 `flavor`（Agent 类型）限制，不同 Agent 支持不同的权限模式。

## 守卫函数

**文件**：[`packages/daemon/src/web/routes/guards.ts`](/packages/daemon/src/web/routes/guards.ts)

| 函数 | 作用 |
|------|------|
| `requireSyncEngine` | 确保 SyncEngine 可用 |
| `requireSessionFromParam` | 确保会话存在且属于当前 namespace（选项 `requireActive` / `requireWritable`：归档 409 优先于 inactive 409） |
| `requireWritableSession` | 归档禁写闸：409 + `code: 'session_archived'` 单源（挂点清单见票 11） |

## 文件访问端点

文件读取相关端点（均在 sessions.ts，需会话鉴权，cookie 同源自动带）：

| 方法 | 路径 | 功能 |
|------|------|------|
| GET | `/sessions/:id/read-file?path=<abs>` | 读单文件（绝对路径，源码/下载/媒体直连） |
| GET | `/sessions/:id/serve-file/:path{.*}` | **静态资源服务**（相对 cwd 的 path 段，HTML 预览用） |
| GET | `/sessions/:id/file-meta?path=<abs>` | 文件元信息（mime/size/etag，不下载内容） |
| GET | `/sessions/:id/list-directory?path=<abs>` | 列目录 |
| GET | `/sessions/:id/search-files?...` | 搜索文件 |

### 共享文件服务：`serveFileContent()`

**文件**：[`serveFileContent.ts`](/packages/daemon/src/web/routes/serveFileContent.ts)

从 read-file 抽出的共享逻辑，吃绝对路径输出流式响应：`readFileMeta` → 304 协商缓存 → Range(206) 解析 → 响应头 → stream 分片翻译（含客户端断开兜底）。`read-file` 与 `serve-file` 都委托给它，避免复制粘贴。

- meta 失败时分流状态码：cli stat 对不存在文件抛 ENOENT（文案含 `enoent`）→ **404**；其他错误 → 500
- `download` 选项（`?download=1`）：`read-file` 与 `serve-file` 均支持（追加 `content-disposition: attachment`）；serve-file 专供 HTML 预览的「下载」入口，避免 HTML 在 top-level 打开时脱离 sandbox 同源执行
- `extraHeaders` 选项供 `serve-file` 追加 `x-content-type-options: nosniff`

### read-file vs serve-file 分工

两者共享 `serveFileContent()`，但**端点分离**——安全边界与路径语义不同：

| | read-file | serve-file |
|---|---|---|
| 路径形式 | query `path`（绝对路径） | path 段 `:path{.*}`（相对 cwd） |
| 安全边界 | homeDir + 黑名单（浏览查看） | **严格 cwd 内**（`isWithinDir`，可执行站点） |
| 相对路径基准 | 无（单文件） | 天然（浏览器按 URL 层级解析，供 HTML 引用 `./css`/`./js`/`./img`） |
| `download` 选项 | 有 | 有（`?download=1`） |
| `nosniff` | — | **必加**（通用静态端点防 MIME 嗅探） |

**为何不合并**：安全边界根本不同（homeDir 宽松浏览 vs cwd 严格站点），合并会牵动 web 端多个 read-file 调用点（ImageContentView / MediaContentView / PdfContentView / useFileContent / FileDownloadPrompt）做破坏性改动且收益为零。正确复用层次：**端点分（职责与安全边界不同），实现合（共享 serveFileContent）**。

### serve-file 路径安全

- `relPath` 经 `:path{.*}` 命名通配捕获（hono 4.12 的 `/*` splat `param('*')` 取不到值，须用命名通配）
- `resolve(cwd, relPath)` 后用 `isWithinDir(absPath, cwd)` 校验，越界 → **403**
- **前导 `/` 绝对路径注入**（`serve-file//etc/passwd`）会被 `resolve` 重置为绝对路径 → 越界 403。这是真实可达的越界向量（`..` 在 URL 层已被浏览器/hono 规范化，到不了端点）
- cwd 未知（`session.metadata.path` 缺失）→ 500
