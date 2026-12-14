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

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, act, fireEvent, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ConfigProvider, App as AntdApp } from 'antd'

// 捕获 SSEClient.subscribe 注册的事件回调,测试可手动派发 SSE 事件
const sseListener = vi.hoisted(() => ({ current: null as ((e: any) => void) | null }))
// 审批和完成事件都不应直接调用普通文字弹卡。
const notifyInfoSpy = vi.hoisted(() => vi.fn())
// showSystemNotification spy(后台分支,默认成功显示)
const showSysSpy = vi.hoisted(() => vi.fn().mockResolvedValue(true))
// navigate spy:验证 SW NAVIGATE 消息触发的 SPA 跳转
const navigateSpy = vi.hoisted(() => vi.fn())
// Gate.resetPermissionPrompt spy(验证换号重置引导 flag)
const gateResetSpy = vi.hoisted(() => vi.fn())

vi.mock('@/core/data/realtime/sseClient', () => ({
    // 普通函数(可作构造函数 new):this 绑定实例方法
    SSEClient: vi.fn().mockImplementation(function (this: any) {
        this.subscribe = (cb: any) => {
            sseListener.current = cb
            return () => {}
        }
        this.connect = () => {}
        this.disconnect = () => {}
        this.reconnectIfStale = () => false
    }),
}))
vi.mock('@/core/notifications', async (orig) => {
    const actual = await orig()
    return { ...actual, showSystemNotification: showSysSpy }
})
vi.mock('@tanstack/react-router', () => ({
    useNavigate: () => navigateSpy,
    useLocation: ({ select }: { select?: (location: { pathname: string }) => unknown } = {}) => {
        const location = { pathname: window.location.pathname }
        return select ? select(location) : location
    },
}))
vi.mock('@/core/data/api/client', () => ({
    useMobiApi: () => ({ visibility: { report: vi.fn().mockResolvedValue(undefined) } }),
}))
vi.mock('@/core/notifications/permissionPrompt', () => ({
    resetPermissionPrompt: gateResetSpy,
}))
vi.mock('react-i18next', async (orig) => ({
    ...await orig<typeof import('react-i18next')>(),
    useTranslation: () => ({ t: (key: string, values?: { name?: string; count?: number }) => (
        values?.name ? `${key}: ${values.name}` : values?.count ? `${key}: ${values.count}` : key
    ) }),
}))
vi.mock('antd', async (orig) => {
    const actual = await orig()
    return {
        ...actual,
        App: {
            ...actual.App,
            useApp: () => ({
                notification: { info: notifyInfoSpy },
                message: { error: vi.fn() },
            }),
        },
    }
})

import { useAuthStore } from '@/core/data/stores/authStore'
import { useNotificationStore } from '@/core/data/stores/notificationStore'
import { useApprovalNotificationStore } from '@/core/data/stores/approvalNotificationStore'
import { usePromptSuggestionStore } from '@/core/data/stores/promptSuggestionStore'
import { useReadyNotificationStore } from '@/core/data/stores/readyNotificationStore'
import { useNotificationBadgeStore } from '@/core/data/stores/notificationBadgeStore'
import { ReadyNotificationHeader, ReadyNotificationPageAction } from '@/features/layout/ReadyNotificationHeader'
import { PageFeedbackHeader, PageFeedbackPlacement } from '@/features/layout/PageFeedbackPlacement'
import { SSEProvider } from '@/core/providers/SSEProvider'

async function renderProvider() {
    useReadyNotificationStore.getState().clear()
    useNotificationBadgeStore.getState().clearAll()
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const makeTree = () => (
        <QueryClientProvider client={qc}>
            <ConfigProvider>
                <AntdApp>
                    <SSEProvider>
                        <ReadyNotificationHeader>
                            <PageFeedbackPlacement readyNotice={<ReadyNotificationPageAction />}>
                                <PageFeedbackHeader active>
                                    <header aria-label="会话标题栏" />
                                </PageFeedbackHeader>
                                <input aria-label="正在编辑" />
                            </PageFeedbackPlacement>
                        </ReadyNotificationHeader>
                    </SSEProvider>
                </AntdApp>
            </ConfigProvider>
        </QueryClientProvider>
    )
    return { ...render(makeTree()), makeTree, queryClient: qc }
}

