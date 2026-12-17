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
import type { TemporarySecretRequest, WithLocalSecretExpiry } from './types'
import { readTemporarySecretMetadata, temporarySecretFetch } from './temporarySecrets'

const REQUESTS_URL = '/api/temporary-secrets/requests'

export async function listTemporarySecretRequests(signal: AbortSignal): Promise<WithLocalSecretExpiry<TemporarySecretRequest>[]> {
    const response = await temporarySecretFetch(REQUESTS_URL, { signal })
    if (!response?.ok) throw new Error('Temporary secret requests unavailable')
    const snapshot = await readTemporarySecretMetadata(response)
    if (!snapshot || !Array.isArray(snapshot.payload.requests)) throw new Error('Invalid temporary secret requests response')
    // 逐字段投影：即便服务端误带额外属性，也不写入查询缓存或传给任何界面。
    return snapshot.payload.requests.flatMap((entry: unknown) => {
        if (!isObject(entry)) return []
        const { id, sessionId, name, purpose, deadline } = entry
        if (typeof id !== 'string' || typeof sessionId !== 'string' || typeof name !== 'string'
            || typeof purpose !== 'string' || typeof deadline !== 'number' || !Number.isFinite(deadline)) return []
        return [{ id, sessionId, name, purpose, deadline, localExpiry: snapshot.localExpiry(deadline) }]
    })
}

/** 不进 mutation 缓存，不读取错误正文，不允许重定向转发敏感请求体。 */
export async function answerTemporarySecretRequest(
    id: string,
    answer: { action: 'submit'; value: string } | { action: 'deny' },
    signal?: AbortSignal,
): Promise<'settled' | 'gone' | 'insecureOrigin' | 'unavailable' | 'uncertain'> {
    const response = await temporarySecretFetch(`${REQUESTS_URL}/${encodeURIComponent(id)}`, {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(answer),
    })
    if (response?.status === 204) return 'settled'
    if (response?.status === 403) return 'insecureOrigin'
    if (response?.status === 409) return 'gone'
    if (response?.status === 503) return 'unavailable'
    // 请求可能已落定，交给元数据查询重新对账；不自动重发。
    return 'uncertain'
}
