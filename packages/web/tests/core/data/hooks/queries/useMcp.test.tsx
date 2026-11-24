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

import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query'
import type { McpStatusResponse } from '@mobi/shared'
import { afterEach, expect, it, vi } from 'vitest'
import { useMcpRefresh, useMcpStatus } from '@/core/data/hooks/queries/useMcp'
import { queryKeys } from '@/core/lib/queryKeys'

const { status } = vi.hoisted(() => ({
    status: vi.fn<(id: string, options?: { refresh?: boolean }) => Promise<{ data: McpStatusResponse }>>(),
}))
vi.mock('@/core/data/api/client', () => {
    const api = { mcp: { status } }
    return { useMobiApi: () => api }
})
afterEach(cleanup)

it('重新检测的旧快照不会覆盖晚取到的拨测终态', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const pending: McpStatusResponse = { phase: 'pending', servers: [{ name: 'notes', scope: 'user', status: 'pending' }] }
    const resolved: McpStatusResponse = { phase: 'resolved', probedAt: 1, servers: [{ name: 'notes', scope: 'user', status: 'connected', tools: [] }] }
    const response = Promise.withResolvers<{ data: McpStatusResponse }>()
    let current: McpStatusResponse = pending
    status.mockImplementation(async (_, opts) => opts?.refresh ? response.promise : { data: current })
    const { result } = renderHook(() => ({ status: useMcpStatus('global'), refresh: useMcpRefresh('global') }), {
        wrapper: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    })
    await waitFor(() => expect(result.current.status.statuses).toEqual(pending.servers))
    act(() => result.current.refresh.run())
    await waitFor(() => expect(status).toHaveBeenCalledWith('global', { refresh: true }))
    current = resolved
    await act(async () => { await queryClient.refetchQueries({ queryKey: queryKeys.mcpStatus('global') }) })
    await waitFor(() => expect(result.current.status.phase).toBe('resolved'))
    await act(async () => { response.resolve({ data: pending }) })
    await waitFor(() => expect(result.current.refresh.busy).toBe(false))
    expect(result.current.status.statuses).toEqual(resolved.servers)
})

it('回访、切视角与回前台都会请求 daemon，即使通用查询缓存仍新鲜', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } })
    const resolved: McpStatusResponse = { phase: 'resolved', probedAt: 1, servers: [] }
    queryClient.setQueryData(queryKeys.mcpStatus('global'), resolved)
    status.mockClear().mockResolvedValue({ data: resolved })
    focusManager.setFocused(false)
    const { rerender, unmount } = renderHook(({ view }) => useMcpStatus(view), {
        initialProps: { view: 'global' },
        wrapper: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    })
    try {
        await waitFor(() => expect(queryClient.isFetching()).toBe(0))
        expect(status.mock.calls).toEqual([['global']])
        act(() => focusManager.setFocused(true))
        await waitFor(() => expect(status.mock.calls).toEqual([['global'], ['global']]))
        rerender({ view: 'ws-1' })
        await waitFor(() => expect(queryClient.isFetching()).toBe(0))
        rerender({ view: 'global' })
        await waitFor(() => expect(status.mock.calls).toEqual([['global'], ['global'], ['ws-1'], ['global']]))
    } finally {
        unmount()
        focusManager.setFocused(undefined)
        queryClient.clear()
    }
})
