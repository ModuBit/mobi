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

import { isObject } from '@mobi/shared'
import { TemporarySecretNameSchema } from '@mobi/shared/temporarySecrets'
import type { TemporarySecretEntry, WithLocalSecretExpiry } from './types'

const PATH = '/api/temporary-secrets'
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/** 明文不得离开 HTTPS 或 daemon 支持的本机 HTTP 源；HTTPS 管理授权仍由 daemon 裁决。 */
export function isTemporarySecretWriteOrigin(location: Pick<Location, 'protocol' | 'hostname'> = window.location): boolean {
    return location.protocol === 'https:' || (location.protocol === 'http:' && LOOPBACK_HOSTS.has(location.hostname))
}

/** 独立传输层：不经过 Axios，不跟随重定向，也不把可能带原文的异常向外传。 */
export async function temporarySecretFetch(path: string, init: RequestInit = {}): Promise<Response | null> {
    const location = window.location
    if ((init.method ?? 'GET').toUpperCase() !== 'GET' && !isTemporarySecretWriteOrigin(location)) return null
    try {
        // 显式以当前 origin 为基准，避免文档 <base> 改变敏感请求的目标。
        const url = new URL(path, location.origin)
        if (url.origin !== location.origin) return null
        const timeout = AbortSignal.timeout(20_000)
        return await fetch(url.href, {
            ...init,
            mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
            signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
        })
    } catch {
        return null
    }
}

/** 只投影清单契约内的字段；多余字段从不进入 Query 缓存。 */
function parseEntry(data: unknown): TemporarySecretEntry | null {
    if (!isObject(data)) return null
    const { name, expiresAt } = data
    if (typeof name !== 'string' || !TemporarySecretNameSchema.safeParse(name).success || typeof expiresAt !== 'number'
        || !Number.isFinite(new Date(expiresAt).getTime())) return null
    return { name, expiresAt }
}

/** 以响应到达时的单调时间为锚，把 daemon 的绝对时间转成页面内的到期点。 */
export async function readTemporarySecretMetadata(response: Response) {
    const receivedAt = performance.now()
    const payload: unknown = await response.json().catch(() => null)
    if (!isObject(payload)) return null
    const { serverNow } = payload
    if (typeof serverNow !== 'number' || !Number.isFinite(serverNow)) return null
    return { payload, localExpiry: (expiresAt: number) => receivedAt + (expiresAt - serverNow) }
}

export async function listTemporarySecrets(signal: AbortSignal): Promise<WithLocalSecretExpiry<TemporarySecretEntry>[]> {
    const response = await temporarySecretFetch(PATH, { signal })
    if (response?.ok) {
        const snapshot = await readTemporarySecretMetadata(response)
        if (snapshot && Array.isArray(snapshot.payload.entries)) {
            const entries = snapshot.payload.entries.map(parseEntry)
            if (entries.every(entry => entry !== null)) {
                return entries.map(entry => ({ ...entry, localExpiry: snapshot.localExpiry(entry.expiresAt) }))
            }
        }
    }
    throw new Error('Temporary secrets list unavailable')
}

export type TemporarySecretWriteFailure = 'insecureOrigin' | 'alreadyExists' | 'missing' | 'forbidden' | 'failed'

type WriteFailure = { ok: false; reason: TemporarySecretWriteFailure }

function writeFailure(response: Response | null): WriteFailure {
    if (response?.status === 409) return { ok: false, reason: 'alreadyExists' }
    if (response?.status === 404) return { ok: false, reason: 'missing' }
    if (response?.status === 403) return { ok: false, reason: 'insecureOrigin' }
    if (response?.status === 401) return { ok: false, reason: 'forbidden' }
    return { ok: false, reason: 'failed' }
}

export async function saveTemporarySecret(
    intent: 'create' | 'replace', name: string, value: string, signal: AbortSignal,
): Promise<{ ok: true; entry: WithLocalSecretExpiry<TemporarySecretEntry> } | WriteFailure> {
    if (!isTemporarySecretWriteOrigin()) return { ok: false, reason: 'insecureOrigin' }
    const response = await temporarySecretFetch(PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ intent, name, value }),
        signal,
    })
    if (response?.status === (intent === 'create' ? 201 : 200)) {
        const snapshot = await readTemporarySecretMetadata(response)
        const entry = parseEntry(snapshot?.payload.entry)
        if (snapshot && entry?.name === name) {
            return { ok: true, entry: { ...entry, localExpiry: snapshot.localExpiry(entry.expiresAt) } }
        }
    }
    // 错误响应体未读取，不传播服务端或代理返回的文本。
    return writeFailure(response)
}

export async function removeTemporarySecret(name: string, signal: AbortSignal): Promise<{ ok: true } | WriteFailure> {
    if (!isTemporarySecretWriteOrigin()) return { ok: false, reason: 'insecureOrigin' }
    const response = await temporarySecretFetch(`${PATH}/${encodeURIComponent(name)}`, { method: 'DELETE', signal })
    return response?.status === 204 ? { ok: true } : writeFailure(response)
}
