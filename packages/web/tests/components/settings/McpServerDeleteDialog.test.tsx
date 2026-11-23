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
 * McpServerDeleteDialog 组件测试（mcp-mgmt 票 05）：删除确认弹窗文案（远程 server
 * 附 logout 提示、stdio 不附）、提交流程（mock API）、daemon 失败透传展示。
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { App as AntdApp } from 'antd'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { McpServerInfo } from '@mobi/shared'

const mockRemoveAsync = vi.hoisted(() => vi.fn(async () => ({ data: { servers: [] } })))
vi.mock('@/core/data/hooks/queries/useMcp', () => ({
    useMcpRemove: () => ({ mutateAsync: mockRemoveAsync, isPending: false }),
}))

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (k: string) => k }),
    initReactI18next: { type: '3rd-party', init: () => {} },
}))

// 端别受控（setup.ts 的 matchMedia mock 恒不匹配 → useIsMobile 恒 true，需显式钉住）
const mobileState = vi.hoisted(() => ({ current: false }))
vi.mock('@/core/data/hooks/useMediaQuery', () => ({
    useIsMobile: () => mobileState.current,
}))

import { McpServerDeleteDialog } from '@/features/settings/mcp/McpServerDeleteDialog'

function makeServer(transport: 'http' | 'stdio', name = 'ctx'): McpServerInfo {
    return {
        name, scope: 'user', transport, approval: null, conflictScopes: [],
        config: transport === 'http' ? { type: 'http', url: 'https://x.example/mcp' } : { type: 'stdio', command: 'npx' },
    }
}

function renderDialog(server: McpServerInfo, onClose = vi.fn()) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
        <QueryClientProvider client={qc}>
            <AntdApp>
                <McpServerDeleteDialog open onClose={onClose} server={server} viewId="global" />
            </AntdApp>
        </QueryClientProvider>,
    )
    return { onClose }
}

beforeEach(() => {
    mockRemoveAsync.mockClear()
    mockRemoveAsync.mockResolvedValue({ data: { servers: [] } })
})

afterEach(() => {
    cleanup()
    mobileState.current = false
})

describe('McpServerDeleteDialog（删除确认）', () => {
    it('远程 server（http）：确认文案携带名单 + logout 吊销提示', () => {
        renderDialog(makeServer('http'))
        expect(screen.getByText('settings.mcp.delete.title')).toBeInTheDocument()
        expect(screen.getByText('settings.mcp.delete.confirm')).toBeInTheDocument()
        expect(screen.getByText('settings.mcp.delete.logoutHint')).toBeInTheDocument()
    })

    it('sse / ws 同属远程：同样附 logout 提示', () => {
        const sse = { ...makeServer('http', 'legacy'), transport: 'sse' as const, config: { type: 'sse', url: 'https://x/sse' } }
        renderDialog(sse)
        expect(screen.getByText('settings.mcp.delete.logoutHint')).toBeInTheDocument()
    })

    it('stdio server：不附 logout 提示（本机进程无授权服务器）', () => {
        renderDialog(makeServer('stdio'))
        expect(screen.queryByText('settings.mcp.delete.logoutHint')).toBeNull()
    })

    it('确认删除：按名字发 remove 请求，成功后关窗', async () => {
        const onClose = vi.fn()
        renderDialog(makeServer('stdio', 'files'), onClose)

        fireEvent.click(screen.getByTestId('mcp-delete-confirm'))
        await waitFor(() => expect(mockRemoveAsync).toHaveBeenCalledTimes(1))
        expect(mockRemoveAsync).toHaveBeenCalledWith({ name: 'files', request: { scope: 'user', workspaceId: undefined }, viewId: 'global' })
        await waitFor(() => expect(onClose).toHaveBeenCalled())
    })

    it('删除失败（daemon 502）：stderr 原文透传展示，弹窗不关', async () => {
        const onClose = vi.fn()
        mockRemoveAsync.mockRejectedValueOnce({ response: { data: { error: 'No MCP server named "ctx" in user scope' } } })
        renderDialog(makeServer('http'), onClose)

        fireEvent.click(screen.getByTestId('mcp-delete-confirm'))
        expect(await screen.findByText('No MCP server named "ctx" in user scope')).toBeInTheDocument()
        expect(onClose).not.toHaveBeenCalled()
    })
})
