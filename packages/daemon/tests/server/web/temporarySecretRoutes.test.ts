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

import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { TemporarySecrets } from '../../../src/temporarySecrets'
import { TemporarySecretRequests } from '../../../src/temporarySecrets/requests'
import { createTemporarySecretRoutes } from '../../../src/web/routes/temporarySecrets'
import { createAuthMiddleware, type WebAppEnv } from '../../../src/web/middleware/auth'
import { AUTH_COOKIE_NAME, signSessionJwt } from '../../../src/web/auth/session'

const origin = 'https://mobi.example.test'
const prefix = '/api/temporary-secrets'
const value = ' first line\nsecond line \n'

async function setup(publicUrl = origin, confirm: ConstructorParameters<typeof TemporarySecretRequests>[1] = async () => 'waiting') {
    const app = new Hono<WebAppEnv>()
    const secret = new Uint8Array(32).fill(7)
    const secrets = new TemporarySecrets(() => 1000)
    const requests = new TemporarySecretRequests(secrets, confirm, () => {}, () => 1000)
    app.use('/api/*', createAuthMiddleware(secret))
    app.route('/api', createTemporarySecretRoutes({ secrets, requests, publicUrl }))
    const token = await signSessionJwt(secret, 42, 'one')
    const cookieFor = async (uid: number, ns: string) => `${AUTH_COOKIE_NAME}=${await signSessionJwt(secret, uid, ns)}`
    const send = (method: string, path = prefix, body?: unknown, changes: Record<string, string> = {}, host = 'http://localhost:2222') => app.request(host + path, {
        method,
        headers: { cookie: `${AUTH_COOKIE_NAME}=${token}`, origin, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', ...changes },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
    return { send, cookieFor, token, requests }
}

const create = { intent: 'create', name: 'sample', value }

describe('临时敏感值管理', () => {
    test('认证用户可显式新增、替换、移除；任何回执都没有原文', async () => {
        const { send, cookieFor } = await setup()
        const first = await send('POST', prefix, create)
        expect(first.status).toBe(201)
        expect(first.headers.get('cache-control')).toBe('no-store')
        const entry = { name: 'sample', expiresAt: 28_801_000 }
        expect(await first.json()).toEqual({ entry, serverNow: expect.any(Number) })
        expect((await send('POST', prefix, create)).status).toBe(409)
        expect(await (await send('GET', prefix, undefined, { cookie: await cookieFor(42, 'another-device') })).json()).toEqual({ entries: [entry], serverNow: expect.any(Number) })
        expect(await (await send('GET', prefix, undefined, { cookie: await cookieFor(43, 'one') })).json()).toEqual({ entries: [], serverNow: expect.any(Number) })
        const replaced = await send('POST', prefix, { ...create, intent: 'replace', value: 'replacement' })
        expect(replaced.status).toBe(200)
        expect(await replaced.json()).toEqual({ entry, serverNow: expect.any(Number) })
        expect((await send('DELETE', `${prefix}/sample`)).status).toBe(204)
        expect(await (await send('GET')).json()).toEqual({ entries: [], serverNow: expect.any(Number) })
        expect((await send('POST', prefix, { ...create, intent: 'replace' })).status).toBe(404)
    })

    test('设置落定后直接返回，同名等待在原宿主确认后办结', async () => {
        const waiting = Promise.withResolvers<'waiting'>()
        const { send, requests } = await setup(origin, () => waiting.promise)
        const caller = { scope: '42', sessionId: 'session-a', host: 'host-a' }
        requests.begin(caller, 'id-a', create.name, 'Run local fixture')
        try {
            expect((await send('POST', prefix, create)).status).toBe(201)
            expect(requests.list('42', () => true).map(item => item.id)).toEqual(['id-a'])
        } finally {
            waiting.resolve('waiting')
        }
        await new Promise<void>(resolve => setImmediate(resolve))
        expect(requests.list('42', () => true)).toEqual([])
        expect(requests.check(caller, 'id-a')).toEqual({ status: 'ready', entry: { name: create.name, expiresAt: 28_801_000 } })
    })

    test('缺登录 cookie、跨站、远程 HTTP 或伪造转发协议不能提交', async () => {
        const { send, token } = await setup()
        expect((await send('POST', prefix, create, { cookie: '' })).status).toBe(401)
        expect((await send('POST', prefix, create, { cookie: '', authorization: `Bearer ${token}` })).status).toBe(401)
        expect((await send('POST', prefix, create, { origin: 'https://evil.example.test' })).status).toBe(403)
        expect((await send('POST', prefix, create, { 'sec-fetch-site': 'same-site' })).status).toBe(403)
        expect((await send('POST', prefix, create, { origin: 'http://mobi.example.test', 'x-forwarded-proto': 'https' })).status).toBe(403)
        expect(await (await send('GET')).json()).toEqual({ entries: [], serverNow: expect.any(Number) })
    })

    test('本机同源允许 HTTP，但仅有转发 Host / 请求来源头不够', async () => {
        const { send } = await setup('http://localhost:2222')
        const headers = { origin: 'http://localhost:5175' }
        expect((await send('POST', prefix, create, headers, 'http://localhost:5175')).status).toBe(201)
        expect((await send('POST', prefix, create, { ...headers, 'x-forwarded-host': 'localhost:5175' })).status).toBe(403)
    })

    test('拒绝伪装表单、不合规名称、无法作为 env 的文本与超限请求；错误不回显输入', async () => {
        const { send } = await setup()
        expect((await send('POST', prefix, create, { 'content-type': 'text/plain' })).status).toBe(415)
        for (const body of [
            { ...create, name: '../sample' }, { ...create, value: '\u0000' }, { ...create, value: '' },
            { ...create, value: '界'.repeat(5462) }, { ...create, unused: true },
        ]) {
            const res = await send('POST', prefix, body)
            expect(res.status).toBe(400)
            expect(await res.json()).toEqual({ error: 'invalid_submission' })
        }
        expect((await send('POST', prefix, { ...create, value: 'x'.repeat(110_000) })).status).toBe(413)
        expect(await (await send('GET')).json()).toEqual({ entries: [], serverNow: expect.any(Number) })
    })
})
