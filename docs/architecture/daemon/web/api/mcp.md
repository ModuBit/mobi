# MCP 管理 API

路由入口：[`packages/daemon/src/web/routes/mcp.ts`](/packages/daemon/src/web/routes/mcp.ts)。协议由 `@mobi/shared` 的 `mcp.ts`、`mcpStatus.ts`、`mcpOAuth.ts`、`plugins.ts` 定义。

| 模块 | 职责 |
|---|---|
| [`mcpScanner.ts`](/packages/daemon/src/mcp/mcpScanner.ts) | 配置清单、同名裁决、批准态、读取诊断；编辑时精确读取目标归属层 |
| [`mcpProber.ts`](/packages/daemon/src/mcp/mcpProber.ts) | 维护各视角的当前拨测轮次、期限、配置指纹及结果 |
| [`plugins/`](/packages/daemon/src/plugins) | 从已安装登记、目录及 Mobi 自带注册读取插件定义；公开清单和拨测共用此快照 |
| [`mcpProbePolicy.ts`](/packages/daemon/src/mcp/mcpProbePolicy.ts) | 启动前验证信任、批准及组织策略；无法确认时不放行 |
| [`mcpProbeLaunch.ts`](/packages/daemon/src/mcp/mcpProbeLaunch.ts) | 从私有快照只投影本轮获准的 MCP，生成隔离配置 |
| [`mcpProbeKeeper.ts`](/packages/daemon/src/mcp/mcpProbeKeeper.ts) | 独立持有本轮 POSIX 进程组并确认回收 |
| [`mcpProbeDiagnostics.ts`](/packages/daemon/src/mcp/mcpProbeDiagnostics.ts) | 从本轮 Claude Code 私有日志提取可归因的工具跳过诊断 |
| [`headlessMcpQuery.ts`](/packages/daemon/src/mcp/headlessMcpQuery.ts) | 拨测和 OAuth 方案 D 共用的 SDK 控制通道，不提交用户消息，不等模型回帧 |
| [`mcpWriter.ts`](/packages/daemon/src/mcp/mcpWriter.ts) | 包装 `claude mcp` CLI；同进程写入串行；编辑预校验与失败恢复 |
| [`mcpOAuth.ts`](/packages/daemon/src/mcp/mcpOAuth.ts) | D/C 流程登记、顶替、取消、过期、凭据写入协调与进程回收 |
| [`oauthProbeSession.ts`](/packages/daemon/src/mcp/oauthProbeSession.ts) | SDK 授权进程与 macOS CLI login 的 PTY 适配 |
| [`mcpOperation.ts`](/packages/daemon/src/mcp/mcpOperation.ts) | 把外部异步操作接到取消信号；进程资源仍由调用方关闭 |

## 清单与拨测

