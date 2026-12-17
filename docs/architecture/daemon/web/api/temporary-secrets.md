# 临时敏感信息

[设置与申请路由](/packages/daemon/src/web/routes/temporarySecrets.ts)只允许已登录的同源浏览器。修改请求要求浏览器的 `Origin` 和 `Sec-Fetch-Site`；远程填写使用配置的 HTTPS `publicUrl`，本机 HTTP 仅准同源 loopback。反向代理必须保留原始 `Origin`，并负责从浏览器到 TLS 终止点的加密，不要记录请求体。开发环境可用本机 HTTP；使用 `dev:https` 时将 daemon 的 `publicUrl` 配成浏览器访问的 HTTPS Origin。

| 方法与路径 | 用途 |
| --- | --- |
| `GET /api/temporary-secrets` | `{ entries, serverNow }`；条目只有 `name`、`expiresAt`（毫秒时间戳） |
| `POST /api/temporary-secrets` | `{ intent: 'create' 或 'replace', name, value }`；回 `{ entry, serverNow }`，同名新增为 `409`，替换不存在为 `404` |
| `DELETE /api/temporary-secrets/:name` | 移除值；`204` 或 `404` |
| `GET /api/temporary-secrets/requests` | `{ requests, serverNow }`；只列当前认证会话范围内 `id`、`sessionId`、`name`、`purpose`、`deadline` |
| `POST /api/temporary-secrets/requests/:id` | `{ action: 'submit', value }` 或 `{ action: 'deny' }`；`204` 办理成功，`409` 已处理或失效，`503` 暂不能确认，允许重试 |

名称匹配 `[a-z][a-z0-9-]{0,63}`；非空 UTF-8 文本不超过 16 KiB、不含 NUL。所有回执都不含原文，并禁止缓存。值按实例所属用户存在 daemon 内存，自新增或替换起 8 小时，读取不续期。申请独立计时 10 分钟；办理前确认原宿主上的原工具仍在等待。SSE `temporary-secret-requests-changed` 只指明哪个会话的待办发生变化；浏览器接收后重拉元数据，系统推送只使用通用提醒和跳转位置。

从申请卡提交时，先确认该申请的原工具仍在等待。若设置页已抢先保存同名且仍有效的值，则用现有值办结，不覆盖、不延长有效期；否则写入本次提交的值并办结。两条写入路径共用同名等待的推进规则，都不等待其他宿主确认；短断线的原调用可在原截止前按原 ID 补查，已办结、取消或超时的申请不会复活。

`mobi-core` 的 `request_secret` 和 `list_secrets` 通过宿主 Socket.IO 上的 `temporary-secret` 事件发送元数据，不通过普通权限请求的答案。完成只唤醒原工具调用。daemon 重启则中断旧申请、清掉原值。

原文只通过单独的[本机交付通道](/packages/daemon/src/temporarySecrets/delivery.ts)交给可验证的命令进程。daemon 从 Unix socket 的内核凭据认出请求进程，核对已登记的宿主及进程关系，再签发绑定当前连接及批次的一次性许可。磁盘上的宿主登记只记录 daemon 自己启动过的 PID 和内核启动指纹，用来识别 daemon 重启后仍存活的宿主；不保存值、申请或许可。通用 CLI token、请求来源、会话 ID 和引用名都不是明文读取权限。无交付能力的平台拒绝保存或办理。当前实现的内核凭据适配为 macOS 和 Linux；Linux 未完成端到端验证。

`MOBI_HOME` 下的套接字地址超出平台长度上限时，daemon 和本机客户端改用同一可信 `/tmp` 下的私有短地址，宿主登记仍留在原目录。Linux 登记指纹同时包含系统启动 ID 和进程启动 tick；拒绝跨系统启动和旧版仅含 tick 的登记。升级后仍在运行且只有旧格式登记的 Linux 宿主，须重新启动对应会话宿主才能取值。

命令用法和沙箱行为见 [`mobi secrets run`](../../../cli/commands/secrets/README.md)。
