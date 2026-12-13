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

import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../../../src/store'
import { WebSessionCreation, type WebCreationInput } from '../../../src/sync/webSessionCreation'

const paths: string[] = []
afterEach(() => { for (const p of paths.splice(0)) rmSync(p, { force: true, recursive: true }) })

const request: WebCreationInput = {
    creationId: '43c9fb54-c363-4602-99be-703faf2238a1', directory: '/work', model: 'sonnet',
    firstMessage: { localId: 'first', content: [{ type: 'text', text: 'hello' }] },
}
const identity = { metadata: { path: '/work', host: 'local' }, agentState: {}, runtimeState: { model: 'sonnet' } }

function makeCreation(store: Store) {
    return new WebSessionCreation(store, (id) => store.sessions.getSession(id)!)
}

test('并发和重启重试只认一次建行与首消息，改内容拒绝', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mobi-create-intent-'))
    paths.push(root)
    const file = join(root, 'test.db')
    const store = new Store(file)
    let id: string
    try {
        const create = makeCreation(store)
        let launches = 0
        const launch = async (tag: string) => {
            launches++
            await Promise.resolve()
            const session = create.accept('default', tag, identity)!
            return { type: 'success' as const, sessionId: session.id }
        }
        const [a, b] = await Promise.all([create.run('default', request, launch), create.run('default', request, launch)])
        expect(a).toEqual(b)
        expect(launches).toBe(1)
        if (a.type !== 'success') throw new Error('创建失败')
        id = a.sessionId
        expect(store.sessions.getSessionsByNamespace('default')).toHaveLength(1)
        expect(store.messages.getUnsubmittedLocalMessages(id)).toHaveLength(1)
    } finally { store.close() }
    const reopened = new Store(file)
    try {
        const create = makeCreation(reopened)
        const launch = () => { throw new Error('重试不能重新启动新的会话宿主') }
        expect(await create.run('default', request, launch)).toEqual({ type: 'success', sessionId: id })
        expect(await create.run('default', { ...request, model: 'other' }, launch)).toMatchObject({ type: 'conflict' })
        expect(reopened.messages.getUnsubmittedLocalMessages(id)).toHaveLength(1)
    } finally { reopened.close() }
})

test('热尝试撤销后，迟到的报到不能抢走冷启动的创建', async () => {
    const store = new Store(':memory:')
    try {
        const create = makeCreation(store)
        let handoff = 0
        const result = await create.run('default', request, async (warmTag, control) => {
            control.guard(() => false, () => { handoff++ })
            expect(create.accept('default', warmTag, identity)).toBeNull()
            const coldTag = control.nextAttempt()
            expect(coldTag).not.toBe(warmTag)
            expect(create.accept('default', warmTag, identity)).toBeNull()
            return { type: 'success', sessionId: create.accept('default', coldTag, identity)!.id }
        })
        expect(result.type).toBe('success')
        expect(store.sessions.getSessionsByNamespace('default')).toHaveLength(1)
        expect(handoff).toBe(0)
    } finally { store.close() }
})

test('事务提交时同步移交；移交通知丢失仍返回原会话', async () => {
    const store = new Store(':memory:')
    try {
        const create = makeCreation(store)
        let committedId: string | undefined
        const result = await create.run('default', request, async (tag, control) => {
            control.guard(() => true, (id) => {
                expect(store.messages.getUnsubmittedLocalMessages(id)).toHaveLength(1)
                expect(store.sessions.getSession(id)?.metadata).toMatchObject({ name: 'hello' })
                committedId = id
            })
            const session = create.accept('default', tag, identity)
            expect(session?.id).toBe(committedId)
            expect(() => control.nextAttempt()).toThrow('Cannot restart a committed session creation')
            return { type: 'error', message: 'missing committed event' }
        })
        if (!committedId) throw new Error('未确认正式移交')
        expect(result).toEqual({ type: 'success', sessionId: committedId })
    } finally { store.close() }
})

test('首消息写入失败不留下半建会话，迟到宿主不能在请求结束后建行', async () => {
    const store = new Store(':memory:')
    try {
        const create = makeCreation(store)
        store.getDatabaseForTesting().run(`CREATE TRIGGER reject_first BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT, 'fixture rollback'); END`)
        let expiredTag = ''
        await expect(create.run('default', request, async (tag) => {
            expiredTag = tag
            create.accept('default', tag, identity)
            return { type: 'error', message: 'unexpected' }
        })).rejects.toThrow('fixture rollback')
        expect(store.sessions.getSessionsByNamespace('default')).toEqual([])
        expect(create.accept('default', expiredTag, identity)).toBeNull()
        store.getDatabaseForTesting().run('DROP TRIGGER reject_first')
        expect(await create.run('default', request, async (tag) => {
            expect(tag).not.toBe(expiredTag)
            const session = create.accept('default', tag, identity)!
            // 会话已提交；原宿主报到回执丢失不能变成相反的创建结果。
            expect(session.id).toBeTruthy()
            return { type: 'error', message: 'missing webhook' }
        })).toMatchObject({ type: 'success' })
    } finally { store.close() }
})
