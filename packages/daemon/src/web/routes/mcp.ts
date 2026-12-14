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
    PLUGIN_SCOPE_SYSTEM,
    PluginCompatibilityResponseSchema,
    PluginListResponseSchema,
    PluginSkillDetailResponseSchema,
    McpAuthenticateRequestSchema,
    McpOAuthFlowIdSchema,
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
import { defaultMcpScanRoots, readPluginsForView, scanInventoryWithWarnings, type McpConfigView, type McpScanRoots } from '../../mcp/mcpScanner'
import { createMcpStatusService, type McpProbeView } from '../../mcp/mcpProber'
import { createMcpOAuthService, type McpOAuthService } from '../../mcp/mcpOAuth'
import { addMcpServer, editMcpServer, removeMcpServer, type McpServerWriteInput, type McpWriteOutcome } from '../../mcp/mcpWriter'
import { MCP_OAUTH_CALLBACK_ROUTE, type McpDeps } from '../../mcp/mcpDeps'
import { createPluginCompatibilityReader } from '../../plugins/pluginCompatibility'

/** IdP 回调落页（200 HTML，browser 直读）：成功 / 喂回失败 / 已过期三档文案 */
const OAUTH_CALLBACK_SUCCESS_HTML = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>授权成功</title></head><body style="font-family:system-ui,-apple-system,sans-serif;text-align:center;padding-top:18vh"><h2>✅ 授权成功</h2><p>请回到 mobi 查看连接状态，页面稍候会自动刷新。</p></body></html>'
const OAUTH_CALLBACK_FAILED_HTML = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>授权失败</title></head><body style="font-family:system-ui,-apple-system,sans-serif;text-align:center;padding-top:18vh"><h2>⚠️ 授权失败</h2><p>授权交换未完成，请回 mobi 重新发起授权。</p></body></html>'
const OAUTH_CALLBACK_EXPIRED_HTML = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>授权请求已过期</title></head><body style="font-family:system-ui,-apple-system,sans-serif;text-align:center;padding-top:18vh"><h2>⏳ 授权请求已过期</h2><p>请回 mobi 重试。</p></body></html>'

/** 可挂载路由与 MCP 后台工作的生命周期。 */
export interface McpRoutesAssembly {
    app: Hono<WebAppEnv>
    lifecycle: Pick<McpOAuthService, 'start' | 'stop'>
}

