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

import { describe, expect, it, vi, afterEach, beforeEach } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { FeedbackViewport } from '@/app/FeedbackViewport'
import { useAuthStore } from '@/core/data/stores/authStore'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { McpOAuthFlowStatus, McpServerInfo } from '@mobi/shared'
import { MCP_AUTHORIZE_POLL_MS, MCP_AUTHORIZE_TIMEOUT_MS, useMcpAuthorizeSession } from '@/features/settings/mcp/useMcpAuthorizeSession'
import { queryKeys } from '@/core/lib/queryKeys'

const { startD, getStatus, cancel, startC, pasteback, clearAuth } = vi.hoisted(() => ({
    startD: vi.fn(async () => ({ flowId: 'd1', authUrl: 'https://idp.test/authorize?state=d1' })),
    getStatus: vi.fn(async (): Promise<McpOAuthFlowStatus['status']> => 'pending'),
    cancel: vi.fn(async () => {}),
    startC: vi.fn(async () => ({ flowId: 'c1', loginUrl: 'https://idp.test/authorize?state=c1' })),
    pasteback: vi.fn(async () => {}),
    clearAuth: vi.fn(async () => {}),
}))

vi.mock('react-i18next', () => {
    const t = (k: string, opts?: Record<string, unknown>) => opts ? `${k}:${JSON.stringify(opts)}` : k
    return { useTranslation: () => ({ t }), initReactI18next: { type: '3rd-party', init: () => {} } }
})
vi.mock('@/core/data/hooks/queries/useMcp', () => ({
    mcpAuthorizeWorkspaceId: (s: { scope: string }, id: string) => s.scope === 'user' ? undefined : id,
    useMcpAuthorize: () => ({ mutateAsync: startD }),
    useMcpOAuthFlow: () => ({ getStatus, cancel }),
    useMcpLoginStart: () => ({ mutateAsync: startC }),
    useMcpLoginPasteback: () => ({ mutateAsync: pasteback }),
    useMcpClearAuth: () => ({ mutateAsync: clearAuth, isPending: false }),
}))

const USER: McpServerInfo = { name: 'linear', scope: 'user', transport: 'http', approval: null, conflictScopes: [], config: { type: 'http', url: 'https://idp.test/mcp' } }
const LOCAL: McpServerInfo = { ...USER, scope: 'local' }

function renderSession() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const invalidate = vi.spyOn(qc, 'invalidateQueries')
    return { ...renderHook(useMcpAuthorizeSession, {
        wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}<FeedbackViewport /></QueryClientProvider>,
    }), qc, invalidate }
}

beforeEach(() => {
    useAuthStore.getState().setAuthenticated(true)
    vi.useFakeTimers()
})
afterEach(() => {
    cleanup()
    useAuthStore.getState().logout()
    vi.useRealTimers()
    vi.resetAllMocks()
})

const tick = async (ms = MCP_AUTHORIZE_POLL_MS) => await act(async () => { await vi.advanceTimersByTimeAsync(ms) })