- `GET /api/plugins?workspaceId=global|system|<id>` 返回当前归属的 `instances`（市场安装、目录插件或 Mobi 自带插件），供 Plugin、Skills、MCP 三页查询。实例 ID 与子项 `definitionKey` 联合定位；响应提供定义、启用意图、读取缺口和可选的展示分组，不运行 CLI 或探测连接。清单级读取缺口只返回 `incomplete: true`，不下发路径或原始诊断。
- 同一工作区的 project/local 两条市场安装登记，在插件 ID、已知版本、定义根、定义来源和启用状态一致且内容读全时，共用 `displayGroupId`。两条记录仍分别返回；此字段只用于展示，不能用于 Skill 正文读取、连接状态归因或决定启动哪个 MCP。不同定义根或版本不合组。
- 市场插件的安装登记不代表启用。适用设置层可确定、但完整插件 ID 在 `enabledPlugins` 中没有条目时，按已验证的 Claude Code 2.1.289 / 2.1.328 默认判为 `disabled`；上层设置不可读、冲突或值无效时仍可返回 `unknown`。该判定不改变安装归属，也不应用于目录或系统插件。
- `GET /api/plugins/compatibility?instanceId=...&workspaceId=global|system|<id>` 只检查当前视角下归属明确的安装（省略 `workspaceId` 为个人）。缺 ID 返回 400，视角内无该实例返回 404。成功返回 `{ incompatibility: { requiredRange, currentVersion } | null }`、`Cache-Control: no-store`。只对已定位缓存根的市场安装按需读取 `claude plugin list --json`；同视角并发复用、限制进程数量、时长及输出，不启动聊天、不拨测 MCP。只有结构化版本拒绝能按完整 ID、归属、版本、安装根与本地声明对齐时才报告。同 ID 有多条 CLI 安装记录时不归因；本地目录豁免、未知格式及读取失败都不显示提示。`null` 不等于兼容，也不影响启用意图。
- `GET /api/plugins/skill-detail?workspaceId=global|system|<id>&instanceId=...&definitionKey=...` 按需读取当前归属下已识别的 `SKILL.md`，返回 `{ body, meta }`，成功响应为 `Cache-Control: no-store`。不接受文件路径、不回退同名项、不启动 CLI 或 MCP；明确停用的插件仍可从插件详情查正文。缺安装 ID 或定义键返回 400；指定归属下无该 Skill 或正文不可读返回 404。
- `GET /api/mcp/servers?workspaceId=global|system|<id>` 返回 `{ servers, unreadableFiles?, incompletePlugins? }`。配置损坏或不可读取时保留其他层、报告跳过的文件；文件不存在不报错。
- 个人视角读 user 定义。项目视角用工作区主目录，按 `local > project > user` 裁决，只展示 local/project 行；user 定义只参与冲突判定。系统视角显示自带插件的能力及静态宿主 MCP（`mobi-core`、`mobi-apps`）；仅前者按系统默认环境自动拨测，不读取工作区或把结果写到项目视角。
- `GET /api/mcp/status?workspaceId=...[&refresh=1]`：`pending` 的 `servers` 只含本轮，可附 `previousServers` 表示同配置的上次已确认结果。新观测逐行淘汰历史；终态从不携带历史。`resolved` 另含 `probedAt`，`error` 可保留异常前已确认的行。启动前版本探针失败返回 HTTP 502。Web 在打开、切视角和回前台时读取，由 daemon 判定是否复用，仅在 `pending` 期间轮询。
- 普通行用运行时名与归属对齐，SDK 若明确报告其他来源则不回填同名行。市场插件行还带独立安装实例标识；检测结果必须明确来自 `plugin`，有歧义不归给任一实例。列表不返回插件命令、地址、headers 或原始配置，状态不返回插件连接原始错误。
- 每轮只启动一个 headless query。启动前核对工作区信任、逐服务批准与组织策略；把允许的普通 MCP 写入私有显式配置，市场插件使用私有市场索引和安装登记，目录插件使用隔离的 `skills/` 树，自带插件使用 Mobi 的默认装配。不会把原插件的 hook 或未批准兄弟服务带进本轮。macOS/Linux 经本地描述符移交私有文件，不把原始 MCP 配置放进命令行。原安全存储根沿用，凭据不复制到私有目录。市场与目录拨测只为已验证的 CLI 2.1.328 放行；已可靠读取的归档定义可以展示，但不在隔离拨测中执行。工作区归属和启用意图来自原清单，不从临时装配反推。
- Query 在同一实例重复调用 `mcpServerStatus()`。快服务先出结果；缺行不覆盖已确认状态。已连接但未返回 `tools` 时继续采样，只有明确收到 `[]` 才表示无工具。到期仍无连接结果的行记为 `undetermined`，其余已确认状态和工具保留。没有目标不启动 query。
- 同轮工具快照可以附加 `skippedTools`（`name`、`reason`，参数名不合规时可附安全的 `parameter`）。它只表示**已明确被跳过、且不在本轮可用清单**的工具；字段缺失不代表已确认无跳过。macOS/Linux 的普通 HTTP MCP 拨测仅在已验证的 Claude Code 2.1.337 上启用：该 CLI 写入本轮私有目录，daemon 在工具状态到达后、keeper 回收前限量读取，只按已获准目标名和已识别日志格式提取，不下发原始日志。未知格式、不可读或超限不影响连接状态；跳过诊断不放进 `previousServers`，也不改变失败原因。
- 缓存按视角、CLI 版本、相关配置（含插件清单）和组织策略区分。`resolved` 与 `error` 从写入终态起保鲜 60 秒，读取不续期；满 60 秒后首次状态请求才重测，没有后台定时任务。手动「重新检查」可绕过保鲜期，但同配置进行中仍复用当前轮。
- 已知配置变化不等保鲜期。项目指纹包含继承的目录信任，文件凭据只记录 `.credentials.json` 修订，不读内容；CLI 自写的运行元数据不参与。外部 Keychain 或远端状态变化通过到期回访或手动检查反映，不监听 Keychain。被撤销的轮次不得发布，发布前再次校验配置。写操作可撤销状态而不主动重测；OAuth 成功或清除授权则先撤销旧轮再重测。硬失效不保留「上次结果」。
- 同视角的下一轮等上一轮收尾；Web 服务停止时先撤销观测，再在预算内等拨测和 OAuth 各自结束。普通拨测在 macOS/Linux 由独立 keeper 启动 Claude Code 进程组。daemon 正常关停或被强杀，都会关闭 keeper 的输入写端。keeper 先给 CLI 关闭输入的机会，再对本轮进程组发 `SIGTERM`、必要时发 `SIGKILL`，并等待组退出、删除它创建的目录。回收未确认时拒绝同视角再开新轮。此机制不覆盖主动脱离该进程组的后代；Windows 仍沿用 SDK 原有关闭路径。

