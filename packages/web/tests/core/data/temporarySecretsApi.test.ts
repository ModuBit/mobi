// @vitest-environment-options {"url":"http://192.0.2.7/"}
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

import { afterEach, describe, expect, it, vi } from 'vitest'
import { isTemporarySecretWriteOrigin, removeTemporarySecret, saveTemporarySecret, temporarySecretFetch } from '@/core/data/api/temporarySecrets'

afterEach(() => vi.unstubAllGlobals())

describe('临时敏感信息传输边界', () => {
    it('不安全 HTTP 在 fetch 前拒绝新增、替换和移除，仍可同源读取清单', async () => {
        const fetch = vi.fn().mockResolvedValue(Response.json({ entries: [] }))
        vi.stubGlobal('fetch', fetch)
        expect(window.location.origin).toBe('http://192.0.2.7')
        const signal = new AbortController().signal
        for (const response of [
            await saveTemporarySecret('create', 'example', 'testing-only', signal),
            await saveTemporarySecret('replace', 'example', 'testing-only', signal),
            await removeTemporarySecret('example', signal),
        ]) expect(response).toEqual({ ok: false, reason: 'insecureOrigin' })
        expect(await temporarySecretFetch('/api/temporary-secrets', { method: 'POST' })).toBeNull()
        expect(await temporarySecretFetch('https://different.example/api/temporary-secrets')).toBeNull()
        expect(fetch).not.toHaveBeenCalled()
        expect(await temporarySecretFetch('/api/temporary-secrets')).not.toBeNull()
        expect(fetch).toHaveBeenCalledWith('http://192.0.2.7/api/temporary-secrets', expect.objectContaining({
            credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error',
        }))
    })

    it.each([
        ['https://mobi.example', true], ['http://localhost:2224', true], ['http://127.0.0.1', true], ['http://[::1]', true],
        ['http://127.0.0.2', false], ['http://localhost.example', false], ['http://mobi.example', false], ['file:///local', false],
    ])('%s 的客户端写入判定为 %s', (url, allowed) => {
        expect(isTemporarySecretWriteOrigin(new URL(url))).toBe(allowed)
    })
})