describe('useMcpAuthorizeSession', () => {
    it('D 只认本次 daemon flow：同视角已连接不算成功，成功才重拉锚定的拨测', async () => {
        const open = vi.spyOn(window, 'open').mockReturnValue({} as Window)
        const { result, qc, invalidate } = renderSession()
        qc.setQueryData(queryKeys.mcpStatus('ws-1'), { phase: 'resolved', servers: [{ name: 'linear', scope: 'local', status: 'connected' }] })

        await act(async () => { await result.current.start(LOCAL, 'ws-1') })
        expect(startD).toHaveBeenCalledWith(expect.objectContaining({ name: 'linear', workspaceId: 'ws-1' }))
        expect(open).toHaveBeenCalledWith('https://idp.test/authorize?state=d1', '_blank')
        expect(open.mock.results[0]?.value.opener).toBeNull()
        expect(getStatus).toHaveBeenCalledWith('d1', expect.any(AbortSignal))
        expect(result.current.pendingKey).not.toBeNull()
        expect(result.current.login).toBeNull()
        expect(invalidate).not.toHaveBeenCalled()

        getStatus.mockResolvedValueOnce('success')
        await tick()
        expect(result.current.pendingKey).toBeNull()
        expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.mcpStatus('ws-1') })
        expect(document.body.textContent).toContain('settings.mcp.authorizeSuccess')
    })

    it('D 返回失败，解除等待并报告失败，不自动另发 C', async () => {
        vi.spyOn(window, 'open').mockReturnValue({} as Window)
        getStatus.mockResolvedValueOnce('failed')
        const { result, invalidate } = renderSession()
        await act(async () => { await result.current.start(USER, 'global') })
        expect(result.current.pendingKey).toBeNull()
        expect(document.body.textContent).toContain('settings.mcp.authorizeFailed')
        expect(startC).not.toHaveBeenCalled()
        expect(invalidate).not.toHaveBeenCalled()
    })

    it('D 状态请求挂起仍到期并取消本次流程', async () => {
        vi.spyOn(window, 'open').mockReturnValue({} as Window)
        getStatus.mockImplementationOnce(() => new Promise(() => {}))
        const { result } = renderSession()
        await act(async () => { await result.current.start(USER, 'global') })
        await tick(MCP_AUTHORIZE_TIMEOUT_MS + 1)
        expect(result.current.pendingKey).toBeNull()
        expect(cancel).toHaveBeenCalledWith('d1')
        expect(document.body.textContent).toContain('settings.mcp.authorizeTimeout')
    })

    it('新窗口被拦 → 保留 D 的原授权链接，不另发 C；取消仍指向 D', async () => {
        vi.spyOn(window, 'open').mockReturnValue(null)
        const { result } = renderSession()
        await act(async () => { await result.current.start(USER, 'global') })
        expect(result.current.login).toMatchObject({ server: USER, mode: 'open-link', loginUrl: 'https://idp.test/authorize?state=d1' })
        expect(result.current.pendingKey).not.toBeNull()
        expect(startC).not.toHaveBeenCalled()
        act(() => result.current.dismissLogin())
        expect(cancel).toHaveBeenCalledWith('d1')
    })

    it('D 发起失败才走 C；回填失败时清空旧链接，重试获取不同的 flowId', async () => {
        startD.mockRejectedValueOnce(new Error('SDK auth failed'))
        pasteback.mockRejectedValueOnce(new Error('exchange failed'))
        const { result } = renderSession()
        await act(async () => { await result.current.start(USER, 'ws-1') })
        expect(startC).toHaveBeenCalledWith(expect.objectContaining({ name: 'linear', workspaceId: undefined }))
        expect(result.current.login).toMatchObject({ server: USER, flowId: 'c1', mode: 'pasteback' })

        await act(async () => { await result.current.submitPasteback('http://x/callback?code=old') })
        expect(result.current.login).toMatchObject({ loginUrl: null, pastebackError: expect.any(Error) })
        await act(async () => { await result.current.submitPasteback('http://x/callback?code=old') })
        expect(pasteback).toHaveBeenCalledTimes(1)
        startC.mockResolvedValueOnce({ flowId: 'c2', loginUrl: 'https://idp.test/authorize?state=c2' })
        await act(async () => { result.current.login?.retry?.() })
        expect(result.current.login).toMatchObject({ flowId: 'c2' })
        await act(async () => { await result.current.submitPasteback('http://x/callback?code=new') })
        expect(pasteback).toHaveBeenLastCalledWith(expect.objectContaining({ flowId: 'c2', name: 'linear', viewId: 'ws-1', callbackUrl: 'http://x/callback?code=new' }))
        expect(result.current.login).toBeNull()
        expect(document.body.textContent).toContain('settings.mcp.login.toastDone')
    })

    it('关闭 C 启动中的弹窗时中止 HTTP，迟到结果不能重新打开弹窗', async () => {
        startD.mockRejectedValueOnce(new Error('SDK auth failed'))
        const late = Promise.withResolvers<{ flowId: string; loginUrl: string }>()
        startC.mockReturnValueOnce(late.promise)
        const { result } = renderSession()
        await act(async () => { await result.current.start(USER, 'global') })
        expect(result.current.login?.starting).toBe(true)
        act(() => result.current.dismissLogin())
        expect(startC).toHaveBeenCalledWith(expect.objectContaining({ signal: expect.objectContaining({ aborted: true }) }))
        await act(async () => { late.resolve({ flowId: 'late', loginUrl: 'https://idp.test/late' }) })
        expect(result.current.login).toBeNull()
        expect(cancel).toHaveBeenCalledWith('late')
    })

    it('清除授权确认保留打开时的视角', async () => {
        const { result } = renderSession()
        act(() => { result.current.requestClearAuth(USER, 'global') })
        await act(async () => { await result.current.confirmClearAuth() })
        expect(clearAuth).toHaveBeenCalledWith({ name: 'linear', viewId: 'global' })
        expect(result.current.clearAuth).toBeNull()
        expect(document.body.textContent).toContain('settings.mcp.clearAuth.toastCleared')
    })
})
