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
import { render, cleanup, act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useApprovalNotificationStore } from '@/core/data/stores/approvalNotificationStore'
import { useAuthStore } from '@/core/data/stores/authStore'
import { useUiStore } from '@/core/data/stores/uiStore'
import { queryKeys } from '@/core/lib/queryKeys'
import type { PendingRequest } from '@/domain/tool/pendingRequest'
import { ApprovalNotificationHost } from '@/features/chat/notificationApproval/ApprovalNotificationHost'
import { useMenuNavigate } from '@/features/layout/useMenuNavigate'

const { navigateSpy, api } = vi.hoisted(() => ({
    navigateSpy: vi.fn(),
    api: {
        sessions: { get: vi.fn() },
        permissions: { approve: vi.fn(), deny: vi.fn() },
    },
}))
vi.mock('@tanstack/react-router', () => ({
    useNavigate: () => navigateSpy,
    useLocation: ({ select }: { select: (location: { pathname: string }) => unknown }) => select(window.location),
}))
vi.mock('@/core/data/api/client', () => ({ useMobiApi: () => api }))
vi.mock('react-i18next', async (importOriginal) => ({
    ...await importOriginal<typeof import('react-i18next')>(),
    useTranslation: () => ({ t: (key: string) => key }),
}))

const FIRST = { key: 'p1', sessionId: 's1', requestId: 'r1', body: '请求一', url: '/sessions/s1' }
const SECOND = { key: 'p2', sessionId: 's1', requestId: 'r2', body: '请求二', url: '/sessions/s1' }
const OTHER_SESSION = { ...SECOND, sessionId: 's2', url: '/sessions/s2' }
const bash = (command: string): PendingRequest => ({ tool: 'Bash', arguments: { command }, sdkHints: { suppressAlwaysAllowRule: true } })
const defaultRequests = { r1: bash('pwd'), r2: bash('ls') }

function HostWithLayoutNavigation({ placement }: Pick<React.ComponentProps<typeof ApprovalNotificationHost>, 'placement'>) {
    return (
        <section aria-label="当前页面" style={{ transform: 'translateZ(0)', overflow: 'hidden' }}>
            <input aria-label="当前草稿" />
            <ApprovalNotificationHost navigateAfterMenu={useMenuNavigate()} placement={placement} />
        </section>
    )
}

function renderHost(requests: Record<string, PendingRequest> = defaultRequests, placement?: React.ComponentProps<typeof ApprovalNotificationHost>['placement']) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
    const replaceRequests = (next: Record<string, PendingRequest>, sessionId = FIRST.sessionId) => {
        qc.setQueryData(queryKeys.session(sessionId), { agentState: { requests: next } })
    }
    api.sessions.get.mockImplementation(async (sessionId: string) => ({ data: { session: qc.getQueryData(queryKeys.session(sessionId)) } }))
    replaceRequests(requests)
    replaceRequests({ r2: bash('ls') }, OTHER_SESSION.sessionId)
    render(<QueryClientProvider client={qc}><HostWithLayoutNavigation placement={placement} /></QueryClientProvider>)
    return replaceRequests
}

const card = (body: string) => screen.getByRole('article', { name: new RegExp(body) })
const open = (panel: HTMLElement) => fireEvent.click(within(panel).getByRole('button', { name: 'notification.openSession' }))
const dismiss = (panel: HTMLElement) => fireEvent.click(within(panel).getByRole('button', { name: 'common.close' }))
const push = (...items: typeof FIRST[]) => act(() => items.forEach(useApprovalNotificationStore.getState().push))
const finishMenuExit = () => act(() => {
    const menu = useUiStore.getState()
    menu.setMenuSheetPresent(false)
    menu.takeMenuNavigation()?.()
})

