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

/**
 * McpLoginDialog 组件测试（mcp-mgmt 票 08，方案 C 兜底）：打开即发起（真实
 * useMutation 包 mock mutationFn——组件读 mutation 派生 data/error，2026-11-23
 * simplify S5 去镜像 state）、授权 URL 展示、pasteback 提交流程（空输入拦截 /
 * 成功关窗 / daemon 失败透传展示）。
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { App as AntdApp } from 'antd'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { McpServerInfo } from '@mobi/shared'

const mockLoginStartAsync = vi.hoisted(() => vi.fn(async () => ({ loginUrl: 'https://idp.test/authorize?client_id=xyz' })))
const mockPastebackAsync = vi.hoisted(() => vi.fn(async () => undefined))

vi.mock('@/core/data/hooks/queries/useMcp', async importOriginal => {
    // 真实 useMutation 包 mock mutationFn：data / error 响应链与生产一致
    const { useMutation } = await import('@tanstack/react-query')
    return {
        ...(await importOriginal<Record<string, unknown>>()),
        mcpAuthorizeWorkspaceId: (server: { scope: string }, viewId: string) => (server.scope === 'user' ? undefined : viewId),
        useMcpLoginStart: () => useMutation({ mutationFn: (vars: { name: string; workspaceId?: string }) => mockLoginStartAsync(vars) }),
        useMcpLoginPasteback: () => useMutation({ mutationFn: (vars: { name: string; callbackUrl: string; workspaceId?: string }) => mockPastebackAsync(vars) }),
    }
})

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (k: string) => k }),
    initReactI18next: { type: '3rd-party', init: () => {} },
}))

// 端别受控（setup.ts 的 matchMedia mock 恒不匹配 → useIsMobile 恒 true，需显式钉住）
const mobileState = vi.hoisted(() => ({ current: false }))
vi.mock('@/core/data/hooks/useMediaQuery', () => ({
    useIsMobile: () => mobileState.current,
}))

import { McpLoginDialog } from '@/features/settings/mcp/McpLoginDialog'

function makeServer(): McpServerInfo {
    return {
        name: 'linear', scope: 'user', transport: 'http', approval: null, conflictScopes: [],
        config: { type: 'http', url: 'https://mcp.linear.app/mcp' },
    }
}

function renderDialog(onClose = vi.fn()) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
    render(
        <QueryClientProvider client={qc}>
            <AntdApp>
                <McpLoginDialog open onClose={onClose} server={makeServer()} viewId="global" />
            </AntdApp>
        </QueryClientProvider>,
    )
    return { onClose }
}

beforeEach(() => {
    // mockReset（非 mockClear）：清掉上个用例覆写的实现，再统一铺成功发起
    mockLoginStartAsync.mockReset()
    mockPastebackAsync.mockReset()
    mockLoginStartAsync.mockResolvedValue({ loginUrl: 'https://idp.test/authorize?client_id=xyz' })
    mockPastebackAsync.mockResolvedValue(undefined)
})

afterEach(() => {
    cleanup()
    mobileState.current = false
})

describe('McpLoginDialog（方案 C：手动授权 paste-back）', () => {
    it('打开即发起：授权 URL 展示且可点（mutate 触发 mutationFn + workspaceId=undefined）', async () => {
        renderDialog()
        await screen.findByTestId('mcp-login-url')
        expect(mockLoginStartAsync).toHaveBeenCalled()
        expect(mockLoginStartAsync.mock.calls[0]?.[0]).toEqual({ name: 'linear', workspaceId: undefined })
        const url = screen.getByTestId('mcp-login-url')
        expect(url).toHaveAttribute('href', 'https://idp.test/authorize?client_id=xyz')
    })

    it('发起失败：错误就地展示（可读），无授权链接', async () => {
        mockLoginStartAsync.mockRejectedValueOnce({ response: { data: { error: 'claude mcp login exited 1: not found' } } })
        renderDialog()
        expect(await screen.findByText('claude mcp login exited 1: not found')).toBeInTheDocument()
        expect(screen.queryByTestId('mcp-login-url')).toBeNull()
    })

    it('空输入拦截：未粘贴回调地址时提交钮 disabled，不发请求', async () => {
        renderDialog()
        await screen.findByTestId('mcp-login-url') // 等发起完成，URL 在位后测提交钮态
        expect(screen.getByTestId('mcp-login-submit')).toBeDisabled()
        fireEvent.change(screen.getByTestId('mcp-login-paste'), { target: { value: '   ' } })
        expect(screen.getByTestId('mcp-login-submit')).toBeDisabled()
        expect(mockPastebackAsync).not.toHaveBeenCalled()
    })

    it('粘贴回调地址提交：按名字 + 修剪后的 URL 发 pasteback，成功关窗', async () => {
        const onClose = vi.fn()
        renderDialog(onClose)
        await screen.findByTestId('mcp-login-url')

        fireEvent.change(screen.getByTestId('mcp-login-paste'), { target: { value: '  http://localhost:8765/callback?code=abc  ' } })
        expect(screen.getByTestId('mcp-login-submit')).toBeEnabled()
        fireEvent.click(screen.getByTestId('mcp-login-submit'))
        await waitFor(() => expect(mockPastebackAsync).toHaveBeenCalledTimes(1))
        expect(mockPastebackAsync).toHaveBeenCalledWith({ name: 'linear', callbackUrl: 'http://localhost:8765/callback?code=abc', workspaceId: undefined })
        await waitFor(() => expect(onClose).toHaveBeenCalled())
    })

    it('pasteback 失败（daemon 502）：错误透传就地展示，弹窗不关', async () => {
        const onClose = vi.fn()
        mockPastebackAsync.mockRejectedValueOnce({ response: { data: { error: '无进行中的手动授权流程（可能已超时）' } } })
        renderDialog(onClose)
        await screen.findByTestId('mcp-login-url')

        fireEvent.change(screen.getByTestId('mcp-login-paste'), { target: { value: 'http://x/callback?code=late' } })
        fireEvent.click(screen.getByTestId('mcp-login-submit'))
        expect(await screen.findByText('无进行中的手动授权流程（可能已超时）')).toBeInTheDocument()
        expect(onClose).not.toHaveBeenCalled()
    })
})