/** 构造 toast 事件 */
function toast(data: Record<string, unknown>) {
    return { type: 'toast', data }
}

describe('SSEProvider toast 分支(渲染集成)', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        sseListener.current = null
        useAuthStore.getState().setAuthenticated(true)
        Object.defineProperty(document, 'hidden', { value: false, configurable: true })
        // 信箱是模块级 store：清掉上个用例的残留，免得跨用例污染
        useApprovalNotificationStore.getState().clearAll()
    })
    afterEach(() => cleanup())

    it('连发两条同类审批通知 → 信箱条目各自独立 key(防同 key 互相吞)且不直接弹文本 toast', async () => {
        await renderProvider()
        expect(sseListener.current).toBeTruthy()

        // 前台 + 非该 session + 审批类 → 进审批通知信箱（由 ApprovalNotificationHost 渲染卡片）
        sseListener.current!(toast({ kind: 'permission', sessionId: 's1', title: 't1', body: 'b1', url: '/sessions/s1', requestId: 'r1' }))
        sseListener.current!(toast({ kind: 'permission', sessionId: 's1', title: 't2', body: 'b2', url: '/sessions/s1', requestId: 'r2' }))

        const items = useApprovalNotificationStore.getState().items
        expect(items).toHaveLength(2)
        expect(items[0]!.key).not.toBe(items[1]!.key)
        expect(items.map(i => i.requestId)).toEqual(['r1', 'r2'])
        expect(notifyInfoSpy).not.toHaveBeenCalled()
    })

    function ready(sessionId: string, sessionName?: string) {
        act(() => sseListener.current!(toast({ kind: 'ready', sessionId, sessionName, title: 'Ready', body: 'Legacy text', url: `/sessions/${sessionId}` })))
    }

    it('单条浮动显示，不占标题栏空间且保持输入焦点；点击后收起并跳转', async () => {
        await renderProvider()
        const editor = screen.getByRole('textbox', { name: '正在编辑' })
        editor.focus()
        ready('s1', '测试会话')

        const header = screen.getByRole('banner', { name: '会话标题栏' })
        const pill = screen.getByRole('button', { name: 'notification.replyReadyNamed: 测试会话' })
        expect(header).not.toContainElement(pill)
        expect(editor).toHaveFocus()
        expect(screen.getByRole('status')).toHaveTextContent('测试会话')
        expect(notifyInfoSpy).not.toHaveBeenCalled()
        fireEvent.click(pill)
        expect(pill).not.toBeInTheDocument()
        expect(navigateSpy).toHaveBeenCalledWith({ to: '/sessions/s1' })
    })

    it('按不同会话聚合；重复到达只更新该会话，列表能跳转选中的会话', async () => {
        await renderProvider()
        ready('s1', '第一项')
        ready('s2', '第二项')
        ready('s1', '第一项更新')
        const button = screen.getByRole('button', { name: 'notification.replyReadyCount: 2' })
        vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(new DOMRect(250, 4, 100, 40))
        fireEvent.click(button)
        const menu = await screen.findByRole('menu')
        expect(within(menu).getAllByRole('menuitem')).toHaveLength(2)
        expect(within(menu).getByRole('menuitem', { name: '第一项更新' })).toBeInTheDocument()
        fireEvent.click(within(menu).getByRole('menuitem', { name: '第二项' }))
        expect(navigateSpy).toHaveBeenCalledWith({ to: '/sessions/s2' })
        expect(screen.getByRole('button', { name: 'notification.replyReadyNamed: 第一项更新' })).toBeInTheDocument()
    })

    it('胶囊到时收起但未读角标保留', async () => {
        vi.useFakeTimers()
        try {
            await renderProvider()
            ready('s1')
            expect(screen.getByRole('button', { name: 'notification.replyReady' })).toBeInTheDocument()
            await act(async () => { await vi.advanceTimersByTimeAsync(6000) })
            expect(screen.queryByRole('button', { name: 'notification.replyReady' })).not.toBeInTheDocument()
            expect(useNotificationBadgeStore.getState().getBadge('s1').ready).toBe(true)
        } finally {
            vi.useRealTimers()
        }
    })

    it('已在目标会话时，不提示也不加未读角标', async () => {
        window.history.replaceState(null, '', '/sessions/s1')
        try {
            await renderProvider()
            ready('s1', '当前会话')
            expect(screen.queryByRole('button', { name: /notification.replyReady/ })).not.toBeInTheDocument()
            expect(useNotificationBadgeStore.getState().getBadge('s1').ready).toBe(false)
        } finally {
            window.history.replaceState(null, '', '/')
        }
    })

    it('系统通知不可用时，完成提醒仍可从页头跳转', async () => {
        showSysSpy.mockResolvedValueOnce(false)
        await renderProvider()
        Object.defineProperty(document, 'hidden', { value: true, configurable: true })

        ready('s1')
        const pill = await screen.findByRole('button', { name: 'notification.replyReady' })
        fireEvent.click(pill)
        expect(pill).not.toBeInTheDocument()
        expect(navigateSpy).toHaveBeenCalledWith({ to: '/sessions/s1' })
    })

    it.each(['ready', 'permission'])('退登重登后，旧 %s 系统通知失败不会回写页面信箱', async (kind) => {
        let finishSystemNotification!: (shown: boolean) => void
        showSysSpy.mockReturnValueOnce(new Promise<boolean>(resolve => { finishSystemNotification = resolve }))
        await renderProvider()
        Object.defineProperty(document, 'hidden', { value: true, configurable: true })
        sseListener.current!(toast({ kind, sessionId: 's-old', title: 'old', body: 'old', url: '/sessions/s-old' }))
        expect(showSysSpy).toHaveBeenCalledTimes(1)

        act(() => useAuthStore.getState().logout())
        act(() => useAuthStore.getState().setAuthenticated(true))
        await act(async () => { finishSystemNotification(false) })

        expect(useApprovalNotificationStore.getState().items).toHaveLength(0)
        expect(screen.queryByRole('button', { name: 'notification.replyReady' })).not.toBeInTheDocument()
    })

    it('reconnected 时 sessions 失效并入 16ms 批处理(messages 不再 invalidate,改 fetchLatest)', async () => {
        vi.useFakeTimers()
        const result = await renderProvider()
        const invalidateSpy = vi.spyOn(result.queryClient, 'invalidateQueries')
        expect(sseListener.current).toBeTruthy()

        // 触发重连事件
        sseListener.current!({ type: 'connection-changed', connected: true, reconnected: true })
        // 批处理等待 16ms:立即检查未失效(绕过批处理则会立即调用)
        expect(invalidateSpy).not.toHaveBeenCalled()
        // 推进 16ms → 批处理触发:sessions 系列失效;messages 不再 invalidate(改 fetchLatest merge)
        await vi.advanceTimersByTimeAsync(16)
        expect(invalidateSpy).toHaveBeenCalled()
        // sessions scope 进批处理
        const invalidatedKeys = invalidateSpy.mock.calls.map(c => (c[0] as { queryKey?: unknown }).queryKey)
        expect(invalidatedKeys.some(k => Array.isArray(k) && k[0] === 'sessions')).toBe(true)
        // messages scope 不应再进批处理(误加 scheduleInvalidation('messages') 会被此断言抓)
        expect(invalidatedKeys.some(k => Array.isArray(k) && k[0] === 'messages')).toBe(false)

        vi.useRealTimers()
    })
})

