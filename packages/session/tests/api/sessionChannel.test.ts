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

import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * SessionChannel（深化候选③票①）的测试面 = 它自己的接口：report 单一事件出口的
 * wire 映射、入站分流（用户消息入队 / seq 去重 / 非用户冒泡）、连接反应
 * （session-alive 上报 + snapshot 重基线 + 断窗补拉）。传输用 fake——协议语义不需要真连接。
 */

vi.mock('@mobi/node-core/logger', () => ({
    logger: { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

vi.mock('@mobi/node-core/configuration', () => ({
    configuration: { apiUrl: 'http://127.0.0.1:2222' },
}))

const axiosGet = vi.hoisted(() => vi.fn(async () => ({ data: { messages: [] } })))
vi.mock('axios', () => ({ default: { get: axiosGet } }))

import { SessionChannel } from '@/api/sessionChannel'
import type { SessionTransport } from '@/api/sessionTransport'
import type { Update } from '@mobi/shared'

/** 传输 fake：只实现 channel 消费的发送面，emit 全捕获 */
function makeHarness() {
    const emitted: { event: string; payload: unknown }[] = []
    const transport = {
        connected: true,
        emit: (event: string, payload: unknown) => emitted.push({ event, payload }),
        emitWithAck: vi.fn(async () => ({ ok: true })),
        emitAckCallback: vi.fn((_e: string, _b: unknown, _t: number, cb: (err: unknown) => void) => cb(null, { ok: true })),
    } as unknown as SessionTransport

    const onMessage = vi.fn()
    const channel = new SessionChannel({
        token: 'token',
        session: {
            id: 'session-1',
            metadata: null,
            metadataVersion: 0,
            agentState: null,
            agentStateVersion: 0,
        } as never,
        transport,
        onMessage,
    })
    return { channel, transport, emitted, onMessage }
}

const userUpdate = (seq: number, text = 'hi'): Update => ({
    body: {
        t: 'new-message',
        message: {
            seq,
            content: { role: 'user', content: { type: 'text', text }, meta: { sentFrom: 'web' } },
        },
    },
} as never)

beforeEach(() => {
    axiosGet.mockClear()
})

describe('SessionChannel：report 单一出口的 wire 映射（协议不变锁）', () => {
    it('各类 report 各映射回既有 socket 事件名与负载形状', () => {
        const { channel, emitted } = makeHarness()

        channel.report({ kind: 'facts', facts: [{ kind: 'pushed', localIds: ['a'], at: 1 }] })
        channel.report({ kind: 'context-usage', contextUsage: { used: 10 } as never })
        channel.report({ kind: 'run-started', runStartedAt: 123 })
        channel.report({ kind: 'receive-readiness', canReceive: true })
        channel.report({ kind: 'cache-status', cacheStatus: null })
        channel.report({ kind: 'fast-mode-state', fastModeState: 'cooldown', fastModeDisabledReason: 'extra_usage_disabled' })

        expect(emitted).toEqual([
            { event: 'messages-facts', payload: { sid: 'session-1', facts: [{ kind: 'pushed', localIds: ['a'], at: 1 }] } },
            { event: 'context-usage', payload: { sid: 'session-1', contextUsage: { used: 10 } } },
            { event: 'run-started', payload: { sid: 'session-1', runStartedAt: 123 } },
            { event: 'receive-readiness', payload: { sid: 'session-1', canReceive: true } },
            { event: 'cache-status', payload: { sid: 'session-1', cacheStatus: null } },
            {
                event: 'fast-mode-state',
                payload: { sid: 'session-1', fastModeState: 'cooldown', fastModeDisabledReason: 'extra_usage_disabled' },
            },
        ])
    })

    it('空 facts 批不上报', () => {
        const { channel, emitted } = makeHarness()
        channel.report({ kind: 'facts', facts: [] })
        expect(emitted).toEqual([])
    })
})

describe('SessionChannel：sendClaudeSessionMessage 的 native 锚 claim', () => {
    it('SDK uuid 行 claim metadata.nativeId（fork/rewind 锚）', () => {
        const { channel, emitted } = makeHarness()
        channel.sendClaudeSessionMessage({
            type: 'assistant',
            uuid: 'uuid-real',
            session_id: 'ses-1',
            message: { role: 'assistant', content: [] },
        } as never)
        const payload = emitted.find(e => e.event === 'session-message')?.payload as {
            metadata?: { nativeId?: string }
            localId?: string
        }
        expect(payload.metadata?.nativeId).toBe('uuid-real')
        expect(payload.localId).toBe('uuid-real')
    })

    it.each([
        ['Shell', { duration_ms: 4392 }, 4392],
        ['Agent', { usage: { duration_ms: 69691, total_tokens: 25, tool_uses: 0 } }, 69691],
    ])('回放只保留 %s 完成耗时，不把诊断帧变成历史消息', (_name, fields, durationMs) => {
        const { channel, emitted } = makeHarness()
        channel.sendClaudeSessionMessage({
            type: 'system', subtype: 'task_notification', uuid: 'sdk-terminal',
            task_id: 'task-1', tool_use_id: 'tool-1', status: 'completed',
            output_file: '/private/sdk/task.output', summary: 'SDK 原始摘要', ...fields,
        } as never)
        expect(emitted).toHaveLength(2)
        expect(emitted[0]?.payload).toMatchObject({ category: 'ephemeral', localId: 'sdk-terminal' })
        expect(emitted[1]).toEqual({
            event: 'session-message', payload: {
                sid: 'session-1', localId: 'task-duration:sdk-terminal', category: 'persistent',
                message: { role: 'agent', content: { type: 'output', data: {
                    type: 'system', subtype: 'mobi_task_duration', toolUseId: 'tool-1', durationMs,
                } } },
            },
        })
    })

    it('恢复补记和缺失耗时的任务不合成执行时长', () => {
        const { channel, emitted } = makeHarness()
        for (const fields of [{ reason: 'unfinished_at_resume', duration_ms: 4500 }, {}]) {
            channel.sendClaudeSessionMessage({
                type: 'system', subtype: 'task_notification', uuid: 'sdk-terminal',
                task_id: 'task-1', tool_use_id: 'tool-1', status: 'stopped', ...fields,
            } as never)
        }
        expect(emitted).toHaveLength(2)
        expect(emitted.every(event => (event.payload as { category: string }).category === 'ephemeral')).toBe(true)
    })

    it('mobiSyntheticUuid 行不 claim metadata.nativeId（uuid 非 transcript 锚，谎报会让 Web 把它当 fork 落点）', () => {
        const { channel, emitted } = makeHarness()
        channel.sendClaudeSessionMessage({
            type: 'assistant',
            uuid: 'uuid-synthetic',
            session_id: 'ses-1',
            mobiSyntheticUuid: true,
            message: { role: 'assistant', content: [{ type: 'text', text: 'abort 补全' }] },
        } as never)
        const payload = emitted.find(e => e.event === 'session-message')?.payload as {
            metadata?: { nativeId?: string } | null
            localId?: string
        }
        // localId 仍用该 uuid 供 daemon 去重；native 锚不 claim
        expect(payload.localId).toBe('uuid-synthetic')
        expect(payload.metadata?.nativeId).toBeUndefined()
    })
})

describe('SessionChannel：入站分流', () => {
    it('new-message 用户消息经 onUserMessage 接收；非用户内容冒泡 onMessage', () => {
        const { channel, onMessage } = makeHarness()
        const received: string[] = []
        channel.onUserMessage((m) => received.push(m.content.type === 'text' ? m.content.text : '?'))

        channel.handleSessionUpdate(userUpdate(1))
        channel.handleSessionUpdate({
            body: { t: 'runtime-state', whatever: true },
        } as never)

        expect(received).toEqual(['hi'])
        expect(onMessage).toHaveBeenCalledWith({ t: 'runtime-state', whatever: true })
    })

    it('先到后订阅：pending 队列在 onUserMessage 时排空', () => {
        const { channel } = makeHarness()
        channel.handleSessionUpdate(userUpdate(1, 'early'))
        const received: string[] = []
        channel.onUserMessage((m) => received.push(m.content.type === 'text' ? m.content.text : '?'))
        expect(received).toEqual(['early'])
    })

    it('seq 去重：重复/回退的 seq 不再入队（断线补拉幂等的地基）', () => {
        const { channel } = makeHarness()
        const received: number[] = []
        channel.onUserMessage(() => received.push(1))

        channel.handleSessionUpdate(userUpdate(3))
        channel.handleSessionUpdate(userUpdate(3))
        channel.handleSessionUpdate(userUpdate(2))
        expect(received).toHaveLength(1)
    })
})

describe('SessionChannel：连接反应', () => {
    it('handleConnected 上报存活并触发 snapshot 重基线', () => {
        const { channel, emitted } = makeHarness()
        const reset = vi.fn()
        channel.setSnapshotTransportReset(reset)

        channel.handleConnected(true)

        expect(reset).toHaveBeenCalledTimes(1)
        expect(emitted.some((e) => e.event === 'session-alive')).toBe(true)
    })

    it('断线后重连触发断窗补拉（afterSeq 从已见 seq 起步）', async () => {
        const { channel } = makeHarness()
        channel.onUserMessage(() => {})
        channel.handleSessionUpdate(userUpdate(7))

        channel.handleDisconnected()
        channel.handleConnected(false)

        await vi.waitFor(() => expect(axiosGet).toHaveBeenCalledTimes(1))
        const [url, config] = axiosGet.mock.calls[0]
        expect(String(url)).toContain('/cli/sessions/session-1/messages')
        expect(config.params).toEqual({ afterSeq: 7, limit: 200 })
    })

    it('首连不补拉（无断窗）', async () => {
        const { channel } = makeHarness()
        channel.handleConnected(true)
        await new Promise((r) => setTimeout(r, 0))
        expect(axiosGet).not.toHaveBeenCalled()
    })
})

describe('SessionChannel：版本化更新', () => {
    // 版本化写入不再通知活动（2026-11 修复）：metadata/agentState 是协议缓存维护，
    // 不是用户活动——曾把空闲倒计时反复清零导致会话永不休眠。
    it('updateMetadata 走 ack 咽喉（不触发空闲计时重置）', async () => {
        const { channel, transport } = makeHarness()
        channel.updateMetadata((m) => ({ ...m, name: '新名字' }))

        const fake = transport as unknown as { emitWithAck: ReturnType<typeof vi.fn> }
        await vi.waitFor(() => expect(fake.emitWithAck).toHaveBeenCalledWith(
            'update-metadata',
            expect.objectContaining({ sid: 'session-1', expectedVersion: 0, metadata: { name: '新名字' } }),
            5_000,
        ))
    })

    it('updateAgentState 对称走 update-state 咽喉（不触发空闲计时重置）', async () => {
        const { channel, transport } = makeHarness()
        channel.updateAgentState((s) => ({ ...s, paused: true }))

        const fake = transport as unknown as { emitWithAck: ReturnType<typeof vi.fn> }
        await vi.waitFor(() => expect(fake.emitWithAck).toHaveBeenCalledWith(
            'update-state',
            expect.objectContaining({ sid: 'session-1', expectedVersion: 0, agentState: { paused: true } }),
            5_000,
        ))
    })
})
