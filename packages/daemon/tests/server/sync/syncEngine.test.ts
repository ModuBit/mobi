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
import { SyncEngine } from '../../../src/sync/syncEngine'
import { Store } from '../../../src/store'
import type { RpcRegistry } from '../../../src/socket/rpcRegistry'
import { RewindDeleteBoundTracker } from '../../../src/sync/rewindDeleteBoundTracker'
import { LocalExecutor } from '../../../src/executor/localExecutor'

/**
 * renameSession 单测：验证 sessionCache 更新后 best-effort 同步 RPC 到 CLI。
 * rpcGateway 的细节由 rpcGateway.test.ts 覆盖，这里只验证组合行为。
 */

interface EngineHandle {
    engine: SyncEngine
    store: Store
    /** 捕获 emitWithAck 的 rpc-request 信封 */
    emitCalls: { method: string; params: unknown }[]
    cleanup: () => void
}

/** 构造真实 SyncEngine + 可控 fake io/registry/sse（executorHost 可注入——
 *  ticket-20 起 machine 族走 ExecutorHost 直调，不再落 machine socket RPC） */
function makeEngine(opts: {
    renameOnline: boolean
    emitDelayMs?: number
    onlineMethods?: string[]
    rpcReply?: unknown
    executorHost?: LocalExecutor
}): EngineHandle {
    const store = new Store(':memory:')
    const emitCalls: { method: string; params: unknown }[] = []

    const fakeSocket = {
        timeout() { return this },
        async emitWithAck(_event: string, payload: { method: string; params: unknown }) {
            if (opts.emitDelayMs) {
                await new Promise(r => setTimeout(r, opts.emitDelayMs))
            }
            emitCalls.push(payload)
            return opts.rpcReply ?? { ok: true }
        },
    }
    const sockets = new Map<string, unknown>([['sock-1', fakeSocket]])
    const io = {
        of() { return { sockets, to: () => ({ emit: () => {} }) } },
    } as unknown as import('socket.io').Server

    const registry = {
        getSocketIdForMethod(method: string) {
            if (opts.onlineMethods?.some(m => method.endsWith(`:${m}`))) {
                return 'sock-1'
            }
            if (method.endsWith(':rename-session')) {
                return opts.renameOnline ? 'sock-1' : null
            }
            return null
        },
    } as unknown as RpcRegistry

    const sseManager = { broadcast: () => {} } as unknown as import('../../../src/sse/sseManager').SSEManager

    const engine = new SyncEngine(store, io, registry, sseManager, undefined, opts.executorHost)

    return {
        engine,
        store,
        emitCalls,
        cleanup: () => {
            engine.stop()
            store.close()
        },
    }
}

