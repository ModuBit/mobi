---
name: mcp-page-verify
description: MCP 管理页 E2E：假 needs-auth server 造法（自包含 OAuth 拓扑）/ D→C 降级链路探针 / needs-auth vs failed 判定差异
metadata:
  type: recipe
  last_verified: 2026-11-23
---

# MCP 管理页验证

## 假 needs-auth server 造法（核心 know-how）

CLI 拨测对 HTTP MCP 端点的状态判定链（实测，决定假 server 怎么造）：

| 拓扑 | 拨测结果 |
|---|---|
| 连接拒绝（死端口） | `failed`（ECONNREFUSED） |
| 401 挑战 → 发现链死端口 | `failed`（ECONNREFUSED——发现失败也算连接失败） |
| 401 挑战 + metadata 无 `registration_endpoint` | `failed`（`Incompatible auth server: does not support dynamic client registration`——CLI 要求 RFC 7591 DCR） |
| 401 挑战 + 自包含 OAuth 拓扑 + `/register` 500 | **`needs-auth`** ✅（发现+兼容判定通过，注册推迟到授权时） |

自包含拓扑脚本（`/tmp/e2e-fake-mcp-401.ts` 模板，单端口 9101）：
- MCP 端点一律 401 + `WWW-Authenticate: Bearer resource_metadata="http://127.0.0.1:9101/.well-known/oauth-protected-resource"`
- `/.well-known/oauth-protected-resource` → `{ resource, authorization_servers: [SELF] }`
- `/.well-known/oauth-authorization-server` → 合法 metadata（`issuer`/`authorization_endpoint`/`token_endpoint`/`registration_endpoint` + supported 数组）
- `/authorize`、`/register` → 500：方案 D authenticate 推进到注册/授权步即 reject → daemon 502 → web 自动降级方案 C；方案 C `claude mcp login --no-browser` 拿不到 URL 挂起 → daemon `loginUrlTimeoutMs`(30s) 兜底杀进程 → 弹窗 startError「读取授权 URL 超时（30000ms）」

## D→C 降级链路探针（授权会话 module 真机验证）

点 needs-auth 行的「授权」钮后时间线（合成 click 足够，无手势语义）：
1. ~500ms 内「手动授权」弹窗自动打开（降级提示文案）+ 行钮转「授权中…」
2. 弹窗打开即发起 login-start（无需用户再点）→ 失败后 30s 超时错误呈现
3. `loginUrl=null` 时粘贴框与提交钮 disabled（纯呈现守卫）

## 单轮拨测验证

- 用 `CLAUDE_CONFIG_DIR` 指向临时配置目录，再走 `e2e-bootstrap.sh`。stdio 夹具启动时记录自己的 PID 和父 PID，收到 `initialize` 后等 7 秒再响应，随后正常响应 `tools/list`。不用个人真实配置。
- 进入 MCP 管理页：先见「拨测中」，再见「已连接」，且日志只增加一条启动记录。点个人页「重新检测」后再增加一条，仍能到「已连接」。只看徽标不能证明没有重复启动。
- 切到系统 tab 点「刷新清单」：DevTools 网络面板只新增 `/api/mcp/servers`，不新增 `/api/mcp/status`；系统行不显示拨测徽标。

## 页面结构坑

- **动作钮定位**：行元素 `ManageRow[data-mcp-name]` 与展开详情区是**兄弟节点**——`querySelector('[data-mcp-name="x"] [data-testid=...]')` 找不到编辑/删除；要从 `row.parentElement` 里找
- **写操作看展开详情和 scope**：`needs-auth` 不会移除可写行的编辑/删除；操作区在展开详情中，不是行元素的子节点。
- **授权钮只在 `status === 'needs-auth'` 出现**（McpServerRow），failed 态没有
- 行钮 label 切换的 LabelPhase exit 动画期新旧文本并存（`textContent` 拼接两段），断言用 `within` 精确匹配

## 表单校验文案

名称非法（如 `a b!`）提交 → 错误文案为中文翻译（key 路由生效）；en locale 与 CLI stderr 逐字一致由 locale parity 测试锁定
