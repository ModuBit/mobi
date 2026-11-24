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
 * MCP OAuth 路由集成测试（mcp-mgmt 票 08）。
 *
 * 注入 fake probe 会话 / fake CLI login 进程 / fake 时钟，断言外部 HTTP 行为：
 * - POST /servers/:name/authenticate：200 { authUrl }（redirectUri 携带 daemon 回调
 *   基址 + flow 键）/ authenticate 失败 502 / 无效 workspaceId 404 / workspace 视角
 *   cwd 下传
 * - GET /api/mcp/oauth/callback：flow 命中 → 200 HTML 成功页 + 同实例喂回完整回调
 *   URL + 状态重拨触发；未命中 → 200 HTML 过期页（不 500）；**无鉴权头可达**
 *   （IdP 浏览器重定向，auth 中间件豁免本路径）；非 GET → 405
 * - 方案 C：POST /servers/:name/login → { loginUrl }；POST .../login/pasteback →
 *   { ok: true } + 状态重拨；无流程 502；坏 body 400
 * - 清除授权：POST /servers/:name/clear-auth → { ok: true } + 状态重拨；会话失败 502
 * - TTL 过期兜底：时钟越过 TTL 后 GET /status（拨测不参与回收）→ 回调惰性判定转过期页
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
import type { McpOAuthProbeSession, McpCliLoginProcess, OAuthSessionFactory, LoginSessionFactory } from '../../../src/mcp/mcpDeps'
import type { McpAuthenticateResult } from '@mobi/node-core/claudeSdk/types'

const HOST_HOME = homedir()
const CALLBACK_BASE = 'http://daemon.test'
const AUTH_RESULT: McpAuthenticateResult = {
    authUrl: 'https://idp.test/authorize?client_id=abc',
    requiresUserAction: true,
    callbackExpected: true,
    redirectScheme: 'custom',
    state: 'st-1',
}