export function createMcpRoutes(
    getSyncEngine: () => SyncEngine | null,
    deps: McpDeps = {},
): McpRoutesAssembly {
    const app = new Hono<WebAppEnv>()
    const scanRoots = (): McpScanRoots => deps.scanRoots ?? defaultMcpScanRoots()
    const readCompatibility = createPluginCompatibilityReader(deps.listInstalledPlugins)
    const statusService = createMcpStatusService({
        ...deps.status,
        roots: deps.scanRoots,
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
            statusService.invalidate(view)
            void statusService.getStatus(view).catch(() => {})
        }),
    })

    /**
     * workspaceId → 视角（global 哨兵直通；workspace 取 primary folder 优先回退首个，
     * 404/400 语义同前）。两个 GET 共用同一解析，清单与拨测视角恒一致。
     */
    function resolveView(c: Context<WebAppEnv>, engine: SyncEngine, workspaceId: string): McpConfigView | Response {
        if (workspaceId === MCP_SCOPE_GLOBAL) return { kind: 'global' }
        const workspace = engine.getWorkspace(workspaceId)
        if (!workspace) return c.json({ error: 'Workspace not found' }, 404)
        const primary = workspace.folders.find(f => f.primary) ?? workspace.folders[0]
        if (!primary) return c.json({ error: 'Workspace has no folder' }, 400)
        return { kind: 'workspace', path: primary.path }
    }

    /**
     * 读面骨架收口：engine 守卫 → 视角定位（resolveView 三态在此消化）→ 业务回调。
     * handler 只写业务一行，不再写 instanceof 舞步。
     */
    const withView = (
        c: Context<WebAppEnv>,
        workspaceId: string,
        run: (engine: SyncEngine, view: McpProbeView) => Response | Promise<Response>,
    ): Response | Promise<Response> => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        const view = workspaceId === PLUGIN_SCOPE_SYSTEM ? { kind: 'system' } as const : resolveView(c, engine, workspaceId)
        if (view instanceof Response) return view
        return run(engine, view)
    }

    app.get('/mcp/servers', (c) => withView(c, c.req.query('workspaceId') ?? MCP_SCOPE_GLOBAL, (_engine, view) =>
        c.json(scanInventoryWithWarnings(scanRoots(), view))))

    app.get('/plugins', (c) => withView(c, c.req.query('workspaceId') ?? MCP_SCOPE_GLOBAL, (_engine, view) => {
        const snapshot = readPluginsForView(scanRoots(), view)
        const { instances, ownedInstanceIds, diagnostics } = snapshot.inventory
        const owned = new Set(ownedInstanceIds)
        const groups = snapshot.displayGroupIds()
        // 同步、会话注入等非管辖来源不算读取失败；真正的缺口只下发汇总标记。
        const incomplete = diagnostics.some(issue => issue.reason !== 'unsupported-source')
        const visible = instances.filter(instance => owned.has(instance.instanceId)).map(instance => {
            const displayGroupId = groups.get(instance.instanceId)
            return displayGroupId ? { ...instance, displayGroupId } : instance
        })
        return c.json(PluginListResponseSchema.parse({ instances: visible, ...(incomplete && { incomplete: true }) }))
    }))

    app.get('/plugins/compatibility', (c) => withView(c, c.req.query('workspaceId') ?? MCP_SCOPE_GLOBAL, async (_engine, view) => {
        const instanceId = c.req.query('instanceId')
        if (!instanceId) return c.json({ error: 'Missing plugin instance identity' }, 400)
        const roots = scanRoots()
        const snapshot = readPluginsForView(roots, view)
        const { instances, ownedInstanceIds } = snapshot.inventory
        const instance = ownedInstanceIds.includes(instanceId) && instances.find(row => row.instanceId === instanceId)
        if (!instance) return c.json({ error: 'Plugin instance not found' }, 404)
        const root = snapshot.getPluginRoot(instanceId)
        const result = instance.source === 'marketplace' && root
            ? await readCompatibility(instance, root, {
                claudeConfigDir: roots.claudeConfigDir,
                claudeJsonPath: roots.claudeJsonPath,
                workspacePath: view.kind === 'workspace' ? view.path : undefined,
            })
            : { incompatibility: null }
        c.header('Cache-Control', 'no-store')
        return c.json(PluginCompatibilityResponseSchema.parse(result))
    }))

    app.get('/plugins/skill-detail', (c) => withView(c, c.req.query('workspaceId') ?? MCP_SCOPE_GLOBAL, (_engine, view) => {
        const { instanceId, definitionKey } = c.req.query()
        if (!instanceId || !definitionKey) return c.json({ error: 'Missing plugin skill identity' }, 400)
        const detail = readPluginsForView(scanRoots(), view).readSkillDetail(instanceId, definitionKey)
        if (!detail) return c.json({ error: 'Plugin skill not found' }, 404)
        c.header('Cache-Control', 'no-store')
        return c.json(PluginSkillDetailResponseSchema.parse(detail))
    }))

    app.get('/mcp/status', (c) => withView(c, c.req.query('workspaceId') ?? MCP_SCOPE_GLOBAL, async (_engine, view) => {
        // 越期 pending 流不在此回收（曾有的第三入口已删）：拨测不读 pending 流表，
        // 回收时序由 OAuth 读路径惰性判定 + 单发 timer + 60s sweep 承担（见 mcpOAuth）
        try {
            return c.json(await statusService.getStatus(view, { refresh: c.req.query('refresh') === '1' }))
        } catch (error) {
            // 版本探针失败等启动期异常：明确报错不伪装 pending（同 bundled 名单 502 语义）
            return c.json({ error: error instanceof Error ? error.message : String(error) }, 502)
        }
    }))

    // ── 写面（票 04）：add / remove / edit（= remove + re-add 编排，见 mcpWriter） ──

    /** 写目标定位结果：user scope cwd 无关；local 携带 workspace 主目录（类型面钉住 wsPath 在位性） */
    type WriteTarget = { scope: 'user' } | { scope: 'local'; wsPath: string }

    /**
     * 写目标定位：user scope cwd 无关；local scope 解析 body 里的 workspaceId 为主
     * 目录（404/400 同读面翻译；global 哨兵落 local 属无效请求）。
     */
    const locateWriteTarget = (c: Context<WebAppEnv>, engine: SyncEngine, scope: McpWriteScope, workspaceId?: string): WriteTarget | Response => {
        if (scope === 'user') return { scope: 'user' }
        // 缺 workspaceId 是输入缺失（400），先于「id 不存在」（404）判定
        if (!workspaceId) return c.json({ error: 'local scope requires workspaceId' }, 400)
        const view = resolveView(c, engine, workspaceId)
        if (view instanceof Response) return view
        if (view.kind !== 'workspace') return c.json({ error: 'local scope requires workspaceId' }, 400)
        return { scope: 'local', wsPath: view.path }
    }

    /** CLI 执行 cwd：user scope undefined（落盘与执行目录无关）；local = workspace 主目录 */
    const writeCwd = (target: WriteTarget): string | undefined => (target.scope === 'user' ? undefined : target.wsPath)

    /** 写面失败仅返回错误与可选的编辑恢复状态，清单由客户端失效后重拉。 */
    const writeResponse = (c: Context<WebAppEnv>, outcome: McpWriteOutcome, target: WriteTarget) => {
        const view: McpProbeView = target.scope === 'user'
            ? { kind: 'global' }
            : { kind: 'workspace', path: target.wsPath }
        // 编辑跑过 remove 就可能清掉 OAuth，即使回放旧定义后配置指纹不变，也撤销旧拨测。
        if (outcome.ok || (outcome.editRecovery && outcome.step !== 'conflict')) statusService.invalidate(view)
        if (!outcome.ok) {
            const status = outcome.step === 'validate' ? 400 : outcome.step === 'conflict' ? 409 : 502
            return c.json({ error: outcome.message, editRecovery: outcome.editRecovery }, status)
        }
        if (target.scope === 'user' && !outcome.definitionUnchanged) deps.onUserMcpConfigChanged?.()
        const { servers } = scanInventoryWithWarnings(scanRoots(), view)
        return c.json({ servers })
    }

    /** 解析请求体（写面三端点共用；坏体按 skills 路由同款 400 短路） */
    const parseBody = async <T>(c: Context<WebAppEnv>, schema: { safeParse(data: unknown): { success: true; data: T } | { success: false } }) => {
        const body = await c.req.json().catch(() => null)
        const parsed = schema.safeParse(body)
        if (!parsed.success) return c.json({ error: 'Invalid body' }, 400)
        return parsed.data
    }

    /** 写面依赖（三端点同一组，字面量不再逐处抄） */
    const writeDeps = { cliRunner: deps.cliRunner, claudeExecutablePath: deps.claudeExecutablePath, scanRoots }

    /** req.mode 分派（writer 的 form/json 恰一侧在位）；scope 以定位结果为准（= req.scope） */
    const writeInputOf = (
        name: string,
        req: { mode: 'form' | 'json' } & Pick<McpServerWriteInput, 'form' | 'json'>,
        target: WriteTarget,
    ): McpServerWriteInput => ({
        name,
        scope: target.scope,
        cwd: writeCwd(target),
        form: req.mode === 'form' ? req.form : undefined,
        json: req.mode === 'json' ? req.json : undefined,
    })

    /**
     * 写面三端点（create / remove / edit）共用骨架，镜像 OAuth 面的 postAuthAction：
     * engine 守卫 → body 解析 → 写目标定位 → 业务一行 → 统一写响应。
     */
    const postWriteAction = async <T extends { scope: McpWriteScope; workspaceId?: string }>(
        c: Context<WebAppEnv>,
        schema: { safeParse(data: unknown): { success: true; data: T } | { success: false } },
        act: (target: WriteTarget, data: T) => Promise<McpWriteOutcome>,
    ) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine

        const data = await parseBody(c, schema)
        if (data instanceof Response) return data

        const target = locateWriteTarget(c, engine, data.scope, data.workspaceId)
        if (target instanceof Response) return target

        return writeResponse(c, await act(target, data), target)
    }

    app.post('/mcp/servers', (c) => postWriteAction(c, McpServerCreateRequestSchema, async (target, req) =>
        addMcpServer(writeDeps, writeInputOf(req.name, req, target))))

    app.post('/mcp/servers/:name/remove', (c) => postWriteAction(c, McpServerRemoveRequestSchema, async (target, req) =>
        removeMcpServer(writeDeps, { name: c.req.param('name'), scope: req.scope, cwd: writeCwd(target) })))

    app.post('/mcp/servers/:name/edit', (c) => postWriteAction(c, McpServerEditRequestSchema, async (target, req) =>
        editMcpServer(writeDeps, { ...writeInputOf(c.req.param('name'), req, target), expectedConfig: req.expectedConfig })))

    // ── OAuth 授权面（票 08）：方案 D 发起 + IdP 回调 + 方案 C 兜底 + 清除授权 ──

    /**
     * OAuth 授权面四端点（authenticate / login / pasteback / clear-auth）共用骨架：
     * engine 守卫 → body 解析（坏体 400）→ 视角定位（resolveView 三态在此消化）→
     * 业务一行 → 失败 reject 翻译 502（CLI/SDK 错误文本透传，web 收到即降级方案 C）。
     * 端点只声明 schema 与业务动作。
     */
    const postAuthAction = async <T extends { workspaceId?: string | undefined }>(
        c: Context<WebAppEnv>,
        schema: { safeParse(data: unknown): { success: true; data: T } | { success: false } },
        action: (name: string, view: McpConfigView, data: T) => Promise<unknown>,
    ): Promise<Response> => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine

        // 坏 JSON 落 {}：workspaceId 可选的 schema 照常解析（授权对 global 视角发起），
        // 必填字段缺失（如 pasteback 缺 callbackUrl）仍 400
        const parsed = schema.safeParse(await c.req.json().catch(() => ({})))
        if (!parsed.success) return c.json({ error: 'Invalid body' }, 400)
        const view = resolveView(c, engine, parsed.data.workspaceId ?? MCP_SCOPE_GLOBAL)
        if (view instanceof Response) return view

        // 四端点均挂 :name 段（运行时恒在位）；泛型 Context 的 param 不窄化，显式收口
        const name = c.req.param('name')
        if (!name) return c.json({ error: 'Missing server name' }, 400)
        if (name.startsWith('plugin:')) return c.json({ error: 'Plugin MCP authorization is read-only' }, 400)

        try {
            return c.json(await action(name, view, parsed.data))
        } catch (error) {
            return c.json({ error: error instanceof Error ? error.message : String(error) }, 502)
        }
    }

    /** 发起授权：spawn 长驻 probe 会话 + mcpAuthenticate → authUrl（失败 502） */
    app.post('/mcp/servers/:name/authenticate', (c) =>
        postAuthAction(c, McpAuthenticateRequestSchema, (name, view) => oauthService.startFlow(name, view, c.req.raw.signal)))

    /** 仅鉴权后的管理页可查看或取消流程；状态不包含回调、授权链接或凭据。 */
    app.get('/mcp/oauth/flows/:flowId', (c) => {
        const id = McpOAuthFlowIdSchema.safeParse(c.req.param('flowId'))
        if (!id.success) return c.json({ error: 'Invalid OAuth flow ID' }, 400)
        c.header('Cache-Control', 'no-store')
        return c.json(oauthService.getFlowStatus(id.data))
    })
    app.delete('/mcp/oauth/flows/:flowId', (c) => {
        const id = McpOAuthFlowIdSchema.safeParse(c.req.param('flowId'))
        if (!id.success) return c.json({ error: 'Invalid OAuth flow ID' }, 400)
        oauthService.cancelFlow(id.data)
        return c.json({ ok: true })
    })

    /**
     * IdP 回调落点：浏览器重定向不带鉴权头（auth 中间件豁免本路径，安全凭据 = flow
     * UUID），按 flow 查 pending 表喂回同一 probe 会话。结局永远 200 HTML 页——
     * 过期 / 失败也是提示页不是 5xx（用户浏览器直接可读）。
     */
    app.get(MCP_OAUTH_CALLBACK_ROUTE, async (c) => {
        c.header('Cache-Control', 'no-store')
        c.header('Referrer-Policy', 'no-referrer')
        const outcome = await oauthService.handleCallbackUrl(c.req.url, c.req.raw.signal)
        if (outcome === 'success') return c.html(OAUTH_CALLBACK_SUCCESS_HTML)
        if (outcome === 'failed') return c.html(OAUTH_CALLBACK_FAILED_HTML)
        return c.html(OAUTH_CALLBACK_EXPIRED_HTML)
    })

    // 非 GET 拒绝（IdP 只会 GET；浏览器预检 / 误提交落这里，不进喂回链路）
    app.on(['POST', 'PUT', 'DELETE', 'PATCH'], MCP_OAUTH_CALLBACK_ROUTE, (c) => c.text('Method Not Allowed', 405))

    /** 方案 C 发起：`claude mcp login <name> --no-browser` → stdout 授权 URL */
    app.post('/mcp/servers/:name/login', (c) =>
        postAuthAction(c, McpAuthenticateRequestSchema, (name, view) => oauthService.startCliLogin(name, view, c.req.raw.signal)))

    /** 方案 C 回填：粘贴的回调 URL 写 CLI stdin（paste-back 语义），成功即状态重拨 */
    app.post('/mcp/servers/:name/login/pasteback', (c) =>
        postAuthAction(c, McpLoginPastebackRequestSchema, async (name, view, data) => {
            await oauthService.submitCliLoginPasteback(name, view, data.flowId, data.callbackUrl, c.req.raw.signal)
            return { ok: true }
        }))

    /** 清除授权：mcpClearAuth（logout 语义，对齐管理页编辑/删除弹窗明示的官方语义） */
    app.post('/mcp/servers/:name/clear-auth', (c) =>
        postAuthAction(c, McpAuthenticateRequestSchema, async (name, view) => {
            await oauthService.clearAuth(name, view)
            return { ok: true }
        }))

    return {
        app,
        lifecycle: {
            start: () => oauthService.start(),
            stop: async () => {
                await Promise.all([statusService.stop(), oauthService.stop()])
            },
        },
    }
}
