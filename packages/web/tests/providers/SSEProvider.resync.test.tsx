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
import { render, cleanup, act, screen, fireEvent, within, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ConfigProvider } from 'antd'
import { _resetForTest, GAP_RESYNC_RETRY_DELAYS_MS } from '@/core/data/stores/messageWindowStore'
import { useMessages } from '@/core/data/hooks/queries/useMessages'
import { useTemporarySecretRequests } from '@/core/data/hooks/queries/useTemporarySecretRequests'
import { syncAuthGeneration } from '@/core/data/stores/authGeneration'
import { TemporarySecretRequestCardBinding } from '@/features/chat/TemporarySecretRequestCardBinding'
import { PageFeedbackHeader, PageFeedbackPlacement } from '@/features/layout/PageFeedbackPlacement'

// 捕获 SSEClient.subscribe 注册的事件回调,测试可手动派发 SSE 事件
const sseListener = vi.hoisted(() => ({ current: null as ((e: any) => void) | null }))
// SSEClient 实例方法 spy:验证回前台 reconnectIfStale 调用
const reconnectIfStaleSpy = vi.hoisted(() => vi.fn(() => false))
/**
 * api 替身。必须返回稳定引用(同真实 useMobiApi 的 useMemo):useMessages 的 effect 依赖
 * [api, sessionId],每次 render 换新对象会让 effect 无限重跑
 */
const mockApi = vi.hoisted(() => {
    const list = vi.fn()
    return {
        messagesListSpy: list,
        api: {
            visibility: { report: vi.fn().mockResolvedValue(undefined) },
            snapshotDelta: { resync: vi.fn().mockResolvedValue(undefined) },
            messages: { list },
        },
    }
})
/** 空的历史页（多数用例只关心「拉没拉」，不关心内容） */
const EMPTY_PAGE = { data: { messages: [], page: { hasMore: false, nextBeforeSeq: null } } }

vi.mock('@/core/data/realtime/sseClient', () => ({
    // 普通函数(可作构造函数 new):this 绑定实例方法
    SSEClient: vi.fn().mockImplementation(function (this: any) {
        this.subscribe = (cb: any) => {
            sseListener.current = cb
            return () => {}
        }
        this.connect = () => {}
        this.disconnect = () => {}
        this.reconnectIfStale = reconnectIfStaleSpy
    }),
}))
vi.mock('@/core/data/api/client', () => ({ useMobiApi: () => mockApi.api }))
const logout = vi.hoisted(() => vi.fn())
vi.mock('@/core/data/stores/authStore', () => ({
    useAuthStore: () => ({ authenticated: true, logout }),
}))
vi.mock('@tanstack/react-router', () => ({
    useNavigate: () => vi.fn(),
    useLocation: () => ({ pathname: '/' }),
}))
vi.mock('@/core/notifications/permissionPrompt', () => ({
    resetPermissionPrompt: vi.fn(),
}))
vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (k: string) => k }),
}))

async function renderProvider(mode: 'chat' | 'shell' | 'none' = 'none', children?: ReactNode) {
    const { SSEProvider } = await import('@/core/providers/SSEProvider')
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const makeTree = (slot: typeof mode) => (
        <QueryClientProvider client={qc}>
            <ConfigProvider>
                <SSEProvider>
                    {children}
                    {slot !== 'none' && (
                        <PageFeedbackPlacement>
                            <section aria-label="聊天区">
                                <PageFeedbackHeader active={slot === 'chat'}>
                                    <header><button type="button">打开菜单</button></header>
                                </PageFeedbackHeader>
                                <input aria-label="草稿" />
                            </section>
                        </PageFeedbackPlacement>
                    )}
                </SSEProvider>
            </ConfigProvider>
        </QueryClientProvider>
    )
    return { ...render(makeTree(mode)), queryClient: qc, makeTree }
}

function setHidden(hidden: boolean) {
    Object.defineProperty(document, 'hidden', { value: hidden, configurable: true })
}