## 写入

| 方法 | 路径 | 行为 |
|---|---|---|
| `POST` | `/api/mcp/servers` | 表单走 `mcp add`；JSON 走 `mcp add-json` |
| `POST` | `/api/mcp/servers/:name/remove` | 删除指定归属层 |
| `POST` | `/api/mcp/servers/:name/edit` | 预校验后删除并重加；可携带 `expectedConfig` 防止旧表单覆盖新定义 |

只写 user/local；local 的 cwd 为工作区主目录，不直写 `.mcp.json`。编辑先用同一 CLI 在隔离目录验证候选与旧定义的可恢复性，再核对精确归属层。真实写入失败时，仅在目标确认空缺时恢复旧定义，不覆盖其他定义。失败用 `editRecovery` 告知恢复结果或冲突；恢复配置不等于恢复 OAuth 凭据。外部 CLI 不共享 daemon 的写锁，多步编辑不是跨进程事务。

用户级 MCP 定义成功新增、删除或实际修改后，daemon 撤销当前待命批次，等退出后补位；等价编辑、项目级写入、拨测和 MCP 服务授权不触发。已移交会话不受影响。

## OAuth

| 方法 | 路径 | 行为 |
|---|---|---|
| `POST` | `/api/mcp/servers/:name/authenticate` | D：返回 `{ authUrl, flowId }`，在同一 SDK query 保留 PKCE 状态 |
| `GET` | `/api/mcp/oauth/callback` | IdP 重定向；只此回调路径免鉴权。根据流程标识喂回对应 query，返回成功、失败或过期页 |
| `GET` / `DELETE` | `/api/mcp/oauth/flows/:flowId` | 鉴权后查询流程状态或取消；状态不包含 URL 或凭据 |
| `POST` | `/api/mcp/servers/:name/login` | C：返回 `{ loginUrl, flowId }`，目前仅 macOS |
| `POST` | `/api/mcp/servers/:name/login/pasteback` | C：按目标及 `flowId` 回填；验证真实 CLI 子进程终态 |
| `POST` | `/api/mcp/servers/:name/clear-auth` | 撤销同目标旧流程，等待已开始的凭据写入收尾后清除 |

- D/C 对同一视角与 server 名共享流程身份。流程在异步启动前登记；顶替、超时、取消均撤销旧身份并关闭其进程。总 TTL 默认 10 分钟，发起、凭据写入和 daemon 关停另有限时。生产 Web 装配成功监听后启动孤儿清扫，关停时撤销拨测和授权。
- 个人视角使用中性托管目录，项目视角使用工作区 cwd；不删除工作区目录。C 的 PTY 等到授权完成提示后补回车，实际子进程非零退出不会报成功。
- D 弹窗被拦只改为手动打开同一链接，不重新发起 C。授权完成由对应流程报告，连接结果由独立拨测报告。授权或清除成功后触发新一轮拨测；C 回填失败需换新链接。