describe('新会话的初始标题', () => {
    test('空白创建后首发：只用首条正文，落库并即时更新会话标题', async () => {
        const h = makeEngine({ renameOnline: false })
        try {
            const { id } = h.engine.getOrCreateSession('new-untitled', { path: '/work/mobi', host: 'local' }, null, 'default')
            h.store.messages.addMessage(id, { role: 'agent', content: { type: 'event', data: { type: 'ready' } } })
            const updates: unknown[] = []
            h.engine.subscribe(event => {
                if (event.type === 'session-updated' && event.sessionId === id) updates.push(event.data)
            })
            const prefix = '字'.repeat(23) + '👩🏽‍💻'
            await h.engine.sendMessage(id, { content: ` \n ${prefix}要截断\n不进标题` })
            const name = `${prefix}…`
            expect(h.store.sessions.getSession(id)?.metadata).toMatchObject({ name })
            expect(h.engine.getSession(id)?.metadata?.name).toBe(name)
            expect(updates).toEqual([{ metadata: expect.objectContaining({ name }) }])

            await h.engine.sendMessage(id, { content: '第二条不能盖掉初始标题' })
            expect(h.engine.getSession(id)?.metadata?.name).toBe(name)
            await h.engine.renameSession(id, '手动标题')
            await h.engine.sendMessage(id, { content: '第三条不能盖掉改名' })
            expect(h.engine.getSession(id)?.metadata?.name).toBe('手动标题')
        } finally { h.cleanup() }
    })

    test('保留已有标题，首条只有附件时不拿文件名冒充正文', async () => {
        const h = makeEngine({ renameOnline: false })
        try {
            const base = { path: '/work/mobi', host: 'local' }
            const summary = { text: '已有标题', updatedAt: 1 }
            const named = h.engine.getOrCreateSession('already-named', { ...base, summary }, null, 'default')
            await h.engine.sendMessage(named.id, { content: '不盖掉已有标题' })
            expect(h.store.sessions.getSession(named.id)?.metadata).toEqual({ ...base, summary })

            const attachmentOnly = h.engine.getOrCreateSession('attachment-only', base, null, 'default')
            await h.engine.sendMessage(attachmentOnly.id, {
                content: [{ type: 'document', id: 'file', filename: 'secret.pdf', size: 1, source: { type: 'url', value: '/work/secret.pdf' } }],
            })
            expect(h.store.sessions.getSession(attachmentOnly.id)?.metadata).toEqual(base)
        } finally { h.cleanup() }
    })

    test('不重命名已有用户消息的历史会话，即使首条已撤销', async () => {
        const h = makeEngine({ renameOnline: false })
        try {
            const { id } = h.engine.getOrCreateSession('older-untitled', { path: '/work/mobi', host: 'local' }, null, 'default')
            const old = h.store.messages.addMessage(id, { role: 'user', content: [{ type: 'text', text: '旧首句' }] }, 'old')
            h.store.messages.softDeleteMessagesFrom(id, old.seq!)
            await h.engine.sendMessage(id, { content: '不能从这条生成标题' })
            expect(h.store.sessions.getSession(id)?.metadata).not.toHaveProperty('name')
        } finally { h.cleanup() }
    })
})

describe('SyncEngine.stopTask — Workflow', () => {
    function withWorkflow(rpcReply: unknown = { accepted: true }) {
        const h = makeEngine({ renameOnline: false, onlineMethods: ['stop-task', 'stop-workflow-task'], rpcReply })
        const { id } = h.engine.getOrCreateSession('tag-workflow-stop', { path: '/tmp/workflow' }, null, 'default')
        h.store.sessions.setRuntimeState(id, { backgroundTasks: [{
            taskId: 'workflow-root', toolName: 'Workflow', status: 'running', description: '审查', startedAt: 1,
            workflow: { runId: 'run-1', progress: { phases: [], agents: [
                { index: 1, agentId: 'agent-a', label: 'A', status: 'running' },
                { index: 2, agentId: 'agent-b', label: 'B', status: 'completed' },
                { index: 3, agentId: 'ambiguous', label: 'C', status: 'running' },
                { index: 4, agentId: 'ambiguous', label: 'D', status: 'running' },
            ] } },
        }] }, Date.now(), 'default')
        return { ...h, id }
    }

    test('整停和单停都给 session 明确目标，受理回执不改运行态', async () => {
        const h = withWorkflow()
        try {
            for (const agentId of ['agent-a', undefined]) {
                const workflow = { runId: 'run-1', agentId }
                expect(await h.engine.stopTask(h.id, 'workflow-root', workflow)).toBe(true)
                expect(h.emitCalls.at(-1)).toEqual({ method: `${h.id}:stop-workflow-task`, params: { taskId: 'workflow-root', workflow } })
            }
            expect(h.store.sessions.getSession(h.id)?.runtimeState).toMatchObject({ backgroundTasks: [{ status: 'running' }] })
        } finally { h.cleanup() }
    })

    test('拒绝过期 run、终态/不属于该工作流/重复的子代理及无 run 的调用', async () => {
        const h = withWorkflow()
        try {
            for (const workflow of [
                undefined, { runId: 'run-old' }, { runId: 'run-1', agentId: 'agent-b' },
                { runId: 'run-1', agentId: 'foreign' }, { runId: 'run-1', agentId: 'ambiguous' },
            ]) expect(await h.engine.stopTask(h.id, 'workflow-root', workflow)).toBe(false)
            expect(await h.engine.stopTask(h.id, 'agent-a')).toBe(false)
            expect(h.emitCalls).toEqual([])
        } finally { h.cleanup() }
    })

    test('session 否定受理不当作已停止', async () => {
        const h = withWorkflow({ accepted: false })
        try {
            expect(await h.engine.stopTask(h.id, 'workflow-root', { runId: 'run-1' })).toBe(false)
            expect(h.store.sessions.getSession(h.id)?.runtimeState).toMatchObject({ backgroundTasks: [{ status: 'running' }] })
        } finally { h.cleanup() }
    })
})

