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
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../../../src/store'
import { WebSessionCreation, type WebCreationInput } from '../../../src/sync/webSessionCreation'
import { SessionCache } from '../../../src/sync/sessionCache'
import type { EventPublisher } from '../../../src/sync/eventPublisher'
import { MessageService } from '../../../src/sync/messageService'
import type { Server } from 'socket.io'

const paths: string[] = []
afterEach(() => { for (const p of paths.splice(0)) rmSync(p, { force: true, recursive: true }) })

const request: WebCreationInput = {
    creationId: '43c9fb54-c363-4602-99be-703faf2238a1', directory: '/work', model: 'sonnet',
    firstMessage: { localId: 'first', content: [{ type: 'text', text: 'hello' }] },
}
const identity = { metadata: { path: '/work', host: 'local' }, agentState: {}, runtimeState: { model: 'sonnet' } }

function makeCreation(store: Store) {
    const messages = new MessageService(store, {} as Server, { emit: () => {} } as unknown as EventPublisher)
    return new WebSessionCreation(store, (id) => store.sessions.getSession(id)!, messages)
}

function register(create: ReturnType<typeof makeCreation>, tag: string) {
    const result = create.register('default', tag, identity)
    if (result.type !== 'registered') throw new Error(`注册失败：${result.type}`)
    return result.session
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
            const session = register(create, tag)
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
        // 锁定已发布版本的持久摘要，不只验证当前实现自写自读。
        expect(reopened.sessions.getSession(id)?.tag?.split(':')[2]).toBe('e86ed1575b5c3bd976a07a2eb0a16e74d383d9b00089b22b4fbc6324ed81325d')
        const { creationId, ...rest } = request
        expect(await create.run('default', { ...rest, creationId }, launch)).toEqual({ type: 'success', sessionId: id })
        expect(await create.run('default', { ...request, model: 'other' }, launch)).toMatchObject({ type: 'conflict' })
        expect(reopened.messages.getUnsubmittedLocalMessages(id)).toHaveLength(1)
    } finally { reopened.close() }
})

test('恢复归并搬走首消息后，同一创建返回当前会话，不启动也不再次入队', async () => {
    const store = new Store(':memory:')
    try {
        const create = makeCreation(store)
        const original = await create.run('default', request, async tag => ({ type: 'success', sessionId: register(create, tag).id }))
        if (original.type !== 'success') throw new Error(`创建失败：${original.type}`)
        const resumed = store.sessions.getOrCreateSession('ordinary-revive-tag', identity.metadata, {}, 'default')
        const cache = new SessionCache(store, { emit: () => {} } as unknown as EventPublisher)
        const retry = () => { throw new Error('归并后的重试不能拉起宿主') }
        const db = store.getDatabaseForTesting()
        db.run(`CREATE TRIGGER reject_creation_tag BEFORE UPDATE OF tag ON sessions BEGIN SELECT RAISE(ABORT, 'fixture rollback merge'); END`)
        await expect(cache.mergeSessions(original.sessionId, resumed.id, 'default')).rejects.toThrow('fixture rollback merge')
        expect(await create.run('default', request, retry)).toEqual(original)
        expect(store.messages.getUnsubmittedLocalMessages(original.sessionId)).toHaveLength(1)
        expect(store.messages.getUnsubmittedLocalMessages(resumed.id)).toHaveLength(0)
        db.run('DROP TRIGGER reject_creation_tag')
        await cache.mergeSessions(original.sessionId, resumed.id, 'default')
        expect(store.sessions.getSession(original.sessionId)).toBeNull()
        expect(await makeCreation(store).run('default', request, retry)).toEqual({ type: 'success', sessionId: resumed.id })
        expect(await makeCreation(store).run('default', { ...request, model: 'other' }, retry)).toMatchObject({ type: 'conflict' })
        expect(store.messages.getUnsubmittedLocalMessages(resumed.id)).toHaveLength(1)
    } finally { store.close() }
})

