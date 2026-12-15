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

import { describe, it, expect, vi, beforeAll, afterEach, beforeEach } from 'vitest'
import { act, render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { ConfigProvider } from 'antd'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { SessionDetail } from '@/pages/session/SessionDetail'
import { useNotificationBadgeStore } from '@/core/data/stores/notificationBadgeStore'
import { ingestIncomingMessages, withdrawFrom, _resetForTest } from '@/core/data/stores/messageWindowStore'
import type { DecryptedMessage } from '@/core/data/api/types'
import { CHROME_BG } from '@mobi/shared'
import { useUiStore } from '@/core/data/stores/uiStore'

const { mobile, send } = vi.hoisted(() => ({ mobile: { current: false }, send: vi.fn() }))
vi.mock('@/core/data/hooks/useMediaQuery', async (original) => ({
    ...await original<typeof import('@/core/data/hooks/useMediaQuery')>(),
    useIsMobile: () => mobile.current,
}))
vi.mock('@/core/data/hooks/mutations/useSendMessage', () => ({
    useSendMessage: () => ({ mutate: send, mutateAsync: send }),
}))

// mock 路由
vi.mock('@tanstack/react-router', () => ({
    useNavigate: () => ({ to: () => {} }),
    useParams: () => ({}),
}))

// mock i18next（保留 initReactI18next 等真实导出，仅替换 useTranslation，
// 因为 uiStore 间接引入 i18n/index.ts 会调用 i18n.use(initReactI18next).init()）
vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-i18next')>()
    return {
        ...actual,
        useTranslation: () => ({ t: (key: string) => key }),
    }
})

// mock 数据查询
vi.mock('@/core/data/hooks/queries/useSession', () => ({
    useSession: vi.fn(),
}))

// mock 子组件，只关心是否被渲染
vi.mock('@/pages/session/ChatContainer', () => ({
    ChatContainer: ({ onCompact, compactDisabled }: { onCompact?: () => void; compactDisabled?: boolean }) => (
        <div data-testid="chat-container">
            <button type="button" disabled={compactDisabled} onClick={onCompact}>桌面压缩</button>
        </div>
    ),
}))
// PixelAvatar 内部使用 canvas（jsdom 无 getContext），stub 掉避免崩溃
vi.mock('@/ui/pixel-avatar/PixelAvatar', () => ({
    PixelAvatar: () => <div data-testid="pixel-avatar" />,
}))

import { useSession } from '@/core/data/hooks/queries/useSession'

const wrapper = ({ children }: { children: React.ReactNode }) => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return (
        <QueryClientProvider client={queryClient}>
            <ConfigProvider>{children}</ConfigProvider>
        </QueryClientProvider>
    )
}

beforeAll(() => {
    // @ts-expect-error jsdom 无 ResizeObserver
    globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
    }
})

afterEach(() => {
    cleanup()
    vi.clearAllMocks()
    mobile.current = false
    _resetForTest()
})

function renderMobileCompact() {
    mobile.current = true
    vi.mocked(useSession).mockReturnValue({
        data: { id: 'compact-test', metadata: null, running: false,
            runtimeState: { contextUsage: { totalTokens: 80000, maxTokens: 100000, percentage: 80, costUsd: 0 } },
        },
        isLoading: false,
        error: null,
    } as never)
    return render(<SessionDetail sessionId="compact-test" />, { wrapper })
}

const openCompactCard = () => fireEvent.click(screen.getByRole('button', { name: /session\.details\.title$/ }))
const mobileCompactButton = () => screen.getByRole('button', { name: 'session.contextUsage.compact' })

function compactMessage(seq: number, content: unknown, localId: string | null = null): DecryptedMessage {
    return { id: `compact-event-${seq}`, seq, localId, createdAt: seq, positionAt: seq, content }
}

const compactDone = { role: 'agent', content: { type: 'event', data: { type: 'compact-completed' } } }

it.each(['light', 'dark'] as const)('移动聊天画布与 %s 系统栏同色', (theme) => {
    const previousTheme = useUiStore.getState().theme
    useUiStore.setState({ theme })
    try {
        renderMobileCompact()
        const title = screen.getByRole('button', { name: /session\.details\.title$/ })
        expect(title.closest('.ant-layout')).toHaveStyle({ backgroundColor: CHROME_BG[theme] })
    } finally {
        act(() => useUiStore.setState({ theme: previousTheme }))
    }
})