describe('SyncEngine.backgroundTask', () => {
    function withForegroundTasks(rpcReply: unknown) {
        const h = makeEngine({ renameOnline: false, onlineMethods: ['background-task'], rpcReply })
        const create = (tag: string) => h.engine.getOrCreateSession(tag, { path: '/tmp/handoff' }, null, 'default').id
        const id = create('tag-handoff')
        const otherId = create('tag-handoff-other')
        const foreground = (toolUseId: string, evidence: Record<string, unknown> = {}) => ({
            toolUseId, description: toolUseId, startedAt: 1, ...evidence,
        })
        const runtimeState = { foregroundTasks: [
            foreground('bash-use', { taskId: 'bash-task', toolName: 'Bash' }),
            foreground('agent-use', { taskId: 'agent-task', toolName: 'Agent' }),
            foreground('old-use'),
            foreground('no-task-id', { toolName: 'Bash' }),
            foreground('empty-task-id', { taskId: '', toolName: 'Bash' }),
            foreground('no-tool-name', { taskId: 'unknown-task' }),
            foreground('skill-use', { taskId: 'skill-task', toolName: 'Skill' }),
        ] }
        h.store.sessions.setRuntimeState(id, runtimeState, Date.now(), 'default')
        h.store.sessions.setRuntimeState(otherId, { foregroundTasks: [
            foreground('foreign-use', { taskId: 'foreign-task', toolName: 'Agent' }),
        ] }, Date.now(), 'default')
        return { ...h, id, runtimeState }
    }

    test('只向当前会话传单个 Bash / Agent 工具调用 ID；成功回执不改运行态', async () => {
        const h = withForegroundTasks(true)
        try {
            for (const toolUseId of ['bash-use', 'agent-use']) {
                expect(await h.engine.backgroundTask(h.id, toolUseId)).toBe(true)
            }
            expect(h.emitCalls).toEqual([
                { method: `${h.id}:background-task`, params: { toolUseId: 'bash-use' } },
                { method: `${h.id}:background-task`, params: { toolUseId: 'agent-use' } },
            ])
            expect(h.store.sessions.getSession(h.id)?.runtimeState).toEqual(h.runtimeState)
        } finally { h.cleanup() }
    })

    test('拦截非当前会话前台、只有旧投影、缺少任务标识和非 Bash / Agent 条目', async () => {
        const h = withForegroundTasks(true)
        try {
            for (const id of ['missing', 'foreign-use', 'bash-task', 'old-use', 'no-task-id', 'empty-task-id', 'no-tool-name', 'skill-use']) {
                expect(await h.engine.backgroundTask(h.id, id)).toBe(false)
            }
            expect(h.emitCalls).toEqual([])
        } finally { h.cleanup() }
    })

    test('保留 CLI 对刚离开前台的任务返回的 false，不写运行态', async () => {
        const h = withForegroundTasks(false)
        try {
            expect(await h.engine.backgroundTask(h.id, 'bash-use')).toBe(false)
            expect(h.emitCalls).toHaveLength(1)
            expect(h.store.sessions.getSession(h.id)?.runtimeState).toEqual(h.runtimeState)
        } finally { h.cleanup() }
    })

    test('CLI 错误不伪装为 false 回执', async () => {
        const h = withForegroundTasks({ error: 'background tasks disabled' })
        try {
            await expect(h.engine.backgroundTask(h.id, 'bash-use')).rejects.toThrow('background tasks disabled')
            expect(h.store.sessions.getSession(h.id)?.runtimeState).toEqual(h.runtimeState)
        } finally { h.cleanup() }
    })
})