test('热尝试撤销后，迟到的报到不能抢走冷启动的创建', async () => {
    const store = new Store(':memory:')
    try {
        const create = makeCreation(store)
        let handoff = 0
        const result = await create.run('default', request, async (warmTag, control) => {
            control.guard(() => false, () => { handoff++ })
            expect(create.register('default', warmTag, identity)).toEqual({ type: 'not-pending' })
            const coldTag = control.nextAttempt()
            expect(coldTag).not.toBe(warmTag)
            expect(create.register('default', warmTag, identity)).toEqual({ type: 'not-pending' })
            return { type: 'success', sessionId: register(create, coldTag).id }
        })
        expect(result.type).toBe('success')
        expect(store.sessions.getSessionsByNamespace('default')).toHaveLength(1)
        expect(handoff).toBe(0)
    } finally { store.close() }
})

test('冷宿主注册时当前工作区的主目录缺失，创建失败且不留会话或 queued 首消息', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mobi-create-primary-'))
    paths.push(root)
    const store = new Store(':memory:')
    try {
        const primary = join(root, 'missing-primary')
        const workspace = store.workspaces.createWorkspace({ namespace: 'default', name: 'fixture', folders: [{ path: primary, primary: true }] })
        const create = makeCreation(store)
        const result = await create.run('default', { ...request, directory: root, workspaceId: workspace.id }, async (tag) => {
            const registration = create.register('default', tag, { ...identity, metadata: { ...identity.metadata, path: root }, workspaceId: workspace.id })
            expect(registration).toEqual({ type: 'workspace-directory-unavailable', message: `Primary folder does not exist: ${primary}` })
            return { type: 'error', message: `Primary folder does not exist: ${primary}` }
        })
        expect(result).toMatchObject({ type: 'error', message: `Primary folder does not exist: ${primary}` })
        expect(store.sessions.getSessionsByNamespace('default')).toEqual([])
        expect(store.getDatabaseForTesting().query('SELECT count(*) AS count FROM messages').get()).toEqual({ count: 0 })
    } finally { store.close() }
})

test.each(['cold-worktree', 'claimed'] as const)('首次提交冻结实际目录（%s），不用事后写 metadata', async (kind) => {
    const root = mkdtempSync(join(tmpdir(), 'mobi-create-frozen-'))
    paths.push(root)
    const store = new Store(':memory:')
    try {
        const workspace = store.workspaces.createWorkspace({ namespace: 'default', name: 'fixture', folders: [
            { path: root, primary: true }, { path: join(root, 'missing'), primary: false },
        ] })
        const create = makeCreation(store)
        const isHot = kind === 'claimed'
        const cwd = isHot ? root : join(root, 'worktree')
        if (!isHot) mkdirSync(cwd)
        const result = await create.run('default', { ...request, directory: isHot ? root : cwd, workspaceId: workspace.id,
            ...(isHot ? {} : { sessionType: 'worktree' as const }),
        }, async (tag, control) => {
            if (isHot) {
                control.guard(() => true, () => {})
                // 认领后的工作区编辑不应改变已经交给 SDK 的目录。
                store.workspaces.updateWorkspace(workspace.id, 'default', { folders: [{ path: join(root, 'new-primary'), primary: true }] })
            }
            const registration = create.register('default', tag, { ...identity, workspaceId: workspace.id,
                metadata: { ...identity.metadata, path: cwd, ...(isHot ? { additionalDirectories: [] } : {}) },
            })
            expect(registration).toMatchObject({ type: 'registered', session: { metadata: { additionalDirectories: isHot ? [] : [root] } } })
            if (registration.type !== 'registered') throw new Error('预期注册成功')
            expect(store.sessions.getSession(registration.session.id)?.metadata).toMatchObject({ additionalDirectories: isHot ? [] : [root] })
            return { type: 'success', sessionId: registration.session.id }
        })
        expect(result.type).toBe('success')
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
            const session = register(create, tag)
            expect(committedId).toBe(session.id)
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
            create.register('default', tag, identity)
            return { type: 'error', message: 'unexpected' }
        })).rejects.toThrow('fixture rollback')
        expect(store.sessions.getSessionsByNamespace('default')).toEqual([])
        expect(create.register('default', expiredTag, identity)).toEqual({ type: 'not-pending' })
        store.getDatabaseForTesting().run('DROP TRIGGER reject_first')
        expect(await create.run('default', request, async (tag) => {
            expect(tag).not.toBe(expiredTag)
            const session = register(create, tag)
            // 会话已提交；原宿主报到回执丢失不能变成相反的创建结果。
            expect(session.id).toBeTruthy()
            return { type: 'error', message: 'missing webhook' }
        })).toMatchObject({ type: 'success' })
    } finally { store.close() }
})