describe('SSEProvider 换号重置(logout)', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        useAuthStore.getState().setAuthenticated(true)
    })
    afterEach(() => cleanup())

    it('authenticated 变 false(logout)时重置通知 store + 引导 flag', async () => {
        const resetSpy = vi.spyOn(useNotificationStore.getState(), 'reset')
        await renderProvider()
        // authenticated=true 时 logout effect 不触发重置
        expect(resetSpy).not.toHaveBeenCalled()

        // 模拟登出并提交 React 的清理效果。
        act(() => useAuthStore.getState().logout())

        expect(resetSpy).toHaveBeenCalled()
        expect(gateResetSpy).toHaveBeenCalled()
        resetSpy.mockRestore()
    })
})

describe('SSEProvider 系统通知分层', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        sseListener.current = null
        useAuthStore.getState().setAuthenticated(true)
        Object.defineProperty(document, 'hidden', { value: false, configurable: true })
    })
    afterEach(() => cleanup())

    it('断线(connection-changed connected=false)→ 不弹系统通知(自愈事件,仅页面 Toast)', async () => {
        await renderProvider()
        sseListener.current!({ type: 'connection-changed', connected: false })
        expect(showSysSpy).not.toHaveBeenCalled()
    })

    it('后台连发两条同类 toast → 系统通知用固定 tag + renotify(聚合替换,不堆积)', async () => {
        await renderProvider()
        Object.defineProperty(document, 'hidden', { value: true, configurable: true })

        sseListener.current!(toast({ kind: 'ready', sessionId: 's1', title: 't1', body: 'b1', url: '/sessions/s1' }))
        sseListener.current!(toast({ kind: 'ready', sessionId: 's1', title: 't2', body: 'b2', url: '/sessions/s1' }))

        // 两条都发(每条照发),但 tag 固定相同 → Chrome 替换旧通知,通知中心只留最新一条
        expect(showSysSpy).toHaveBeenCalledTimes(2)
        expect(showSysSpy).toHaveBeenNthCalledWith(1, expect.objectContaining({ tag: 'mobi-ready-s1', renotify: true }))
        expect(showSysSpy).toHaveBeenNthCalledWith(2, expect.objectContaining({ tag: 'mobi-ready-s1', renotify: true }))
    })
})

