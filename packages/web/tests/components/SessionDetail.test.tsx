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
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { ConfigProvider } from 'antd'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { SessionDetail } from '@/pages/session/SessionDetail'
import { useNotificationBadgeStore } from '@/core/data/stores/notificationBadgeStore'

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
    ChatContainer: () => <div data-testid="chat-container" />,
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