function dispatchVisibilityChange() {
    document.dispatchEvent(new Event('visibilitychange'))
}

/** 收集 invalidateQueries 收到的 queryKey 列表 */
function invalidatedKeys(spy: ReturnType<typeof vi.spyOn>): unknown[] {
    return spy.mock.calls.map(c => (c[0] as { queryKey?: unknown }).queryKey)
}

describe('SSEProvider 断连后状态对账(渲染集成)', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        sseListener.current = null
        setHidden(false)
        window.history.pushState({}, '', '/')
    })
    afterEach(() => cleanup())

    it('reconnected → 失效 sessions 列表 + 当前会话详情(agentState/runtimeState 唯一来源)', async () => {
        vi.useFakeTimers()
        window.history.pushState({}, '', '/sessions/s1')
        const result = await renderProvider()
        const invalidateSpy = vi.spyOn(result.queryClient, 'invalidateQueries')

        sseListener.current!({ type: 'connection-changed', connected: true, reconnected: true })
        await vi.advanceTimersByTimeAsync(16)

        const keys = invalidatedKeys(invalidateSpy)
        // sessions 列表
        expect(keys.some(k => Array.isArray(k) && k[0] === 'sessions')).toBe(true)
        // 当前路由的 session 详情——修复前缺失,断连期间的 agentState/runtimeState 变更永久陈旧
        expect(keys).toContainEqual(['session', 's1'])

        vi.useRealTimers()
    })

    it('后台断线后回前台(无 reconnected 事件)→ 仍执行对账(列表 + 详情)', async () => {
        vi.useFakeTimers()
        window.history.pushState({}, '', '/sessions/s2')
        const result = await renderProvider()
        const invalidateSpy = vi.spyOn(result.queryClient, 'invalidateQueries')

        // 后台:断线事件
        setHidden(true)
        dispatchVisibilityChange()
        sseListener.current!({ type: 'connection-changed', connected: false })

        // 回前台:无任何 reconnected(重连已在后台完成或尚未发生)
        setHidden(false)
        dispatchVisibilityChange()
        await vi.advanceTimersByTimeAsync(16)

        const keys = invalidatedKeys(invalidateSpy)
        expect(keys.some(k => Array.isArray(k) && k[0] === 'sessions')).toBe(true)
        expect(keys).toContainEqual(['session', 's2'])

        vi.useRealTimers()
    })

    it('断连后只显示一条浮动重连状态，不占用聊天区布局；恢复后静默收起且不抢焦点', async () => {
        await renderProvider('chat')
        const chat = screen.getByRole('region', { name: '聊天区' })
        const draft = within(chat).getByRole('textbox', { name: '草稿' })
        draft.focus()
        fireEvent.change(draft, { target: { value: '未发送' } })
        fire(() => sseListener.current!({ type: 'connection-changed', connected: false }))
        fire(() => sseListener.current!({ type: 'connection-changed', connected: false }))

        const warning = screen.getByRole('status')
        expect(chat).not.toContainElement(warning)
        expect(warning).toHaveTextContent('notification.sseDisconnectedDesc')
        expect(draft).toHaveFocus()

        fire(() => sseListener.current!({ type: 'connection-changed', connected: true, reconnected: true }))
        expect(screen.queryByRole('status')).not.toBeInTheDocument()
        expect(draft).toHaveFocus()
        expect(draft).toHaveValue('未发送')
    })

    it('切换可见页头不重挂浮动提示；手动收起只对本次断连有效', async () => {
        const result = await renderProvider('shell')
        const disconnect = () => fire(() => sseListener.current!({ type: 'connection-changed', connected: false }))
        disconnect()
        const warning = screen.getByRole('status')
        const rootStyle = document.documentElement.style
        const fallbackTop = rootStyle.getPropertyValue('--mobi-page-feedback-top')

        result.rerender(result.makeTree('chat'))
        expect(screen.getByRole('status')).toBe(warning)
        expect(rootStyle.getPropertyValue('--mobi-page-feedback-top')).not.toBe(fallbackTop)
        fireEvent.click(screen.getByRole('button', { name: 'common.close' }))
        expect(screen.queryByRole('status')).not.toBeInTheDocument()
        disconnect()
        expect(screen.queryByRole('status')).not.toBeInTheDocument()

        fire(() => sseListener.current!({ type: 'connection-changed', connected: true, reconnected: true }))
        expect(screen.queryByRole('status')).not.toBeInTheDocument()
        disconnect()
        expect(screen.getByRole('status')).toHaveTextContent('notification.sseDisconnectedDesc')
    })

    it('回前台 → reconnectIfStale 被调用(断线时 subscriptionId 已清空,不得早退跳过)', async () => {
        window.history.pushState({}, '', '/sessions/s3')
        await renderProvider()
        reconnectIfStaleSpy.mockClear()

        // 后台 → 前台一次往返
        setHidden(true)
        dispatchVisibilityChange()
        setHidden(false)
        dispatchVisibilityChange()

        expect(reconnectIfStaleSpy).toHaveBeenCalled()
    })

    it('无断线时回前台 → 不触发对账(避免桌面 alt-tab 请求风暴)', async () => {
        vi.useFakeTimers()
        const result = await renderProvider()
        const invalidateSpy = vi.spyOn(result.queryClient, 'invalidateQueries')

        setHidden(true)
        dispatchVisibilityChange()
        setHidden(false)
        dispatchVisibilityChange()
        await vi.advanceTimersByTimeAsync(16)

        expect(invalidateSpy).not.toHaveBeenCalled()

        vi.useRealTimers()
    })
})

