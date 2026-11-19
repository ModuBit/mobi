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
 * MCP 管理路由（mcp-mgmt 票 01，纯读面）。
 *
 * - GET /api/mcp/servers?workspaceId=global|<id>：配置清单。global 只扫 user scope；
 *   项目视角扫该 workspace 的 project + local + user 三层（同名 local > project > user
 *   取生效定义 + 冲突标记）。清单尾部恒量追加系统名单（mobi-core / mobi-apps，
 *   scope=system 静态只读），web 按 scope 分 tab 消费同一响应。
 *
 * workspaceId 解析与 skills 路由的 resolveScope 同规则（primary folder 为扫描根），
 * mcp 域不引 skills 域模块，本地四行同语义实现；拨测状态（/mcp/status）与写通道归后续票。
 */
import { Hono } from 'hono'
import { MCP_SCOPE_GLOBAL } from '@mobi/shared'
import type { SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'
import { requireSyncEngine } from './guards'
import { defaultMcpScanRoots, listGlobalMcpServers, listWorkspaceMcpServers } from '../../mcp/mcpScanner'
import type { McpDeps } from '../../mcp/mcpDeps'

export function createMcpRoutes(
    getSyncEngine: () => SyncEngine | null,
    deps: McpDeps = {},
): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()
    const roots = deps.scanRoots
    const scanRoots = () => roots ?? defaultMcpScanRoots()

    app.get('/mcp/servers', (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine

        const workspaceId = c.req.query('workspaceId') ?? MCP_SCOPE_GLOBAL
        if (workspaceId === MCP_SCOPE_GLOBAL) {
            return c.json({ servers: listGlobalMcpServers(scanRoots()) })
        }

        // workspaceId → workspace 主目录（primary folder 优先，回退首个；同 resolveScope 规则）
        const workspace = engine.getWorkspace(workspaceId)
        if (!workspace) return c.json({ error: 'Workspace not found' }, 404)
        const primary = workspace.folders.find(f => f.primary) ?? workspace.folders[0]
        if (!primary) return c.json({ error: 'Workspace has no folder' }, 400)
        return c.json({ servers: listWorkspaceMcpServers(scanRoots(), primary.path) })
    })

    return app
}
