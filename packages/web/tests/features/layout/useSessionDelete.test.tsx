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

import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from 'vitest'
import { act, render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ConfigProvider } from 'antd'
import { FeedbackViewport } from '@/app/FeedbackViewport'
import { feedbackQueue } from '@/core/feedback/feedback'
import { useAuthStore } from '@/core/data/stores/authStore'

// jsdom 没有 ResizeObserver（antd / Dialog 依赖）
beforeAll(() => {
    vi.stubGlobal('ResizeObserver', class {
        observe() {}
        unobserve() {}
        disconnect() {}
    })
})

// ============ mocks ============

const sessionsDelete = vi.hoisted(() => vi.fn())
const mockApi = {
    sessions: { delete: sessionsDelete },
}
vi.mock('@/core/data/api/client', () => ({
    useMobiApi: () => mockApi,
}))

// evictSession 永不落定：模拟生产实锤的「某条无超时列表重拉停滞」
// （axios 无超时 + invalidateQueries 等待全部活跃查询重拉 → 任意一条停滞即整体挂起）
const evictSession = vi.hoisted(() => vi.fn(() => new Promise<void>(() => {})))
vi.mock('@/core/lib/sessionEviction', () => ({ evictSession }))

const navigateSpy = vi.hoisted(() => vi.fn())
vi.mock('@tanstack/react-router', async (orig) => ({
    ...await orig<typeof import('@tanstack/react-router')>(),
    useNavigate: () => navigateSpy,
    useParams: () => ({ sessionId: 's-active' }),
}))

vi.mock('react-i18next', async (orig) => {
    const actual = await orig()
    return { ...actual, useTranslation: () => ({ t: (k: string) => k }) }
})

// 锁定 PC 分支（桌面居中 Dialog），与生产复现形态一致
vi.mock('@/core/data/hooks/useMediaQuery', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/core/data/hooks/useMediaQuery')>()
    return { ...actual, useIsMobile: () => false }
})

import { useSessionDelete } from '@/features/layout/useSessionDelete'
import type { Session } from '@/core/data/api/types'

function makeSession(id: string): Session {
    return {
        id,
        namespace: 'ns',
        seq: 1,
        createdAt: 1,
        updatedAt: 1,
        metadata: {},
        metadataVersion: 0,
        agentState: null,
        agentStateVersion: 0,
        runtimeState: null,
        runtimeStateUpdatedAt: null,
        workspaceId: null,
        pinned: false,
        status: 'online',
        statusUpdatedAt: null,
        archivedAt: null,
        endReason: null,
        pauseTrigger: null,
        endedAt: null,
    } as unknown as Session
}

/** 最小消费方：一个触发删除的按钮 + hook 渲染的确认框 */
function DeleteHarness({ session }: { session: Session }) {
    const { confirmDelete, confirmNode } = useSessionDelete()
    return (
        <>
            <button onClick={() => confirmDelete(session)}>触发删除</button>
            {confirmNode}
        </>
    )
}

async function renderAndOpenDialog(session: Session) {
    render(
        <QueryClientProvider client={new QueryClient()}>
            <ConfigProvider>
                <DeleteHarness session={session} />
                <FeedbackViewport />
            </ConfigProvider>
        </QueryClientProvider>
    )
    fireEvent.click(screen.getByRole('button', { name: '触发删除' }))
    const dialog = await screen.findByRole('dialog')
    return dialog
}

describe('useSessionDelete 弹窗锁范围', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        useAuthStore.getState().setAuthenticated(true)
        sessionsDelete.mockResolvedValue({ data: { transcriptDeleted: true } })
    })

    afterEach(() => {
        cleanup()
        useAuthStore.getState().logout()
        feedbackQueue.dismiss()
    })

    it('服务端删除落定后即解锁弹窗——缓存收敛停滞不持 UI 锁', async () => {
        await renderAndOpenDialog(makeSession('s-active'))

        const confirmBtn = within(await screen.findByRole('dialog')).getByRole('button', { name: 'common.confirm' })
        fireEvent.click(confirmBtn)

        // 删除请求已发出且成功
        await waitFor(() => expect(sessionsDelete).toHaveBeenCalledWith('s-active'))
        // 流程推进到了缓存清理（成功分支的末段）；mock 的 evict 永不落定
        await waitFor(() => expect(evictSession).toHaveBeenCalled())
        // 导航不再被缓存清理阻塞：evict 挂起期间导航仍已发生（旧实现在此永久卡死）
        await waitFor(() => expect(navigateSpy).toHaveBeenCalledWith({ to: '/sessions' }))
        // 锁已释放：重开确认框，新一次渲染的取消按钮可点
        // （直接断言旧弹窗内按钮不可靠——jsdom 里离场动画不完成，节点冻结在移除瞬间的状态；
        //   触发按钮也要绕过 byRole——冻结的离场节点带 aria-hidden 守卫，会屏蔽背景内容）
        fireEvent.click(getHarnessTrigger())
        await waitFor(() => {
            const cancelBtn = screen.getByRole('button', { name: 'common.cancel' })
            expect(cancelBtn).not.toBeDisabled()
        }, { timeout: 2000 })
    })

    it('删除请求失败时同样解锁并弹出错误', async () => {
        sessionsDelete.mockRejectedValue(new Error('boom'))
        await renderAndOpenDialog(makeSession('s-active'))
        const confirmBtn = within(await screen.findByRole('dialog')).getByRole('button', { name: 'common.confirm' })
        fireEvent.click(confirmBtn)

        // 错误告知已渲染（catch 分支走到）
        await waitFor(() => expect(document.body.textContent).toContain('common.error'))
        expect(evictSession).not.toHaveBeenCalled()
        // 失败路径同样释放锁：重开确认框，取消按钮可点
        fireEvent.click(getHarnessTrigger())
        await waitFor(() => {
            const cancelBtn = screen.getByRole('button', { name: 'common.cancel' })
            expect(cancelBtn).not.toBeDisabled()
        }, { timeout: 2000 })
    })

    it('删除请求跨退登重登后，不显示旧会话保留提示', async () => {
        let resolveDelete!: (result: { data: { transcriptDeleted: boolean; transcriptRetainedReason: string } }) => void
        sessionsDelete.mockReturnValueOnce(new Promise(resolve => { resolveDelete = resolve }))
        const dialog = await renderAndOpenDialog(makeSession('s-old'))
        fireEvent.click(within(dialog).getByRole('button', { name: 'common.confirm' }))
        expect(sessionsDelete).toHaveBeenCalledWith('s-old')

        await act(async () => {
            useAuthStore.getState().logout()
            useAuthStore.getState().setAuthenticated(true)
            resolveDelete({ data: { transcriptDeleted: false, transcriptRetainedReason: 'old transcript' } })
        })

        expect(evictSession).toHaveBeenCalled()
        expect(feedbackQueue.getSnapshot()).toHaveLength(0)
    })

    /** 冻结的离场弹层会给自己之外的容器挂 aria-hidden，byRole 查不到 harness 按钮，走 DOM 直查 */
    function getHarnessTrigger(): HTMLElement {
        const btn = [...document.querySelectorAll('button')].find(b => b.textContent === '触发删除')
        if (!btn) throw new Error('harness trigger button not found')
        return btn
    }
})