describe('SyncEngine.renameSession', () => {
    test('sessionCache 更新后 fire-and-forget 同步 rename-session RPC 到 CLI', async () => {
        const h = makeEngine({ renameOnline: true })
        try {
            const session = h.engine.getOrCreateSession(
                'tag-rename-rpc-1',
                { path: '/tmp/proj', host: 'h-1' },
                null,
                'default'
            )

            await h.engine.renameSession(session.id, '新标题')

            // 1. Hub DB 已立即更新（不等 RPC）
            const after = h.engine.getSession(session.id)
            expect(after?.metadata?.name).toBe('新标题')

            // 2. RPC 是 fire-and-forget，等一个 tick 让它实际执行
            await new Promise(r => setTimeout(r, 0))
            expect(h.emitCalls).toHaveLength(1)
            expect(h.emitCalls[0].method).toBe(`${session.id}:rename-session`)
            expect(h.emitCalls[0].params).toEqual({ title: '新标题' })
        } finally {
            h.cleanup()
        }
    })

    test('RPC 慢时不阻塞 renameSession 返回 —— fire-and-forget 不 await', async () => {
        const h = makeEngine({ renameOnline: true, emitDelayMs: 300 })
        try {
            const session = h.engine.getOrCreateSession(
                'tag-rename-ff',
                { path: '/tmp/proj', host: 'h-ff' },
                null,
                'default'
            )

            const start = Date.now()
            await h.engine.renameSession(session.id, '标题')
            const elapsed = Date.now() - start

            // renameSession 应在远小于 RPC 延时（300ms）内返回 —— 证明未 await RPC
            expect(elapsed).toBeLessThan(100)

            // RPC 在后台执行，等待后落地
            await new Promise(r => setTimeout(r, 350))
            expect(h.emitCalls).toHaveLength(1)
        } finally {
            h.cleanup()
        }
    })

    test('RPC 失败（CLI 不在线）不阻断 renameSession —— best-effort', async () => {
        const h = makeEngine({ renameOnline: false })
        try {
            const session = h.engine.getOrCreateSession(
                'tag-rename-rpc-2',
                { path: '/tmp/proj', host: 'h-2' },
                null,
                'default'
            )

            // renameSession 应静默吞掉 RPC 错误，不 throw
            await expect(h.engine.renameSession(session.id, '离线标题')).resolves.toBeUndefined()

            // Hub DB 仍然更新成功（RPC 失败不影响本地一致性）
            const after = h.engine.getSession(session.id)
            expect(after?.metadata?.name).toBe('离线标题')

            // RPC 确实尝试过（registry 返回 null → rpcCall throw，emitWithAck 未被调用）
            expect(h.emitCalls).toHaveLength(0)
        } finally {
            h.cleanup()
        }
    })
})

/**
 * rewind 受理上界（M3 fail-safe）：上界在 RPC 前采样，RPC 结果未知（抛错）与受理成功
 * 两条路径都标记——CLI 文件回滚可超 RPC 30s 超时，hub 抛错但 CLI 已继续截断，迟到回报仍需上界防御。
 */
describe('SyncEngine.rewind 受理上界', () => {
    interface RewindHandle {
        engine: SyncEngine
        store: Store
        tracker: RewindDeleteBoundTracker
        sessionId: string
        cleanup: () => void
    }

    /** CLI RPC 行为可控的最小 engine：seed 3 条消息（seq 1..3，受理时点 maxSeq=3） */
    function makeRewindEngine(rpc: 'accepted' | 'rejected' | 'throw'): RewindHandle {
        const store = new Store(':memory:')
        const sessionId = store.sessions.getOrCreateSession('rewind-engine-test', null, null, 'default').id
        for (let i = 1; i <= 3; i++) {
            store.messages.addMessage(sessionId, { role: 'user', content: { text: `m${i}` } })
        }

        const fakeSocket = {
            timeout() { return this },
            async emitWithAck() {
                if (rpc === 'throw') throw new Error('rpc timeout after 30s')
                return rpc === 'accepted'
                    ? { accepted: true }
                    : { accepted: false, reason: 'rewind is already in progress' }
            },
        }
        const sockets = new Map([['sock-1', fakeSocket]])
        const io = { of() { return { sockets } } } as unknown as import('socket.io').Server
        const registry = {
            getSocketIdForMethod(method: string) {
                return method.endsWith(':rewind') ? 'sock-1' : null
            },
        } as unknown as RpcRegistry
        const sseManager = { broadcast: () => {} } as unknown as import('../../../src/sse/sseManager').SSEManager

        const tracker = new RewindDeleteBoundTracker()
        const engine = new SyncEngine(store, io, registry, sseManager, tracker)
        return {
            engine, store, tracker, sessionId,
            cleanup: () => {
                engine.stop()
                store.close()
            },
        }
    }

    test('受理成功（accepted）→ 标记受理时点 maxSeq（=3）', async () => {
        const h = makeRewindEngine('accepted')
        try {
            await h.engine.rewind(h.sessionId, 'u1', false)
            expect(h.tracker.consume(h.sessionId)).toBe(3)
        } finally {
            h.cleanup()
        }
    })

    test('RPC 抛错（超时，CLI 结果未知）→ 上界已标记（fail-safe）：CLI 可能已受理并继续截断', async () => {
        const h = makeRewindEngine('throw')
        try {
            await expect(h.engine.rewind(h.sessionId, 'u1', false)).rejects.toThrow('rpc timeout')
            // 迟到的 rewind-truncated 消费到的上界 = 受理时点 maxSeq，不吞受理后新行
            expect(h.tracker.consume(h.sessionId)).toBe(3)
        } finally {
            h.cleanup()
        }
    })

    test('CLI 干净拒绝（accepted:false）→ 不标记（rewind 不会执行，无迟到回报可防御）', async () => {
        const h = makeRewindEngine('rejected')
        try {
            const result = await h.engine.rewind(h.sessionId, 'u1', false) as { accepted: boolean }
            expect(result.accepted).toBe(false)
            expect(h.tracker.consume(h.sessionId)).toBeNull()
        } finally {
            h.cleanup()
        }
    })
})

