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

import { expect, test } from 'bun:test'
import { TemporarySecrets } from '../../../src/temporarySecrets'
import { TemporarySecretRequests } from '../../../src/temporarySecrets/requests'

const first = { scope: '42', sessionId: 'a', host: 'a-first' }
const second = { scope: '42', sessionId: 'b', host: 'b-first' }
const other = { scope: '43', sessionId: 'a', host: 'a-other' }
const value = ' fake\nvalue '
const name = 'service'
const purpose = 'Read sample records'
const canAccess = () => true

function setup(confirm: ConstructorParameters<typeof TemporarySecretRequests>[1] = async () => 'waiting') {
    let time = 10
    const clock = () => time
    const secrets = new TemporarySecrets(clock)
    const changes: string[] = []
    const requests = new TemporarySecretRequests(secrets, confirm, info => changes.push(info.sessionId), clock)
    return { requests, secrets, changes, advance: (ms: number) => { time += ms } }
}

test('同名的活调用共享一次填写，响应与投影均不含原文', async () => {
    const { requests, secrets, changes } = setup()
    expect(requests.begin(first, 'id-a', name, purpose)).toEqual({ status: 'pending', deadline: 600_010 })
    requests.begin(second, 'id-b', name, purpose)
    requests.begin(other, 'id-c', name, purpose)
    expect(requests.list('42', id => id === 'a')).toEqual([{ id: 'id-a', sessionId: 'a', name, purpose, deadline: 600_010 }])
    expect(await requests.answer('42', canAccess, 'id-a', { action: 'submit', value })).toBe('accepted')
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(requests.list('42', canAccess)).toEqual([])
    expect(requests.list('43', canAccess)).toHaveLength(1)
    const ready = { status: 'ready', entry: { name, expiresAt: 28_800_010 } } as const
    expect(requests.check(first, 'id-a')).toEqual(ready)
    expect(requests.check(second, 'id-b')).toEqual(ready)
    expect(requests.begin(first, 'new', name, purpose)).toEqual(ready)
    expect(secrets.resolveBatch('42', [name])).toEqual({ status: 'ready', values: new Map([[name, value]]) })
    expect(changes).toEqual(['a', 'b', 'a', 'a', 'b'])
})

test('提交确认本申请，但另一同名申请的确认不阻塞回执', async () => {
    const original = Promise.withResolvers<'waiting'>()
    const peer = Promise.withResolvers<'unreachable'>()
    const { requests, secrets } = setup(caller => caller.sessionId === first.sessionId ? original.promise : peer.promise)
    requests.begin(first, 'id-a', name, purpose)
    requests.begin(second, 'id-b', name, purpose)

    let receipt: Awaited<ReturnType<typeof requests.answer>> | undefined
    const submitting = requests.answer('42', canAccess, 'id-a', { action: 'submit', value })
        .then(result => { receipt = result })
    try {
        await new Promise<void>(resolve => setImmediate(resolve))
        expect(receipt).toBeUndefined()
        expect(secrets.list('42')).toEqual([])

        original.resolve('waiting')
        await new Promise<void>(resolve => setImmediate(resolve))
        expect(receipt).toBe('accepted')
        expect(requests.check(first, 'id-a').status).toBe('ready')
        expect(requests.list('42', canAccess).map(item => item.id)).toEqual(['id-b'])
        expect(requests.check(second, 'id-b').status).toBe('ready')
    } finally {
        original.resolve('waiting')
        peer.resolve('unreachable')
        await submitting
    }
})

test('设置先写入时，申请卡提交用已有值办结，不覆盖设置已保存的值', async () => {
    const fromSettings = Promise.withResolvers<'waiting'>()
    let confirmations = 0
    const { requests, secrets } = setup(async () => ++confirmations === 1 ? fromSettings.promise : 'waiting')
    requests.begin(first, 'id', name, purpose)
    requests.saveFromSettings('42', 'create', name, value)
    try {
        expect(requests.list('42', canAccess)).toHaveLength(1)
        expect(await requests.answer('42', canAccess, 'id', { action: 'submit', value: 'another dummy value' })).toBe('accepted')
        expect(requests.list('42', canAccess)).toEqual([])
        expect(requests.check(first, 'id')).toEqual({ status: 'ready', entry: { name, expiresAt: 28_800_010 } })
        expect(secrets.resolveBatch('42', [name])).toEqual({ status: 'ready', values: new Map([[name, value]]) })
    } finally {
        fromSettings.resolve('waiting')
    }
})

test('办理前须保有会话访问权与原调用活性，短断连可重试，与宿主换代区别', async () => {
    let confirmation: 'waiting' | 'gone' | 'unreachable' = 'unreachable'
    const { requests, secrets } = setup(async () => confirmation)
    requests.begin(first, 'id', name, purpose)
    const submit = { action: 'submit', value } as const
    expect(await requests.answer('42', () => false, 'id', submit)).toBe('closed')
    expect(await requests.answer('42', canAccess, 'id', submit)).toBe('retry')
    expect(requests.check({ ...first, host: 'new-process' }, 'id')).toEqual({ status: 'interrupted' })
    expect(requests.check(first, 'id').status).toBe('pending')
    confirmation = 'gone'
    expect(await requests.answer('42', canAccess, 'id', submit)).toBe('closed')
    expect(requests.check(first, 'id')).toEqual({ status: 'interrupted' })
    expect(secrets.list('42')).toEqual([])
    confirmation = 'waiting'
    expect(await requests.answer('42', canAccess, 'id', submit)).toBe('closed')
})

test('办理等待期间再次校验截止、取消、授权以及同时提交', async () => {
    const gate = Promise.withResolvers<'waiting'>()
    const { requests, advance, secrets } = setup(() => gate.promise)
    requests.begin(first, 'id', name, purpose)
    const obsolete = requests.answer('42', canAccess, 'id', { action: 'submit', value })
    advance(600_000)
    gate.resolve('waiting')
    expect(await obsolete).toBe('closed')
    expect(requests.check(first, 'id')).toEqual({ status: 'timed_out' })
    requests.begin(first, 'cancel', name, purpose)
    const cancelled = requests.answer('42', canAccess, 'cancel', { action: 'submit', value })
    requests.cancel(first, 'cancel')
    expect(await cancelled).toBe('closed')
    requests.begin(first, 'access', name, purpose)
    let access = true
    const forbidden = requests.answer('42', () => access, 'access', { action: 'submit', value })
    access = false
    expect(await forbidden).toBe('closed')
    expect(secrets.list('42')).toHaveLength(0)
    requests.begin(first, 'fresh', name, purpose)
    const results = await Promise.all(['first-write', 'late-write'].map(text => requests.answer('42', canAccess, 'fresh', { action: 'submit', value: text })))
    expect(results).toEqual(['accepted', 'closed'])
    expect(secrets.resolveBatch('42', [name])).toEqual({ status: 'ready', values: new Map([[name, 'first-write']]) })
})

test('设置新增可满足请求；拒绝后即使设置有值，旧调用也不可复活', async () => {
    const { requests } = setup()
    requests.begin(first, 'id-a', name, purpose)
    requests.begin(second, 'id-b', name, purpose)
    expect(await requests.answer('42', canAccess, 'id-a', { action: 'deny' })).toBe('accepted')
    expect(requests.saveFromSettings('42', 'create', name, value).status).toBe('stored')
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(requests.list('42', canAccess)).toEqual([])
    expect(requests.check(first, 'id-a')).toEqual({ status: 'denied' })
    expect(requests.check(second, 'id-b').status).toBe('ready')
    expect(setup().requests.check(second, 'id-b').status).toBe('interrupted')
})
