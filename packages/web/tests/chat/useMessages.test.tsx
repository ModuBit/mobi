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

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useMessages } from '@/core/data/hooks/queries/useMessages'
import {
    ingestIncomingMessages,
    _resetForTest,
    fetchLatestMessages,
    noteConnectionGap,
    noteSubscribed,
} from '@/core/data/stores/messageWindowStore'
import type { DecryptedMessage } from '@/core/data/api/types'
import type { MobiApi } from '@/core/data/api/client'

// useMobiApi 内部 createMobiApi() 会创建 axios 实例并发真实请求，
// 测试只验证 store 订阅，mock 掉避免网络噪声。
// 必须返回稳定引用（同真实 useMobiApi 的 useMemo），否则 useEffect [api] 无限循环 → OOM
const mockApi = {
    messages: { list: vi.fn().mockResolvedValue({ data: { messages: [], page: { hasMore: false } } }) },
}
vi.mock('@/core/data/api/client', () => ({
    useMobiApi: () => mockApi,
}))

function msg(id: string, seq: number | null): DecryptedMessage {
    return {
        id,
        seq,
        localId: null,
        lifecycleAt: null,
        lifecycle: null,
        positionAt: seq ?? 0,
        createdAt: seq ?? 0,
        content: { role: 'user', content: { type: 'text', text: id } },
        snapshot: false,
    } as unknown as DecryptedMessage
}

describe('useMessages', () => {
    beforeEach(() => _resetForTest())

    it('订阅 store，返回 messages + meta', () => {
        ingestIncomingMessages('s1', [msg('a', 1), msg('b', 2)])
        const { result } = renderHook(() => useMessages('s1'))
        expect(result.current.messages.map(m => m.id)).toEqual(['a', 'b'])
        expect(result.current.hasNextPage).toBe(false)
    })

    it('store 更新后 hook 重选', () => {
        const { result } = renderHook(() => useMessages('s1'))
        expect(result.current.messages).toEqual([])
        act(() => ingestIncomingMessages('s1', [msg('c', 3)]))
        expect(result.current.messages.map(m => m.id)).toEqual(['c'])
    })
})

describe('useMessages 缺口补拉触发', () => {
    const api = mockApi as unknown as MobiApi

    /** 让在途的 promise 链跑到停，并以 act 收敛由此触发的重渲染 */
    async function drain() {
        await act(async () => {
            for (let i = 0; i < 20; i++) await Promise.resolve()
        })
    }

    /** 订阅内建立窗口 → 断连（窗口留下缺口欠账）→ 重新订阅 */
    async function seedGap() {
        noteSubscribed()
        await fetchLatestMessages(api, 's1')
        noteConnectionGap()
        noteSubscribed()
        mockApi.messages.list.mockClear()
    }

    beforeEach(() => {
        _resetForTest()
        mockApi.messages.list.mockClear()
    })

    it('回到一个欠补的会话窗口（离开期间断过连）且订阅已确认 → 触发补拉，不重新首拉', async () => {
        await seedGap()

        renderHook(() => useMessages('s1'))
        await drain()

        expect(mockApi.messages.list).toHaveBeenCalledTimes(1)
        // 走的是缺口补拉（每页带超时 signal），不是首拉
        expect(mockApi.messages.list.mock.calls[0]![2]).toMatchObject({ signal: expect.any(AbortSignal) })
    })

    it('窗口欠补但订阅尚未确认 → 不发请求（等订阅确认统一补，避免快照早于订阅登记）', async () => {
        noteSubscribed()
        await fetchLatestMessages(api, 's1')
        noteConnectionGap()
        mockApi.messages.list.mockClear()

        renderHook(() => useMessages('s1'))
        await drain()

        expect(mockApi.messages.list).not.toHaveBeenCalled()
    })

    it('窗口不欠账 → 挂载不补拉', async () => {
        noteSubscribed()
        await fetchLatestMessages(api, 's1')
        mockApi.messages.list.mockClear()

        renderHook(() => useMessages('s1'))
        await drain()

        expect(mockApi.messages.list).not.toHaveBeenCalled()
    })

    it('从未首拉的窗口里只有 SSE 攒行 → 挂载首拉以服务端为准（页底之前的攒行让位）', async () => {
        // all=true 订阅给每个活跃会话都建窗口：会话页还没打开，SSE 已经往窗口里攒了行
        noteSubscribed()
        ingestIncomingMessages('s1', [msg('m1', 1), msg('m2', 2)])
        mockApi.messages.list.mockResolvedValueOnce({
            data: { messages: [msg('m21', 21), msg('m40', 40)], page: { hasMore: true, nextBeforeSeq: 21 } },
        })

        const { result } = renderHook(() => useMessages('s1'))
        await drain()

        // 只首拉一次、不欠账不补拉；攒行不再悬在最新页上方
        expect(mockApi.messages.list).toHaveBeenCalledTimes(1)
        expect(result.current.messages.map(m => m.id)).toEqual(['m21', 'm40'])
        expect(result.current.hasNextPage).toBe(true)
        expect(result.current.hasFetchedLatest).toBe(true)
    })

    it('首拉失败 → latestLoadFailed（页面据此显示失败提示）；retryLatest 再拉，成功后撤下', async () => {
        mockApi.messages.list
            .mockRejectedValueOnce(new Error('HTTP 502'))
            .mockResolvedValueOnce({ data: { messages: [msg('a', 1), msg('b', 2)], page: { hasMore: false } } })
        const { result } = renderHook(() => useMessages('s1'))
        await drain()

        expect(mockApi.messages.list).toHaveBeenCalledTimes(1)
        expect(result.current.latestLoadFailed).toBe(true)
        expect(result.current.hasFetchedLatest).toBe(true)
        expect(result.current.messages).toEqual([])

        await act(async () => { await result.current.retryLatest() })
        await drain()

        expect(mockApi.messages.list).toHaveBeenCalledTimes(2)
        expect(result.current.latestLoadFailed).toBe(false)
        expect(result.current.messages.map(m => m.id)).toEqual(['a', 'b'])
    })

    it('首拉成功 → latestLoadFailed=false（正常空会话仍显示欢迎态）', async () => {
        mockApi.messages.list.mockResolvedValueOnce({ data: { messages: [], page: { hasMore: false } } })
        const { result } = renderHook(() => useMessages('s1'))
        await drain()

        expect(result.current.latestLoadFailed).toBe(false)
        expect(result.current.hasFetchedLatest).toBe(true)
    })
})