/**
 * 服务端的订阅确认事件:daemon 在 manager.subscribe 之后写出(见 routes/events.ts),
 * 携带 subscriptionId。断连缺口的消息补拉以它为锚点。
 */
function ackSubscription(subscriptionId: string) {
    sseListener.current!({ type: 'connection-changed', data: { status: 'connected', subscriptionId } })
}

function TemporarySecretProbe() {
    return <ul>{useTemporarySecretRequests().map(request => <li key={request.id}>{request.name}</li>)}</ul>
}

it('敏感值申请变更抢在首次拉取前仍可见；重连确认后补取离线期间的办结', async () => {
    vi.useRealTimers()
    const stale = Promise.withResolvers<Response>()
    const request = { id: 'r1', sessionId: 's-other', name: 'receipt-key', purpose: '测试用途', deadline: Date.now() + 60_000 }
    let requests = [request]
    const fetchSpy = vi.fn(async () => Response.json({ requests, serverNow: Date.now() })).mockImplementationOnce(() => stale.promise)
    vi.stubGlobal('fetch', fetchSpy)
    syncAuthGeneration(true)
    try {
        await renderProvider('none', <TemporarySecretProbe />)
        await waitFor(() => expect(fetchSpy).toHaveBeenCalled())
        fire(() => sseListener.current!({ type: 'temporary-secret-requests-changed', sessionId: request.sessionId }))
        expect(await screen.findByText(request.name)).toBeVisible()
        await act(async () => stale.resolve(Response.json({ requests: [], serverNow: Date.now() })))
        expect(screen.getByText(request.name)).toBeVisible()

        fire(reconnect)
        requests = []
        fire(() => ackSubscription('after-reconnect'))
        await waitFor(() => expect(screen.queryByText(request.name)).not.toBeInTheDocument())
    } finally {
        cleanup()
        syncAuthGeneration(false)
        vi.unstubAllGlobals()
    }
})

function TemporarySecretCards() {
    return useTemporarySecretRequests().map(request => <TemporarySecretRequestCardBinding key={request.id} request={request} />)
}

