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
 * MCP 管理路由（mcp-mgmt 票 01 读面 + 票 02 状态面）。
 *
 * - GET /api/mcp/servers?workspaceId=global|<id>：配置清单。global 只扫 user scope；
 *   项目视角扫该 workspace 的 project + local + user 三层（同名 local > project > user
 *   取生效定义 + 冲突标记）。清单尾部恒量追加系统名单（mobi-core / mobi-apps，
 *   scope=system 静态只读），web 按 scope 分 tab 消费同一响应。
 * - GET /api/mcp/status?workspaceId=...[&refresh=1]：拨测状态（票 02）。缓存键 =
 *   claude CLI 版本 + 三档文件内容指纹；冷启动 / 重拨中返回 pending（前端轮询），
 *   refresh=1 无视缓存强制重拨，无自动轮询；管理页无「重连」按钮（归 pending #132）。
 *
 * workspaceId 解析与 skills 路由的 resolveScope 同规则（primary folder 为扫描根），
 * mcp 域不引 skills 域模块，本地同语义实现；写通道（CLI 包装）归票 04。
 */
import { Hono } from 'hono'
import { MCP_SCOPE_GLOBAL } from '@mobi/shared'
import type { SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'
import { requireSyncEngine } from './guards'
import { defaultMcpScanRoots, listGlobalMcpServers, listWorkspaceMcpServers, type McpScanRoots } from '../../mcp/mcpScanner'
import { createMcpStatusService, type McpProbeView } from '../../mcp/mcpProber'
import type { McpDeps } from '../../mcp/mcpDeps'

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
     * workspaceId → 视角（global 哨兵直通；workspace 取 primary folder 优先回退首个，
     * 404/400 语义同前）。两个 GET 共用同一解析，清单与拨测视角恒一致。
     */
    function resolveView(c: Parameters<Parameters<Hono<WebAppEnv>['get']>[1]>[0], engine: SyncEngine, workspaceId: string): McpProbeView | Response {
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

        try {
            return c.json(await statusService.getStatus(view, { refresh: c.req.query('refresh') === '1' }))
        } catch (error) {
            // 版本探针失败等启动期异常：明确报错不伪装 pending（同 bundled 名单 502 语义）
            return c.json({ error: error instanceof Error ? error.message : String(error) }, 502)
        }
    })

    return app
}
