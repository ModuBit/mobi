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
 *
 * GET /api/mcp/status 集成测试（mcp-mgmt 票 02）：注入 fake 拨测器，断言
 * 冷启动 pending → 轮询 resolved、缓存命中 / refresh=1 强制重拨、清单对齐。
 */
import { homedir, tmpdir } from 'node:os'
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test, expect, beforeAll, afterAll } from 'bun:test'
import type { Server } from 'socket.io'
import type { McpServerStatus } from '@anthropic-ai/claude-agent-sdk'
import { SyncEngine } from '../../../src/sync/syncEngine'
import { Store } from '../../../src/store'
import type { RpcRegistry } from '../../../src/socket/rpcRegistry'
import type { SSEManager } from '../../../src/sse/sseManager'
import { setupTestApp, getAuthToken } from '../helpers/setupTestApp'
import { McpServerListResponseSchema, McpStatusResponseSchema, PluginListResponseSchema, type McpServerInfo, type McpStatusResponse } from '@mobi/shared'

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
    let pluginListing: () => Promise<string | null> = async () => { throw new Error('意外启动插件诊断') }
    let pluginListCalls = 0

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
                listInstalledPlugins: () => {
                    pluginListCalls++
                    return pluginListing()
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

    async function listServers(query: string): Promise<{ res: Response; servers: McpServerInfo[]; unreadableFiles?: string[] }> {
        const res = await app.request(`/api/mcp/servers${query}`, { headers: authHeaders })
        if (res.status !== 200) return { res, servers: [] }
        const body = await res.json() as unknown
        // 协议守卫：响应整体必须过 shared schema
        const parsed = McpServerListResponseSchema.safeParse(body)
        expect(parsed.success).toBe(true)
        return { res, servers: parsed.success ? parsed.data.servers : [], unreadableFiles: parsed.data?.unreadableFiles }
    }

    test('坏配置报告受影响文件且保留其他层；缺配置文件不告警', async () => {
        const path = join(wsDir, '.claude', 'settings.local.json')
        writeFileSync(path, '{')
        try {
            const { res, servers, unreadableFiles } = await listServers(`?workspaceId=${workspaceId}`)
            expect(res.status).toBe(200)
            expect(byName(servers, 'ws-local')).toBeDefined()
            expect(unreadableFiles).toEqual([path])
        } finally {
            rmSync(path, { force: true })
        }
        expect((await listServers(`?workspaceId=${workspaceId}`)).unreadableFiles).toBeUndefined()
    })

    test('安装登记损坏时报告清单不完整，不把原始文件或内容下发', async () => {
        const plugins = join(claudeDir, 'plugins')
        mkdirSync(plugins, { recursive: true })
        const registry = join(plugins, 'installed_plugins.json')
        writeFileSync(registry, '{opaque-registry-data')
        try {
            const res = await app.request('/api/plugins?workspaceId=global', { headers: authHeaders })
            expect(res.status).toBe(200)
            expect(await res.json()).toEqual({ instances: [], incomplete: true })
        } finally {
            rmSync(registry, { force: true })
        }
        const res = await app.request('/api/plugins?workspaceId=global', { headers: authHeaders })
        expect(await res.json()).toEqual({ instances: [] })
    })

    test('插件详情只对可归到该份安装的真实版本拒绝提示；清单和未授权请求不启动 CLI', async () => {
        const plugins = realpathSync(claudeDir) + '/plugins'
        const registry = join(plugins, 'installed_plugins.json')
        const settings = join(claudeDir, 'settings.json')
        const priorSettings = readFileSync(settings)
        const id = 'engine-fixture@fixture'
        const installPath = join(plugins, 'cache', 'fixture', 'engine-fixture', '1.0.0')
        const manifest = join(installPath, '.claude-plugin', 'plugin.json')
        mkdirSync(join(installPath, '.claude-plugin'), { recursive: true })
        const writeManifest = (range: string) => writeFileSync(manifest, JSON.stringify({
            name: 'engine-fixture', engines: { 'claude-code': range },
        }))
        const user = { scope: 'user', installPath, version: '1.0.0' }
        const putRegistry = (...installs: object[]) => writeFileSync(registry, JSON.stringify({ version: 2, plugins: { [id]: installs } }))
        putRegistry(user)
        writeManifest('>=99.0.0')
        writeFileSync(settings, JSON.stringify({ enabledPlugins: { [id]: true } }))
        const error = 'Plugin "engine-fixture" not loaded: needs Claude Code >=99.0.0, this is 2.1.337. Run `claude update`'
        const row = {
            ...user, id, enabled: true, errors: [error, 'private diagnostic text'],
            errorDetails: [{ type: 'engine-range-unsatisfied', plugin: 'engine-fixture' }],
        }
        pluginListing = async () => JSON.stringify([row])
        pluginListCalls = 0
        try {
            const list = await app.request('/api/plugins', { headers: authHeaders })
            const [instance] = PluginListResponseSchema.parse(await list.json()).instances
            expect(instance?.enabledIntent).toEqual({ state: 'enabled' })
            const url = `/api/plugins/compatibility?${new URLSearchParams({ instanceId: instance!.instanceId })}`
            expect((await app.request(url)).status).toBe(401)
            expect((await app.request(`/api/plugins/compatibility`, { headers: authHeaders })).status).toBe(400)
            expect((await app.request(`${url}&workspaceId=${workspaceId}`, { headers: authHeaders })).status).toBe(404)
            expect(pluginListCalls).toBe(0)

            const request = () => app.request(url, { headers: authHeaders })
            const result = await request()
            expect(result.status).toBe(200)
            expect(result.headers.get('Cache-Control')).toBe('no-store')
            expect(await result.json()).toEqual({ incompatibility: { requiredRange: '>=99.0.0', currentVersion: '2.1.337' } })
            expect(pluginListCalls).toBe(1)

            for (const lines of [
                [{ ...row, errors: undefined, errorDetails: undefined }],
                [{ ...row, errors: undefined, errorDetails: undefined, notes: [error], noteDetails: [{ type: 'engine-range-exempt', plugin: 'engine-fixture' }] }],
                [{ ...row, errorDetails: [] }],
                [{ ...row, scope: 'project', projectPath: wsDir }],
                [{ ...row, installPath: join(plugins, 'other-copy') }],
                [{ ...row, version: '2.0.0' }],
                [{ ...row, id: 'engine-fixture@other-market' }],
                [row, { ...row, scope: 'project', projectPath: wsDir, version: '2.0.0' }],
            ]) {
                pluginListing = async () => JSON.stringify(lines)
                expect(await (await request()).json()).toEqual({ incompatibility: null })
            }
            // 真实 CLI 还可能从安装缓存里的旧副本读到错误，不能只信匹配的列表行。
            writeManifest('>=2.1.323')
            pluginListing = async () => JSON.stringify([row])
            expect(await (await request()).json()).toEqual({ incompatibility: null })
            writeManifest('>=99.0.0')
            pluginListing = async () => { throw new Error('private CLI failure') }
            expect(await (await request()).json()).toEqual({ incompatibility: null })
        } finally {
            rmSync(registry, { force: true })
            writeFileSync(settings, priorSettings)
        }
    })

    test('没有拨测时也列出插件 MCP；作用域隔离、manifest 名及配置覆盖独立于连接状态', async () => {
        const plugins = join(claudeDir, 'plugins')
        mkdirSync(plugins, { recursive: true })
        const registry = join(plugins, 'installed_plugins.json')
        const userSettings = join(claudeDir, 'settings.json')
        const projectSettings = join(wsDir, '.claude', 'settings.json')
        const root = join(plugins, 'cache', 'fixture', 'market-name', '1.0.0')
        const repoRoot = join(plugins, 'cache', 'fixture', 'repo-name', '1.0.0')
        mkdirSync(join(root, '.claude-plugin'), { recursive: true })
        mkdirSync(join(repoRoot, '.claude-plugin'), { recursive: true })
        const put = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value))
        put(join(root, '.mcp.json'), { mcpServers: { only: { command: 'not-executed' } } })
        put(join(root, 'extra.json'), { only: {
            type: 'http', url: 'https://fixture.invalid/mcp?token=synthetic-fixture',
            headers: { Authorization: 'Bearer synthetic-fixture' },
        } })
        const installGuide = (dir: string, label: string) => {
            const guide = join(dir, 'skills', 'guide')
            mkdirSync(guide, { recursive: true })
            writeFileSync(join(guide, 'SKILL.md'), `---\nname: guide\ndescription: Fixture guide\n---\n${label}\n`)
        }
        installGuide(root, 'personal-skill-body')
        installGuide(repoRoot, 'project-skill-body')
        const manifest = { name: 'manifest-name', mcpServers: ['./extra.json', { extra: { command: 'not-executed' } }] }
        put(join(root, '.claude-plugin', 'plugin.json'), manifest)
        put(join(repoRoot, '.claude-plugin', 'plugin.json'), manifest)
        put(join(repoRoot, 'extra.json'), { only: { type: 'http', url: 'https://another-fixture.invalid/mcp' } })
        put(registry, { version: 2, plugins: {
            'market-name@fixture': [{ scope: 'user', installPath: root }],
            'repo-name@fixture': [
                { scope: 'project', projectPath: wsDir, installPath: repoRoot, version: '1.0.0' },
                { scope: 'local', projectPath: wsDir, installPath: repoRoot, version: '1.0.0' },
            ],
            'foreign@fixture': [{ scope: 'project', projectPath: fixtureRoot, installPath: root }],
        } })
        // 安装登记存在、适用设置没有启用键：两个清单仍保留定义，但应标为未启用。
        put(userSettings, { enabledPlugins: {} })
        put(projectSettings, { enabledPlugins: { 'repo-name@fixture': true, 'foreign@fixture': true } })
        try {
            const personal = (await listServers('?workspaceId=global')).servers.filter(s => s.name.startsWith('plugin:'))
            expect(personal).toHaveLength(2)
            expect(byName(personal, 'plugin:manifest-name:only')).toMatchObject({
                scope: 'user', transport: 'http', approval: null,
                plugin: { id: 'market-name@fixture', serverName: 'only', enabled: false },
            })
            expect(personal.map(row => row.config)).toEqual([{}, {}])
            const pluginsUri = '/api/plugins?workspaceId=global'
            expect((await app.request(pluginsUri)).status).toBe(401)
            const pluginResponse = await app.request(pluginsUri, { headers: authHeaders })
            expect(pluginResponse.status).toBe(200)
            const pluginBody = await pluginResponse.text()
            expect(pluginBody).not.toContain('synthetic-fixture')
            expect(pluginBody).not.toContain(root)
            const pluginList = JSON.parse(pluginBody)
            expect(pluginList.instances).toHaveLength(1)
            const only = byName(personal, 'plugin:manifest-name:only')!.plugin!
            expect(pluginList.instances[0]).toMatchObject({
                instanceId: only.instanceId, pluginId: 'market-name@fixture', scope: 'user',
                enabledIntent: { state: 'disabled' },
                mcpServers: expect.arrayContaining([expect.objectContaining({
                    definitionKey: only.definitionKey, name: 'only', runtimeName: 'plugin:manifest-name:only', transport: 'http',
                })]),
            })
            expect(typeof only.definitionKey).toBe('string')
            const [instance] = pluginList.instances
            const [{ definitionKey }] = instance.skills
            expect(pluginBody).not.toContain('personal-skill-body')
            const detailPath = (view: string, id = instance.instanceId, key = definitionKey) =>
                `/api/plugins/skill-detail?${new URLSearchParams({ workspaceId: view, instanceId: id, definitionKey: key })}`
            expect((await app.request(detailPath('global'))).status).toBe(401)
            const detail = await app.request(detailPath('global'), { headers: authHeaders })
            expect(detail.status).toBe(200)
            expect(await detail.json()).toMatchObject({ body: expect.stringMatching(/^\s*personal-skill-body\s*$/), meta: {} })
            expect((await app.request(detailPath(workspaceId), { headers: authHeaders })).status).toBe(404)
            expect((await app.request(detailPath('global', instance.instanceId, '../settings.json'), { headers: authHeaders })).status).toBe(404)
            const project = (await listServers(`?workspaceId=${workspaceId}`)).servers.filter(s => s.name.startsWith('plugin:'))
            expect(project).toHaveLength(4)
            const definitions = project.filter(row => row.name === 'plugin:manifest-name:extra')
            expect(definitions.map(row => row.scope).sort()).toEqual(['local', 'project'])
            expect(definitions.every(row => row.approval === null && row.plugin?.id === 'repo-name@fixture' && row.plugin.enabled)).toBe(true)
            expect(new Set(definitions.map(row => row.plugin?.instanceId)).size).toBe(2)
            const workspacePlugins = async () => {
                const response = await app.request(`/api/plugins?workspaceId=${workspaceId}`, { headers: authHeaders })
                expect(response.status).toBe(200)
                return PluginListResponseSchema.parse(await response.json()).instances
            }
            const registered = await workspacePlugins()
            expect(registered.map(row => row.scope).sort()).toEqual(['local', 'project'])
            expect(registered.map(row => row.instanceId).sort()).toEqual(definitions.map(row => row.plugin!.instanceId).sort())
            expect(registered[0]?.displayGroupId).toBeTruthy()
            expect(registered[1]?.displayGroupId).toBe(registered[0]?.displayGroupId)
            for (const instance of registered) {
                const projectGuide = await app.request(detailPath(workspaceId, instance.instanceId), { headers: authHeaders })
                expect(projectGuide.status).toBe(200)
                expect(await projectGuide.json()).toMatchObject({ body: expect.stringMatching(/^\s*project-skill-body\s*$/) })
            }
            // 同 ID 和同名能力，不同版本或定义根不能合并。
            const differentRoot = join(plugins, 'cache', 'fixture', 'repo-name', '2.0.0')
            mkdirSync(join(differentRoot, '.claude-plugin'), { recursive: true })
            put(join(differentRoot, '.claude-plugin', 'plugin.json'), { name: 'manifest-name', mcpServers: { extra: { command: 'different' } } })
            installGuide(differentRoot, 'different-skill-body')
            for (const changed of [
                { installPath: differentRoot, version: '1.0.0' },
                { installPath: repoRoot, version: '2.0.0' },
            ]) {
                put(registry, { version: 2, plugins: { 'repo-name@fixture': [
                    { scope: 'project', projectPath: wsDir, installPath: repoRoot, version: '1.0.0' },
                    { scope: 'local', projectPath: wsDir, ...changed },
                ] } })
                const separate = await workspacePlugins()
                expect(separate).toHaveLength(2)
                expect(separate.every(row => !('displayGroupId' in row))).toBe(true)
            }
        } finally {
            rmSync(registry, { force: true })
            rmSync(projectSettings, { force: true })
            put(userSettings, { enabledMcpjsonServers: ['proj-approved'], disabledMcpjsonServers: ['proj-rejected'] })
        }
    })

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
            const systemRows = servers.filter(s => s.scope === 'system')
            expect(systemRows.map(s => s.name)).toEqual(['mobi-core', 'mobi-apps'])
            for (const row of systemRows) {
                expect(row.scope).toBe('system')
                expect(row.transport).toBe('sdk')
                expect(row.approval).toBeNull()
            }
        })
    })

    describe('项目视角（workspaceId=<id>）', () => {
        test('项目视角只装归属层：project + local；user-only 行不出现，同名裁决仍标 user 遮蔽', async () => {
            const { servers } = await listServers(`?workspaceId=${workspaceId}`)

            // 归属口径（对齐 skill 管理页；user-only 行归个人 tab，2026-11-23 修正生效口径偏离）
            expect(byName(servers, 'user-web')).toBeUndefined()

            const projApproved = byName(servers, 'proj-approved')!
            expect(projApproved).toMatchObject({ scope: 'project', transport: 'stdio', approval: 'approved' })

            const projRejected = byName(servers, 'proj-rejected')!
            expect(projRejected).toMatchObject({ scope: 'project', approval: 'rejected' })

            // 同名三档：local 定义生效；project/user 进冲突标记（user 只参与裁决不投影成行）；生效层是 local → 批准态不适用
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

    // ── 票 02：拨测状态面（独立 app 实例，注入 fake 拨测器） ──

    describe('GET /api/mcp/status（拨测状态面）', () => {
        /** 拨测后台任务异步收尾：留一个宏任务跑完 */
        const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0))

        /** fake SDK 全表：含清单外行（ghost）与系统行（mobi-core），验证对齐丢弃 */
        const fakeRows: McpServerStatus[] = [
            { name: 'user-web', status: 'connected', tools: [{ name: 'fetch_page', description: '抓取网页' }] },
            { name: 'user-stdio', status: 'needs-auth' },
            { name: 'shadowed', status: 'failed', error: 'connect ECONNREFUSED 127.0.0.1:9' },
            { name: 'ws-local', status: 'connected', tools: [{ name: 'local_tool' }] },
            { name: 'proj-approved', status: 'needs-auth' },
            { name: 'ghost', status: 'connected' },
            { name: 'mobi-core', status: 'connected' },
        ]

        let app2: ReturnType<typeof import('../../../src/web/server').createWebApp>
        let cleanupApp2: () => void
        let authHeaders2: Record<string, string>
        let workspaceId2: string
        let probeCount: number
        let seenCwds: string[]
        let versionBroken: boolean

        beforeAll(async () => {
            probeCount = 0
            seenCwds = []
            versionBroken = false
            const store2 = new Store(':memory:')
            const io2 = { of() { return { sockets: new Map() } } } as unknown as Server
            const registry2 = { getSocketIdForMethod() { return null } } as unknown as RpcRegistry
            const sse2 = { broadcast: () => {} } as unknown as SSEManager
            const engine2 = new SyncEngine(store2, io2, registry2, sse2)

            const setup = await setupTestApp(engine2, {
                store: store2,
                mcp: {
                    scanRoots: { claudeJsonPath, claudeConfigDir: claudeDir },
                    status: {
                        prober: async (cwd: string) => {
                            probeCount += 1
                            seenCwds.push(cwd)
                            return fakeRows
                        },
                        versionProber: async () => {
                            if (versionBroken) throw new Error('claude --version exited 1')
                            return '2.1.999-test'
                        },
                    },
                },
            })
            app2 = setup.app
            cleanupApp2 = () => {
                setup.cleanup()
                engine2.stop()
            }
            const token = await getAuthToken(app2)
            authHeaders2 = { Authorization: `Bearer ${token}` }

            const res = await app2.request('/api/workspaces', {
                method: 'POST',
                headers: { ...authHeaders2, 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: 'mcp-status-ws', folders: [{ path: wsDir, primary: true }] }),
            })
            const data = await res.json() as { workspace?: { id: string } }
            expect(data.workspace).toBeDefined()
            workspaceId2 = data.workspace!.id
        })

        afterAll(() => {
            cleanupApp2()
        })

        async function fetchStatus(query: string): Promise<{ res: Response; body: McpStatusResponse }> {
            const res = await app2.request(`/api/mcp/status${query}`, { headers: authHeaders2 })
            const raw = await res.json() as unknown
            // 协议守卫：200 响应整体必须过 shared schema（非 200 = 错误体，不走状态协议）
            if (res.status !== 200) return { res, body: raw as McpStatusResponse }
            const parsed = McpStatusResponseSchema.safeParse(raw)
            expect(parsed.success).toBe(true)
            return { res, body: parsed.success ? parsed.data : (raw as McpStatusResponse) }
        }

        test('冷启动 pending → 轮询 resolved；行按 name+scope 对齐清单，清单外与系统行丢弃', async () => {
            const first = await fetchStatus('?workspaceId=global')
            expect(first.res.status).toBe(200)
            expect(first.body).toEqual({ phase: 'pending', servers: [] })

            await settle()
            const second = await fetchStatus('?workspaceId=global')
            expect(second.res.status).toBe(200)
            if (second.body.phase !== 'resolved') throw new Error('expected resolved')
            expect(second.body.servers).toEqual([
                { name: 'shadowed', scope: 'user', status: 'failed', error: 'connect ECONNREFUSED 127.0.0.1:9' },
                { name: 'user-stdio', scope: 'user', status: 'needs-auth' },
                { name: 'user-web', scope: 'user', status: 'connected', tools: [{ name: 'fetch_page', description: '抓取网页' }] },
            ])
            expect(typeof second.body.probedAt).toBe('number')
            // global 拨测 cwd = mobi-probe-mcp 托管目录（$TMPDIR 下按进程隔离）
            expect(seenCwds[0]!.startsWith(join(tmpdir(), 'mobi-probe-mcp-'))).toBe(true)
        })

        test('缓存命中：同键再查不重拨，且与清单响应 name+scope 逐行一致', async () => {
            const countBefore = probeCount
            const { body } = await fetchStatus('?workspaceId=global')
            if (body.phase !== 'resolved') throw new Error('expected resolved')
            expect(probeCount).toBe(countBefore)

            // 与票 01 清单按 name+scope 对齐：状态行都能在清单（去掉系统行）里找到同键行
            const res = await app2.request('/api/mcp/servers?workspaceId=global', { headers: authHeaders2 })
            const listRaw = await res.json() as unknown
            const list = McpServerListResponseSchema.parse(listRaw).servers.filter(s => s.scope !== 'system')
            for (const row of body.servers) {
                const info = list.find(s => s.name === row.name)
                expect(info).toBeDefined()
                expect(row.scope).toBe(info!.scope)
            }
        })

        test('workspace 视角：project/local 行按清单 scope 对齐；cwd 用 workspace 自身目录', async () => {
            const first = await fetchStatus(`?workspaceId=${workspaceId2}`)
            expect(first.body.phase).toBe('pending')
            await settle()

            const { body } = await fetchStatus(`?workspaceId=${workspaceId2}`)
            if (body.phase !== 'resolved') throw new Error('expected resolved')
            expect(body.servers).toEqual([
                { name: 'proj-approved', scope: 'project', status: 'needs-auth' },
                { name: 'proj-rejected', scope: 'project', status: 'undetermined' },
                { name: 'shadowed', scope: 'local', status: 'failed', error: 'connect ECONNREFUSED 127.0.0.1:9' },
                { name: 'ws-local', scope: 'local', status: 'connected', tools: [{ name: 'local_tool' }] },
            ])
            expect(seenCwds[seenCwds.length - 1]!).toBe(wsDir)
        })

        test('refresh=1 强制重拨（无视缓存）', async () => {
            const countBefore = probeCount
            const first = await fetchStatus('?workspaceId=global&refresh=1')
            expect(first.body.phase).toBe('pending')
            await settle()
            expect(probeCount).toBe(countBefore + 1)
            const second = await fetchStatus('?workspaceId=global')
            expect(second.body.phase).toBe('resolved')
        })

        test('同轮逐行公布状态和工具，进行中刷新复用，截止保留已知结果', async () => {
            const { createMcpRoutes } = await import('../../../src/web/routes/mcp')
            const samples: ((rows: McpServerStatus[]) => void)[] = []
            let launches = 0
            const { app: routes, lifecycle } = createMcpRoutes(() => engine, {
                scanRoots: { claudeJsonPath, claudeConfigDir: claudeDir },
                status: {
                    versionProber: async () => '2.1.999-test',
                    probeTimeoutMs: 600,
                    sampleIntervalMs: 0,
                    openProbe: async () => {
                        launches++
                        return { sample: () => new Promise(resolve => samples.push(resolve)), close() {} }
                    },
                },
            })
            const get = async (refresh = false) => {
                const res = await routes.request(`/mcp/status?workspaceId=global${refresh ? '&refresh=1' : ''}`)
                expect(res.status).toBe(200)
                return McpStatusResponseSchema.parse(await res.json())
            }
            async function waitForSample() {
                for (let i = 0; i < 40 && !samples.length; i++) await Bun.sleep(2)
                const reply = samples.shift()
                if (!reply) throw new Error('SDK 未请求下一次采样')
                return reply
            }
            try {
                expect((await get()).phase).toBe('pending')
                const first = await waitForSample()
                first([
                    { name: 'user-web', status: 'connected' },
                    { name: 'user-stdio', status: 'needs-auth' },
                ])
                const next = await waitForSample()
                const partial = await get(true)
                expect(launches).toBe(1)
                expect(partial).toMatchObject({ phase: 'pending', servers: [
                    { name: 'shadowed', status: 'pending' },
                    { name: 'user-stdio', status: 'needs-auth' },
                    { name: 'user-web', status: 'connected' },
                ] })
                next([{ name: 'user-web', status: 'connected', tools: [] }])
                await waitForSample()
                expect(await get()).toMatchObject({ phase: 'pending', servers: [
                    { name: 'shadowed', status: 'pending' },
                    { name: 'user-stdio', status: 'needs-auth' },
                    { name: 'user-web', status: 'connected', tools: [] },
                ] })
                await Bun.sleep(620)
                expect(await get()).toMatchObject({ phase: 'resolved', servers: [
                    { name: 'shadowed', status: 'undetermined' },
                    { name: 'user-stdio', status: 'needs-auth' },
                    { name: 'user-web', status: 'connected', tools: [] },
                ] })
                expect(launches).toBe(1)
                expect(await get(true)).toMatchObject({ phase: 'pending', previousServers: [
                    { name: 'user-stdio', status: 'needs-auth' },
                    { name: 'user-web', status: 'connected', tools: [] },
                ] })
                expect(launches).toBe(2)
                const freshSample = await waitForSample()
                freshSample([{ name: 'user-web', status: 'connected' }])
                const recheckSample = await waitForSample()
                const refreshing = await get(true)
                expect(refreshing).toMatchObject({ phase: 'pending', previousServers: [{ name: 'user-stdio' }] })
                expect(refreshing.servers?.find(row => row.name === 'user-web')).toEqual({ name: 'user-web', scope: 'user', status: 'connected' })
                recheckSample([{ name: 'user-web', status: 'pending' }])
                await waitForSample()
                expect(await get()).toMatchObject({ phase: 'pending', previousServers: [{ name: 'user-stdio' }] })
                expect(launches).toBe(2)
            } finally {
                await lifecycle.stop()
            }
        })

        test('终态写入后满 60 秒才按需换轮，读取不续期，硬失效不带上次结果', async () => {
            const { createMcpRoutes } = await import('../../../src/web/routes/mcp')
            let now = 0
            let launches = 0
            let reply = Promise.withResolvers<McpServerStatus[]>()
            const { app: routes, lifecycle } = createMcpRoutes(() => engine, {
                scanRoots: { claudeJsonPath, claudeConfigDir: claudeDir },
                status: {
                    cacheNowMs: () => now,
                    versionProber: async () => '2.1.999-test',
                    prober: () => { launches++; return reply.promise },
                },
            })
            const get = async (query = '?workspaceId=global') => {
                const res = await routes.request(`/mcp/status${query}`)
                expect(res.status).toBe(200)
                return McpStatusResponseSchema.parse(await res.json())
            }
            const originalConfig = readFileSync(claudeJsonPath, 'utf8')
            try {
                expect(await get()).toEqual({ phase: 'pending', servers: [] })
                now = 15_000
                reply.resolve(fakeRows)
                await settle()
                const first = await get()
                if (first.phase !== 'resolved') throw new Error('expected resolved')
                now = 74_999
                expect(await get()).toEqual(first)
                now = 75_000
                await settle()
                expect(launches).toBe(1)
                reply = Promise.withResolvers<McpServerStatus[]>()
                const previousServers = first.servers
                const requests = await Promise.all([get(), get(), get('?workspaceId=global&refresh=1')])
                for (const result of requests) {
                    expect(result).toMatchObject({ phase: 'pending', previousServers })
                    expect(result.servers?.every(row => row.status === 'pending')).toBe(true)
                }
                expect(launches).toBe(2)
                expect(await get(`?workspaceId=${workspaceId}`)).toEqual({ phase: 'pending', servers: [] })
                const oldReply = reply
                reply = Promise.withResolvers<McpServerStatus[]>()
                const config = JSON.parse(originalConfig) as { mcpServers: Record<string, { url?: string }> }
                config.mcpServers['user-web']!.url = 'https://changed.example.test/mcp'
                writeFileSync(claudeJsonPath, JSON.stringify(config))
                expect(await get()).toEqual({ phase: 'pending', servers: [] })
                oldReply.resolve(fakeRows)
                await settle()
                const stillChecking = await get()
                expect(stillChecking.phase).toBe('pending')
                expect(stillChecking).not.toHaveProperty('previousServers')
                expect(stillChecking.servers?.every(row => row.status === 'pending')).toBe(true)
                reply.resolve([])
                await settle()
                const latest = await get()
                expect(latest).toMatchObject({ phase: 'resolved', servers: [{ status: 'undetermined' }, { status: 'undetermined' }, { status: 'undetermined' }] })
                expect(latest).not.toHaveProperty('previousServers')
            } finally {
                writeFileSync(claudeJsonPath, originalConfig)
                await lifecycle.stop()
            }
        })

        test('无效 workspaceId → 404', async () => {
            const { res } = await fetchStatus('?workspaceId=nope')
            expect(res.status).toBe(404)
        })

        test('版本探针失败 → 502 明确报错（不伪装 pending）', async () => {
            versionBroken = true
            try {
                const res = await app2.request('/api/mcp/status?workspaceId=global', { headers: authHeaders2 })
                expect(res.status).toBe(502)
                const body = await res.json() as { error?: string }
                expect(body.error).toContain('claude --version exited 1')
            } finally {
                versionBroken = false
            }
        })
    })

    describe('容错：坏 JSON / 缺文件 = 空清单不报错', () => {
        test('claude.json 坏 JSON → 200 + 仅系统行', async () => {
            writeFileSync(claudeJsonPath, '{broken json!!')
            try {
                const { res, servers } = await listServers('?workspaceId=global')
                expect(res.status).toBe(200)
                expect(servers.filter(s => s.scope !== 'system')).toEqual([])
                expect(servers.filter(s => s.scope === 'system')).toHaveLength(2)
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
                    expect(servers.filter(s => s.scope !== 'system')).toEqual([])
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