it('办理后旧的申请清单晚到也不恢复已关闭的卡片', async () => {
    vi.useRealTimers()
    const request = { id: 'dismissed', sessionId: 's-other', name: 'late-request', purpose: '测试用途', deadline: Date.now() + 60_000 }
    const oldList = Promise.withResolvers<Response>()
    let current = [request]
    let fetchCount = 0
    const network = vi.fn(async (_input: string, init?: RequestInit) => {
        if (init?.method === 'POST') {
            current = []
            return new Response(null, { status: 204 })
        }
        if (++fetchCount === 2) return oldList.promise
        return Response.json({ requests: current, serverNow: Date.now() })
    })
    vi.stubGlobal('fetch', network)
    syncAuthGeneration(true)
    try {
        await renderProvider('none', <TemporarySecretCards />)
        await screen.findByText(request.name)
        fire(() => sseListener.current!({ type: 'temporary-secret-requests-changed', sessionId: request.sessionId }))
        await waitFor(() => expect(fetchCount).toBeGreaterThanOrEqual(2))
        fireEvent.click(screen.getByRole('button', { name: 'temporarySecretRequests.deny' }))
        await waitFor(() => expect(screen.queryByText(request.name)).not.toBeInTheDocument())
        await act(async () => oldList.resolve(Response.json({ requests: [request], serverNow: Date.now() })))
        expect(screen.queryByText(request.name)).not.toBeInTheDocument()
    } finally {
        cleanup()
        syncAuthGeneration(false)
        vi.unstubAllGlobals()
    }
})

/** 一次完整的「断线 → 重连」:onerror 通知 + onopen 的重连通知(响应头到达)。不含服务端的订阅确认 */
function reconnect() {
    sseListener.current!({ type: 'connection-changed', connected: false })
    sseListener.current!({ type: 'connection-changed', connected: true, reconnected: true })
}

/** 会话页的替身：挂上 useMessages——窗口「在场」（有 store 订阅者）才会被补拉 */
function SessionProbe({ sessionId }: { sessionId: string }) {
    const { messages, hasFetchedLatest } = useMessages(sessionId)
    return <div data-testid="probe">{hasFetchedLatest ? messages.length : 'loading'}</div>
}

/** 让在途的 promise 链跑到停（fake timers 下 microtask 照常调度），并以 act 收敛由此触发的重渲染 */
async function drain() {
    await act(async () => {
        for (let i = 0; i < 20; i++) await Promise.resolve()
    })
}

/** 派发 SSE 事件（同步处理；消息补拉在派发内同步发出请求） */
function fire(dispatch: () => void) {
    act(() => { dispatch() })
}

/** 后台 → 前台一次往返（连接健在、无重连事件） */
function roundTrip() {
    setHidden(true)
    dispatchVisibilityChange()
    setHidden(false)
    dispatchVisibilityChange()
}

