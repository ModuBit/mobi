/*
 * Copyright Maner·Fan
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * MCP 管理路由（mcp-mgmt 票 01 读面 + 票 02 状态面 + 票 04 写面）。
 *
 * - GET /api/mcp/servers?workspaceId=global|<id>：配置清单。global 只扫 user scope；
 *   项目视角扫该 workspace 的 project + local + user 三层（同名 local > project > user
 *   取生效定义 + 冲突标记）。清单尾部恒量追加系统名单（mobi-core / mobi-apps，
 *   scope=system 静态只读），web 按 scope 分 tab 消费同一响应。
 * - GET /api/mcp/status?workspaceId=...[&refresh=1]：拨测状态（票 02）。缓存键 =
 *   claude CLI 版本 + 三档文件内容指纹；冷启动 / 重拨中返回 pending（前端轮询），
 *   refresh=1 无视缓存强制重拨，无自动轮询；管理页无「重连」按钮（归 pending #132）。
 * - POST /api/mcp/servers、/servers/<name>/remove、/servers/<name>/edit：写面（票 04），
 *   一律包装 `claude mcp` CLI 不直写 CC 文件（继承 CLI 校验/原子写/OAuth 注册清理语义）。
 *   cwd 语义：local scope = 目标 workspace 主目录（CLI 把 local 定义落到 projects[cwd]）；
 *   user scope = `--scope user`，cwd 无关。成功/失败都触发清单重扫并随响应下发（CLI 无
 *   真事务，错误不静默）；拨测缓存靠配置指纹变化自然失效，此处不显式清缓存（票 02 语义）。
 * - OAuth 授权面（票 08）：POST /servers/<name>/authenticate 发起（spawn 长驻 probe
 *   会话 + mcpAuthenticate，redirectUri = 本 daemon 回调 URL 含 flow 键）；GET
 *   /oauth/callback 是 IdP 302 落点（无鉴权——浏览器重定向，凭据 = flow UUID；命中
 *   喂回同一会话 + 状态重拨，未命中 200 过期页）；POST /servers/<name>/login +
 *   /login/pasteback 是方案 C 兜底（`claude mcp login --no-browser` + paste-back）；
 *   POST /servers/<name>/clear-auth 清除授权（mcpClearAuth logout 语义）。
 *
 * workspaceId 解析与 skills 路由的 resolveScope 同规则（primary folder 为扫描根），
 * mcp 域不引 skills 域模块，本地同语义实现。
 */
