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

import { Hono } from 'hono'
import { getCookie } from 'hono/cookie'
import { z } from 'zod'
import type { TemporarySecrets } from '../../temporarySecrets'
import type { TemporarySecretRequests } from '../../temporarySecrets/requests'
import { TemporarySecretNameSchema, TemporarySecretValueSchema, TEMPORARY_SECRET_BYTES } from '@mobi/shared/temporarySecrets'
import type { SyncEngine } from '../../sync/syncEngine'
import { AUTH_COOKIE_NAME } from '../auth/session'
import type { WebAppEnv } from '../middleware/auth'

export const TEMPORARY_SECRETS_PATH = '/temporary-secrets'
// JSON 控制字符最多编码成六个 ASCII 字节；另留字段名等开销。
const maxBodyBytes = TEMPORARY_SECRET_BYTES * 6 + 1024
const submission = z.strictObject({ intent: z.enum(['create', 'replace']), name: TemporarySecretNameSchema, value: TemporarySecretValueSchema })

function isLoopback(hostname: string): boolean {
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]'
}

/**
 * 浏览器原始 Origin 与 Fetch Metadata 共同约束提交。TLS 可终止在部署配置的入口；
 * 不以任意转发头、内部连接地址或允许跨域读的 CORS 名单推断浏览器使用了 HTTPS。
 */
function permitsWrite(request: Request, publicOrigin: string | undefined): boolean {
    const rawOrigin = request.headers.get('origin')
    if (!rawOrigin) return false
    const origin = URL.parse(rawOrigin)
    if (!origin || origin.origin !== rawOrigin) return false
    if (origin.protocol === 'https:') return origin.origin === publicOrigin
    return origin.protocol === 'http:' && isLoopback(origin.hostname) && origin.origin === new URL(request.url).origin
}

async function readSmallJson(request: Request): Promise<{ status: 'ok'; data: unknown } | { status: 'invalid' | 'too-large' }> {
    if (Number(request.headers.get('content-length')) > maxBodyBytes) return { status: 'too-large' }
    const reader = request.body?.getReader()
    if (!reader) return { status: 'invalid' }
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let size = 0
    let raw = ''
    try {
        for (;;) {
            const chunk = await reader.read()
            if (chunk.done) break
            size += chunk.value.byteLength
            if (size > maxBodyBytes) {
                void reader.cancel().catch(() => {})
                return { status: 'too-large' }
            }
            raw += decoder.decode(chunk.value, { stream: true })
        }
        raw += decoder.decode()
        const data: unknown = JSON.parse(raw)
        return { status: 'ok', data }
    } catch {
        void reader.cancel().catch(() => {})
        return { status: 'invalid' }
    } finally {
        reader.releaseLock()
    }
}

type RouteDeps = {
    secrets: TemporarySecrets
    publicUrl: string
    canDeliver?: () => boolean
    requests?: TemporarySecretRequests
    getSyncEngine?: () => Pick<SyncEngine, 'resolveSessionAccess'> | null
}

const answer = z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('submit'), value: TemporarySecretValueSchema }),
    z.strictObject({ action: z.literal('deny') }),
])

/** 只办理和展示元数据。取值不得挂在此 Web 路由。 */
export function createTemporarySecretRoutes({ secrets, publicUrl, requests, getSyncEngine, canDeliver = () => true }: RouteDeps): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()
    const publicOrigin = URL.parse(publicUrl)?.origin
    const path = TEMPORARY_SECRETS_PATH
    app.onError((_error, c) => c.json({ error: 'temporary_secrets_unavailable' }, 500))
    app.use(`${path}/*`, async (c, next) => {
        c.header('Cache-Control', 'no-store')
        // 上游已验证 JWT；这里限定为浏览器登录通道，不能由兼容用 Bearer 代办。
        if (!getCookie(c, AUTH_COOKIE_NAME)) return c.json({ error: 'browser_login_required' }, 401)
        if (c.req.header('sec-fetch-site') !== 'same-origin') return c.json({ error: 'same_origin_required' }, 403)
        if (c.req.method !== 'GET' && !permitsWrite(c.req.raw, publicOrigin)) {
            return c.json({ error: 'secure_origin_required' }, 403)
        }
        if (!canDeliver()) return c.json({ error: 'temporary_secrets_unavailable' }, 503)
        return next()
    })
    // 当前为单实例 owner。namespace 是会话寻址域，不是认证主体。
    app.get(path, c => c.json({ entries: secrets.list(String(c.get('userId'))), serverNow: Date.now() }))
    const acceptsJson = (contentType: string | undefined) => contentType?.split(';')[0]?.trim().toLowerCase() === 'application/json'
    app.post(path, async c => {
        if (!acceptsJson(c.req.header('content-type'))) {
            return c.json({ error: 'json_required' }, 415)
        }
        const body = await readSmallJson(c.req.raw)
        if (body.status === 'too-large') return c.json({ error: 'submission_too_large' }, 413)
        if (body.status !== 'ok') return c.json({ error: 'invalid_submission' }, 400)
        const parsed = submission.safeParse(body.data)
        if (!parsed.success) return c.json({ error: 'invalid_submission' }, 400)
        const { intent, name, value } = parsed.data
        const result = secrets.write(String(c.get('userId')), intent, name, value)
        if (result.status === 'exists') return c.json({ error: 'already_exists' }, 409)
        if (result.status !== 'stored') return c.json({ error: 'not_available' }, 404)
        void requests?.available(String(c.get('userId')), name).catch(() => {})
        return c.json({ entry: result.entry, serverNow: Date.now() }, intent === 'create' ? 201 : 200)
    })
    app.delete(`${path}/:name`, c => {
        const parsed = TemporarySecretNameSchema.safeParse(c.req.param('name'))
        if (!parsed.success) return c.json({ error: 'invalid_name' }, 400)
        if (!secrets.remove(String(c.get('userId')), parsed.data)) return c.json({ error: 'not_available' }, 404)
        return c.body(null, 204)
    })
    const canAccess = (namespace: string, sessionId: string) => {
        const access = getSyncEngine?.()?.resolveSessionAccess(sessionId, namespace)
        return access?.ok === true && access.session.status !== 'archived'
    }
    app.get(`${path}/requests`, c => {
        if (!requests || !getSyncEngine?.()) return c.json({ error: 'temporary_secrets_unavailable' }, 503)
        return c.json({ requests: requests.list(String(c.get('userId')), id => canAccess(c.get('namespace'), id)), serverNow: Date.now() })
    })
    app.post(`${path}/requests/:id`, async c => {
        if (!requests || !getSyncEngine?.()) return c.json({ error: 'temporary_secrets_unavailable' }, 503)
        if (!acceptsJson(c.req.header('content-type'))) return c.json({ error: 'json_required' }, 415)
        const id = z.uuid().safeParse(c.req.param('id'))
        if (!id.success) return c.json({ error: 'request_closed' }, 409)
        const body = await readSmallJson(c.req.raw)
        if (body.status === 'too-large') return c.json({ error: 'submission_too_large' }, 413)
        if (body.status !== 'ok') return c.json({ error: 'invalid_submission' }, 400)
        const parsed = answer.safeParse(body.data)
        if (!parsed.success) return c.json({ error: 'invalid_submission' }, 400)
        const result = await requests.answer(String(c.get('userId')), sid => canAccess(c.get('namespace'), sid), id.data, parsed.data)
        if (result === 'closed') return c.json({ error: 'request_closed' }, 409)
        if (result === 'retry') return c.json({ error: 'caller_unreachable' }, 503)
        return c.body(null, 204)
    })
    return app
}
