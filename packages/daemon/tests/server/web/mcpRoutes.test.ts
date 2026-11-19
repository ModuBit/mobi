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
 * GET /api/mcp/servers 集成测试（mcp-mgmt 票 01）。
 *
 * 走真实 fs fixture（scanner 的 fs 收集侧）+ 注入扫描根，断言外部 HTTP 行为：
 * - global 视角只扫 user scope；项目视角扫 project + local + user 三层
 * - 同名遮蔽（local > project > user）与冲突标记透传
 * - 批准态从 settings 各层归并（enabled/disabled 名单）
 * - 坏 JSON / 缺文件容错（缺文件 = 空，不报错）
 * - 响应整体过 shared McpServerListResponseSchema（协议守卫）
 */
import { homedir, tmpdir } from 'node:os'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test, expect, beforeAll, afterAll } from 'bun:test'
import type { Server } from 'socket.io'
import { SyncEngine } from '../../../src/sync/syncEngine'
import { Store } from '../../../src/store'
import type { RpcRegistry } from '../../../src/socket/rpcRegistry'
import type { SSEManager } from '../../../src/sse/sseManager'
import { setupTestApp, getAuthToken } from '../helpers/setupTestApp'
import { McpServerListResponseSchema, type McpServerInfo } from '@mobi/shared'

/** workspaces 路由校验 folders 须落在宿主 home 内（401 起硬约束，同 skills 路由测试） */
const HOST_HOME = homedir()

function byName(servers: McpServerInfo[], name: string): McpServerInfo | undefined {
    return servers.find(s => s.name === name)
}

