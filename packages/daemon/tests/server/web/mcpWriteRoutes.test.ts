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
 * MCP 写面路由集成测试（mcp-mgmt 票 04）：POST /api/mcp/servers、/remove、/edit。
 *
 * 走真实 fs fixture + 注入 fake CLI runner（模拟 `claude mcp` 的落盘行为：直接改写
 * fixture claude.json 的顶层/项目段），断言外部 HTTP 行为——
 * - 新增（form http user / form stdio local）：落盘生效、cwd 语义（local 把 workspace
 *   主目录传给 runner）、写后重扫清单随响应下发
 * - 编辑 = remove + re-add：fixture 最终态 = 新配置；re-add 失败时如实上报且状态可见
 *   （部分状态不静默：已删除的 server 从重扫清单里消失）
 * - 校验拦截：保留名 / 非法体 400；local 缺 workspaceId 400；未知 workspace 404
 * - CLI 失败透传：exit≠0 → 502 + stderr 原文 + 重扫清单
 * - 响应整体过 shared McpServerWriteResponseSchema（协议守卫）
 */
import { homedir, tmpdir } from 'node:os'
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test, expect, beforeAll, afterAll } from 'bun:test'
import type { Server } from 'socket.io'
import { SyncEngine } from '../../../src/sync/syncEngine'
import { Store } from '../../../src/store'
import type { RpcRegistry } from '../../../src/socket/rpcRegistry'
import type { SSEManager } from '../../../src/sse/sseManager'
import { setupTestApp, getAuthToken } from '../helpers/setupTestApp'
import { McpServerWriteResponseSchema, type McpServerInfo } from '@mobi/shared'
import type { McpCliRunner, McpCliSpawnResult } from '../../../src/mcp/mcpWriter'

/** workspaces 路由校验 folders 须落在宿主 home 内（同读面路由测试） */
const HOST_HOME = homedir()

/** fixture claude.json 文档形状（fake runner 与断言共用） */
interface FixtureClaudeJson {
    mcpServers: Record<string, Record<string, unknown>>
    projects: Record<string, { mcpServers: Record<string, Record<string, unknown>> }>
}

/**
 * fake CLI runner：按 `claude mcp` argv 语义改写 fixture claude.json（fake 到足以验证
 * 路由层的组装/cwd/重扫管线；CLI 自身的 zod 校验已由 writer 单测透传覆盖）。
 * failScript 注入失败：第 N 次调用起按脚本返回（exitCode/stderr），不再落盘。
 */