describe('SyncEngine.handleSessionAlive —— 首次激活补拉 sdkMetadata', () => {
    // 回归：新会话 web 打开页面的首次 metadata GET 常早于 CLI 就绪——阻塞 RPC 失败留空后，
    // 此前再无补拉信号（刷新页面才恢复真实模型/别名）。CLI 首个 session-alive 到达即
    // SDK handler 已注册（connect 时先重放注册再发心跳），此点 fire-and-forget 后台刷新，
    // 内容变化经既有 sdk-metadata-refreshed SSE → web invalidate refetch 闭环。
    test('inactive → active 翻转时后台拉取一次 refreshMetadata', async () => {
        const h = makeEngine({ renameOnline: false, onlineMethods: ['refreshMetadata'] })
        try {
            const session = h.engine.getOrCreateSession(
                'tag-alive-meta-1',
                { path: '/tmp/proj', host: 'h-alive' },
                null,
                'default'
            )

            h.engine.handleSessionAlive({ sid: session.id, time: Date.now(), running: false })
            await new Promise(r => setTimeout(r, 0))

            expect(h.emitCalls.some(c => c.method === `${session.id}:refreshMetadata`)).toBe(true)
        } finally {
            h.cleanup()
        }
    })

    test('已激活会话的后续心跳不重复触发（每次心跳都拉 = RPC 风暴）', async () => {
        const h = makeEngine({ renameOnline: false, onlineMethods: ['refreshMetadata'] })
        try {
            const session = h.engine.getOrCreateSession(
                'tag-alive-meta-2',
                { path: '/tmp/proj', host: 'h-alive2' },
                null,
                'default'
            )

            h.engine.handleSessionAlive({ sid: session.id, time: Date.now(), running: false })
            await new Promise(r => setTimeout(r, 0))
            h.engine.handleSessionAlive({ sid: session.id, time: Date.now() + 1, running: true })
            await new Promise(r => setTimeout(r, 0))

            expect(h.emitCalls.filter(c => c.method.endsWith(':refreshMetadata'))).toHaveLength(1)
        } finally {
            h.cleanup()
        }
    })

    test('30 秒内重复后台刷新不重复 RPC（metadata GET 触发的节流，票 04）', async () => {
        const h = makeEngine({ renameOnline: false, onlineMethods: ['refreshMetadata'] })
        try {
            const session = h.engine.getOrCreateSession(
                'tag-alive-meta-3',
                { path: '/tmp/proj', host: 'h-alive3' },
                null,
                'default'
            )

            h.engine.handleSessionAlive({ sid: session.id, time: Date.now(), running: false })
            await new Promise(r => setTimeout(r, 0))
            expect(h.emitCalls.filter(c => c.method.endsWith(':refreshMetadata'))).toHaveLength(1)

            // metadata 端点命中缓存时会反复调用本方法；30s 内不再发 RPC
            await h.engine.refreshSDKMetadataBackground(session.id)
            await new Promise(r => setTimeout(r, 0))
            expect(h.emitCalls.filter(c => c.method.endsWith(':refreshMetadata'))).toHaveLength(1)
        } finally {
            h.cleanup()
        }
    })
})