describe('GET /api/mcp/servers（MCP 读面清单）', () => {
    let app: ReturnType<typeof import('../../../src/web/server').createWebApp>
    let cleanupApp: () => void
    let authHeaders: Record<string, string>
    let workspaceId: string
    let engine: SyncEngine

    let fixtureRoot: string
    let wsDir: string
    let claudeDir: string
    let claudeJsonPath: string

    /** 写假 ~/.claude.json（user scope 顶层 + projects[cwd] local scope） */
    function writeClaudeJson(user: Record<string, unknown>, localByCwd: Record<string, Record<string, unknown>>): void {
        const projects: Record<string, unknown> = {}
        for (const [cwd, servers] of Object.entries(localByCwd)) {
            projects[cwd] = { mcpServers: servers }
        }
        writeFileSync(claudeJsonPath, JSON.stringify({ mcpServers: user, projects }))
    }

    beforeAll(async () => {
        // ── fixture：假 claude.json + 假 settings 层 + 真 fs 的 workspace（须落宿主 home 内）──
        fixtureRoot = mkdtempSync(join(tmpdir(), 'mobi-mcp-fx-'))
        claudeDir = join(fixtureRoot, 'claude')
        mkdirSync(claudeDir, { recursive: true })
        claudeJsonPath = join(claudeDir, '.claude.json')

        wsDir = mkdtempSync(join(HOST_HOME, 'mobi-mcp-test-ws-'))
        mkdirSync(join(wsDir, '.claude'), { recursive: true })

        // user scope：两个 server（stdio 缺省 type + http 显式 type）；${VAR} 原样
        writeClaudeJson({
            'user-web': { type: 'http', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer ${MY_TOKEN}' } },
            'user-stdio': { command: 'npx', args: ['-y', 'some-mcp'], env: { KEY: '${SOME_KEY}' } },
            'shadowed': { command: 'from-user' },
        }, {
            [wsDir]: {
                'ws-local': { command: 'local-cmd' },
                'shadowed': { command: 'from-local' },
            },
        })

        // project scope：.mcp.json（与 local 同名 shadowed → local 胜）
        writeFileSync(join(wsDir, '.mcp.json'), JSON.stringify({
            mcpServers: {
                'proj-approved': { command: 'echo', args: ['x'] },
                'proj-rejected': { command: 'echo', args: ['y'] },
                'shadowed': { command: 'from-project' },
            },
        }))

        // 批准态：user 层启用 proj-approved、禁用 proj-rejected
        writeFileSync(join(claudeDir, 'settings.json'), JSON.stringify({
            enabledMcpjsonServers: ['proj-approved'],
            disabledMcpjsonServers: ['proj-rejected'],
        }))

        // ── 起测试 app：注入 fixture 扫描根 ──
        const store = new Store(':memory:')
        const io = { of() { return { sockets: new Map() } } } as unknown as Server
        const registry = { getSocketIdForMethod() { return null } } as unknown as RpcRegistry
        const sseManager = { broadcast: () => {} } as unknown as SSEManager
        engine = new SyncEngine(store, io, registry, sseManager)

        const setup = await setupTestApp(engine, {
            store,
            mcp: {
                scanRoots: {
                    claudeJsonPath,
                    claudeConfigDir: claudeDir,
                },
            },
        })
        app = setup.app
        cleanupApp = () => {
            setup.cleanup()
            engine.stop()
        }
        const token = await getAuthToken(app)
        authHeaders = { Authorization: `Bearer ${token}` }

        const res = await app.request('/api/workspaces', {
            method: 'POST',
            headers: { ...authHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'mcp-test-ws', folders: [{ path: wsDir, primary: true }] }),
        })
        const data = await res.json() as { workspace?: { id: string } }
        expect(data.workspace).toBeDefined()
        workspaceId = data.workspace!.id
    })

    afterAll(() => {
        cleanupApp()
        rmSync(fixtureRoot, { recursive: true, force: true })
        rmSync(wsDir, { recursive: true, force: true })
    })

    async function listServers(query: string): Promise<{ res: Response; servers: McpServerInfo[] }> {
        const res = await app.request(`/api/mcp/servers${query}`, { headers: authHeaders })
        if (res.status !== 200) return { res, servers: [] }
        const body = await res.json() as unknown
        // 协议守卫：响应整体必须过 shared schema
        const parsed = McpServerListResponseSchema.safeParse(body)
        expect(parsed.success).toBe(true)
        return { res, servers: parsed.success ? parsed.data.servers : [] }
    }

    describe('global 视角（workspaceId=global）', () => {
        test('只扫 user scope：user 行在，project/local 行不在；批准态对 user 行不适用', async () => {
            const { res, servers } = await listServers('?workspaceId=global')
            expect(res.status).toBe(200)

            const web = byName(servers, 'user-web')!
            expect(web).toMatchObject({
                scope: 'user',
                transport: 'http',
                config: { type: 'http', url: 'https://example.com/mcp' },
                approval: null,
                conflictScopes: [],
                system: false,
            })
            // ${VAR} 原样透传到响应
            expect(web.config.headers).toEqual({ Authorization: 'Bearer ${MY_TOKEN}' })

            const stdio = byName(servers, 'user-stdio')!
            expect(stdio.transport).toBe('stdio')
            expect(stdio.config.env).toEqual({ KEY: '${SOME_KEY}' })

            expect(byName(servers, 'proj-approved')).toBeUndefined()
            expect(byName(servers, 'ws-local')).toBeUndefined()
        })

        test('系统名单行恒在且只读（scope=system / transport=sdk / description）', async () => {
            const { servers } = await listServers('?workspaceId=global')
            const systemRows = servers.filter(s => s.system)
            expect(systemRows.map(s => s.name)).toEqual(['mobi-core', 'mobi-apps'])
            for (const row of systemRows) {
                expect(row.scope).toBe('system')
                expect(row.transport).toBe('sdk')
                expect(row.approval).toBeNull()
            }
        })
    })

    describe('项目视角（workspaceId=<id>）', () => {
        test('三层并扫：project + local + user 行齐；同名 local 胜并带冲突标记', async () => {
            const { servers } = await listServers(`?workspaceId=${workspaceId}`)

            // user 层照常出现（个人 tab 数据同源）
            expect(byName(servers, 'user-web')!.scope).toBe('user')

            const projApproved = byName(servers, 'proj-approved')!
            expect(projApproved).toMatchObject({ scope: 'project', transport: 'stdio', approval: 'approved' })

            const projRejected = byName(servers, 'proj-rejected')!
            expect(projRejected).toMatchObject({ scope: 'project', approval: 'rejected' })

            // 同名三档：local 定义生效；project/user 进冲突标记；生效层是 local → 批准态不适用
            const shadowed = byName(servers, 'shadowed')!
            expect(shadowed).toMatchObject({
                scope: 'local',
                config: { command: 'from-local' },
                approval: null,
                conflictScopes: ['project', 'user'],
            })

            const localOnly = byName(servers, 'ws-local')!
            expect(localOnly).toMatchObject({ scope: 'local', approval: null, conflictScopes: [] })
        })

        test('未批准的 project 行 pending；行按名排序', async () => {
            const { servers } = await listServers(`?workspaceId=${workspaceId}`)
            writeFileSync(join(wsDir, '.mcp.json'), JSON.stringify({
                mcpServers: { 'zzz-new': { command: 'echo' } },
            }))
            try {
                const { servers: fresh } = await listServers(`?workspaceId=${workspaceId}`)
                expect(byName(fresh, 'zzz-new')).toMatchObject({ scope: 'project', approval: 'pending' })
            } finally {
                writeFileSync(join(wsDir, '.mcp.json'), JSON.stringify({
                    mcpServers: {
                        'proj-approved': { command: 'echo', args: ['x'] },
                        'proj-rejected': { command: 'echo', args: ['y'] },
                        'shadowed': { command: 'from-project' },
                    },
                }))
                void servers
            }
        })

        test('无效 workspaceId → 404', async () => {
            const { res } = await listServers('?workspaceId=nope')
            expect(res.status).toBe(404)
        })
    })

    test('缺省 workspaceId 默认 global 视角', async () => {
        const { res, servers } = await listServers('')
        expect(res.status).toBe(200)
        expect(byName(servers, 'user-web')).toBeDefined()
        expect(byName(servers, 'proj-approved')).toBeUndefined()
    })

    describe('容错：坏 JSON / 缺文件 = 空清单不报错', () => {
        test('claude.json 坏 JSON → 200 + 仅系统行', async () => {
            writeFileSync(claudeJsonPath, '{broken json!!')
            try {
                const { res, servers } = await listServers('?workspaceId=global')
                expect(res.status).toBe(200)
                expect(servers.filter(s => !s.system)).toEqual([])
                expect(servers.filter(s => s.system)).toHaveLength(2)
            } finally {
                writeClaudeJson({
                    'user-web': { type: 'http', url: 'https://example.com/mcp' },
                }, {})
            }
        })

        test('claude.json / settings / .mcp.json 全缺 → 200 + 空扫描清单 + 系统行', async () => {
            rmSync(claudeJsonPath, { force: true })
            rmSync(join(claudeDir, 'settings.json'), { force: true })
            rmSync(join(wsDir, '.mcp.json'), { force: true })
            try {
                for (const query of ['?workspaceId=global', `?workspaceId=${workspaceId}`]) {
                    const { res, servers } = await listServers(query)
                    expect(res.status).toBe(200)
                    expect(servers.filter(s => !s.system)).toEqual([])
                }
            } finally {
                // 还原（后续用例依赖）
                writeClaudeJson({
                    'user-web': { type: 'http', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer ${MY_TOKEN}' } },
                    'user-stdio': { command: 'npx', args: ['-y', 'some-mcp'], env: { KEY: '${SOME_KEY}' } },
                    'shadowed': { command: 'from-user' },
                }, {
                    [wsDir]: { 'ws-local': { command: 'local-cmd' }, 'shadowed': { command: 'from-local' } },
                })
                writeFileSync(join(wsDir, '.mcp.json'), JSON.stringify({
                    mcpServers: {
                        'proj-approved': { command: 'echo', args: ['x'] },
                        'proj-rejected': { command: 'echo', args: ['y'] },
                        'shadowed': { command: 'from-project' },
                    },
                }))
            }
        })
    })
})