function fakeClaudeMcp(
    readFixture: () => FixtureClaudeJson,
    writeFixture: (doc: FixtureClaudeJson) => void,
    wsDir: string,
    failScript: Array<{ exitCode: number; stderr: string; stdout?: string }> = [],
): { runner: McpCliRunner; calls: Array<{ exe: string; args: string[]; cwd: string | undefined }> } {
    const calls: Array<{ exe: string; args: string[]; cwd: string | undefined }> = []
    const runner: McpCliRunner = async (exe, args, cwd, isolatedConfigDir?: string) => {
        const isolatedPath = isolatedConfigDir && join(isolatedConfigDir, '.claude.json')
        if (!isolatedPath) calls.push({ exe, args, cwd })
        const scripted = isolatedPath ? undefined : failScript.shift()
        if (scripted && scripted.exitCode !== 0) {
            return { exitCode: scripted.exitCode, stdout: '', stderr: scripted.stderr } satisfies McpCliSpawnResult
        }

        const doc: FixtureClaudeJson = isolatedPath
            ? existsSync(isolatedPath) ? JSON.parse(readFileSync(isolatedPath, 'utf-8')) : { mcpServers: {}, projects: {} }
            : readFixture()
        const sub = args[1]
        const scopeFlag = args.indexOf('-s')
        const scope = scopeFlag >= 0 ? args[scopeFlag + 1] : 'local'
        const target = scope === 'user'
            ? doc.mcpServers
            : (doc.projects[cwd ?? wsDir] ??= { mcpServers: {} }).mcpServers

        if (sub === 'remove') {
            const name = args[2]
            if (!(name in target)) {
                return { exitCode: 1, stdout: '', stderr: `No MCP server named "${name}" in ${scope} scope` }
            }
            delete target[name]
        } else if (sub === 'add-json') {
            const config = JSON.parse(args[3]) as Record<string, unknown>
            if (config.type === 'http' && !config.url) {
                return { exitCode: 1, stdout: '', stderr: 'Invalid configuration: url required' }
            }
            if (Object.hasOwn(target, args[2])) {
                return { exitCode: 1, stdout: '', stderr: 'already exists' }
            }
            target[args[2]] = config
        } else if (sub === 'add') {
            const tIdx = args.indexOf('--transport')
            if (tIdx >= 0) {
                // http/sse 表单：mcp add --transport <t> <name> <url> -H "K: V"… -s <scope>
                const name = args[tIdx + 2]
                const url = args[tIdx + 3]
                const headers: Record<string, string> = {}
                for (let i = 0; i < args.length; i++) {
                    if (args[i] === '-H') {
                        const [key, ...rest] = args[i + 1].split(': ')
                        headers[key] = rest.join(': ')
                    }
                }
                target[name] = { type: args[tIdx + 1], url, headers }
            } else {
                // stdio 表单：mcp add <name> -e K=V… -s <scope> -- <command> [args…]
                const name = args[2]
                const dashDash = args.indexOf('--')
                const command = args[dashDash + 1]
                const cmdArgs = args.slice(dashDash + 2)
                const env: Record<string, string> = {}
                for (let i = 0; i < args.length; i++) {
                    if (args[i] === '-e') {
                        const [key, ...rest] = args[i + 1].split('=')
                        env[key] = rest.join('=')
                    }
                }
                const entry: Record<string, unknown> = { type: 'stdio', command }
                if (cmdArgs.length) entry.args = cmdArgs
                if (Object.keys(env).length) entry.env = env
                target[name] = entry
            }
        }
        if (isolatedPath) writeFileSync(isolatedPath, JSON.stringify(doc))
        else writeFixture(doc)
        return {
            exitCode: scripted?.exitCode ?? 0,
            stdout: scripted?.stdout ?? 'ok',
            stderr: scripted?.stderr ?? '',
        }
    }
    return { runner, calls }
}

function byName(servers: McpServerInfo[], name: string): McpServerInfo | undefined {
    return servers.find(s => s.name === name)
}

