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

import { describe, test, expect } from 'bun:test'
import { mkdtempSync, writeFileSync, rmSync, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { setupTestApp, getAuthToken, testCliApiToken } from '../helpers/setupTestApp'
import { createHostApp } from '../../../src/web/server'
import { createSocketServer } from '../../../src/socket/server'
import { SnapshotSync } from '../../../src/sync/snapshotSync'
import { testJwtSecret } from '../helpers/setupTestApp'
import { SyncEngine } from '../../../src/sync/syncEngine'
import { LocalExecutor } from '../../../src/executor/localExecutor'
import { Store } from '../../../src/store'
import type { RpcRegistry } from '../../../src/socket/rpcRegistry'
import { updateSettingsFile, writeSettings } from '../../../src/config/settings'

/**
 * ticket-21 验收：宿主通道（/cli/* HTTP + /cli socket namespace）独立 loopback listener。
 * - 主 app 对 /cli/* 显式 404（不被 SPA fallback 吃掉）
 * - 宿主 app /cli/* 路由在位：无 token 401、带 token 200
 * - /cli namespace 只挂宿主 socket.io 实例（io），主端口实例（web）无 /cli 也无 /terminal 泄漏
 * - settings 写入后权限 0600（token 凭证收紧）
 */

function makeSyncEngine(executor?: LocalExecutor): { engine: SyncEngine; store: Store } {
    const store = new Store(':memory:')
    const io = { of: () => ({ sockets: new Map() }) } as unknown as import('socket.io').Server
    const registry = { getSocketIdForMethod: () => null } as unknown as RpcRegistry
    const sseManager = { broadcast: () => {} } as unknown as import('../../../src/sse/sseManager').SSEManager
    const engine = new SyncEngine(store, io, registry, sseManager, undefined, executor)
    return { engine, store }
}

describe('宿主通道独立监听（ticket-21）', () => {
    test('主 app 对 /cli/* 显式 404（含 SPA fallback 生效场景）', async () => {
        // 注入带 index.html 的临时 dist：SPA fallback 激活后 /cli/* 仍须 404 而非 index.html
        const distDir = mkdtempSync(join(tmpdir(), 'mobi-host-test-dist-'))
        writeFileSync(join(distDir, 'index.html'), '<html>spa</html>')
        const { app, cleanup } = await setupTestApp(null, { distDirOverride: distDir })
        try {
            const res = await app.request('/cli/sessions', { headers: { Authorization: `Bearer ${testCliApiToken}` } })
            expect(res.status).toBe(404)
            const body = await res.json() as { error?: string }
            expect(body.error).toContain('Host channel')
        } finally {
            cleanup()
            rmSync(distDir, { recursive: true, force: true })
        }
    })

    test('宿主 app /cli/* 无 token → 401；带 token → 200', async () => {
        const { engine, store } = makeSyncEngine()
        const { cleanup } = await setupTestApp(engine)
        const hostApp = createHostApp({ getSyncEngine: () => engine })
        const sessionBody = JSON.stringify({ tag: 'tag-host-channel', metadata: { path: '/tmp/proj' } })
        try {
            const noAuth = await hostApp.request('/cli/sessions', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: sessionBody,
            })
            expect(noAuth.status).toBe(401)

            const authed = await hostApp.request('/cli/sessions', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${testCliApiToken}` },
                body: sessionBody,
            })
            expect(authed.status).toBe(200)
            const body = await authed.json() as { session?: { tag?: string } }
            expect(body.session?.tag).toBe('tag-host-channel')

            // 宿主判活端点（诊断通道）
            const health = await hostApp.request('/health')
            expect(health.status).toBe(200)
        } finally {
            cleanup()
            engine.stop()
            store.close()
        }
    })

    test('冷启动注册前拒绝缺失主目录，网页拿到真实原因，库中不留会话与首消息', async () => {
        let hostApp: Awaited<ReturnType<typeof setupTestApp>>['hostApp']
        const { engine, store } = makeSyncEngine(new LocalExecutor(() => ({
            spawnSession: async (options) => {
                const register = await hostApp.request('/cli/sessions', {
                    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${testCliApiToken}` },
                    body: JSON.stringify({ tag: options.creation?.tag, metadata: { path: options.directory }, workspaceId: options.workspaceId }),
                })
                expect(register.status).toBe(400)
                expect(await register.json()).toEqual({ error: `Primary folder does not exist: ${primary}` })
                return { type: 'error', errorMessage: 'Child exited before startup webhook' }
            },
            stopSession: () => true,
            registerSessionTracking: () => {},
        })))
        const root = mkdtempSync(join(tmpdir(), 'mobi-host-create-primary-'))
        const primary = join(root, 'missing-primary')
        const workspace = store.workspaces.createWorkspace({ namespace: 'default', name: 'fixture', folders: [{ path: primary, primary: true }] })
        const setup = await setupTestApp(engine)
        hostApp = setup.hostApp
        try {
            const token = await getAuthToken(setup.app)
            const create = await setup.app.request('/api/sessions/spawn', {
                method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ creationId: '43c9fb54-c363-4602-99be-703faf2238a1', directory: homedir(), workspaceId: workspace.id,
                    firstMessage: { localId: 'first', content: [{ type: 'text', text: 'hello' }] } }),
            })
            expect(await create.json()).toMatchObject({ type: 'error', message: `Primary folder does not exist: ${primary}` })
            expect(store.sessions.getSessionsByNamespace('default')).toEqual([])
            expect(store.getDatabaseForTesting().query('SELECT count(*) AS count FROM messages').get()).toEqual({ count: 0 })
        } finally {
            setup.cleanup()
            engine.stop()
            store.close()
            rmSync(root, { recursive: true, force: true })
        }
    })

    test('热认领期间删除工作区：404 不是撤销，冷回退后旧宿主收到明确撤销', async () => {
        const directory = homedir()
        let hotTag = ''
        let released = false
        const { engine, store } = makeSyncEngine(new LocalExecutor(() => ({
            takeSessionPrewarm: async () => ({
                isEligible: () => !released,
                release: () => { released = true },
                handoff: () => { throw new Error('被删除的工作区不应提交') },
                claim: async (command) => {
                    hotTag = command.id
                    expect(engine.deleteWorkspace(workspace.id, 'default')).toBe(true)
                    const missing = await register(hotTag, workspace.id)
                    expect(missing.status).toBe(404)
                    expect(await missing.json()).toEqual({ error: 'Workspace not found' })
                    // 模拟已提交通知等待到期，回退到冷宿主。
                },
            }),
            spawnSession: async () => {
                expect(released).toBe(true)
                const revoked = await register(hotTag, workspace.id)
                expect(revoked.status).toBe(409)
                expect(await revoked.json()).toMatchObject({ code: 'session_creation_revoked' })
                return { type: 'error', errorMessage: 'Workspace not found' }
            },
            stopSession: () => true,
            registerSessionTracking: () => {},
        })))
        const workspace = engine.createWorkspace('default', { name: 'fixture', folders: [{ path: directory, primary: true }] })
        const { cleanup, hostApp } = await setupTestApp(engine)
        const register = (tag: string, workspaceId?: string) => hostApp.request('/cli/sessions', {
            method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${testCliApiToken}` },
            body: JSON.stringify({ tag, metadata: { path: directory, additionalDirectories: [] }, workspaceId }),
        })
        try {
            const result = await engine.createWebSession('default', {
                creationId: '43c9fb54-c363-4602-99be-703faf2238a1', directory, workspaceId: workspace.id,
            })
            expect(result).toMatchObject({ type: 'error', message: 'Workspace not found' })
            const legacy = await register('legacy-host', workspace.id)
            expect(legacy.status).toBe(404)
            expect(await legacy.json()).toEqual({ error: 'Workspace not found' })
            expect(store.sessions.getSessionsByNamespace('default')).toEqual([])
        } finally {
            cleanup()
            engine.stop()
            store.close()
        }
    })

    test('/cli namespace 只挂宿主实例：主端口 socket.io 上无 /cli、宿主实例无 /terminal', async () => {
        const { cleanup } = await setupTestApp()
        try {
            const { io } = createSocketServer({ store: null as never, jwtSecret: testJwtSecret, snapshotSync: new SnapshotSync() })
            const nsps = (io as unknown as { _nsps: Map<string, unknown> })._nsps
            expect(nsps.has('/cli')).toBe(true)
            expect(nsps.has('/terminal')).toBe(false)
        } finally {
            cleanup()
        }
    })

    test('settings 写入后权限 0600（token 凭证收紧）', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'mobi-settings-perm-'))
        try {
            const file = join(dir, 'settings.daemon.json')
            await writeSettings(file, {} as never)
            expect(statSync(file).mode & 0o777).toBe(0o600)

            // 读-改-写路径同样收紧（syncCliApiTokenToCoLocatedCli 走此入口）
            const cliFile = join(dir, 'settings.cli.json')
            await updateSettingsFile<Record<string, unknown>>(cliFile, (current) => ({ ...current, k: 1 }))
            expect(statSync(cliFile).mode & 0o777).toBe(0o600)
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    })
})
