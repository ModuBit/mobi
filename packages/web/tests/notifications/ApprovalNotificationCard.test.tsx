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
import { render, cleanup, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'

// 会话数据：测试可切换 requests / 错误态（hoisted，避免异步渲染读到旧值）
const sessionState = vi.hoisted(() => ({
    data: null as unknown,
    isError: false,
}))

vi.mock('@/core/data/hooks/queries/useSession', () => ({
    useSession: () => ({ data: sessionState.data, isError: sessionState.isError }),
}))
vi.mock('@/core/data/api/client', () => ({
    useMobiApi: () => ({}),
}))
// 审批面板是既有组件，本测试只验证卡片的路由与生命周期编排
vi.mock('@/features/chat/tool-card/PermissionFooter', () => ({
    PermissionFooter: () => <div data-testid="permission-footer" />,
}))
vi.mock('@/features/chat/tool-card/AskUserQuestionFooter', () => ({
    AskUserQuestionFooter: () => <div data-testid="ask-footer" />,
}))
vi.mock('@/features/chat/tool-card/RequestUserInputFooter', () => ({
    RequestUserInputFooter: () => <div data-testid="request-input-footer" />,
}))
vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (k: string) => k }),
}))

import { ApprovalNotificationCard } from '@/features/chat/notificationApproval/ApprovalNotificationCard'

const ITEM = {
    key: 'permission-s1-1',
    sessionId: 's1',
    requestId: 'r1',
    body: 'Demo (Bash)',
    url: '/sessions/s1',
}

/** 构造带指定请求的 session 桩 */
function sessionWith(requests: Record<string, unknown> | null) {
    return { id: 's1', agentState: { requests } }
}

describe('ApprovalNotificationCard', () => {
    beforeEach(() => {
        sessionState.data = null
        sessionState.isError = false
    })
    afterEach(() => cleanup())

    it('普通工具审批 → 渲染 PermissionFooter（与聊天流同一套审批面板）', () => {
        sessionState.data = sessionWith({ r1: { tool: 'Bash', arguments: { command: 'ls' } } })
        render(<ApprovalNotificationCard item={ITEM} onResolved={vi.fn()} onOpen={vi.fn()} />)

        expect(screen.getByTestId('permission-footer')).toBeInTheDocument()
        expect(screen.getByText('Bash: ls')).toBeInTheDocument()
    })

    it('AskUserQuestion → 渲染问答面板', () => {
        sessionState.data = sessionWith({ r1: { tool: 'AskUserQuestion', arguments: { questions: [] } } })
        render(<ApprovalNotificationCard item={ITEM} onResolved={vi.fn()} onOpen={vi.fn()} />)

        expect(screen.getByTestId('ask-footer')).toBeInTheDocument()
    })

    it('未带 requestId（老 daemon）→ 回退到首条待审批', () => {
        sessionState.data = sessionWith({ r9: { tool: 'Write', arguments: { file_path: '/a.txt' } } })
        render(<ApprovalNotificationCard item={{ ...ITEM, requestId: null }} onResolved={vi.fn()} onOpen={vi.fn()} />)

        expect(screen.getByTestId('permission-footer')).toBeInTheDocument()
    })

    it('指定请求处理完后收起；即使同一会话还有待批请求，也不展示另一条', () => {
        const r1 = { tool: 'Bash', arguments: { command: 'ls' } }
        const r2 = { tool: 'AskUserQuestion', arguments: { questions: [] } }
        sessionState.data = sessionWith({ r2, r1 })
        const onResolved = vi.fn()
        const onOpen = vi.fn()
        const { rerender } = render(<ApprovalNotificationCard item={ITEM} onResolved={onResolved} onOpen={onOpen} />)

        expect(screen.getByTestId('permission-footer')).toBeInTheDocument()
        expect(screen.queryByTestId('ask-footer')).not.toBeInTheDocument()
        expect(onResolved).not.toHaveBeenCalled()

        sessionState.data = sessionWith({ r2 })
        rerender(<ApprovalNotificationCard item={ITEM} onResolved={onResolved} onOpen={onOpen} />)

        expect(screen.queryByTestId('ask-footer')).not.toBeInTheDocument()
        expect(onResolved).toHaveBeenCalledTimes(1)
    })

    it('无会话缓存时保留通知和跳转入口，详情到达后才显示确切的审批', () => {
        const onResolved = vi.fn()
        const onOpen = vi.fn()
        const { rerender } = render(<ApprovalNotificationCard item={ITEM} onResolved={onResolved} onOpen={onOpen} />)

        expect(onResolved).not.toHaveBeenCalled()
        expect(screen.queryByTestId('permission-footer')).not.toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'notification.openSession' })).toBeInTheDocument()

        sessionState.data = sessionWith({ r1: { tool: 'Bash', arguments: { command: 'ls' } } })
        rerender(<ApprovalNotificationCard item={ITEM} onResolved={onResolved} onOpen={onOpen} />)

        expect(screen.getByTestId('permission-footer')).toBeInTheDocument()
        expect(onResolved).not.toHaveBeenCalled()
    })

    it('elicitation（与会话上下文强绑定）→ 不在通知里重造表单，指引进会话', () => {
        sessionState.data = sessionWith({ r1: { tool: 'mcp_elicitation', arguments: {} } })
        const onOpen = vi.fn()
        render(<ApprovalNotificationCard item={ITEM} onResolved={vi.fn()} onOpen={onOpen} />)

        expect(screen.getByText('notification.openSessionToHandle')).toBeInTheDocument()
        screen.getByText('notification.openSession').click()
        expect(onOpen).toHaveBeenCalled()
    })
})