import { Hono, type Context } from 'hono'
import {
    MCP_SCOPE_GLOBAL,
    McpAuthenticateRequestSchema,
    McpLoginPastebackRequestSchema,
    McpServerCreateRequestSchema,
    McpServerEditRequestSchema,
    McpServerRemoveRequestSchema,
    type McpWriteScope,
} from '@mobi/shared'
import type { SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'
import { requireSyncEngine } from './guards'
import { configuration } from '../../configuration'
import { defaultMcpScanRoots, listGlobalMcpServers, listWorkspaceMcpServers, type McpScanRoots } from '../../mcp/mcpScanner'
import { createMcpStatusService, type McpProbeView } from '../../mcp/mcpProber'
import { createMcpOAuthService } from '../../mcp/mcpOAuth'
import { addMcpServer, editMcpServer, removeMcpServer, type McpWriteOutcome } from '../../mcp/mcpWriter'
import type { McpDeps } from '../../mcp/mcpDeps'

/** IdP 回调落页（200 HTML，browser 直读）：成功 / 喂回失败 / 已过期三档文案 */
const OAUTH_CALLBACK_SUCCESS_HTML = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>授权成功</title></head><body style="font-family:system-ui,-apple-system,sans-serif;text-align:center;padding-top:18vh"><h2>✅ 授权成功</h2><p>请回到 mobi 查看连接状态，页面稍候会自动刷新。</p></body></html>'
const OAUTH_CALLBACK_FAILED_HTML = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>授权失败</title></head><body style="font-family:system-ui,-apple-system,sans-serif;text-align:center;padding-top:18vh"><h2>⚠️ 授权失败</h2><p>授权交换未完成，请回 mobi 重新发起授权。</p></body></html>'
const OAUTH_CALLBACK_EXPIRED_HTML = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>授权请求已过期</title></head><body style="font-family:system-ui,-apple-system,sans-serif;text-align:center;padding-top:18vh"><h2>⏳ 授权请求已过期</h2><p>请回 mobi 重试。</p></body></html>'

export function createMcpRoutes(
    getSyncEngine: () => SyncEngine | null,
    deps: McpDeps = {},
): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()
    const scanRoots = (): McpScanRoots => deps.scanRoots ?? defaultMcpScanRoots()
    const statusService = createMcpStatusService({
        roots: deps.scanRoots,
        prober: deps.status?.prober,
        versionProber: deps.status?.versionProber,
    })

    /**
     * OAuth 流服务（票 08）：状态重拨出口缺省接线 statusService refresh（回调成功 /
     * clearAuth 后清拨测缓存强制重拨——token 落 Keychain 不改配置指纹，必须显式触发）；
     * 回调基址缺省 = configuration.publicUrl（IdP 302 的落点须是用户浏览器可达的地址）。
     */
    const oauthService = createMcpOAuthService({
        ...deps.oauth,
        callbackBaseUrl: deps.oauth?.callbackBaseUrl ?? (() => configuration.publicUrl),
        refreshStatus: deps.oauth?.refreshStatus ?? (view => {
            void statusService.getStatus(view, { refresh: true }).catch(() => {})
        }),
    })

    /**
     * workspaceId → 视角（global 哨兵直通；workspace 取 primary folder 优先回退首个，
     * 404/400 语义同前）。两个 GET 共用同一解析，清单与拨测视角恒一致。
     */
    function resolveView(c: Context<WebAppEnv>, engine: SyncEngine, workspaceId: string): McpProbeView | Response {
        if (workspaceId === MCP_SCOPE_GLOBAL) return { kind: 'global' }
        const workspace = engine.getWorkspace(workspaceId)
        if (!workspace) return c.json({ error: 'Workspace not found' }, 404)
        const primary = workspace.folders.find(f => f.primary) ?? workspace.folders[0]
        if (!primary) return c.json({ error: 'Workspace has no folder' }, 400)
        return { kind: 'workspace', path: primary.path }
    }

    app.get('/mcp/servers', (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine

        const workspaceId = c.req.query('workspaceId') ?? MCP_SCOPE_GLOBAL
        const view = resolveView(c, engine, workspaceId)
        if (view instanceof Response) return view
        const servers = view.kind === 'global'
            ? listGlobalMcpServers(scanRoots())
            : listWorkspaceMcpServers(scanRoots(), view.path)
        return c.json({ servers })
    })

    app.get('/mcp/status', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine

        const workspaceId = c.req.query('workspaceId') ?? MCP_SCOPE_GLOBAL
        const view = resolveView(c, engine, workspaceId)
        if (view instanceof Response) return view

        // 轮询读路径先判过期（票 08）：web 在授权等待期高频轮询 status，顺手回收
        // 越过 TTL 的 pending 流（主回收靠回调/顶替读路径与 sweep，此处是第三入口）
        oauthService.reapExpired()

        try {
            return c.json(await statusService.getStatus(view, { refresh: c.req.query('refresh') === '1' }))
        } catch (error) {
            // 版本探针失败等启动期异常：明确报错不伪装 pending（同 bundled 名单 502 语义）
            return c.json({ error: error instanceof Error ? error.message : String(error) }, 502)
        }
    })

    // ── 写面（票 04）：add / remove / edit（= remove + re-add 编排，见 mcpWriter） ──

    /**
     * 写目标定位：user scope cwd 无关（undefined）；local scope 解析 body 里的
     * workspaceId 为主目录（404/400 同读面翻译；global 哨兵落 local 属无效请求）。
     * 返回的 path 同时是 CLI cwd 与项目视角扫描根。
     */
    const locateWriteTarget = (c: Context<WebAppEnv>, engine: SyncEngine, scope: McpWriteScope, workspaceId?: string): string | undefined | Response => {
        if (scope === 'user') return undefined
        // 缺 workspaceId 是输入缺失（400），先于「id 不存在」（404）判定
        if (!workspaceId) return c.json({ error: 'local scope requires workspaceId' }, 400)
        const view = resolveView(c, engine, workspaceId)
        if (view instanceof Response) return view
        if (view.kind !== 'workspace') return c.json({ error: 'local scope requires workspaceId' }, 400)
        return view.path
    }

    /** 统一写响应：成功 200；validate 拦截 400；CLI 失败 502。失败也带写后重扫清单（状态可见） */
    const writeResponse = (c: Context<WebAppEnv>, outcome: McpWriteOutcome, scope: McpWriteScope, wsPath: string | undefined) => {
        const servers = scope === 'user'
            ? listGlobalMcpServers(scanRoots())
            : listWorkspaceMcpServers(scanRoots(), wsPath!)
        if (outcome.ok) return c.json({ servers })
        return c.json({ servers, error: outcome.message }, outcome.step === 'validate' ? 400 : 502)
    }

    /** 解析请求体（写面三端点共用；坏体按 skills 路由同款 400 短路） */
    const parseBody = async <T>(c: Context<WebAppEnv>, schema: { safeParse(data: unknown): { success: true; data: T } | { success: false } }) => {
        const body = await c.req.json().catch(() => null)
        const parsed = schema.safeParse(body)
        if (!parsed.success) return c.json({ error: 'Invalid body' }, 400)
        return parsed.data
    }

    app.post('/mcp/servers', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine

        const req = await parseBody(c, McpServerCreateRequestSchema)
        if (req instanceof Response) return req

        const wsPath = locateWriteTarget(c, engine, req.scope, req.workspaceId)
        if (wsPath instanceof Response) return wsPath

        const outcome = await addMcpServer({ cliRunner: deps.cliRunner, claudeExecutablePath: deps.claudeExecutablePath }, {
            name: req.name,
            scope: req.scope,
            cwd: wsPath,
            form: req.mode === 'form' ? req.form : undefined,
            json: req.mode === 'json' ? req.json : undefined,
        })
        return writeResponse(c, outcome, req.scope, wsPath)
    })

    app.post('/mcp/servers/:name/remove', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine

        const req = await parseBody(c, McpServerRemoveRequestSchema)
        if (req instanceof Response) return req

        const wsPath = locateWriteTarget(c, engine, req.scope, req.workspaceId)
        if (wsPath instanceof Response) return wsPath

        const outcome = await removeMcpServer(
            { cliRunner: deps.cliRunner, claudeExecutablePath: deps.claudeExecutablePath },
            { name: c.req.param('name'), scope: req.scope, cwd: wsPath },
        )
        return writeResponse(c, outcome, req.scope, wsPath)
    })

    app.post('/mcp/servers/:name/edit', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine

        const req = await parseBody(c, McpServerEditRequestSchema)
        if (req instanceof Response) return req

        const wsPath = locateWriteTarget(c, engine, req.scope, req.workspaceId)
        if (wsPath instanceof Response) return wsPath

        const outcome = await editMcpServer({ cliRunner: deps.cliRunner, claudeExecutablePath: deps.claudeExecutablePath }, {
            name: c.req.param('name'),
            scope: req.scope,
            cwd: wsPath,
            form: req.mode === 'form' ? req.form : undefined,
            json: req.mode === 'json' ? req.json : undefined,
        })
        return writeResponse(c, outcome, req.scope, wsPath)
    })

    // ── OAuth 授权面（票 08）：方案 D 发起 + IdP 回调 + 方案 C 兜底 + 清除授权 ──

    /** 视角定位共用（authenticate / login / pasteback / clear-auth 的 workspaceId 语义同写面） */
    const resolveAuthView = (c: Context<WebAppEnv>, engine: SyncEngine, bodyWorkspaceId?: string): McpProbeView | Response => {
        return resolveView(c, engine, bodyWorkspaceId ?? MCP_SCOPE_GLOBAL)
    }

    app.post('/mcp/servers/:name/authenticate', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine

        const parsed = McpAuthenticateRequestSchema.safeParse(await c.req.json().catch(() => ({})))
        if (!parsed.success) return c.json({ error: 'Invalid body' }, 400)
        const view = resolveAuthView(c, engine, parsed.data.workspaceId)
        if (view instanceof Response) return view

        try {
            // 失败 reject（CLI 错误文本）→ 502；web 收到即降级方案 C
            return c.json(await oauthService.startFlow(c.req.param('name'), view))
        } catch (error) {
            return c.json({ error: error instanceof Error ? error.message : String(error) }, 502)
        }
    })

    /**
     * IdP 回调落点：浏览器重定向不带鉴权头（auth 中间件豁免本路径，安全凭据 = flow
     * UUID），按 flow 查 pending 表喂回同一 probe 会话。结局永远 200 HTML 页——
     * 过期 / 失败也是提示页不是 5xx（用户浏览器直接可读）。
     */
    app.get('/mcp/oauth/callback', async (c) => {
        const outcome = await oauthService.handleCallbackUrl(c.req.url)
        if (outcome === 'success') return c.html(OAUTH_CALLBACK_SUCCESS_HTML)
        if (outcome === 'failed') return c.html(OAUTH_CALLBACK_FAILED_HTML)
        return c.html(OAUTH_CALLBACK_EXPIRED_HTML)
    })

    // 非 GET 拒绝（IdP 只会 GET；浏览器预检 / 误提交落这里，不进喂回链路）
    app.on(['POST', 'PUT', 'DELETE', 'PATCH'], '/mcp/oauth/callback', (c) => c.text('Method Not Allowed', 405))

    /** 方案 C 发起：`claude mcp login <name> --no-browser` → stdout 授权 URL */
    app.post('/mcp/servers/:name/login', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine

        const parsed = McpAuthenticateRequestSchema.safeParse(await c.req.json().catch(() => ({})))
        if (!parsed.success) return c.json({ error: 'Invalid body' }, 400)
        const view = resolveAuthView(c, engine, parsed.data.workspaceId)
        if (view instanceof Response) return view

        try {
            return c.json(await oauthService.startCliLogin(c.req.param('name'), view))
        } catch (error) {
            return c.json({ error: error instanceof Error ? error.message : String(error) }, 502)
        }
    })

    /** 方案 C 回填：粘贴的回调 URL 写 CLI stdin（paste-back 语义），成功即状态重拨 */
    app.post('/mcp/servers/:name/login/pasteback', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine

        const parsed = McpLoginPastebackRequestSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid body' }, 400)
        const view = resolveAuthView(c, engine, parsed.data.workspaceId)
        if (view instanceof Response) return view

        try {
            await oauthService.submitCliLoginPasteback(c.req.param('name'), view, parsed.data.callbackUrl)
            return c.json({ ok: true })
        } catch (error) {
            return c.json({ error: error instanceof Error ? error.message : String(error) }, 502)
        }
    })

    /** 清除授权：mcpClearAuth（logout 语义，对齐管理页编辑/删除弹窗明示的官方语义） */
    app.post('/mcp/servers/:name/clear-auth', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine

        const parsed = McpAuthenticateRequestSchema.safeParse(await c.req.json().catch(() => ({})))
        if (!parsed.success) return c.json({ error: 'Invalid body' }, 400)
        const view = resolveAuthView(c, engine, parsed.data.workspaceId)
        if (view instanceof Response) return view

        try {
            await oauthService.clearAuth(c.req.param('name'), view)
            return c.json({ ok: true })
        } catch (error) {
            return c.json({ error: error instanceof Error ? error.message : String(error) }, 502)
        }
    })

    return app
}