describe('MCP OAuth 授权面（票 08）', () => {
    let app: ReturnType<typeof import('../../../src/web/server').createWebApp>
    let cleanupApp: () => void
    let authHeaders: Record<string, string>
    let workspaceId: string
    let wsDir: string

    // fake 会话 / 进程收集面（beforeAll 里组装，用例内读取）
    let sessions: Array<McpOAuthProbeSession & { redirectUris: string[]; submittedUrls: string[]; calls: string[] }>
    let spawnCwds: string[]
    let loginProcesses: Array<McpCliLoginProcess & { calls: string[]; pastedUrl: string | null }>
    let loginSeenArgs: Array<{ exe: string; args: string[]; cwd: string | undefined }>
    let refreshViews: Array<{ kind: 'global' } | { kind: 'workspace'; path: string }>
    let authenticateError: Error | null
    let loginUrlError: Error | null
    let clearAuthError: Error | null
    let fakeNowBox: { value: number }
    let fixtureRoot: string
    let claudeJsonPath: string

    function makeFakeSession() {
        const calls: string[] = []
        const redirectUris: string[] = []
        const submittedUrls: string[] = []
        return {
            pid: 4242,
            calls,
            redirectUris,
            submittedUrls,
            async authenticate(serverName: string, redirectUri: string) {
                calls.push(`authenticate:${serverName}`)
                redirectUris.push(redirectUri)
                if (authenticateError) throw authenticateError
                return AUTH_RESULT
            },
            async submitCallbackUrl(_serverName: string, callbackUrl: string) {
                calls.push('submitCallbackUrl')
                submittedUrls.push(callbackUrl)
                return {}
            },
            async clearAuth(serverName: string) {
                calls.push(`clearAuth:${serverName}`)
                if (clearAuthError) throw clearAuthError
                return {}
            },
            kill() {
                calls.push('kill')
            },
        }
    }

    function makeSpawnFactory(): OAuthSessionFactory {
        return async (cwd, onPid) => {
            spawnCwds.push(cwd)
            const session = makeFakeSession()
            sessions.push(session)
            onPid(4242 + sessions.length)
            return session
        }
    }

    function makeLoginFactory(): LoginSessionFactory {
        return async (exe, args, cwd) => {
            loginSeenArgs.push({ exe, args, cwd })
            const calls: string[] = []
            const proc = {
                pid: 5000 + loginProcesses.length,
                calls,
                pastedUrl: null as string | null,
                async readLoginUrl() {
                    calls.push('readLoginUrl')
                    if (loginUrlError) throw loginUrlError
                    return 'https://idp.test/authorize?client_id=xyz'
                },
                async pasteback(callbackUrl: string) {
                    calls.push('pasteback')
                    proc.pastedUrl = callbackUrl
                },
                kill() {
                    calls.push('kill')
                },
            }
            loginProcesses.push(proc)
            return proc
        }
    }

    beforeAll(async () => {
        fixtureRoot = mkdtempSync(join(tmpdir(), 'mobi-mcp-oauth-routes-fx-'))
        const claudeDir = join(fixtureRoot, 'claude')
        mkdirSync(claudeDir, { recursive: true })
        claudeJsonPath = join(claudeDir, '.claude.json')
        writeFileSync(claudeJsonPath, JSON.stringify({ mcpServers: { 'user-web': { type: 'http', url: 'https://example.com/mcp' } } }))

        wsDir = mkdtempSync(join(HOST_HOME, 'mobi-mcp-oauth-ws-'))
        writeFileSync(join(wsDir, '.mcp.json'), JSON.stringify({ mcpServers: { 'ws-web': { type: 'http', url: 'https://ws.example.com/mcp' } } }))

        sessions = []
        spawnCwds = []
        loginProcesses = []
        loginSeenArgs = []
        refreshViews = []
        authenticateError = null
        loginUrlError = null
        clearAuthError = null
        fakeNowBox = { value: 1_000_000 }

        const store = new Store(':memory:')
        const io = { of() { return { sockets: new Map() } } } as unknown as Server
        const registry = { getSocketIdForMethod() { return null } } as unknown as RpcRegistry
        const sseManager = { broadcast: () => {} } as unknown as SSEManager
        const engine = new SyncEngine(store, io, registry, sseManager)

        const setup = await setupTestApp(engine, {
            store,
            mcp: {
                scanRoots: { claudeJsonPath, claudeConfigDir: claudeDir },
                status: {
                    prober: async () => [],
                    versionProber: async () => '2.1.999-test',
                },
                oauth: {
                    spawnSession: makeSpawnFactory(),
                    loginSpawn: makeLoginFactory(),
                    callbackBaseUrl: CALLBACK_BASE,
                    refreshStatus: view => refreshViews.push(view),
                    now: () => fakeNowBox.value,
                },
            },
        })
        app = setup.app
        cleanupApp = () => {
            setup.cleanup()
            engine.stop()
        }
        const token = await getAuthToken(app)
        authHeaders = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }

        const res = await app.request('/api/workspaces', {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({ name: 'oauth-test-ws', folders: [{ path: wsDir, primary: true }] }),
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

    // ── 发起（方案 D） ──

    test('POST authenticate：200 { authUrl }，redirectUri = 回调基址 + flow 键', async () => {
        const res = await app.request('/api/mcp/servers/user-web/authenticate', {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({}),
        })
        expect(res.status).toBe(200)
        const body = await res.json() as { authUrl: string; flowId: string }
        expect(body.authUrl).toBe(AUTH_RESULT.authUrl)

        const redirectUri = sessions[0]!.redirectUris[0]!
        expect(redirectUri).toBe(`${CALLBACK_BASE}/api/mcp/oauth/callback?flow=${body.flowId}`)
        const statusPath = `/api/mcp/oauth/flows/${body.flowId}`
        const noAuth = await app.request(statusPath)
        expect(noAuth.status).toBe(401)
        const status = await app.request(statusPath, { headers: authHeaders })
        expect(status.headers.get('cache-control')).toBe('no-store')
        expect(await status.json()).toEqual({ status: 'pending' })
    })

    test('workspace 视角：body.workspaceId → probe cwd = workspace 目录', async () => {
        spawnCwds.length = 0
        await app.request('/api/mcp/servers/ws-web/authenticate', {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({ workspaceId }),
        })
        expect(spawnCwds[spawnCwds.length - 1]).toBe(wsDir)
    })

    test('authenticate 失败（SDK 控制请求 reject）→ 502 + 错误透传', async () => {
        authenticateError = new Error('SDK auth failed: discovery broken')
        try {
            const res = await app.request('/api/mcp/servers/user-web/authenticate', {
                method: 'POST',
                headers: authHeaders,
                body: JSON.stringify({}),
            })
            expect(res.status).toBe(502)
            const body = await res.json() as { error?: string }
            expect(body.error).toContain('discovery broken')
        } finally {
            authenticateError = null
        }
    })

    test('无效 workspaceId → 404', async () => {
        const res = await app.request('/api/mcp/servers/user-web/authenticate', {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({ workspaceId: 'nope' }),
        })
        expect(res.status).toBe(404)
    })

    // ── 回调路由 ──

    /** 从最近一次 fake session 的 redirectUri 取 flow 键 */
    function lastFlowId(): string {
        return new URL(sessions[sessions.length - 1]!.redirectUris[0]!).searchParams.get('flow')!
    }

    test('回调命中：200 HTML 成功页 + 同实例喂回完整回调 URL + 状态重拨触发', async () => {
        await app.request('/api/mcp/servers/user-web/authenticate', {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({}),
        })
        const flow = lastFlowId()
        const callbackUrl = `${CALLBACK_BASE}/api/mcp/oauth/callback?flow=${flow}&code=abc&state=st-1`

        // IdP 浏览器重定向不带任何鉴权头——200 即豁免鉴权的直接证据
        const res = await app.request(callbackUrl.replace(CALLBACK_BASE, ''), { method: 'GET' })
        expect(res.status).toBe(200)
        const html = await res.text()
        expect(html).toContain('授权成功')
        expect(res.headers.get('content-type')).toContain('text/html')

        const session = sessions[sessions.length - 1]!
        expect(session.submittedUrls[0]).toContain('flow=')
        expect(session.submittedUrls[0]).toContain('code=abc')
        expect(session.submittedUrls[0]).toContain('state=st-1')
        expect(session.calls).toContain('kill')
        expect(refreshViews.length).toBe(1)
        const status = await app.request(`/api/mcp/oauth/flows/${flow}`, { headers: authHeaders })
        expect(await status.json()).toEqual({ status: 'success' })
    })

    test('回调未命中（未知 / 迟到 flow）→ 200 HTML 过期页（不 500）', async () => {
        const res = await app.request(`/api/mcp/oauth/callback?flow=stale-flow&code=x&state=y`, { method: 'GET' })
        expect(res.status).toBe(200)
        const html = await res.text()
        expect(html).toContain('已过期')
        expect(html).toContain('重试')
    })

    test('非 GET 回调 → 405 拒绝', async () => {
        const res = await app.request('/api/mcp/oauth/callback?flow=x&code=y', {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({}),
        })
        expect(res.status).toBe(405)
    })

    // ── 方案 C 兜底 ──

    test('POST login → 200 { loginUrl }；pasteback → 200 { ok: true } + 状态重拨', async () => {
        const start = await app.request('/api/mcp/servers/user-web/login', {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({}),
        })
        expect(start.status).toBe(200)
        const started = await start.json() as { flowId: string; loginUrl: string }
        expect(started).toEqual({ flowId: expect.any(String), loginUrl: 'https://idp.test/authorize?client_id=xyz' })

        const refreshBefore = refreshViews.length
        const paste = await app.request('/api/mcp/servers/user-web/login/pasteback', {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({ flowId: started.flowId, callbackUrl: 'http://localhost:8765/callback?code=pasted' }),
        })
        expect(paste.status).toBe(200)
        expect(await paste.json()).toEqual({ ok: true })
        expect(loginProcesses[0]!.pastedUrl).toBe('http://localhost:8765/callback?code=pasted')
        expect(refreshViews.length).toBe(refreshBefore + 1)

        // 条目已清：再次 pasteback 无流程 → 502
        const again = await app.request('/api/mcp/servers/user-web/login/pasteback', {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({ flowId: started.flowId, callbackUrl: 'http://x' }),
        })
        expect(again.status).toBe(502)
    })

    test('pasteback 坏 body（缺 callbackUrl）→ 400', async () => {
        const res = await app.request('/api/mcp/servers/user-web/login/pasteback', {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({}),
        })
        expect(res.status).toBe(400)
    })

    test('login 失败（CLI 读不到授权 URL）→ 502', async () => {
        loginUrlError = new Error('claude mcp login exited 1: not found')
        try {
            const res = await app.request('/api/mcp/servers/nope/login', {
                method: 'POST',
                headers: authHeaders,
                body: JSON.stringify({}),
            })
            expect(res.status).toBe(502)
        } finally {
            loginUrlError = null
        }
    })

    // ── 清除授权 ──

    test('POST clear-auth → 200 { ok: true } + mcpClearAuth + 状态重拨；会话失败 502', async () => {
        const refreshBefore = refreshViews.length
        const res = await app.request('/api/mcp/servers/user-web/clear-auth', {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({}),
        })
        expect(res.status).toBe(200)
        expect(await res.json()).toEqual({ ok: true })
        const session = sessions[sessions.length - 1]!
        expect(session.calls).toContain('clearAuth:user-web')
        expect(session.calls).toContain('kill')
        expect(refreshViews.length).toBe(refreshBefore + 1)

        clearAuthError = new Error('Server not found: nope')
        try {
            const failed = await app.request('/api/mcp/servers/nope/clear-auth', {
                method: 'POST',
                headers: authHeaders,
                body: JSON.stringify({}),
            })
            expect(failed.status).toBe(502)
        } finally {
            clearAuthError = null
        }
    })

    // ── TTL 过期兜底（回收不依赖拨测路由） ──

    test('时钟越过 TTL 后回调惰性回收转过期页（status 路由不再有第三回收入口）', async () => {
        await app.request('/api/mcp/servers/user-web/authenticate', {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({}),
        })
        const flow = lastFlowId()

        // 时钟越过 TTL（10 分钟），打一次 status（拨测不读 pending 流表、不参与回收）——
        // 回调读路径惰性判定兜住过期
        fakeNowBox.value += 601_000
        const status = await app.request('/api/mcp/status?workspaceId=global', { headers: authHeaders })
        expect(status.status).toBe(200)

        const res = await app.request(`/api/mcp/oauth/callback?flow=${flow}&code=late&state=st-1`, { method: 'GET' })
        expect(res.status).toBe(200)
        expect(await res.text()).toContain('已过期')
    })
})
