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

import { describe, expect, it, vi } from 'vitest'
import { RpcHandlerManager } from '@mobi/node-core/rpc/RpcHandlerManager'
import { registerBackgroundTaskHandler } from '../../src/claude/utils/backgroundTaskRpc'

function setup() {
    const manager = new RpcHandlerManager({ scopePrefix: 'session-1' })
    const backgroundTasks = vi.fn<(toolUseId?: string) => Promise<boolean>>()
    let query: { backgroundTasks: typeof backgroundTasks } | null = { backgroundTasks }
    registerBackgroundTaskHandler(manager, () => query)
    return {
        backgroundTasks,
        request: (params: unknown) => manager.handleRequest({ method: 'session-1:background-task', params }),
        clearQuery: () => { query = null },
    }
}

describe('background-task RPC', () => {
    it('每次只给当前 Query 传指定的工具调用 ID，原样返回 true 或 false', async () => {
        const h = setup()
        h.backgroundTasks.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
        expect(await h.request({ toolUseId: 'bash-use' })).toBe(true)
        expect(await h.request({ toolUseId: 'stale-use' })).toBe(false)
        expect(h.backgroundTasks.mock.calls).toEqual([['bash-use'], ['stale-use']])
    })

    it('拒绝缺失或非法的工具调用 ID，不调用无参的全量后台化', async () => {
        const h = setup()
        for (const params of [undefined, null, {}, [], { toolUseId: '' }, { toolUseId: '  ' }, { toolUseId: 1 }]) {
            expect(await h.request(params)).toEqual({ error: expect.any(String) })
        }
        expect(h.backgroundTasks).not.toHaveBeenCalled()
    })

    it('当前 Query 已关闭时返回 false，不采用已过期的 Query', async () => {
        const h = setup()
        h.clearQuery()
        expect(await h.request({ toolUseId: 'stale-use' })).toBe(false)
        expect(h.backgroundTasks).not.toHaveBeenCalled()
    })
})
