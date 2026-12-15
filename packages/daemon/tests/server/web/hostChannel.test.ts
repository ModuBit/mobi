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

import { describe, test, expect, spyOn } from 'bun:test'
import { mkdtempSync, writeFileSync, rmSync, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { io as connectSocket, type Socket } from 'socket.io-client'
import { MetadataSchema, type ClientToServerEvents, type ServerToClientEvents } from '@mobi/shared'
import { setupTestApp, getAuthToken, testCliApiToken } from '../helpers/setupTestApp'
import { createHostApp } from '../../../src/web/server'
import { createSocketServer } from '../../../src/socket/server'
import { SnapshotSync } from '../../../src/sync/snapshotSync'
import { testJwtSecret } from '../helpers/setupTestApp'
import { SyncEngine } from '../../../src/sync/syncEngine'
import { LocalExecutor } from '../../../src/executor/localExecutor'
import { Store } from '../../../src/store'
import { RpcRegistry } from '../../../src/socket/rpcRegistry'
import { SessionSocketOwners } from '../../../src/socket/sessionSocketOwners'
import { registerCliHandlers, type CliHandlersDeps } from '../../../src/socket/handlers/cli'
import { BackgroundTaskTracker } from '../../../src/sync/backgroundTaskTracker'
import type { ExecutorBridge } from '../../../src/executor/lifecycle'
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

    test.each([false, true])('严格注册成功后、附着前归档：上一代悬挂 active=%s，迟到宿主不得附着或补投', async (staleActive) => {
        const revokeCalls: string[] = []
        const bridge = { revokeSessionStartup: (id: string) => { revokeCalls.push(id) } } as ExecutorBridge
        const { engine, store } = makeSyncEngine(new LocalExecutor(() => bridge))
        const owners = new SessionSocketOwners()
        engine.setCliAttachedProbe(id => owners.has(id))
        const { cleanup, hostApp } = await setupTestApp(engine)
        try {
            const metadata = { path: homedir(), host: 'old-host', lifecycleState: 'exited' }
            const { id } = engine.getOrCreateSession('archive-before-attach', metadata, null, 'default')
            const registered = await hostApp.request('/cli/sessions', {
                method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${testCliApiToken}` },
                body: JSON.stringify({ existingSessionId: id, metadata: { path: metadata.path, host: 'new-host' } }),
            })
            expect(registered.status).toBe(200)
            if (staleActive) engine.handleSessionAlive({ sid: id, time: Date.now(), running: false })
            const archiving = engine.archiveSession(id)

            const effects: string[] = []
            const socket = {
                id: 'late-host', data: { namespace: 'default' }, handshake: { auth: { sessionId: id, requestAttachConfig: true } },
                join: () => effects.push('join'), disconnect: () => effects.push('disconnect'), on: () => {},
                emit: () => effects.push('attach-config'),
            }
            registerCliHandlers(socket as never, {
                store, sessionSocketOwners: owners, io: {} as CliHandlersDeps['io'],
                rpcRegistry: new RpcRegistry(), backgroundTaskTracker: new BackgroundTaskTracker(), snapshotSync: new SnapshotSync(),
                onCliAttached: () => effects.push('redeliver'),
            })

            await expect(archiving).resolves.toEqual({ ok: true })
            expect(store.sessions.getSession(id)?.status).toBe('archived')
            expect(effects).toEqual(['disconnect'])
            expect(owners.has(id)).toBe(false)
            expect(revokeCalls).toEqual([id])
        } finally {
            cleanup()
            engine.stop()
            store.close()
        }
    })

    test.each([true, false])('删除活跃但未完成激活的分叉：真实附着=%s', async (attached) => {
        const { engine, store } = makeSyncEngine()
        const { app, cleanup } = await setupTestApp(engine)
        try {
            const { id } = engine.getOrCreateSession('delete-idle-fork', {
                path: homedir(), host: 'test-host', lifecycleState: 'exited',
                forkFrom: { parentSessionId: 'parent', parentNativeId: 'parent-native', anchorNativeId: 'anchor' },
            }, null, 'default')
            // 新一代宿主已经上线，但 HTTP 严格注册保留上一代的 exited 元数据。
            engine.setCliAttachedProbe(sid => sid === id && attached)
            engine.handleSessionAlive({ sid: id, time: Date.now(), running: false })
            expect(engine.getSession(id)).toMatchObject({ active: true, running: false })
            const gate = spyOn(engine['rpcGateway'], 'dormancyCheck').mockResolvedValue({ ok: true, blockers: [] })
            const stop = spyOn(engine['rpcGateway'], 'killSession').mockImplementation(async () => {
                expect(store.sessions.getSession(id)).not.toBeNull()
            })

            const token = await getAuthToken(app)
            const response = await app.request(`/api/sessions/${id}`, {
                method: 'DELETE', headers: { Authorization: `Bearer ${token}` },
            })
            expect(response.status).toBe(200)
            expect(gate).toHaveBeenCalledTimes(attached ? 1 : 0)
            expect(stop).toHaveBeenCalledTimes(attached ? 1 : 0)
            expect(store.sessions.getSession(id)).toBeNull()
        } finally {
            cleanup()
            engine.stop()
            store.close()
        }
    })

    test('严格注册按原行 ID，不按同名 tag 或 creation tag；只更新宿主环境', async () => {
        const { engine, store } = makeSyncEngine()
        engine.setCliAttachedProbe(() => false)
        const { cleanup, hostApp } = await setupTestApp(engine)
        try {
            const namespace = 'other'
            const workspace = engine.createWorkspace(namespace, { name: 'fixture', folders: [{ path: homedir(), primary: true }] })
            const forkFrom = { parentSessionId: 'parent', parentNativeId: 'parent-native', anchorNativeId: 'anchor' }
            const path = homedir()
            const tag = 'shared-tag'
            const original = store.sessions.getOrCreateSession('original', {
                path, host: 'old-host', name: 'old-name', nativeSessionId: 'original-native', additionalDirectories: [],
                futureMetadata: { preserved: true },
            }, { controlledByUser: true }, namespace, { model: 'old-model' }, workspace.id)
            const fork = store.sessions.getOrCreateSession('fork', { path, host: 'old-host', forkFrom, nativeSessionId: 'planned-fork-native' }, null, namespace)
            const noNative = store.sessions.getOrCreateSession('no-native', { path, host: 'old-host' }, null, namespace)
            const other = store.sessions.getOrCreateSession(tag, { path, host: 'other-host', nativeSessionId: 'original-native' }, null, namespace)
            store.sessions.replaceSessionTag(original.id, namespace, tag)
            const creationTag = 'web-create:stale-creation-tag'
            store.sessions.replaceSessionTag(fork.id, namespace, creationTag)

            const post = (body: unknown) => hostApp.request('/cli/sessions', {
                method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${testCliApiToken}:${namespace}` },
                body: JSON.stringify(body),
            })
            const res = await post({
                existingSessionId: original.id, tag, workspaceId: 'invalid-and-ignored', agentState: {}, runtimeState: { model: 'wrong' },
                metadata: { path, host: 'new-host', startedBy: 'daemon', hostPid: 123, nativeSessionId: 'wrong', name: 'wrong', additionalDirectories: ['/wrong'] },
            })
            expect(res.status).toBe(200)
            expect(await res.json()).toMatchObject({
                session: { id: original.id, tag, workspaceId: workspace.id, updatedAt: original.updatedAt,
                    runtimeState: { model: 'old-model' }, agentState: { controlledByUser: true },
                    metadata: { host: 'new-host', hostPid: 123, startedBy: 'daemon', name: 'old-name', nativeSessionId: 'original-native', additionalDirectories: [] } },
                workspace: { id: workspace.id },
            })
            expect(store.sessions.getSession(original.id)?.metadata).toMatchObject({ futureMetadata: { preserved: true } })
            expect(store.sessions.getSession(other.id)).toEqual(other)

            // fork 保留原生激活计划，即使注册附带无法提交的创建 tag。
            const forkRes = await post({ existingSessionId: fork.id, tag: creationTag, metadata: { path, host: 'fork-host', hostPid: 456, forkFrom: null } })
            expect(forkRes.status).toBe(200)
            expect(await forkRes.json()).toMatchObject({
                session: { id: fork.id, tag: creationTag, metadata: { forkFrom, nativeSessionId: 'planned-fork-native', host: 'fork-host' } },
                workspace: null,
            })

            const withoutNativeRes = await post({ existingSessionId: noNative.id, metadata: { path, host: 'revived-host' } })
            expect(withoutNativeRes.status).toBe(200)
            const withoutNativeBody = await withoutNativeRes.json() as { session: { metadata: Record<string, unknown> } }
            expect(withoutNativeBody).toMatchObject({ session: { id: noNative.id, tag: noNative.tag, metadata: { host: 'revived-host' } } })
            expect(withoutNativeBody.session.metadata).not.toHaveProperty('nativeSessionId')
            expect(store.sessions.getSessionsByNamespace(namespace)).toHaveLength(4)
        } finally {
            cleanup()
            engine.stop()
            store.close()
        }
    })

    test('严格注册拒绝失效、跨 namespace、归档、在线和已附着，绝不落到 tag', async () => {
        const { engine, store } = makeSyncEngine()
        const { cleanup, hostApp } = await setupTestApp(engine)
        try {
            const metadata = { path: homedir(), host: 'old-host' }
            const make = (tag: string, namespace = 'default') => engine.getOrCreateSession(tag, metadata, null, namespace).id
            const legacy = make('legacy-tag')
            const archived = make('archived')
            const attached = make('attached')
            const online = make('online')
            const active = make('active')
            const foreign = make('foreign', 'other')
            store.sessions.setSessionStatus(archived, 'default', { status: 'archived', at: Date.now() })
            store.sessions.setSessionStatus(online, 'default', { status: 'online', at: Date.now() })
            engine.handleSessionAlive({ sid: active, time: Date.now(), running: false })
            store.sessions.setSessionStatus(active, 'default', { status: 'dormant', at: Date.now() })
            engine.setCliAttachedProbe(id => id === attached)
            const before = store.sessions.getSessions()
            const post = (body: unknown) => hostApp.request('/cli/sessions', {
                method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${testCliApiToken}` },
                body: JSON.stringify(body),
            })
            for (const [id, status] of [['missing', 404], ['', 400], [foreign, 403], [archived, 409], [online, 409], [active, 409], [attached, 409]] as const) {
                expect((await post({ existingSessionId: id, tag: 'legacy-tag', metadata: { ...metadata, host: 'wrong-host' } })).status).toBe(status)
            }
            expect((await post({ metadata })).status).toBe(400)
            expect((await post({ existingSessionId: legacy, tag: 'new-tag', metadata: { path: metadata.path } })).status).toBe(400)
            expect(store.sessions.getSessions()).toEqual(before)
            expect(store.sessions.getSession(legacy)?.metadata).toEqual(metadata)
        } finally {
            cleanup()
            engine.stop()
            store.close()
        }
    })

    test('严格注册后的首次宿主 Socket 回写保留原始扩展字段，并允许省略已知字段', async () => {
        const { engine, store } = makeSyncEngine()
        const { cleanup, hostApp } = await setupTestApp(engine)
        const socketServer = createSocketServer({
            store, jwtSecret: testJwtSecret, corsOrigins: ['http://localhost:3000'], snapshotSync: new SnapshotSync(),
            agentSessions: () => engine.agentSessions,
        })
        engine.setCliAttachedProbe(id => socketServer.sessionSocketOwners.has(id))
        const server = Bun.serve({ hostname: '127.0.0.1', port: 0, ...socketServer.hostEngine.handler() })
        let host: Socket<ServerToClientEvents, ClientToServerEvents> | undefined
        try {
            const path = homedir()
            const futureMetadata = { nested: ['opaque', null] }
            const forkFrom = { parentSessionId: 'parent', parentNativeId: 'parent-native', anchorNativeId: 'anchor' }
            const namespace = 'fixture'
            const original = store.sessions.getOrCreateSession('original', { path, host: 'old', forkFrom, futureMetadata }, null, namespace)
            const foreign = store.sessions.getOrCreateSession('foreign', { path, host: 'foreign' }, null, 'other')
            const token = `${testCliApiToken}:${namespace}`
            const response = await hostApp.request('/cli/sessions', {
                method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ existingSessionId: original.id, metadata: { path, host: 'revived' } }),
            })
            expect(response.status).toBe(200)
            const { session } = await response.json() as { session: { id: string; metadataVersion: number; metadata: unknown } }
            expect(session.id).toBe(original.id)
            expect(store.sessions.getSession(original.id)?.metadata).toMatchObject({ host: 'revived', forkFrom, futureMetadata })

            const socket: Socket<ServerToClientEvents, ClientToServerEvents> = connectSocket(new URL('/cli', server.url).href, {
                auth: { token, sessionId: session.id, clientType: 'session-scoped' },
                transports: ['websocket'], reconnection: false, timeout: 1_000,
            })
            host = socket
            await new Promise<void>((resolve, reject) => {
                socket.once('connect', resolve)
                socket.once('connect_error', reject)
            })
            // 与 ApiClient / SessionChannel 一致：宿主只看到当前 Schema 认识的快照；fork 激活时省略 forkFrom。
            const { forkFrom: _forkFrom, ...metadata } = MetadataSchema.parse(session.metadata)
            expect(metadata).not.toHaveProperty('futureMetadata')
            const update = (sid: string, expectedVersion: number) => socket.timeout(1_000).emitWithAck('update-metadata', {
                sid, expectedVersion, metadata: { ...metadata, nativeSessionId: 'activated' },
            })
            expect(await update(foreign.id, foreign.metadataVersion)).toEqual({ result: 'error', reason: 'access-denied' })
            expect(await update(session.id, original.metadataVersion)).toMatchObject({
                result: 'version-mismatch', version: session.metadataVersion, metadata: { forkFrom, futureMetadata },
            })
            const ack = await update(session.id, session.metadataVersion)
            const stored = store.sessions.getSession(session.id)
            expect(stored?.metadata).toEqual({ path, host: 'revived', nativeSessionId: 'activated', futureMetadata })
            expect(ack).toEqual({ result: 'success', version: stored?.metadataVersion, metadata: stored?.metadata })
            expect(stored?.metadataVersion).toBe(session.metadataVersion + 1)
            expect(store.sessions.getSession(foreign.id)).toEqual(foreign)
        } finally {
            host?.disconnect()
            await server.stop(true)
            cleanup()
            engine.stop()
            store.close()
        }
    })

    test('真实宿主附着先拿到 HTTP 注册后确认的配置，再拿到排队首消息', async () => {
        const store = new Store(':memory:')
        const socketServer = createSocketServer({
            store, jwtSecret: testJwtSecret, corsOrigins: ['http://localhost:3000'], snapshotSync: new SnapshotSync(),
            agentSessions: () => engine.agentSessions,
            onCliAttached: id => engine.handleCliAttached(id),
        })
        const sseManager = { broadcast: () => {} } as unknown as import('../../../src/sse/sseManager').SSEManager
        const engine = new SyncEngine(store, socketServer.io, socketServer.rpcRegistry, sseManager)
        engine.setCliAttachedProbe(id => socketServer.sessionSocketOwners.has(id))
        const { app, hostApp, cleanup } = await setupTestApp(engine)
        const server = Bun.serve({ hostname: '127.0.0.1', port: 0, ...socketServer.hostEngine.handler() })
        let host: Socket<ServerToClientEvents, ClientToServerEvents> | undefined
        try {
            const path = homedir()
            const { id } = engine.getOrCreateSession('config-before-attach', { path, host: 'old' }, null, 'default', 'remote', {
                permissionMode: 'bypassPermissions', model: 'opus', effort: 'low', fastMode: true, outputStyle: 'Old',
            })
            const registration = await hostApp.request('/cli/sessions', {
                method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${testCliApiToken}` },
                body: JSON.stringify({ existingSessionId: id, metadata: { path, host: 'revived' } }),
            })
            expect(registration.status).toBe(200)
            expect(await registration.json()).toMatchObject({ session: { runtimeState: { permissionMode: 'bypassPermissions' } } })

            const token = await getAuthToken(app)
            const configs = [
                ['permission-mode', { mode: 'default' }], ['model', { model: null }], ['effort', { effort: 'high' }],
                ['fast-mode', { fastMode: false }], ['output-style', { style: 'Concise' }],
            ] as const
            for (const [route, body] of configs) {
                const result = await app.request(`/api/sessions/${id}/${route}`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                    body: JSON.stringify(body),
                })
                expect(result.status).toBe(200)
            }
            await engine.sendMessage(id, { content: 'first', localId: 'queued-first', sentFrom: 'webapp' })

            const socket: Socket<ServerToClientEvents, ClientToServerEvents> = connectSocket(new URL('/cli', server.url).href, {
                auth: { token: testCliApiToken, sessionId: id, clientType: 'session-scoped', requestAttachConfig: true },
                transports: ['websocket'], reconnection: false, autoConnect: false, timeout: 1_000,
            })
            host = socket
            const observed: unknown[] = []
            let timer: ReturnType<typeof setTimeout> | undefined
            try {
                await new Promise<void>((resolve, reject) => {
                    timer = setTimeout(() => reject(new Error('未收到附着补投')), 2_000)
                    socket.once('connect_error', reject)
                    socket.once('session-attach-config', config => observed.push(config))
                    socket.on('session-update', ({ body }) => {
                        if (body.t !== 'new-message') return
                        observed.push(body.message.localId)
                        resolve()
                    })
                    socket.connect()
                })
            } finally {
                clearTimeout(timer)
            }
            expect(observed).toEqual([
                { permissionMode: 'default', model: null, effort: 'high', fastMode: false, outputStyle: 'Concise' }, 'queued-first',
            ])
        } finally {
            host?.disconnect()
            await server.stop(true)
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
