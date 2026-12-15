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
import { setupTestApp, getAuthToken } from '../helpers/setupTestApp'
import type { SyncEngine } from '../../../src/sync/syncEngine'
import { OutdatedSessionConfigError } from '../../../src/sync/outdatedSessionConfigError'
import type { Session } from '@mobi/shared'

const mockSession: Session = {
    id: 'test-session-1',
    namespace: 'default',
    seq: 1,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    active: true,
    activeAt: Date.now(),
    metadata: { path: '/tmp/test', host: 'test-host', flavor: 'claude' },
    metadataVersion: 1,
    agentState: null,
    agentStateVersion: 0,
    running: true,
    runningAt: Date.now(),
    permissionMode: 'default',
}

const mockSyncEngine = {
    resolveSessionAccess: (_id: string, _ns: string) => ({
        ok: true as const,
        sessionId: 'test-session-1',
        session: mockSession,
    }),
    applySessionConfig: async () => undefined,
    switchOutputStyle: async () => undefined,
    clearRuntimeStateFields: (_sessionId: string, _fields: string[], _namespace: string) => true,
} as unknown as SyncEngine

describe('Sessions API（dormancy：休眠会话配置暂存与手动休眠）', () => {
    const dormantSession: Session = { ...mockSession, active: false }

    test('休眠会话切配置 → 只暂存 DB（applyDormantSessionConfig），无 CLI 受理直接 ok', async () => {
        const dormantCalls: unknown[] = []
        const engineDormant = {
            resolveSessionAccess: (_id: string, _ns: string) => ({
                ok: true as const,
                sessionId: 'test-session-1',
                session: dormantSession,
            }),
            hasAttachedSession: () => false,
            applyDormantSessionConfig: (_id: string, config: unknown) => {
                dormantCalls.push(config)
            },
        } as unknown as SyncEngine

        const setup = await setupTestApp(engineDormant)
        try {
            const token = await getAuthToken(setup.app)
            const res = await setup.app.request('/api/sessions/test-session-1/output-style', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ style: 'Concise' }),
            })
            expect(res.status).toBe(200)
            expect(dormantCalls).toEqual([{ outputStyle: 'Concise' }])
        } finally {
            setup.cleanup()
        }
    })

    test('已附着但首个心跳未到时，配置必须经宿主受理，不能再确认离线写入', async () => {
        const calls: string[] = []
        const engine = {
            resolveSessionAccess: () => ({ ok: true, sessionId: dormantSession.id, session: dormantSession }),
            hasAttachedSession: () => true,
            applyDormantSessionConfig: () => { calls.push('stored') },
            applySessionConfig: async () => { calls.push('sent to host') },
        } as unknown as SyncEngine
        const setup = await setupTestApp(engine)
        try {
            const token = await getAuthToken(setup.app)
            const res = await setup.app.request(`/api/sessions/${dormantSession.id}/permission-mode`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ mode: 'default' }),
            })
            expect(res.status).toBe(200)
            expect(calls).toEqual(['sent to host'])
        } finally {
            setup.cleanup()
        }
    })

    test('手动休眠：gate 通过 → 执行 dormantSession 且返回 ok', async () => {
        let dormantCalled = false
        const engineDormant = {
            resolveSessionAccess: (_id: string, _ns: string) => ({
                ok: true as const,
                sessionId: 'test-session-1',
                session: mockSession,
            }),
            dormantSession: async () => {
                dormantCalled = true
                return { ok: true as const }
            },
        } as unknown as SyncEngine

        const setup = await setupTestApp(engineDormant)
        try {
            const token = await getAuthToken(setup.app)
            const res = await setup.app.request('/api/sessions/test-session-1/dormant', {
                method: 'POST',
                headers: { Authorization: `Bearer ${token}` },
            })
            expect(res.status).toBe(200)
            expect(await res.json()).toEqual({ ok: true })
            expect(dormantCalled).toBe(true)
        } finally {
            setup.cleanup()
        }
    })

    test('手动休眠：gate 阻塞 → 409 带逐项 blocker', async () => {
        const engineDormant = {
            resolveSessionAccess: (_id: string, _ns: string) => ({
                ok: true as const,
                sessionId: 'test-session-1',
                session: mockSession,
            }),
            dormantSession: async () => ({ ok: false as const, blockers: ['pending_permissions', 'turn_running'] }),
        } as unknown as SyncEngine

        const setup = await setupTestApp(engineDormant)
        try {
            const token = await getAuthToken(setup.app)
            const res = await setup.app.request('/api/sessions/test-session-1/dormant', {
                method: 'POST',
                headers: { Authorization: `Bearer ${token}` },
            })
            expect(res.status).toBe(409)
            const body = await res.json() as { blockers: string[] }
            expect(body.blockers).toEqual(['pending_permissions', 'turn_running'])
        } finally {
            setup.cleanup()
        }
    })
})