/**
 * abort stopKind 透传（批次 A：停止 × 队列语义闭环）：
 * - 清队列档（turn-queue / turn-queue-tasks）：hub 层 queued 行就地批量删除 + RPC payload 带 stopKind
 * - 默认档（turn）：只中断当前 turn，队列不动
 */
describe('SyncEngine.abortSession stopKind', () => {
    const WEBAPP_USER = { role: 'user', content: { type: 'text', text: 'hi' }, meta: { sentFrom: 'webapp' } }

    /** CLI RPC（abort）在线的 engine + 1 条 queued 消息 */
    function makeAbortEngine() {
        const store = new Store(':memory:')
        const sessionId = store.sessions.getOrCreateSession('abort-stopkind-test', null, null, 'default').id
        store.messages.addMessage(sessionId, WEBAPP_USER, 'loc-queued')

        const emitCalls: { method: string; params: unknown }[] = []
        const fakeSocket = {
            timeout() { return this },
            async emitWithAck(_event: string, payload: { method: string; params: unknown }) {
                emitCalls.push(payload)
                return { ok: true }
            },
        }
        const sockets = new Map([['sock-1', fakeSocket]])
        const io = { of() { return { sockets } } } as unknown as import('socket.io').Server
        const registry = {
            getSocketIdForMethod(method: string) {
                return method.endsWith(':abort') ? 'sock-1' : null
            },
        } as unknown as RpcRegistry
        const sseManager = { broadcast: () => {} } as unknown as import('../../../src/sse/sseManager').SSEManager
        const engine = new SyncEngine(store, io, registry, sseManager)

        return {
            engine, store, sessionId, emitCalls,
            cleanup: () => {
                engine.stop()
                store.close()
            },
        }
    }

    test("清队列档 'turn-queue'：hub queued 行批量删除 + RPC payload 带 stopKind", async () => {
        const h = makeAbortEngine()
        try {
            await h.engine.abortSession(h.sessionId, 'turn-queue')

            expect(h.store.messages.getUnsubmittedLocalMessages(h.sessionId)).toEqual([])

            await new Promise(r => setTimeout(r, 0))
            expect(h.emitCalls).toHaveLength(1)
            expect(h.emitCalls[0].method).toBe(`${h.sessionId}:abort`)
            expect(h.emitCalls[0].params).toEqual({ reason: 'User aborted via Mobi', stopKind: 'turn-queue' })
        } finally {
            h.cleanup()
        }
    })

    test("默认档 'turn'：队列不动，RPC payload 带 stopKind（缺省参数回填）", async () => {
        const h = makeAbortEngine()
        try {
            await h.engine.abortSession(h.sessionId)

            expect(h.store.messages.getUnsubmittedLocalMessages(h.sessionId)).toHaveLength(1)

            await new Promise(r => setTimeout(r, 0))
            expect(h.emitCalls[0].params).toEqual({ reason: 'User aborted via Mobi', stopKind: 'turn' })
        } finally {
            h.cleanup()
        }
    })

    test("清队列档 RPC 抛错（CLI 离线/超时）→ queued 行保留（先受理后批删，少删不误删）", async () => {
        const store = new Store(':memory:')
        const sessionId = store.sessions.getOrCreateSession('abort-rpc-fail-test', null, null, 'default').id
        store.messages.addMessage(sessionId, WEBAPP_USER, 'loc-queued')

        const fakeSocket = {
            timeout() { return this },
            async emitWithAck() {
                throw new Error('cli offline')
            },
        }
        const sockets = new Map([['sock-1', fakeSocket]])
        const io = { of() { return { sockets } } } as unknown as import('socket.io').Server
        const registry = {
            getSocketIdForMethod(method: string) {
                return method.endsWith(':abort') ? 'sock-1' : null
            },
        } as unknown as RpcRegistry
        const sseManager = { broadcast: () => {} } as unknown as import('../../../src/sse/sseManager').SSEManager
        const engine = new SyncEngine(store, io, registry, sseManager)

        try {
            await expect(engine.abortSession(sessionId, 'turn-queue')).rejects.toThrow('cli offline')

            // RPC 未受理 → 不批删：queued 行保留（安全方向：少删不误删，重试后仍有得删）
            expect(store.messages.getUnsubmittedLocalMessages(sessionId)).toHaveLength(1)
        } finally {
            engine.stop()
            store.close()
        }
    })
})