describe('SSEProvider 缺口消息补拉（跨设备切回后消息列表必须完整）', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        sseListener.current = null
        setHidden(false)
        // store 的失败分支留 console.error 便于线上诊断,测试里静音
        vi.spyOn(console, 'error').mockImplementation(() => {})
        mockApi.messagesListSpy.mockReset()
        mockApi.messagesListSpy.mockResolvedValue(EMPTY_PAGE)
        _resetForTest()
    })
    afterEach(() => {
        vi.useRealTimers()
        cleanup()
    })

    it('补拉以服务端订阅确认为锚点:断线后回前台(尚未重连)、仅响应头到达,都不补拉', async () => {
        await renderProvider()
        // 初始连接已确认,此后建立的窗口与实时流连续
        fire(() => ackSubscription('sub-0'))
        render(<SessionProbe sessionId="g1" />)
        await drain()
        mockApi.messagesListSpy.mockClear()

        // 后台断线
        setHidden(true)
        dispatchVisibilityChange()
        fire(() => sseListener.current!({ type: 'connection-changed', connected: false }))
        // 回前台:重连尚未完成(订阅还没登记)。此刻发出的拉取,其快照与订阅登记时刻
        // 之间落库的行两头都够不着
        setHidden(false)
        dispatchVisibilityChange()
        await drain()
        expect(mockApi.messagesListSpy).not.toHaveBeenCalled()

        // onopen(响应头到达):服务端的订阅登记可能还没执行,仍不补拉
        fire(() => sseListener.current!({ type: 'connection-changed', connected: true, reconnected: true }))
        await drain()
        expect(mockApi.messagesListSpy).not.toHaveBeenCalled()

        // 服务端订阅确认(登记之后才写出)→ 此刻补拉,「快照点 → 实时事件」之间无空隙
        fire(() => ackSubscription('sub-1'))
        expect(mockApi.messagesListSpy).toHaveBeenCalledTimes(1)
    })

    it('订阅确认之前首拉建立的窗口(冷启动直进会话页)→ 确认后补一次,之后不再反复补', async () => {
        await renderProvider()
        render(<SessionProbe sessionId="g1" />)
        await drain()
        expect(mockApi.messagesListSpy).toHaveBeenCalledTimes(1)

        // 首拉快照可能早于订阅登记 → 确认后补一次
        fire(() => ackSubscription('sub-0'))
        await drain()
        expect(mockApi.messagesListSpy).toHaveBeenCalledTimes(2)

        // 补齐后:连接健在时回前台不再补
        mockApi.messagesListSpy.mockClear()
        roundTrip()
        await drain()
        expect(mockApi.messagesListSpy).not.toHaveBeenCalled()
    })

    it('补拉失败 → 欠账保留,退避重试;补齐后回前台不再补', async () => {
        vi.useFakeTimers()
        await renderProvider()
        fire(() => ackSubscription('sub-0'))
        render(<SessionProbe sessionId="g2" />)
        await drain()
        mockApi.messagesListSpy.mockClear()

        // 首次补拉失败:缺口欠账不清(否则失败即永久陈旧,刷新才恢复)
        mockApi.messagesListSpy.mockRejectedValueOnce(new Error('network'))
        fire(reconnect)
        fire(() => ackSubscription('sub-2'))
        await drain()
        expect(mockApi.messagesListSpy).toHaveBeenCalledTimes(1)

        await vi.advanceTimersByTimeAsync(GAP_RESYNC_RETRY_DELAYS_MS[0]!)
        await drain()
        expect(mockApi.messagesListSpy).toHaveBeenCalledTimes(2)
        // 已补齐:后续退避时点不再有请求
        await vi.advanceTimersByTimeAsync(GAP_RESYNC_RETRY_DELAYS_MS[1]! + GAP_RESYNC_RETRY_DELAYS_MS[2]!)
        await drain()
        expect(mockApi.messagesListSpy).toHaveBeenCalledTimes(2)

        mockApi.messagesListSpy.mockClear()
        roundTrip()
        await drain()
        expect(mockApi.messagesListSpy).not.toHaveBeenCalled()
    })

    it('重试用尽仍失败 → 欠账保留,下次回前台(连接健在,不再有重连)再补拉', async () => {
        vi.useFakeTimers()
        mockApi.messagesListSpy.mockRejectedValue(new Error('network'))
        await renderProvider()
        fire(() => ackSubscription('sub-0'))
        render(<SessionProbe sessionId="g3" />)
        await drain()
        mockApi.messagesListSpy.mockClear()

        fire(reconnect)
        fire(() => ackSubscription('sub-3'))
        await drain()
        await vi.advanceTimersByTimeAsync(GAP_RESYNC_RETRY_DELAYS_MS.reduce((sum, d) => sum + d, 0) + 1)
        await drain()
        expect(mockApi.messagesListSpy).toHaveBeenCalledTimes(1 + GAP_RESYNC_RETRY_DELAYS_MS.length)

        // 用户切走再切回 → 再试,这次成功
        mockApi.messagesListSpy.mockResolvedValue(EMPTY_PAGE)
        mockApi.messagesListSpy.mockClear()
        roundTrip()
        await drain()
        expect(mockApi.messagesListSpy).toHaveBeenCalledTimes(1)

        // 补齐后不再反复补拉
        mockApi.messagesListSpy.mockClear()
        roundTrip()
        await drain()
        expect(mockApi.messagesListSpy).not.toHaveBeenCalled()
    })

    it('后台补拉失败 → 不排重试定时器(后台定时器被节流、网络多半未就绪),回前台再补', async () => {
        vi.useFakeTimers()
        mockApi.messagesListSpy.mockRejectedValue(new Error('network'))
        await renderProvider()
        fire(() => ackSubscription('sub-0'))
        render(<SessionProbe sessionId="g4" />)
        await drain()
        mockApi.messagesListSpy.mockClear()

        // 后台完成重连,补拉失败
        setHidden(true)
        dispatchVisibilityChange()
        fire(reconnect)
        fire(() => ackSubscription('sub-4'))
        await drain()
        await vi.advanceTimersByTimeAsync(60_000)
        expect(mockApi.messagesListSpy).toHaveBeenCalledTimes(1)

        // 回前台(订阅健在)→ 补拉
        mockApi.messagesListSpy.mockClear()
        mockApi.messagesListSpy.mockResolvedValue(EMPTY_PAGE)
        setHidden(false)
        dispatchVisibilityChange()
        await drain()
        expect(mockApi.messagesListSpy).toHaveBeenCalledTimes(1)
    })

    it('补拉在途时断线 → 旧轮次迟到的成功回执不清欠账,留到新订阅确认后重补', async () => {
        await renderProvider()
        fire(() => ackSubscription('sub-0'))
        render(<SessionProbe sessionId="g6" />)
        await drain()
        const pending: Array<(v: typeof EMPTY_PAGE) => void> = []
        mockApi.messagesListSpy.mockImplementation(() => new Promise(resolve => { pending.push(resolve) }))
        mockApi.messagesListSpy.mockClear()

        // 重连:补拉发出后在途
        fire(reconnect)
        fire(() => ackSubscription('sub-6a'))
        expect(mockApi.messagesListSpy).toHaveBeenCalledTimes(1)

        // 在途期间断线(尚未重连)。旧轮次的快照取于这次断连之前,覆盖不了新缺口
        fire(() => sseListener.current!({ type: 'connection-changed', connected: false }))
        await act(async () => {
            pending[0]!(EMPTY_PAGE)
            for (let i = 0; i < 20; i++) await Promise.resolve()
        })

        // 重新订阅确认 → 欠账仍在,必须再补一次
        // (若上面那份迟到的成功回执把欠账清了,这里就不会再拉)
        fire(reconnect)
        fire(() => ackSubscription('sub-6b'))
        expect(mockApi.messagesListSpy).toHaveBeenCalledTimes(2)
    })

    it('不在会话页时断连 → 离场的窗口欠账留着;回到会话页(订阅已确认)直接补缺口,不重新首拉', async () => {
        await renderProvider()
        fire(() => ackSubscription('sub-0'))
        const probe = render(<SessionProbe sessionId="g5" />)
        await drain()
        mockApi.messagesListSpy.mockClear()

        // 离开会话页期间断连并重连:不在场,不补
        probe.unmount()
        fire(reconnect)
        fire(() => ackSubscription('sub-5'))
        expect(mockApi.messagesListSpy).not.toHaveBeenCalled()

        // 回到会话页:窗口还在(不首拉),补上缺口
        render(<SessionProbe sessionId="g5" />)
        await drain()
        expect(mockApi.messagesListSpy).toHaveBeenCalledTimes(1)
        // 走的是缺口补拉(每页带超时 signal),不是首拉
        expect(mockApi.messagesListSpy.mock.calls[0]![2]).toMatchObject({ signal: expect.any(AbortSignal) })
    })

    it('离开期间断连、回到会话页时仍未重连 → 不发请求,等订阅确认统一补', async () => {
        await renderProvider()
        fire(() => ackSubscription('sub-0'))
        const probe = render(<SessionProbe sessionId="g7" />)
        await drain()
        mockApi.messagesListSpy.mockClear()

        probe.unmount()
        fire(() => sseListener.current!({ type: 'connection-changed', connected: false }))
        render(<SessionProbe sessionId="g7" />)
        await drain()
        expect(mockApi.messagesListSpy).not.toHaveBeenCalled()

        fire(reconnect)
        fire(() => ackSubscription('sub-7'))
        expect(mockApi.messagesListSpy).toHaveBeenCalledTimes(1)
    })

    it('SSEProvider 卸载(登出)→ 已建立的窗口记欠账;重新挂载并确认订阅后补齐', async () => {
        const first = await renderProvider()
        fire(() => ackSubscription('sub-0'))
        render(<SessionProbe sessionId="g8" />)
        await drain()
        mockApi.messagesListSpy.mockClear()

        // 登出:订阅随连接作废,登录页期间不收实时事件
        first.unmount()
        await renderProvider()
        fire(() => ackSubscription('sub-1'))
        expect(mockApi.messagesListSpy).toHaveBeenCalledTimes(1)
    })
})

