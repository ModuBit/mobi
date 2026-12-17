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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionTemporarySecrets, type TemporarySecretAction } from '@/api/temporarySecrets'
import { toSdkTool } from '@/mcp/sdkTool'
import { createListSecretsTool, createRequestSecretTool } from '@/mcp/temporarySecretTools'

function harness(reply: (action: TemporarySecretAction) => unknown) {
    const transport = { connected: true, emitWithAck: vi.fn(async (_event, action: TemporarySecretAction) => reply(action)) }
    const secrets = new SessionTemporarySecrets(transport)
    const request = toSdkTool(createRequestSecretTool(() => secrets))
    const list = toSdkTool(createListSecretsTool(() => secrets))
    return { secrets, request, list, transport, actions: () => transport.emitWithAck.mock.calls.map(([, action]) => action) }
}

const args = { name: 'demo-key', purpose: 'Read the demo catalog' }
const metadata = { name: args.name, expiresAt: 2_000_000 }
const signal = () => new AbortController().signal
const content = (result: { content: unknown[] }) => JSON.parse((result.content[0] as { text: string }).text)

beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
})
afterEach(() => vi.useRealTimers())

describe('mobi-core 临时敏感信息工具', () => {
    it('列表不登记申请；只显示引用名和到期时间，剔除未声明字段', async () => {
        const h = harness(() => ({ status: 'listed', entries: [{ ...metadata, value: 'fixture-must-not-leak' }] }))
        expect(content(await h.list.handler({}, { signal: signal() }))).toEqual({ status: 'listed', entries: [metadata] })
        expect(h.actions()).toEqual([{ action: 'list' }])
        expect(h.transport.emitWithAck).toHaveBeenCalledWith('temporary-secret', { action: 'list' }, expect.any(Number))
    })

    it('可用值立即返回实际引用、到期时间与运行提示，不触发轮询', async () => {
        const h = harness(() => ({ status: 'ready', entry: { ...metadata, value: 'fixture-must-not-leak' } }))
        const output = content(await h.request.handler(args, { signal: signal() }))
        expect(output).toMatchObject({ status: 'ready', reference: 'mobi-secret://demo-key', expiresAt: metadata.expiresAt })
        expect(output.usage).toContain('mobi secrets run')
        expect(JSON.stringify(output)).not.toContain('fixture-must-not-leak')
        expect(h.actions()).toEqual([{ action: 'begin', id: expect.stringMatching(/^[\da-f-]{36}$/), ...args }])
    })

    it('登记前即能确认原调用；并发同名调用分开证明，其中一个断开不影响另一个', async () => {
        const h = harness((action) => {
            if (action.action === 'begin') {
                expect(h.secrets.confirmWaiting({ id: action.id })).toEqual({ waiting: true })
                return { status: 'pending', deadline: Date.now() + 20_000 }
            }
            return { status: 'ready', entry: metadata }
        })
        const first = new AbortController()
        const a = h.request.handler(args, { signal: first.signal })
        const b = h.request.handler(args, { signal: signal() })
        const [one, two] = h.actions()
        expect(one.action).toBe('begin')
        expect(two.action).toBe('begin')
        if (one.action !== 'begin' || two.action !== 'begin') throw new Error('Expected two requests')
        expect(one.id).not.toBe(two.id)
        expect(h.secrets.confirmWaiting({ id: 'not-this-call' })).toEqual({ waiting: false })
        first.abort('fixture-must-not-leak')
        expect(h.secrets.confirmWaiting({ id: one.id })).toEqual({ waiting: false })
        expect(h.secrets.confirmWaiting({ id: two.id })).toEqual({ waiting: true })
        expect(content(await a)).toMatchObject({ status: 'interrupted' })
        await vi.advanceTimersByTimeAsync(5_000)
        expect(content(await b)).toMatchObject({ status: 'ready' })
        expect(h.actions().filter(action => action.action === 'cancel')).toEqual([{ action: 'cancel', id: one.id }])
        expect(h.secrets.confirmWaiting({ id: two.id })).toEqual({ waiting: false })
    })

    it('登记回执丢失后立即查询原 ID；补回拒绝，不发第二个申请', async () => {
        const h = harness((action) => {
            if (action.action === 'begin') throw new Error('fixture ack lost')
            return { status: 'denied' }
        })
        expect(content(await h.request.handler(args, { signal: signal() }))).toMatchObject({ status: 'denied' })
        const [begin] = h.actions()
        if (begin.action !== 'begin') throw new Error('Expected begin')
        expect(h.actions()).toEqual([begin, { action: 'check', id: begin.id }])
    })

    it('重连立即补查原请求，不等待轮询、不重发申请', async () => {
        const h = harness((action) => action.action === 'begin'
            ? { status: 'pending', deadline: Date.now() + 20_000 }
            : { status: 'interrupted' })
        const result = h.request.handler(args, { signal: signal() })
        await vi.advanceTimersByTimeAsync(0)
        expect(h.actions()).toHaveLength(1)
        h.secrets.onConnected()
        expect(content(await result)).toMatchObject({ status: 'interrupted' })
        const [begin] = h.actions()
        if (begin.action !== 'begin') throw new Error('Expected begin')
        expect(h.actions()).toEqual([begin, { action: 'check', id: begin.id }])
    })

    it.each([true, false])('到截止时只在 daemon 确认后报告 timed_out（daemon 可达：%s）', async (connected) => {
        const deadline = Date.now() + 50
        const h = harness((action) => {
            if (action.action === 'begin') return { status: 'pending', deadline }
            const id = action.action === 'check' ? action.id : undefined
            expect(h.secrets.confirmWaiting({ id })).toEqual({ waiting: false })
            return { status: 'timed_out' }
        })
        const result = h.request.handler(args, { signal: signal() })
        await vi.advanceTimersByTimeAsync(0)
        h.transport.connected = connected
        await vi.advanceTimersByTimeAsync(50)
        const payload = content(await result)
        expect(payload.status).toBe(connected ? 'timed_out' : 'interrupted')
        if (!connected) expect(payload.reason).toMatch(/connection/i)
    })

    it('没有登记回执、也未能查询时仍按本地时限结束', async () => {
        const h = harness(() => { throw new Error('fixture ack lost') })
        const result = h.request.handler(args, { signal: signal() })
        await vi.advanceTimersByTimeAsync(0)
        h.transport.connected = false
        await vi.advanceTimersByTimeAsync(600_000)
        expect(content(await result)).toMatchObject({ status: 'interrupted', reason: expect.stringMatching(/connection/i) })
    })

    it('停止不等待挂起的回执，晚到 ready 不会复活已中断调用', async () => {
        const late = Promise.withResolvers<unknown>()
        const h = harness(action => action.action === 'begin' ? late.promise : { status: 'interrupted' })
        const stop = new AbortController()
        const result = h.request.handler(args, { signal: stop.signal })
        stop.abort()
        expect(content(await result)).toMatchObject({ status: 'interrupted' })
        late.resolve({ status: 'ready', entry: metadata })
        await vi.advanceTimersByTimeAsync(0)
        expect(h.actions().map(action => action.action)).toEqual(['begin', 'cancel'])
    })

    it('待命宿主没有客户端时明确中断；缺少可验证信号时不登记', async () => {
        const getClient = vi.fn(() => { throw new Error('internal fixture must not leak') })
        const request = toSdkTool(createRequestSecretTool(getClient))
        const list = toSdkTool(createListSecretsTool(getClient))
        expect(content(await request.handler(args, { signal: signal() }))).toMatchObject({ status: 'interrupted' })
        expect(content(await list.handler({}, { signal: signal() }))).toMatchObject({ status: 'interrupted' })
        expect(getClient).toHaveBeenCalledTimes(2)
        expect(content(await request.handler(args, {}))).toMatchObject({ status: 'interrupted' })
        expect(getClient).toHaveBeenCalledTimes(2)
    })

    it('不接受 value 字段、非引用名、空白用途或含 NUL 的用途', async () => {
        const h = harness(() => null)
        const tool = createRequestSecretTool(() => h.secrets)
        for (const input of [{ ...args, value: 'fixture-must-not-leak' }, { ...args, name: '../demo' }, { ...args, purpose: ' ' }, { ...args, purpose: '\0demo' }]) {
            const result = await tool.execute(input, signal())
            expect(result.isError).toBe(true)
            expect(result.content[0].text).not.toContain('fixture-must-not-leak')
        }
        expect(h.actions()).toEqual([])
    })
})