describe('ApprovalNotificationHost', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        api.permissions.approve.mockResolvedValue(undefined)
        api.permissions.deny.mockResolvedValue(undefined)
        useApprovalNotificationStore.getState().clearAll()
    })
    afterEach(() => {
        cleanup()
        useUiStore.setState({ mobileMenuOpen: false, menuSheetPresent: false, pendingMenuNavigation: null })
    })

    it('位置参数把审批卡移出默认堆叠，不再给默认短提示预留高度', () => {
        renderHost(defaultRequests, 'bottom-left')
        push(FIRST)
        expect(card(FIRST.body).closest('[data-placement]')).toHaveAttribute('data-placement', 'bottom-left')
        expect(document.documentElement.style.getPropertyValue('--mobi-approval-notices-height')).toBe('')
    })

    it('可操作卡片自行浮动，不挂在调用方的裁切容器里', () => {
        renderHost()
        push(FIRST)
        expect(screen.getByRole('region', { name: '当前页面' })).not.toContainElement(card(FIRST.body))
    })

    it('同会话的两张卡各自操作原请求，不导航且不抢输入焦点', async () => {
        renderHost()
        const draft = screen.getByRole('textbox', { name: '当前草稿' })
        draft.focus()
        push(FIRST, SECOND)
        expect(draft).toHaveFocus()
        const first = card(FIRST.body)
        const second = card(SECOND.body)

        fireEvent.click(within(first).getByRole('button', { name: 'chat.tool.allow' }))
        await waitFor(() => expect(first).not.toBeInTheDocument())
        expect(api.permissions.approve).toHaveBeenCalledExactlyOnceWith('s1', 'r1')
        expect(second).toBeInTheDocument()
        fireEvent.click(within(second).getByRole('button', { name: 'chat.tool.deny' }))
        await waitFor(() => expect(second).not.toBeInTheDocument())
        expect(api.permissions.deny).toHaveBeenCalledExactlyOnceWith('s1', 'r2')
        expect(navigateSpy).not.toHaveBeenCalled()
    })

    it('另一处处理只收对应请求，关闭剩余卡片不提交决定', async () => {
        const replaceRequests = renderHost()
        push(FIRST, SECOND)
        const first = card(FIRST.body)
        const second = card(SECOND.body)
        act(() => replaceRequests({ r2: defaultRequests.r2 }))
        await waitFor(() => expect(first).not.toBeInTheDocument())
        expect(second).toBeInTheDocument()
        dismiss(second)
        expect(second).not.toBeInTheDocument()
        expect(api.permissions.approve).not.toHaveBeenCalled()
        expect(api.permissions.deny).not.toHaveBeenCalled()
        expect(navigateSpy).not.toHaveBeenCalled()
    })

    it('选择选项、填写第二题并在原处提交，不触发会话跳转', async () => {
        renderHost({ r1: { tool: 'AskUserQuestion', arguments: { questions: [
            { header: '计划', question: '做什么？', options: [{ label: '继续', description: '继续流程' }, { label: '稍后', description: '稍后处理' }] },
            { header: '说明', question: '补充说明？', options: [{ label: '没有', description: '不需要补充' }, { label: '不确定', description: '先确认' }] },
        ] } } })
        push(FIRST)
        const question = card(FIRST.body)
        const panel = within(question)
        fireEvent.click(panel.getByText('继续'))
        fireEvent.click(panel.getByRole('button', { name: 'chat.tool.askUserQuestion.next' }))
        fireEvent.click(panel.getByText('chat.tool.other'))
        const answer = panel.getByRole('textbox')
        fireEvent.click(answer)
        fireEvent.change(answer, { target: { value: '保留草稿' } })
        fireEvent.click(panel.getByRole('button', { name: 'chat.tool.submit' }))

        await waitFor(() => expect(question).not.toBeInTheDocument())
        expect(api.permissions.approve).toHaveBeenCalledExactlyOnceWith('s1', 'r1', { answers: {
            '做什么？': ['继续'], '补充说明？': ['保留草稿'],
        } })
        expect(navigateSpy).not.toHaveBeenCalled()
    })

    it('清空审批信箱后旧账号卡片全部离场', () => {
        renderHost()
        push(FIRST, SECOND)
        expect(screen.getAllByRole('article')).toHaveLength(2)
        act(() => useApprovalNotificationStore.getState().clearAll())
        expect(screen.queryAllByRole('article')).toHaveLength(0)
    })

    it('菜单离场前保留审批，快速连点只提交最近一次导航', () => {
        useUiStore.setState({ mobileMenuOpen: true, menuSheetPresent: true })
        renderHost()
        push(FIRST, OTHER_SESSION)
        const first = card(FIRST.body)
        const second = card(OTHER_SESSION.body)
        open(first)
        open(second)
        expect(useUiStore.getState().mobileMenuOpen).toBe(false)
        expect(first).toBeInTheDocument()
        expect(second).toBeInTheDocument()
        expect(navigateSpy).not.toHaveBeenCalled()

        finishMenuExit()
        expect(navigateSpy).toHaveBeenCalledExactlyOnceWith({ to: OTHER_SESSION.url })
        expect(first).toBeInTheDocument()
        expect(second).not.toBeInTheDocument()
    })

    it('离场途中重新打开菜单，保留原卡并允许稍后重试', () => {
        useUiStore.setState({ mobileMenuOpen: true, menuSheetPresent: true })
        renderHost()
        push(FIRST)
        const first = card(FIRST.body)
        open(first)
        act(() => useUiStore.getState().setMobileMenuOpen(true))
        finishMenuExit()
        expect(navigateSpy).not.toHaveBeenCalled()
        expect(first).toBeInTheDocument()

        useUiStore.setState({ mobileMenuOpen: false })
        fireEvent.click(first)
        expect(navigateSpy).toHaveBeenCalledExactlyOnceWith({ to: FIRST.url })
        expect(first).not.toBeInTheDocument()
    })

    it('只提醒其他会话，通知内可用独立接口授权，明文不进入当前聊天草稿或通知文案', async () => {
        window.history.replaceState({}, '', '/sessions/s1')
        const otherRequest = { id: 'secret-other', sessionId: 's2', name: 'remote-check', purpose: '验证远程服务', deadline: Date.now() + 60_000 }
        let requests = [otherRequest, { ...otherRequest, id: 'secret-current', sessionId: 's1', name: 'current-only' }]
        const fetchSpy = vi.fn(async (_input: string, options: RequestInit) => {
            if (options.method === 'POST') {
                requests = requests.filter(request => request.id !== otherRequest.id)
                return new Response(null, { status: 204 })
            }
            return Response.json({ requests, serverNow: Date.now() })
        })
        vi.stubGlobal('fetch', fetchSpy)
        useAuthStore.getState().setAuthenticated(true)
        try {
            renderHost()
            const notice = await screen.findByRole('article', { name: /remote-check/ })
            expect(screen.queryByRole('article', { name: /current-only/ })).not.toBeInTheDocument()
            expect(within(notice).getByText(otherRequest.purpose)).toBeVisible()
            fireEvent.click(within(notice).getByRole('button', { name: 'temporarySecretRequests.fill' }))
            const value = within(notice).getByLabelText('temporarySecrets.form.value')
            fireEvent.change(value, { target: { value: 'test-secret\nsecond line' } })
            fireEvent.click(within(notice).getByRole('button', { name: 'temporarySecretRequests.submit' }))
            await waitFor(() => expect(notice).not.toBeInTheDocument())
            expect(fetchSpy).toHaveBeenCalledWith(`${window.location.origin}/api/temporary-secrets/requests/${otherRequest.id}`, expect.objectContaining({
                method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
                body: JSON.stringify({ action: 'submit', value: 'test-secret\nsecond line' }),
            }))
            expect(screen.getByRole('textbox', { name: '当前草稿' })).toHaveValue('')
            expect(screen.queryByText(/test-secret/)).not.toBeInTheDocument()
            expect(navigateSpy).not.toHaveBeenCalled()
        } finally {
            cleanup()
            useAuthStore.getState().logout()
            vi.unstubAllGlobals()
            window.history.replaceState({}, '', '/')
        }
    })

    it('等菜单离场期间如果关掉了卡片，不再提交旧导航', () => {
        useUiStore.setState({ mobileMenuOpen: true, menuSheetPresent: true })
        renderHost()
        push(FIRST)
        const first = card(FIRST.body)
        open(first)
        dismiss(first)
        finishMenuExit()
        expect(navigateSpy).not.toHaveBeenCalled()
    })
})