describe('MCP 写面路由（POST servers / remove / edit）', () => {
    let app: ReturnType<typeof import('../../../src/web/server').createWebApp>
    let cleanupApp: () => void
    let authHeaders: Record<string, string>
    let workspaceId: string

    let fixtureRoot: string
    let wsDir: string
    let claudeDir: string
    let claudeJsonPath: string

    let fake: ReturnType<typeof fakeClaudeMcp>

    function readFixture(): FixtureClaudeJson {
        const raw = JSON.parse(readFileSync(claudeJsonPath, 'utf-8')) as Partial<FixtureClaudeJson>
        return {
            mcpServers: raw.mcpServers ?? {},
            projects: raw.projects ?? {},
        }
    }

    function writeFixture(doc: FixtureClaudeJson): void {
        writeFileSync(claudeJsonPath, JSON.stringify(doc))
    }

    /** 以当前 fake runner 起一个新 app（每段用例独立装配，失败脚本可注入） */
    async function startAppWith(runner: McpCliRunner, onUserMcpConfigChanged?: () => void): Promise<void> {
        const store = new Store(':memory:')
        const io = { of() { return { sockets: new Map() } } } as unknown as Server
        const registry = { getSocketIdForMethod() { return null } } as unknown as RpcRegistry
        const sseManager = { broadcast: () => {} } as unknown as SSEManager
        const engine = new SyncEngine(store, io, registry, sseManager)

        const setup = await setupTestApp(engine, {
            store,
            mcp: {
                scanRoots: { claudeJsonPath, claudeConfigDir: claudeDir },
                cliRunner: runner,
                claudeExecutablePath: async () => '/fake/claude',
                onUserMcpConfigChanged,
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
            body: JSON.stringify({ name: 'mcp-write-ws', folders: [{ path: wsDir, primary: true }] }),
        })
        const data = await res.json() as { workspace?: { id: string } }
        expect(data.workspace).toBeDefined()
        workspaceId = data.workspace!.id
    }

    beforeAll(() => {
        fixtureRoot = mkdtempSync(join(tmpdir(), 'mobi-mcp-write-fx-'))
        claudeDir = join(fixtureRoot, 'claude')
        mkdirSync(claudeDir, { recursive: true })
        claudeJsonPath = join(claudeDir, '.claude.json')
        wsDir = mkdtempSync(join(HOST_HOME, 'mobi-mcp-write-ws-'))
        writeFixture({
            mcpServers: { 'pre-existing': { type: 'http', url: 'https://example.com/mcp' } },
            projects: { [wsDir]: { mcpServers: {} } },
        })
    })

    afterAll(() => {
        if (cleanupApp) cleanupApp()
        rmSync(fixtureRoot, { recursive: true, force: true })
        rmSync(wsDir, { recursive: true, force: true })
    })

    async function post(path: string, body: unknown): Promise<{ status: number; data: Record<string, unknown> }> {
        const res = await app.request(path, {
            method: 'POST',
            headers: { ...authHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        })
        const data = await res.json() as Record<string, unknown>
        return { status: res.status, data }
    }

    /** 协议守卫：写面响应整体必须过 shared schema；返回 servers 便于行断言 */
    function guard(data: Record<string, unknown>): McpServerInfo[] {
        const parsed = McpServerWriteResponseSchema.safeParse(data)
        expect(parsed.success).toBe(true)
        return parsed.success ? (parsed.data.servers ?? []) : []
    }

    /** 还原 fixture（段间隔离；workspaceId 由各段自建 app 重新创建） */
    function resetFixture(): void {
        writeFixture({
            mcpServers: { 'pre-existing': { type: 'http', url: 'https://example.com/mcp' } },
            projects: { [wsDir]: { mcpServers: {} } },
        })
    }

    test('只在成功变更用户级定义后通知：新增、编辑、删除；局部写入、失败及同定义编辑不通知', async () => {
        const changes: Array<Record<string, unknown> | undefined> = []
        const { runner } = fakeClaudeMcp(readFixture, writeFixture, wsDir)
        await startAppWith(runner, () => { changes.push(readFixture().mcpServers.subject) })
        const original = { command: 'original' }
        const changed = { command: 'changed' }
        try {
            expect((await post('/api/mcp/servers', {
                name: 'subject', mode: 'json', scope: 'local', workspaceId, json: original,
            })).status).toBe(200)
            expect((await post('/api/mcp/servers/subject/edit', {
                mode: 'json', scope: 'local', workspaceId, json: changed,
            })).status).toBe(200)
            expect((await post('/api/mcp/servers/subject/remove', { scope: 'local', workspaceId })).status).toBe(200)
            expect((await post('/api/mcp/servers/subject/remove', { scope: 'user' })).status).toBe(502)
            expect(changes).toEqual([])

            expect((await post('/api/mcp/servers', {
                name: 'subject', mode: 'json', scope: 'user', json: original,
            })).status).toBe(200)
            expect(changes).toEqual([original])
            expect((await post('/api/mcp/servers/subject/edit', {
                mode: 'json', scope: 'user', json: original,
            })).status).toBe(200)
            expect((await post('/api/mcp/servers/subject/edit', {
                mode: 'json', scope: 'user', json: { type: 'http' },
            })).status).toBe(400)
            expect(changes).toEqual([original])

            expect((await post('/api/mcp/servers/subject/edit', {
                mode: 'json', scope: 'user', json: changed,
            })).status).toBe(200)
            expect(changes).toEqual([original, changed])
            expect((await post('/api/mcp/servers/subject/remove', { scope: 'user' })).status).toBe(200)
            expect(changes).toEqual([original, changed, undefined])
        } finally {
            cleanupApp()
            resetFixture()
        }
    })

    test('新增 form http（user scope）：落盘生效 + 写后重扫清单随响应 + ${VAR} 原样', async () => {
        await startAppWith(fakeClaudeMcp(readFixture, writeFixture, wsDir).runner)
        try {
            const { status, data } = await post('/api/mcp/servers', {
                mode: 'form', scope: 'user', name: 'new-web',
                form: { transport: 'http', url: 'https://example.com/new', headers: { Authorization: 'Bearer ${T}' } },
            })
            expect(status).toBe(200)
            const servers = guard(data)
            expect(data.error).toBeUndefined()
            expect(byName(servers, 'new-web')).toMatchObject({
                scope: 'user', transport: 'http', conflictScopes: [],
            })
            expect(byName(servers, 'new-web')!.config).toEqual({
                type: 'http', url: 'https://example.com/new', headers: { Authorization: 'Bearer ${T}' },
            })
            // 落盘真身（fake runner 模拟 CLI 写的 fixture）同样生效
            expect(readFixture().mcpServers['new-web']).toEqual({
                type: 'http', url: 'https://example.com/new', headers: { Authorization: 'Bearer ${T}' },
            })
        } finally {
            cleanupApp()
            resetFixture()
        }
    })

    test('新增 form stdio（local scope）：cwd 语义（runner 收到 workspace 主目录）+ 项目视角清单', async () => {
        const { runner, calls } = fakeClaudeMcp(readFixture, writeFixture, wsDir)
        await startAppWith(runner)
        try {
            const { status, data } = await post('/api/mcp/servers', {
                mode: 'form', scope: 'local', workspaceId, name: 'ws-stdio',
                form: { transport: 'stdio', command: 'npx', args: ['-y', 'm'], env: { K: '${V}' } },
            })
            expect(status).toBe(200)
            const servers = guard(data)
            // local 写入的项目视角清单含 project/local 两层结构（此处 user 行也在）
            expect(byName(servers, 'ws-stdio')).toMatchObject({ scope: 'local', transport: 'stdio' })
            // cwd 语义：runner 收到 workspace 主目录
            expect(calls).toHaveLength(1)
            expect(calls[0].cwd).toBe(wsDir)
            expect(readFixture().projects[wsDir].mcpServers['ws-stdio']).toMatchObject({ command: 'npx' })
        } finally {
            cleanupApp()
            resetFixture()
        }
    })

    test('校验拦截：保留名 400（CLI 同源文案）+ 非法体 400 + local 缺 workspaceId 400 + 未知 workspace 404', async () => {
        await startAppWith(fakeClaudeMcp(readFixture, writeFixture, wsDir).runner)
        try {
            const reserved = await post('/api/mcp/servers', {
                mode: 'form', scope: 'user', name: 'workspace',
                form: { transport: 'stdio', command: 'echo' },
            })
            expect(reserved.status).toBe(400)
            expect(reserved.data.error).toBe('Cannot add MCP server "workspace": this name is reserved.')
            guard(reserved.data) // 失败也带重扫清单

            const invalidBody = await post('/api/mcp/servers', {
                mode: 'form', scope: 'user', name: 'x', form: { transport: 'stdio' },
            })
            expect(invalidBody.status).toBe(400)

            const noWs = await post('/api/mcp/servers', {
                mode: 'form', scope: 'local', name: 'x', form: { transport: 'stdio', command: 'echo' },
            })
            expect(noWs.status).toBe(400)

            const badWs = await post('/api/mcp/servers', {
                mode: 'form', scope: 'local', workspaceId: 'nope', name: 'x',
                form: { transport: 'stdio', command: 'echo' },
            })
            expect(badWs.status).toBe(404)

            // 校验拦截全程零落盘
            expect(Object.keys(readFixture().mcpServers)).toEqual(['pre-existing'])
        } finally {
            cleanupApp()
            resetFixture()
        }
    })

    test('CLI 失败透传：exit≠0 → 502 + stderr 原文（失败瘦身：只带 error，不带清单）', async () => {
        // 不注入失败脚本：remove 不存在的 server 走 fake 的内置 not-found 分支
        // （复刻 CLI 实测 stderr：`No MCP server named "gone" in user scope` + exit 1）
        const { runner } = fakeClaudeMcp(readFixture, writeFixture, wsDir)
        await startAppWith(runner)
        try {
            // 名字 charset 在 writer 层先拦（400）；让 CLI 失败需绕过本地校验——
            // 用 remove 一个不存在的 server 触发 CLI not-found（stderr 透传通道同 add）
            const { status, data } = await post('/api/mcp/servers/gone/remove', { scope: 'user' })
            expect(status).toBe(502)
            expect(data.error).toBe('No MCP server named "gone" in user scope')
            // 失败瘦身（2026-11-23 simplify E2/A1）：失败清单此前无消费方（web 失效缓存
            // 重拉），validate 拦截路径还白扫一次盘——失败响应只带 error
            expect(data.servers).toBeUndefined()
        } finally {
            cleanupApp()
            resetFixture()
        }
    })

    test('删除（user scope）：落盘生效 + 响应清单不含被删行', async () => {
        await startAppWith(fakeClaudeMcp(readFixture, writeFixture, wsDir).runner)
        try {
            const { status, data } = await post('/api/mcp/servers/pre-existing/remove', { scope: 'user' })
            expect(status).toBe(200)
            const servers = guard(data)
            expect(data.error).toBeUndefined()
            expect(byName(servers, 'pre-existing')).toBeUndefined()
            expect(readFixture().mcpServers['pre-existing']).toBeUndefined()
        } finally {
            cleanupApp()
            resetFixture()
        }
    })

    test('编辑（local scope）= remove + re-add：runner 两步顺序、fixture 终态 = 新配置', async () => {
        writeFixture({
            mcpServers: {},
            projects: { [wsDir]: { mcpServers: { 'old-cli': { type: 'stdio', command: 'old-cmd' } } } },
        })
        const { runner, calls } = fakeClaudeMcp(readFixture, writeFixture, wsDir)
        await startAppWith(runner)
        try {
            const { status, data } = await post('/api/mcp/servers/old-cli/edit', {
                mode: 'form', scope: 'local', workspaceId,
                form: { transport: 'stdio', command: 'new-cmd', args: ['--fast'] },
            })
            expect(status).toBe(200)
            const servers = guard(data)
            expect(byName(servers, 'old-cli')!.config).toEqual({ type: 'stdio', command: 'new-cmd', args: ['--fast'] })
            // 两步编排：先 remove 后 add，同 cwd
            expect(calls.map(c => c.args[1])).toEqual(['remove', 'add'])
            expect(calls[0].cwd).toBe(wsDir)
            expect(calls[1].cwd).toBe(wsDir)
            expect(readFixture().projects[wsDir].mcpServers['old-cli'])
                .toEqual({ type: 'stdio', command: 'new-cmd', args: ['--fast'] })
        } finally {
            cleanupApp()
            resetFixture()
        }
    })

    test('编辑 re-add 失败：502 并恢复精确 local 定义，不动同名 user 定义', async () => {
        const original = { type: 'http', url: 'https://old.example.com/mcp', headers: { Authorization: '${TOKEN}' } }
        const shadowed = { command: 'shadowed-user' }
        writeFixture({
            mcpServers: { doomed: shadowed },
            projects: { [wsDir]: { mcpServers: { doomed: original } } },
        })
        const { runner } = fakeClaudeMcp(readFixture, writeFixture, wsDir, [
            { exitCode: 0, stderr: '' },
            { exitCode: 1, stderr: 'disk temporarily unavailable' },
        ])
        await startAppWith(runner)
        try {
            const { status, data } = await post('/api/mcp/servers/doomed/edit', {
                mode: 'form', scope: 'local', workspaceId,
                form: { transport: 'stdio', command: 'echo' },
            })
            expect(status).toBe(502)
            expect(data.editRecovery).toBe('restored')
            expect(String(data.error)).toContain('disk temporarily unavailable')
            expect(String(data.error)).toContain('OAuth')
            expect(readFixture().projects[wsDir].mcpServers.doomed).toEqual(original)
            expect(readFixture().mcpServers.doomed).toEqual(shadowed)
        } finally {
            cleanupApp()
            resetFixture()
        }
    })

    test('无效 JSON 候选只打到隔离配置；工作区旧定义不删除', async () => {
        const original = { type: 'http', url: 'https://old.example.com/mcp' }
        const fixtures = { mcpServers: {}, projects: { [wsDir]: { mcpServers: { old: original } } } }
        writeFixture(fixtures)
        const { runner, calls } = fakeClaudeMcp(readFixture, writeFixture, wsDir)
        await startAppWith(runner)
        try {
            const { status, data } = await post('/api/mcp/servers/old/edit', {
                mode: 'json', scope: 'local', workspaceId, json: { type: 'http' },
            })
            expect(status).toBe(400)
            expect(String(data.error)).toContain('url required')
            expect(calls).toEqual([])
            expect(readFixture()).toEqual(fixtures)
        } finally {
            cleanupApp()
            resetFixture()
        }
    })

    test('隔离预校验期间外部改动目标：不删除更新后的定义', async () => {
        const changed = { type: 'http', url: 'https://external.example.com/mcp' }
        writeFixture({ mcpServers: { old: { type: 'http', url: 'https://old.example.com/mcp' } }, projects: {} })
        const { runner, calls } = fakeClaudeMcp(readFixture, writeFixture, wsDir)
        await startAppWith(async (exe, args, cwd, isolatedConfigDir?: string) => {
            if (isolatedConfigDir) writeFixture({ mcpServers: { old: changed }, projects: {} })
            return runner(exe, args, cwd, isolatedConfigDir)
        })
        try {
            const result = await post('/api/mcp/servers/old/edit', { mode: 'json', scope: 'user', json: { command: 'new' } })
            expect(result.status).toBe(409)
            expect(result.data.editRecovery).toBe('conflict')
            expect(calls).toEqual([])
            expect(readFixture().mcpServers.old).toEqual(changed)
        } finally {
            cleanupApp()
            resetFixture()
        }
    })

    test('remove 之后外部建了同名定义：不为恢复覆盖它', async () => {
        const changed = { type: 'http', url: 'https://external.example.com/mcp' }
        writeFixture({ mcpServers: { old: { type: 'http', url: 'https://old.example.com/mcp' } }, projects: {} })
        const { runner, calls } = fakeClaudeMcp(readFixture, writeFixture, wsDir)
        await startAppWith(async (exe, args, cwd, isolatedConfigDir?: string) => {
            if (!isolatedConfigDir && args[1] === 'add-json') {
                writeFixture({ mcpServers: { old: changed }, projects: {} })
            }
            return runner(exe, args, cwd, isolatedConfigDir)
        })
        try {
            const result = await post('/api/mcp/servers/old/edit', { mode: 'json', scope: 'user', json: { command: 'new' } })
            expect(result.status).toBe(502)
            expect(result.data.editRecovery).toBe('conflict')
            expect(calls.map(c => c.args[1])).toEqual(['remove', 'add-json'])
            expect(readFixture().mcpServers.old).toEqual(changed)
        } finally {
            cleanupApp()
            resetFixture()
        }
    })

    test('remove 已写盘却返回失败：恢复旧定义，不执行候选写入', async () => {
        const original = { type: 'http', url: 'https://old.example.com/mcp' }
        writeFixture({ mcpServers: { old: original }, projects: {} })
        const { runner, calls } = fakeClaudeMcp(readFixture, writeFixture, wsDir)
        await startAppWith(async (exe, args, cwd, isolatedConfigDir?: string) => {
            const result = await runner(exe, args, cwd, isolatedConfigDir)
            return !isolatedConfigDir && args[1] === 'remove'
                ? { ...result, exitCode: 1, stderr: 'post-remove failure' }
                : result
        })
        try {
            const result = await post('/api/mcp/servers/old/edit', { mode: 'json', scope: 'user', json: { command: 'new' } })
            expect(result.status).toBe(502)
            expect(result.data.editRecovery).toBe('restored')
            expect(String(result.data.error)).toContain('post-remove failure')
            expect(calls.map(c => c.args[1])).toEqual(['remove', 'add-json'])
            expect(readFixture().mcpServers.old).toEqual(original)
        } finally {
            cleanupApp()
            resetFixture()
        }
    })

    test('旧网页提交过时定义：在启动 CLI 前返回 409', async () => {
        const changed = { type: 'http', url: 'https://external.example.com/mcp' }
        writeFixture({ mcpServers: { old: changed }, projects: {} })
        const { runner, calls } = fakeClaudeMcp(readFixture, writeFixture, wsDir)
        await startAppWith(runner)
        try {
            const result = await post('/api/mcp/servers/old/edit', {
                mode: 'json', scope: 'user', json: { command: 'new' }, expectedConfig: { command: 'stale' },
            })
            expect(result.status).toBe(409)
            expect(result.data.editRecovery).toBe('conflict')
            expect(calls).toEqual([])
            expect(readFixture().mcpServers.old).toEqual(changed)
        } finally {
            cleanupApp()
            resetFixture()
        }
    })

    test('daemon 内并发新增不能占用编辑过程中暂空的同名定义', async () => {
        const original = { type: 'http', url: 'https://old.example.com/mcp' }
        writeFixture({ mcpServers: { old: original }, projects: {} })
        const { runner, calls } = fakeClaudeMcp(readFixture, writeFixture, wsDir)
        const inRemove = Promise.withResolvers<void>()
        const releaseRemove = Promise.withResolvers<void>()
        await startAppWith(async (exe, args, cwd, isolatedConfigDir?: string) => {
            const result = await runner(exe, args, cwd, isolatedConfigDir)
            if (!isolatedConfigDir && args[1] === 'remove') {
                inRemove.resolve()
                await releaseRemove.promise
            }
            return result
        })
        try {
            const editing = post('/api/mcp/servers/old/edit', { mode: 'json', scope: 'user', json: { command: 'new' } })
            await inRemove.promise
            const adding = post('/api/mcp/servers', { mode: 'json', name: 'old', scope: 'user', json: { command: 'concurrent' } })
            await Bun.sleep(0)
            releaseRemove.resolve()
            const [edited, added] = await Promise.all([editing, adding])
            expect(edited.status).toBe(200)
            expect(added.status).toBe(502)
            expect(calls.map(c => c.args[1])).toEqual(['remove', 'add-json', 'add-json'])
            expect(readFixture().mcpServers.old).toEqual({ command: 'new' })
        } finally {
            releaseRemove.resolve()
            cleanupApp()
            resetFixture()
        }
    })

    test('候选和自动恢复都写失败：明确进入 missing 恢复状态，可用新增恢复旧定义', async () => {
        const original = { type: 'http', url: 'https://old.example.com/mcp' }
        writeFixture({ mcpServers: { old: original }, projects: {} })
        const { runner } = fakeClaudeMcp(readFixture, writeFixture, wsDir, [
            { exitCode: 0, stderr: '' },
            { exitCode: 1, stderr: 'candidate failure' },
            { exitCode: 1, stderr: 'restore failure' },
        ])
        await startAppWith(runner)
        try {
            const failed = await post('/api/mcp/servers/old/edit', { mode: 'json', scope: 'user', json: { command: 'new' } })
            expect(failed.status).toBe(502)
            expect(failed.data.editRecovery).toBe('missing')
            expect(String(failed.data.error)).toContain('restore failure')
            expect(readFixture().mcpServers.old).toBeUndefined()
            const restored = await post('/api/mcp/servers', { mode: 'json', scope: 'user', name: 'old', json: original })
            expect(restored.status).toBe(200)
            expect(readFixture().mcpServers.old).toEqual(original)
        } finally {
            cleanupApp()
            resetFixture()
        }
    })
})