/**
 * resume 回放：进程重启后 spawnSession 的 resume 分支必须把 runtimeState 持久化的
 * effort/outputStyle 回放给 CLI（否则回落默认值）。
 */
describe('SyncEngine.resumeSession 回放 runtimeState', () => {
    test('effort 与 outputStyle 均传入 spawn 入参（ExecutorHost 直调观测）', async () => {
        const store = new Store(':memory:')
        // engine 后建（host 构造时尚无引用）：spawn 受理时同步注册新会话并 active，
        // 让 resumeSession 的 waitForSessionActive 立即通过
        const engineRef: { engine?: SyncEngine } = {}
        const spawnOptions: Record<string, unknown>[] = []
        // 深化候选②票③：fake 走 ExecutorBridge（真 seam）；req 即 spawn 入参全集
        const executorHost = new LocalExecutor(() => ({
            spawnSession: async (req: Record<string, unknown>) => {
                const engine = engineRef.engine!
                const spawned = engine.getOrCreateSession(
                    'tag-resumed-new', { path: '/tmp/proj', host: 'h-1' }, null, 'default'
                )
                engine.handleSessionAlive({ sid: spawned.id, time: Date.now() })
                spawnOptions.push(req)
                return { type: 'success', sessionId: spawned.id }
            },
        }) as never)

        const io = {
            of() { return { sockets: new Map() } },
        } as unknown as import('socket.io').Server
        const registry = {
            getSocketIdForMethod() { return null },
        } as unknown as RpcRegistry
        const sseManager = { broadcast: () => {} } as unknown as import('../../../src/sse/sseManager').SSEManager

        const engine = new SyncEngine(store, io, registry, sseManager, undefined, executorHost)
        engineRef.engine = engine
        try {
            // executor 就绪（ticket 201 起 resume 判据）
            engine.markExecutorReady()

            // 已结束会话：runtimeState 持久化 effort + outputStyle（keep-alive 落库的终态）
            const session = engine.getOrCreateSession(
                'tag-resume-replay',
                { path: '/tmp/proj', host: 'h-1', nativeSessionId: 'native-1' },
                null,
                'default',
                'remote',
                { effort: 'high', outputStyle: 'Concise' }
            )

            const result = await engine.reviveSession(session.id, { namespace: 'default' })
            expect(result.type).toBe('success')

            expect(spawnOptions).toHaveLength(1)
            const params = spawnOptions[0]
            expect(params.resumeSessionId).toBe('native-1')
            expect(params.effort).toBe('high')
            expect(params.outputStyle).toBe('Concise')
        } finally {
            engine.stop()
            store.close()
        }
    })
})