describe('会话用量快捷压缩共享同一个提交闸', () => {
    it('发送成功但未报告执行状态时，重开和切到桌面都不能再提交，到真实终态才解除', async () => {
        send.mockResolvedValue(undefined)
        const { rerender } = renderMobileCompact()
        openCompactCard()
        await act(async () => { fireEvent.click(mobileCompactButton()) })
        expect(send).toHaveBeenCalledTimes(1)
        openCompactCard()
        expect(mobileCompactButton()).toBeDisabled()
        mobile.current = false
        rerender(<SessionDetail sessionId="compact-test" />)
        const desktop = screen.getByRole('button', { name: '桌面压缩' })
        expect(desktop).toBeDisabled()
        const localId = send.mock.calls[0][1].localId
        act(() => ingestIncomingMessages('compact-test', [compactMessage(1, compactDone), compactMessage(2, { role: 'user', content: [{ type: 'text', text: '/compact' }] }, localId)]))
        expect(desktop).toBeDisabled()
        act(() => ingestIncomingMessages('compact-test', [compactMessage(3, compactDone)]))
        await waitFor(() => expect(desktop).toBeEnabled())
        expect(send).toHaveBeenCalledTimes(1)
    })

    it.each(['withdrawn', 'discarded', 'cancelled', 'refused'] as const)('本次压缩被 %s 后可以重试，不必等压缩完成事件', async (terminal) => {
        send.mockResolvedValue(undefined)
        renderMobileCompact()
        openCompactCard()
        await act(async () => { fireEvent.click(mobileCompactButton()) })
        openCompactCard()
        expect(mobileCompactButton()).toBeDisabled()
        const localId = send.mock.calls[0][1].localId
        const request = compactMessage(1, { role: 'user', content: [{ type: 'text', text: '/compact' }] }, localId)
        act(() => {
            if (terminal === 'withdrawn') withdrawFrom('compact-test', localId)
            else ingestIncomingMessages('compact-test', [{ ...request, lifecycle: terminal }])
        })
        await waitFor(() => expect(mobileCompactButton()).toBeEnabled())
    })

    it('发送失败后，重开名片可以重试', async () => {
        send.mockRejectedValueOnce(new Error('发送失败')).mockResolvedValue(undefined)
        renderMobileCompact()
        openCompactCard()
        await act(async () => { fireEvent.click(mobileCompactButton()) })
        openCompactCard()
        expect(mobileCompactButton()).toBeEnabled()
        await act(async () => { fireEvent.click(mobileCompactButton()) })
        expect(send).toHaveBeenCalledTimes(2)
    })
})

