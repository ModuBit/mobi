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

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiClient } from '../../src/api/api'

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('axios', () => ({ default: http }))
vi.mock('@mobi/node-core/logger', () => ({ logger: { debug: vi.fn() } }))
vi.mock('@mobi/node-core/configuration', () => ({
    configuration: { apiUrl: 'http://127.0.0.1:2222', cliApiToken: 'fixture-token' },
}))

const session = {
    id: 'original', namespace: 'default', seq: 1, createdAt: 1, updatedAt: 1,
    active: false, activeAt: 0, running: false, runningAt: 0,
    metadata: { path: '/fixture', host: 'original-host' }, metadataVersion: 1,
    agentState: null, agentStateVersion: 1,
}

beforeEach(() => vi.resetAllMocks())

describe('严格会话注册', () => {
    it('发给旧 daemon 的请求不含 tag；收到 400 后不回退建行', async () => {
        const rejection = Object.assign(new Error('Invalid body'), { response: { status: 400 } })
        http.post.mockRejectedValueOnce(rejection)
        const api = await ApiClient.create()
        const input = { existingSessionId: 'original', metadata: { path: '/fixture', host: 'revived' }, tag: 'legacy-tag' }

        await expect(api.getOrCreateSession(input)).rejects.toBe(rejection)

        expect(http.post).toHaveBeenCalledTimes(1)
        expect(http.post.mock.calls[0]?.[1]).toEqual({ existingSessionId: input.existingSessionId, metadata: input.metadata })
    })
})

describe('按精确会话 ID 查询', () => {
    it('校验并返回原行', async () => {
        http.get.mockResolvedValueOnce({ data: { session } })
        const api = await ApiClient.create()

        await expect(api.getSessionById(session.id)).resolves.toMatchObject(session)
        expect(http.get.mock.calls[0]?.[0]).toBe('http://127.0.0.1:2222/cli/sessions/original')
        expect(http.post).not.toHaveBeenCalled()
    })

    it('拒绝旧 daemon 或异常响应返回的错误行', async () => {
        http.get.mockResolvedValueOnce({ data: { session: { ...session, id: 'other' } } })
        const api = await ApiClient.create()

        await expect(api.getSessionById(session.id)).rejects.toThrow('Invalid or mismatched /cli/sessions/:id response')
        expect(http.post).not.toHaveBeenCalled()
    })
})