describe('SSEProvider 通知点击跳转(NAVIGATE)', () => {
    let swTarget: EventTarget
    beforeEach(() => {
        vi.clearAllMocks()
        navigateSpy.mockClear()
        sseListener.current = null
        useAuthStore.getState().setAuthenticated(true)
        // jsdom 无 SW,stub 一个 EventTarget 模拟 navigator.serviceWorker
        swTarget = new EventTarget()
        Object.defineProperty(navigator, 'serviceWorker', { value: swTarget, configurable: true })
    })
    afterEach(() => cleanup())

    it('收到 SW NAVIGATE 消息 → 用 SPA 路由跳转到目标 url', async () => {
        await renderProvider()
        swTarget.dispatchEvent(new MessageEvent('message', { data: { type: 'NAVIGATE', url: '/sessions/abc' } }))
        expect(navigateSpy).toHaveBeenCalledWith({ to: '/sessions/abc' })
    })

    it('非 NAVIGATE 消息不触发跳转', async () => {
        await renderProvider()
        swTarget.dispatchEvent(new MessageEvent('message', { data: { type: 'OTHER', url: '/x' } }))
        expect(navigateSpy).not.toHaveBeenCalled()
    })

    it('未认证时不挂监听(NAVIGATE 无效)', async () => {
        useAuthStore.getState().logout()
        await renderProvider()
        swTarget.dispatchEvent(new MessageEvent('message', { data: { type: 'NAVIGATE', url: '/sessions/abc' } }))
        expect(navigateSpy).not.toHaveBeenCalled()
    })
})

describe('SSEProvider prompt_suggestion 拦截', () => {
    beforeEach(() => {
        usePromptSuggestionStore.setState({ bySession: new Map() })
        useAuthStore.getState().setAuthenticated(true)
    })
    afterEach(() => cleanup())

    it('收到 prompt_suggestion 写入 store(瞬时建议, 不进消息缓存)', async () => {
        await renderProvider()
        expect(sseListener.current).toBeTruthy()

        const promptSuggestionContent = {
            role: 'agent',
            content: {
                type: 'output',
                data: { type: 'prompt_suggestion', suggestion: '用 virtuoso 重构', uuid: 'u1', session_id: 's1' },
            },
            meta: { sentFrom: 'cli' },
        }

        sseListener.current!({
            type: 'message-received',
            sessionId: 's1',
            message: {
                id: 'm1',
                seq: 1,
                localId: 'u1',
                createdAt: Date.now(),
                content: promptSuggestionContent,
            },
        })

        expect(usePromptSuggestionStore.getState().bySession.get('s1')).toBe('用 virtuoso 重构')
    })

    it('非 prompt_suggestion 消息不写入 store', async () => {
        await renderProvider()
        const normalContent = {
            role: 'agent',
            content: { type: 'output', data: { type: 'assistant', message: { role: 'assistant', content: [] } } },
            meta: { sentFrom: 'cli' },
        }

        sseListener.current!({
            type: 'message-received',
            sessionId: 's1',
            message: {
                id: 'm2',
                seq: 2,
                localId: 'u2',
                createdAt: Date.now(),
                content: normalContent,
            },
        })

        expect(usePromptSuggestionStore.getState().bySession.has('s1')).toBe(false)
    })
})