describe('SSEProvider 归档封口', () => {
    it('已提交归档的卡片让审查总览重新对账；只有投影的卡片不触发', async () => {
        const { queryClient } = await renderProvider()
        const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries')
        function receive(archiveId?: string) {
            sseListener.current!({ type: 'message-received', sessionId: 'sealed-session', message: {
                id: archiveId ?? 'projection', seq: 1, localId: null, createdAt: 1,
                content: { role: 'custom', content: [{ type: 'custom-event', name: 'turn-diff', value: { archiveId } }] },
            } })
        }
        receive()
        expect(invalidatedKeys(invalidateSpy)).not.toContainEqual(['git-review-v2-overview', 'sealed-session'])
        receive('sealed-archive')
        expect(invalidatedKeys(invalidateSpy)).toContainEqual(['git-review-v2-overview', 'sealed-session'])
    })
})

describe('SSEProvider session-updated —— 详情缓存未建立时不丢信号（渲染集成）', () => {
    // 回归：spawn 后 CLI 首次心跳的 active:true 广播常早于会话页首次 GET 往返抵达——
    // patchSessionCache 的 updater 对无数据 entry 返回原值，信号被静默丢弃；
    // staleTime 30s 内无任何重拉 → 新会话 composer 常驻「恢复会话」浮层，刷新才好。
    // 修复：详情缓存为空时转为 invalidate（标记 stale），mount 时必 refetch。
    beforeEach(() => {
        vi.clearAllMocks()
        sseListener.current = null
        setHidden(false)
    })
    afterEach(() => cleanup())

    it('详情缓存无 entry → invalidate 该 session detail query', async () => {
        const result = await renderProvider()
        const invalidateSpy = vi.spyOn(result.queryClient, 'invalidateQueries')

        actOrDispatch({ type: 'session-updated', sessionId: 's-fresh', data: { active: true } })

        expect(invalidateSpy).toHaveBeenCalledWith(
            expect.objectContaining({ queryKey: ['session', 's-fresh'] }),
        )
    })

    it('详情缓存已有数据 → 走 patch 更新，不额外 invalidate', async () => {
        const result = await renderProvider()
        result.queryClient.setQueryData(['session', 's-live'], { id: 's-live', active: false })
        const invalidateSpy = vi.spyOn(result.queryClient, 'invalidateQueries')
        invalidateSpy.mockClear()

        actOrDispatch({ type: 'session-updated', sessionId: 's-live', data: { active: true } })

        expect(invalidateSpy).not.toHaveBeenCalled()
        expect(result.queryClient.getQueryData(['session', 's-live'])).toMatchObject({ id: 's-live', active: true })
    })
})

function actOrDispatch(event: unknown) {
    // 与 resync 用例一致：回调同步处理缓存更新，无需定时器推进
    sseListener.current!(event as never)
}