describe('Sessions API — POST background-task', () => {
    const path = '/api/sessions/test-session-1/background-task'

    async function withApi(run: (request: (body?: string) => Promise<Response>, calls: [string, string][]) => Promise<void>, denied = false) {
        const calls: [string, string][] = []
        const setup = await setupTestApp({
            resolveSessionAccess: (id: string, namespace: string) => {
                expect(id).toBe(mockSession.id)
                expect(namespace).toBe(mockSession.namespace)
                return denied ? { ok: false, reason: 'access-denied' } : { ok: true, sessionId: id, session: mockSession }
            },
            backgroundTask: async (id: string, toolUseId: string) => {
                calls.push([id, toolUseId])
                return toolUseId === 'current-use'
            },
        } as unknown as SyncEngine)
        try {
            const token = await getAuthToken(setup.app)
            await run(async body => await setup.app.request(path, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body,
            }), calls)
        } finally {
            setup.cleanup()
        }
    }

    test('传递该会话下的唯一工具调用 ID，正负回执均为 200', async () => {
        await withApi(async (request, calls) => {
            for (const [toolUseId, backgrounded] of [['current-use', true], ['stale-use', false]] as const) {
                const res = await request(JSON.stringify({ toolUseId }))
                expect(res.status).toBe(200)
                expect(await res.json()).toEqual({ backgrounded })
            }
            expect(calls).toEqual([[mockSession.id, 'current-use'], [mockSession.id, 'stale-use']])
        })
    })

    test('拒绝缺失、非法和多余字段，不作全局请求', async () => {
        await withApi(async (request, calls) => {
            for (const body of [undefined, '{', '{}', '[]', '{"toolUseId":null}', '{"toolUseId":42}', '{"toolUseId":""}', '{"toolUseId":"  "}', '{"toolUseId":"current-use","taskId":"other"}']) {
                expect((await request(body)).status).toBe(400)
            }
            expect(calls).toEqual([])
        })
    })

    test('无会话访问权限时不执行控制', async () => {
        await withApi(async (request, calls) => {
            expect((await request(JSON.stringify({ toolUseId: 'current-use' }))).status).toBe(403)
            expect(calls).toEqual([])
        }, true)
    })
})