describe('SyncEngine.switchOutputStyle 结构化分层（深化候选⑥）', () => {
    interface StyleHandle {
        engine: SyncEngine
        sessionId: string
        cleanup: () => void
    }

    /** CLI RPC 响应可控的最小 engine（响应形状四档：accepted / rejected / error 包装 / RPC 异常） */
    function makeStyleEngine(rpcResponse: () => unknown): StyleHandle {
        const store = new Store(':memory:')
        const sessionId = store.sessions.getOrCreateSession('style-engine-test', null, null, 'default').id

        const fakeSocket = {
            timeout() { return this },
            async emitWithAck() {
                return await rpcResponse()
            },
        }
        const sockets = new Map([['sock-1', fakeSocket]])
        const io = { of() { return { sockets } } } as unknown as import('socket.io').Server
        const registry = {
            getSocketIdForMethod(method: string) {
                return method.endsWith(':switch-output-style') ? 'sock-1' : null
            },
        } as unknown as RpcRegistry
        const sseManager = { broadcast: () => {} } as unknown as import('../../../src/sse/sseManager').SSEManager

        const engine = new SyncEngine(store, io, registry, sseManager)
        return {
            engine, sessionId,
            cleanup: () => {
                engine.stop()
                store.close()
            },
        }
    }

    test('CLI 受理（accepted:true）→ { accepted: true }', async () => {
        const h = makeStyleEngine(() => ({ accepted: true }))
        try {
            await expect(h.engine.switchOutputStyle(h.sessionId, 'Concise')).resolves.toEqual({ accepted: true })
        } finally {
            h.cleanup()
        }
    })

    test('CLI 结构化拒绝（accepted:false）→ confirmed:true（副作用确定未发生，409）', async () => {
        const h = makeStyleEngine(() => ({ accepted: false, reason: 'session is running' }))
        try {
            await expect(h.engine.switchOutputStyle(h.sessionId, 'Concise')).resolves.toEqual({
                accepted: false, reason: 'session is running', confirmed: true,
            })
        } finally {
            h.cleanup()
        }
    })

    test('RPC 异常（超时/断连）→ confirmed:false（副作用未知，502 + accepted unknown）', async () => {
        const h = makeStyleEngine(async () => { throw new Error('rpc timeout after 30s') })
        try {
            const result = await h.engine.switchOutputStyle(h.sessionId, 'Concise')
            expect(result).toMatchObject({ accepted: false, confirmed: false })
            expect((result as { reason: string }).reason).toContain('unconfirmed')
            expect((result as { cause: string }).cause).toContain('rpc timeout')
        } finally {
            h.cleanup()
        }
    })

    test('CLI handler throw（{error} 包装，受理段同步 throw 即未受理）→ confirmed:true', async () => {
        const h = makeStyleEngine(() => ({ error: 'Method not found' }))
        try {
            const result = await h.engine.switchOutputStyle(h.sessionId, 'Concise')
            expect(result).toMatchObject({ accepted: false, reason: 'Method not found', confirmed: true })
        } finally {
            h.cleanup()
        }
    })

    test('畸形响应（非 accepted/error 形状）→ confirmed:false（保守按未知处理）', async () => {
        const h = makeStyleEngine(() => null)
        try {
            const result = await h.engine.switchOutputStyle(h.sessionId, 'Concise')
            expect(result).toMatchObject({ accepted: false, confirmed: false })
        } finally {
            h.cleanup()
        }
    })
})


describe('SyncEngine.handleCliAttached — 附着即补投（心跳窗口漏投的修复）', () => {
    /** 只关心 CLI 房间广播：捕获 of('/cli').to(room).emit(...) */
    function makeAttachEngine() {
        const store = new Store(':memory:')
        const emitted: Array<{ room: string; event: string; payload: unknown }> = []
        const ns = {
            to(room: string) {
                const target = {
                    except() { return target },
                    emit(event: string, payload: unknown) { emitted.push({ room, event, payload }) },
                }
                return target
            },
        }
        const io = { of: () => ns } as unknown as import('socket.io').Server
        const registry = { getSocketIdForMethod: () => null } as unknown as RpcRegistry
        const sseManager = { broadcast: () => {} } as unknown as import('../../../src/sse/sseManager').SSEManager
        const engine = new SyncEngine(store, io, registry, sseManager)
        const sid = store.sessions.getOrCreateSession('tag-attach', { path: '/tmp/p' }, null, 'default').id
        return { engine, store, sid, emitted }
    }

    test('仍 queued 的本地消息在附着时重放到 CLI 房间', () => {
        const h = makeAttachEngine()
        h.store.messages.addMessage(h.sid, { role: 'user', content: [{ type: 'text', text: 'hi' }] }, 'local-1')

        h.engine.handleCliAttached(h.sid)

        expect(h.emitted).toHaveLength(1)
        expect(h.emitted[0].room).toBe(`session:${h.sid}`)
        expect(h.emitted[0].event).toBe('session-update')
        const body = (h.emitted[0].payload as { body: { t: string; message: { localId: string } } }).body
        expect(body.t).toBe('new-message')
        expect(body.message.localId).toBe('local-1')
        h.engine.stop()
        h.store.close()
    })

    test('没有排队消息 → 不广播（不制造空补投）', () => {
        const h = makeAttachEngine()

        h.engine.handleCliAttached(h.sid)

        expect(h.emitted).toEqual([])
        h.engine.stop()
        h.store.close()
    })
})
