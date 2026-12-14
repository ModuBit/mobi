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

import { describe, test, expect, beforeEach, afterEach } from 'bun:test'
import { homedir } from 'node:os'
import { setupTestApp, getAuthToken, testCliApiToken, testWebApiToken } from '../helpers/setupTestApp'
import { SyncEngine } from '../../../src/sync/syncEngine'
import { LocalExecutor } from '../../../src/executor/localExecutor'
import type { ExecutorBridge } from '../../../src/executor/lifecycle'
import { Store } from '../../../src/store'
import type { RpcRegistry } from '../../../src/socket/rpcRegistry'
import type { SSEManager } from '../../../src/sse/sseManager'
import type { Server } from 'socket.io'

/**
 * POST /api/sessions/spawn（ticket 201：原 POST /api/machines/:id/spawn 去机器维度迁入
 * sessions 资源域）。homeDir 校验直源 buildHostMetadata()（与 daemon 进程同机），
 * 故测试目录基于真实 os.homedir() 构造，不再 mock 机器 metadata。
 */

/** 捕获 spawnSession 调用参数（workspaceId 应在 options 对象中，machineId 恒为空串残留） */
const spawnCalls: unknown[][] = []

/** mock 工作区表：id → 工作区（归属校验用） */
const workspaces = new Map<string, { id: string; namespace: string }>()

const mockSyncEngine = {
    getWorkspace: (id: string) => workspaces.get(id),
    createWebSession: async (...args: unknown[]) => {
        spawnCalls.push(args)
        return { type: 'success', sessionId: 'atomic-session' }
    },
    spawnSession: async (...args: unknown[]) => {
        spawnCalls.push(args)
        return { type: 'success', sessionId: 'new-session-1' }
    },
} as unknown as SyncEngine

describe('Sessions API spawn', () => {
    let app: ReturnType<typeof import('../../../src/web/server').createWebApp>
    let cleanup: () => void

    beforeEach(async () => {
        const setup = await setupTestApp(mockSyncEngine)
        app = setup.app
        cleanup = setup.cleanup
    })

    afterEach(() => {
        cleanup()
    })

    test('POST /api/sessions/spawn 拒绝 homeDir 外的路径', async () => {
        const token = await getAuthToken(app)

        const res = await app.request('/api/sessions/spawn', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ directory: '/etc/passwd' }),
        })

        expect(res.status).toBe(403)
        const body = await res.json() as { error: string }
        expect(body.error).toContain('outside the home directory')
    })

    test('POST /api/sessions/spawn 允许 homeDir 内的路径', async () => {
        const token = await getAuthToken(app)

        const res = await app.request('/api/sessions/spawn', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ directory: `${homedir()}/workspaces` }),
        })

        expect(res.status).toBe(200)
    })

    test('POST /api/sessions/spawn body 中的 workspaceId 透传给 engine.spawnSession options', async () => {
        const token = await getAuthToken(app)
        // workspace-7 归属 default namespace → 校验通过
        workspaces.set('workspace-7', { id: 'workspace-7', namespace: 'default' })
        const before = spawnCalls.length

        const res = await app.request('/api/sessions/spawn', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ directory: `${homedir()}/workspaces`, workspaceId: 'workspace-7' }),
        })

        expect(res.status).toBe(200)
        expect(spawnCalls.length).toBe(before + 1)
        const args = spawnCalls[spawnCalls.length - 1]
        expect((args[1] as { workspaceId?: string }).workspaceId).toBe('workspace-7')
    })

    test('稳定创建意图和首消息走同一次创建', async () => {
        const token = await getAuthToken(app)
        const input = { directory: `${homedir()}/workspaces`, creationId: '43c9fb54-c363-4602-99be-703faf2238a1',
            firstMessage: { localId: 'msg', content: [{ type: 'text', text: 'hello' }] } }
        const res = await app.request('/api/sessions/spawn', {
            method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify(input),
        })
        expect(await res.json()).toEqual({ type: 'success', sessionId: 'atomic-session' })
        expect(spawnCalls.at(-1)).toEqual(['default', input])
    })

    test('POST /api/sessions/spawn workspaceId 不存在 → 404（存在性校验在前）', async () => {
        const token = await getAuthToken(app)

        const res = await app.request('/api/sessions/spawn', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ directory: `${homedir()}/workspaces`, workspaceId: 'no-such-workspace' }),
        })

        expect(res.status).toBe(404)
        expect(await res.json()).toMatchObject({ error: 'Workspace not found' })
    })
})