describe('Sessions API', () => {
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

    describe('PATCH /api/sessions/:id/runtime-state', () => {
        test('清除指定字段返回 ok', async () => {
            const token = await getAuthToken(app)

            const res = await app.request('/api/sessions/test-session-1/runtime-state', {
                method: 'PATCH',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ clearFields: ['todos', 'backgroundTasks'] }),
            })

            expect(res.status).toBe(200)
            const body = await res.json() as { ok: boolean }
            expect(body.ok).toBe(true)
        })

        test('空 clearFields 返回 400', async () => {
            const token = await getAuthToken(app)

            const res = await app.request('/api/sessions/test-session-1/runtime-state', {
                method: 'PATCH',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ clearFields: [] }),
            })

            expect(res.status).toBe(400)
        })

        test('非法字段名返回 400', async () => {
            const token = await getAuthToken(app)

            const res = await app.request('/api/sessions/test-session-1/runtime-state', {
                method: 'PATCH',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ clearFields: ['invalidField'] }),
            })

            expect(res.status).toBe(400)
        })

        test('未认证返回 401', async () => {
            const res = await app.request('/api/sessions/test-session-1/runtime-state', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ clearFields: ['todos'] }),
            })

            expect(res.status).toBe(401)
        })
    })

    describe('POST /api/sessions/:id/effort', () => {
        test('合法的 effort 值返回 ok', async () => {
            const token = await getAuthToken(app)

            const res = await app.request('/api/sessions/test-session-1/effort', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ effort: 'high' }),
            })

            expect(res.status).toBe(200)
            const body = await res.json() as { ok: boolean }
            expect(body.ok).toBe(true)
        })

        test('所有会话档位（含 session-only 的 max）均可接受', async () => {
            const token = await getAuthToken(app)
            const levels = ['low', 'medium', 'high', 'xhigh', 'max']

            for (const level of levels) {
                const res = await app.request('/api/sessions/test-session-1/effort', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${token}`,
                    },
                    body: JSON.stringify({ effort: level }),
                })
                expect(res.status).toBe(200)
            }
        })

        test('非法 effort 值返回 400', async () => {
            const token = await getAuthToken(app)

            const res = await app.request('/api/sessions/test-session-1/effort', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ effort: 'turbo' }),
            })

            expect(res.status).toBe(400)
        })

        test('快速模式开关接受布尔值（开 / 关）', async () => {
            const token = await getAuthToken(app)

            for (const fastMode of [true, false]) {
                const res = await app.request('/api/sessions/test-session-1/fast-mode', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${token}`,
                    },
                    body: JSON.stringify({ fastMode }),
                })
                expect(res.status).toBe(200)
            }
        })

        test('快速模式开关非布尔值返回 400', async () => {
            const token = await getAuthToken(app)

            const res = await app.request('/api/sessions/test-session-1/fast-mode', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ fastMode: 'on' }),
            })

            expect(res.status).toBe(400)
        })

        test('空 body 返回 400', async () => {
            const token = await getAuthToken(app)

            const res = await app.request('/api/sessions/test-session-1/effort', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({}),
            })

            expect(res.status).toBe(400)
        })

        test('不存在的 session 返回 404', async () => {
            const engineWithNoSession = {
                resolveSessionAccess: () => ({ ok: false as const, reason: 'not-found' as const }),
            } as unknown as SyncEngine

            const setup = await setupTestApp(engineWithNoSession)
            const token = await getAuthToken(setup.app)

            const res = await setup.app.request('/api/sessions/non-existent/effort', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ effort: 'high' }),
            })

            expect(res.status).toBe(404)
            setup.cleanup()
        })
    })

    describe('POST /api/sessions/:id/output-style', () => {
        test('合法的 style 值返回 ok', async () => {
            const token = await getAuthToken(app)

            const res = await app.request('/api/sessions/test-session-1/output-style', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ style: 'Concise' }),
            })

            expect(res.status).toBe(200)
            const body = await res.json() as { ok: boolean }
            expect(body.ok).toBe(true)
        })

        test('空 style 返回 400', async () => {
            const token = await getAuthToken(app)

            const res = await app.request('/api/sessions/test-session-1/output-style', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ style: '' }),
            })

            expect(res.status).toBe(400)
        })

        test('CLI 明确拒绝（running/rewind 守卫，结构化 accepted:false + confirmed）返回 409 带原因', async () => {
            const engineRejected = {
                resolveSessionAccess: (_id: string, _ns: string) => ({
                    ok: true as const,
                    sessionId: 'test-session-1',
                    session: mockSession,
                }),
                // CLI handler 返回结构化拒绝（深化候选⑥：不走 throw，语义由结构承载）
                switchOutputStyle: async () => ({
                    accepted: false as const,
                    reason: 'session is running',
                    confirmed: true as const,
                }),
            } as unknown as SyncEngine

            const setup = await setupTestApp(engineRejected)
            const token = await getAuthToken(setup.app)

            const res = await setup.app.request('/api/sessions/test-session-1/output-style', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ style: 'Concise' }),
            })

            expect(res.status).toBe(409)
            const body = await res.json() as { error: string }
            expect(body.error).toBe('session is running')
            setup.cleanup()
        })

        test('结果未知（RPC 超时/断连，结构化 accepted:false + unconfirmed）返回 502 + accepted unknown', async () => {
            // CLI 可能已受理并重启（副作用未知）：502 + accepted:'unknown' 引导刷新确认而非盲目重试
            const engineUnconfirmed = {
                resolveSessionAccess: (_id: string, _ns: string) => ({
                    ok: true as const,
                    sessionId: 'test-session-1',
                    session: mockSession,
                }),
                switchOutputStyle: async () => ({
                    accepted: false as const,
                    reason: 'output style switch unconfirmed',
                    confirmed: false as const,
                    cause: 'rpc timeout',
                }),
            } as unknown as SyncEngine

            const setup = await setupTestApp(engineUnconfirmed)
            const token = await getAuthToken(setup.app)

            const res = await setup.app.request('/api/sessions/test-session-1/output-style', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ style: 'Concise' }),
            })

            expect(res.status).toBe(502)
            const body = await res.json() as { error: string; accepted: string }
            expect(body.error).toContain('unconfirmed')
            expect(body.accepted).toBe('unknown')
            setup.cleanup()
        })

        test('不存在的 session 返回 404', async () => {
            const engineWithNoSession = {
                resolveSessionAccess: () => ({ ok: false as const, reason: 'not-found' as const }),
            } as unknown as SyncEngine

            const setup = await setupTestApp(engineWithNoSession)
            const token = await getAuthToken(setup.app)

            const res = await setup.app.request('/api/sessions/non-existent/output-style', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ style: 'Concise' }),
            })

            expect(res.status).toBe(404)
            setup.cleanup()
        })
    })
})

/**
 * 会话进程版本落后：CLI 回执缺字段（旧进程不认识后加的配置项）。
 * daemon 必须如实失败并带结构化 code——静默 200 会让界面「点了没反应」且无从诊断。
 */
describe('POST /api/sessions/:id/fast-mode（会话进程版本落后）', () => {
    test('回执核对失败 → 409 + code:session_process_outdated', async () => {
        const engine = {
            resolveSessionAccess: () => ({
                ok: true as const,
                sessionId: 'test-session-1',
                session: mockSession,
            }),
            applySessionConfig: async () => {
                throw new OutdatedSessionConfigError(['fastMode'])
            },
        } as unknown as SyncEngine

        const setup = await setupTestApp(engine)
        try {
            const token = await getAuthToken(setup.app)
            const res = await setup.app.request('/api/sessions/test-session-1/fast-mode', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ fastMode: true }),
            })

            expect(res.status).toBe(409)
            const body = await res.json() as { error: string; code?: string }
            expect(body.code).toBe('session_process_outdated')
            expect(body.error).toContain('fastMode')
        } finally {
            setup.cleanup()
        }
    })
})