describe('SessionDetail（特征化）', () => {
    beforeEach(() => {
        useNotificationBadgeStore.getState().clearAll()
    })

    it('loading 时渲染 MobiLogo 品牌动画占位', () => {
        vi.mocked(useSession).mockReturnValue({ data: undefined, isLoading: true, error: null } as never)
        const { container } = render(<SessionDetail sessionId="s1" />, { wrapper })
        const svg = container.querySelector('svg')
        expect(svg).toHaveAttribute('viewBox', '0 0 250 250')
    })

    it('error 时渲染错误态与返回首页按钮', () => {
        vi.mocked(useSession).mockReturnValue({ data: null, isLoading: false, error: new Error('x') } as never)
        render(<SessionDetail sessionId="s1" />, { wrapper })
        expect(screen.getByText('session.loadFailed')).toBeInTheDocument()
        expect(screen.getByText('common.backHome')).toBeInTheDocument()
    })

    it('会话信息不占聊天区空间，只在点击页头头像后显示', async () => {
        vi.mocked(useSession).mockReturnValue({
            data: { id: 's1', metadata: { path: '/p', gitBranch: 'topic/demo' } },
            isLoading: false,
            error: null,
        } as never)
        render(<SessionDetail sessionId="s1" />, { wrapper })
        expect(screen.queryByText('/p')).not.toBeInTheDocument()
        expect(screen.getByTestId('chat-container')).toBeInTheDocument()

        const avatar = screen.getByRole('button', { name: /session\.details\.title$/ })
        expect(avatar).toContainElement(screen.getByTestId('pixel-avatar'))
        expect(avatar).toHaveAttribute('aria-expanded', 'false')
        fireEvent.click(avatar)
        expect(avatar).toHaveAttribute('aria-expanded', 'true')
        expect(await screen.findByText('/p')).toBeInTheDocument()
        expect(screen.getByText('topic/demo')).toBeInTheDocument()
    })

    it('归档页不加载聊天，但仍能点头像查看会话名片', () => {
        vi.mocked(useSession).mockReturnValue({
            data: { id: 's1', metadata: { name: '旧会话' }, status: 'archived' },
            isLoading: false,
            error: null,
        } as never)
        render(<SessionDetail sessionId="s1" />, { wrapper })
        expect(screen.queryByTestId('chat-container')).not.toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'session.archived.unarchive' })).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: /session\.details\.title$/ }))
        expect(screen.getByRole('heading', { name: '旧会话' })).toBeInTheDocument()
        expect(screen.getByText('session.details.status.archived')).toBeInTheDocument()
    })

    it('挂载时清零该 session 的未读角标', () => {
        useNotificationBadgeStore.getState().markUnread('s1', 'ready')
        vi.mocked(useSession).mockReturnValue({
            data: { id: 's1', metadata: null },
            isLoading: false,
            error: null,
        } as never)
        render(<SessionDetail sessionId="s1" />, { wrapper })
        expect(useNotificationBadgeStore.getState().hasUnread('s1')).toBe(false)
    })
})

/** 造 axios 报错形状（axios.isAxiosError 只认 isAxiosError 标记；不带 response 即请求没到服务端） */
function axiosError(response?: { status: number; data?: { error?: string } }): unknown {
    return { isAxiosError: true, message: 'Request failed', response }
}

describe('SessionDetail 加载失败态按成因区分', () => {
    const renderFailed = (error: unknown) => {
        const refetch = vi.fn()
        vi.mocked(useSession).mockReturnValue({ data: null, isLoading: false, isFetching: false, error, refetch } as never)
        render(<SessionDetail sessionId="s1" />, { wrapper })
        return refetch
    }

    it('断网（请求没到服务端）：提示连不上服务器并可重试，不说会话不存在', () => {
        const refetch = renderFailed(axiosError())
        expect(screen.getByText('session.unreachable')).toBeInTheDocument()
        expect(screen.getByText('session.unreachableDesc')).toBeInTheDocument()
        expect(screen.queryByText('session.notFound')).not.toBeInTheDocument()

        fireEvent.click(screen.getByRole('button', { name: 'common.retry' }))
        expect(refetch).toHaveBeenCalledTimes(1)
    })

    it('服务器故障（5xx）同按连不上处理——会话多半还在，不能说成已删除', () => {
        renderFailed(axiosError({ status: 503, data: { error: 'Service Unavailable' } }))
        expect(screen.getByText('session.unreachable')).toBeInTheDocument()
        expect(screen.queryByText('session.notFound')).not.toBeInTheDocument()
    })

    it('服务端明确说不存在（404）：才是「会话不存在或已被删除」，不给重试', () => {
        renderFailed(axiosError({ status: 404, data: { error: 'Session not found' } }))
        expect(screen.getByText('session.loadFailed')).toBeInTheDocument()
        expect(screen.getByText('session.notFound')).toBeInTheDocument()
        expect(screen.getByText('common.backHome')).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'common.retry' })).not.toBeInTheDocument()
    })

    it('服务端拒绝（其余 4xx）：展示服务端给的原因，可重试', () => {
        renderFailed(axiosError({ status: 403, data: { error: 'Access denied: protected session' } }))
        expect(screen.getByText('session.loadFailed')).toBeInTheDocument()
        expect(screen.getByText('Access denied: protected session')).toBeInTheDocument()
        expect(screen.queryByText('session.notFound')).not.toBeInTheDocument()
        expect(screen.queryByText('session.unreachable')).not.toBeInTheDocument()
    })
})