test.each(['cold', 'hot'])('空 workspaceId 在 %s 宿主上按未指定处理，可用省略字段重试', async (launchPath) => {
    const store = new Store(':memory:')
    const directory = homedir()
    let hostApp: Awaited<ReturnType<typeof setupTestApp>>['hostApp']
    const launches: Array<{ path: string; workspaceId?: string }> = []
    const register = async (tag: string, workspaceId?: string): Promise<string> => {
        const response = await hostApp.request('/cli/sessions', {
            method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${testCliApiToken}` },
            body: JSON.stringify({ tag, workspaceId, metadata: { path: directory, host: 'test' }, mode: 'remote' }),
        })
        if (!response.ok) throw new Error(`宿主报到失败：${response.status} ${await response.text()}`)
        const { session } = await response.json() as { session: { id: string } }
        return session.id
    }
    const bridge: ExecutorBridge = {
        spawnSession: async (options) => {
            launches.push({ path: 'cold', workspaceId: options.workspaceId })
            // 冷启动用环境变量传输，原有行为是不传空串。
            const sessionId = await register(options.creation!.tag, options.workspaceId || undefined)
            return { type: 'success', sessionId }
        },
        takeSessionPrewarm: async () => launchPath === 'hot' ? {
            isEligible: () => true,
            claim: async (command) => {
                launches.push({ path: 'hot', workspaceId: command.workspaceId })
                await register(command.id, command.workspaceId)
            },
            handoff: () => {},
            release: () => {},
        } : null,
        stopSession: () => true,
        registerSessionTracking: () => {},
    }
    const io = { of: () => ({ sockets: new Map() }), emit: () => {} } as unknown as Server
    const rpcRegistry = { getSocketIdForMethod: () => null } as unknown as RpcRegistry
    const sse = { broadcast: () => {} } as unknown as SSEManager
    const engine = new SyncEngine(store, io, rpcRegistry, sse, undefined, new LocalExecutor(() => bridge))
    const setup = await setupTestApp(engine, { store })
    hostApp = setup.hostApp
    try {
        const token = await getAuthToken(setup.app)
        const submit = (workspaceId?: string) => setup.app.request('/api/sessions/spawn', {
            method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ directory, workspaceId, creationId: '43c9fb54-c363-4602-99be-703faf2238a1' }),
        })
        const response = await submit('')
        expect(response.status).toBe(200)
        const body = await response.json() as { type: string; sessionId: string }
        expect(body).toEqual({ type: 'success', sessionId: expect.any(String) })
        expect(store.sessions.getSession(body.sessionId)?.workspaceId).toBeNull()
        const retry = await submit()
        expect(retry.status).toBe(200)
        expect(await retry.json()).toEqual(body)
        expect(launches).toEqual([{ path: launchPath, workspaceId: undefined }])
    } finally {
        engine.stop()
        setup.cleanup()
    }
})

test('会话提交后删除工作区，网页与宿主重试仍返回原会话，不改绑定或重发首消息', async () => {
    const store = new Store(':memory:')
    const namespace = 'creation-test'
    const workspace = store.workspaces.createWorkspace({ namespace, name: 'fixture', folders: [{ path: homedir(), primary: true }] })
    let attempts = 0
    let hostApp: Awaited<ReturnType<typeof setupTestApp>>['hostApp']
    const register = (tag: string, token: string) => hostApp.request('/cli/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ tag, workspaceId: workspace.id, metadata: { path: homedir(), host: 'test' }, mode: 'remote', runtimeState: { model: 'sonnet' } }),
    })
    const bridge: ExecutorBridge = {
        spawnSession: async (options) => {
            attempts++
            expect(options.creation?.namespace).toBe(namespace)
            const tag = options.creation!.tag
            expect((await register(tag, testCliApiToken)).status).toBe(404)
            expect(store.sessions.getSessionsByNamespace(namespace)).toEqual([])
            const res = await register(tag, `${testCliApiToken}:${namespace}`)
            expect(res.status).toBe(200)
            // 正式会话已经提交，模拟宿主报到后的 webhook 丢失。
            return { type: 'error', errorMessage: 'missing webhook' }
        },
        stopSession: () => true,
        registerSessionTracking: () => {},
    }
    const io = { of: () => ({ sockets: new Map() }), emit: () => {} } as unknown as Server
    const rpcRegistry = { getSocketIdForMethod: () => null } as unknown as RpcRegistry
    const sse = { broadcast: () => {} } as unknown as SSEManager
    const engine = new SyncEngine(store, io, rpcRegistry, sse, undefined, new LocalExecutor(() => bridge))
    const setup = await setupTestApp(engine, { store })
    hostApp = setup.hostApp
    try {
        const auth = await setup.app.request('/api/auth', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ accessToken: `${testWebApiToken}:${namespace}` }),
        })
        const { token } = await auth.json() as { token: string }
        const webHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }
        const submit = (text: string, creationId = 'c6157774-f30d-43de-81ba-ff921335edeb') => setup.app.request('/api/sessions/spawn', {
            method: 'POST', headers: webHeaders,
            body: JSON.stringify({ directory: homedir(), workspaceId: workspace.id, creationId,
                firstMessage: { localId: 'first', content: [{ type: 'text', text }] } }),
        })
        const invalid = await submit('')
        expect(invalid.status).toBe(400)
        expect(await invalid.json()).toEqual({ error: 'Message requires text or attachments' })
        expect(attempts).toBe(0)
        const [first, second] = await Promise.all([submit('hello'), submit('hello')])
        const session = store.sessions.getSessionsByNamespace(namespace)[0]!
        const expected = { type: 'success', sessionId: session.id }
        expect(await first.json()).toEqual(expected)
        expect(await second.json()).toEqual(expected)
        expect(await (await submit('hello')).json()).toEqual(expected)
        expect((await submit('changed')).status).toBe(409)
        expect(attempts).toBe(1)
        expect(store.sessions.getSessionsByNamespace('default')).toEqual([])
        expect(store.sessions.getSessionsByNamespace(namespace)).toHaveLength(1)
        expect(store.messages.getUnsubmittedLocalMessages(session.id)).toHaveLength(1)

        const deleted = await setup.app.request(`/api/workspaces/${workspace.id}`, { method: 'DELETE', headers: webHeaders })
        expect(deleted.ok).toBe(true)
        const webRetry = await submit('hello')
        const hostRetry = await register(session.tag!, `${testCliApiToken}:${namespace}`)
        expect([webRetry.status, hostRetry.status]).toEqual([200, 200])
        expect(await webRetry.json()).toEqual(expected)
        expect(await hostRetry.json()).toMatchObject({ session: { id: session.id }, workspace: null })
        expect(store.sessions.getSession(session.id)?.workspaceId).toBeNull()
        expect((await submit('changed')).status).toBe(409)
        expect((await submit('hello', '8810491a-8553-4447-9666-8e3af19972ac')).status).toBe(404)
        expect(attempts).toBe(1)
        expect(store.sessions.getSessionsByNamespace(namespace)).toHaveLength(1)
        expect(store.messages.getUnsubmittedLocalMessages(session.id)).toHaveLength(1)
    } finally {
        engine.stop()
        setup.cleanup()
    }
})
