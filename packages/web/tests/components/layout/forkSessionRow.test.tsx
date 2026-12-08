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
 * fork 会话行测试（fork-session spec §4.3）：
 * 待激活/错误态徽标（标题由 hub 落库 metadata.name，web 不拼接、不发 parent 查询）、
 * 待激活行可删除（deleteSession active 守卫的 web 侧呈现：fork 行未激活不算 active）。
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, screen, cleanup, fireEvent } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterContextProvider } from '@tanstack/react-router'
import { makeSessionRouter } from '../../helpers/makeSessionRouter'
import type { Session } from '@/core/data/api/types'

// i18n mock：fork 徽标相关 key 做真实插值，其余透传 key（对齐既有测试惯例）
vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-i18next')>()
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string) => {
                if (key === 'session.fork.pendingBadge') return '待激活'
                if (key === 'session.fork.errorBadge') return '激活失败'
                if (key === 'session.fork.errorReason.anchorInvalidated') return '父会话已回退，分叉点失效'
                if (key === 'session.fork.errorReason.unknown') return '分叉激活失败'
                return key
            },
        }),
    }
})

// ============ useMobiApi mock（必须返回稳定引用，否则 effect 无限循环 OOM——工作区已知坑） ============

const sessionsGet = vi.hoisted(() => vi.fn())
const mockApi = {
    sessions: { get: sessionsGet },
    visibility: { report: vi.fn().mockResolvedValue(undefined) },
}
vi.mock('@/core/data/api/client', () => ({
    useMobiApi: () => mockApi,
}))

import { resolveForkSessionState, resolveForkErrorText } from '@/features/layout/forkSessionLabel'
import { SessionRow } from '@/features/layout/SessionRow'
import { MobileSessionItem } from '@/features/layout/MobileSessionItem'

afterEach(cleanup)

beforeEach(() => {
    // mock 调用历史跨用例共享（模块级 vi.fn），逐用例清空保证「未发起查询」断言干净
    sessionsGet.mockClear()
})

const tStub = (key: string) =>
    key === 'session.fork.errorReason.anchorInvalidated' ? '父会话已回退，分叉点失效' : key

function makeSession(overrides: Partial<Session> = {}): Session {
    return {
        id: 'fork-1',
        namespace: 'ns',
        seq: 1,
        createdAt: 1,
        updatedAt: 1,
        active: false,
        activeAt: 1,
        metadata: {
            path: '/tmp/p',
            host: 'h',
            // hub 建行时落库的冻结标题（web 不拼接）
            name: '父会话 · 分叉',
            forkFrom: { parentSessionId: 'parent-1', parentNativeId: 'pn-1', anchorNativeId: 'an-1' },
        },
        metadataVersion: 1,
        agentState: null,
        agentStateVersion: 1,
        running: false,
        runningAt: 1,
        ...overrides,
    } as Session
}

function renderRow(ui: React.ReactElement) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const router = makeSessionRouter()
    return {
        ...render(ui, {
            wrapper: ({ children }) => (
                <QueryClientProvider client={queryClient}>
                    <RouterContextProvider router={router}>{children}</RouterContextProvider>
                </QueryClientProvider>
            ),
        }),
        router,
    }
}

describe('resolveForkSessionState（纯函数）', () => {
    it('非 fork 行：无徽标状态', () => {
        const state = resolveForkSessionState(makeSession({ metadata: { path: '/p', host: 'h' } }), tStub)
        expect(state).toMatchObject({ isPendingActivation: false, isActivationFailed: false, errorText: null })
    })

    it('forkFrom 在场 → 待激活；forkError 在场 → 错误态并映射文案', () => {
        const pending = resolveForkSessionState(makeSession(), tStub)
        expect(pending).toMatchObject({ isPendingActivation: true, isActivationFailed: false, errorText: null })

        const failed = resolveForkSessionState(makeSession({
            metadata: {
                path: '/p', host: 'h',
                forkFrom: { parentSessionId: 'parent-1', parentNativeId: 'pn', anchorNativeId: 'an' },
                forkError: { code: 'anchor-invalidated', at: 1 },
            },
        }) as Session, tStub)
        expect(failed).toMatchObject({ isPendingActivation: false, isActivationFailed: true })
        expect(failed.errorText).toBe('父会话已回退，分叉点失效')

        // 未知 code 回退通用文案
        const text = resolveForkErrorText({ code: 'some-future-code', at: 1 }, tStub)
        expect(text).toBe('session.fork.errorReason.unknown')
    })

    it('已激活行（仅 forkedFrom，forkFrom 已清）→ 仍是 fork 行但无待激活/错误徽标', () => {
        const activated = resolveForkSessionState(makeSession({
            metadata: {
                path: '/p', host: 'h',
                forkedFrom: { sessionId: 'parent-1' },
            },
        }) as Session, tStub)
        expect(activated).toMatchObject({ isPendingActivation: false, isActivationFailed: false, errorText: null })
    })
})

describe('SessionRow fork 行', () => {
    const baseProps = {
        active: false,
        isRenaming: false,
        renameValue: '',
        onRenameValueChange: vi.fn(),
        onRenameConfirm: vi.fn(),
        onRenameCancel: vi.fn(),
        onRenameLoading: false,
        onClick: vi.fn(),
        onRename: vi.fn(),
        onArchive: vi.fn(),
        onResume: vi.fn(),
        onTogglePin: vi.fn(),
        pinLoading: false,
    }

    it('会话名称是可原生聚焦的链接，更多操作不嵌套在链接里', () => {
        renderRow(<SessionRow {...baseProps} session={makeSession()} active onDormant={vi.fn()} onDelete={vi.fn()} />)
        const link = screen.getByRole('link', { name: '父会话 · 分叉' })
        expect(link).toHaveAttribute('href', '/sessions/fork-1')
        expect(link).toHaveAttribute('aria-current', 'page')
        link.focus()
        expect(link).toHaveFocus()
        expect(link.contains(screen.getByRole('button', { name: 'common.more' }))).toBe(false)
    })

    it('会话链接用相同地址导航，不把点击交给外层整行', () => {
        const onClick = vi.fn()
        const { router } = renderRow(<SessionRow {...baseProps} session={makeSession()} onClick={onClick} />)
        const link = screen.getByRole('link', { name: '父会话 · 分叉' })
        fireEvent.click(link)
        expect(router.history.location.pathname).toBe(link.getAttribute('href'))
        expect(onClick).not.toHaveBeenCalled()
    })

    it('重命名态 ↔ 正常态切换不因 hooks 数量变化崩溃（hooks 必须全部位于早退之前）', () => {
        const { rerender } = renderRow(
            <SessionRow {...baseProps} isRenaming session={makeSession()} onDelete={vi.fn()} />,
        )
        // 进入重命名输入框
        expect(screen.getByPlaceholderText('session.actions.rename')).toBeInTheDocument()
        // 切回正常态：若 hooks 在条件早退之后，分支切换会改变 hooks 数量、React invariant 崩溃
        rerender(<SessionRow {...baseProps} session={makeSession()} onDelete={vi.fn()} />)
        expect(screen.getByText('父会话 · 分叉')).toBeInTheDocument()
    })

    it('待激活行：显示落库标题「〈parent 标题〉 · 分叉」+ 待激活徽标，删除按钮可用，不发 parent 查询', async () => {
        const onDelete = vi.fn()
        renderRow(
            <SessionRow {...baseProps} session={makeSession()} onDelete={onDelete} />,
        )

        expect(await screen.findByText('父会话 · 分叉')).toBeInTheDocument()
        expect(screen.getByTestId('fork-state-badge-pending')).toBeInTheDocument()
        expect(screen.queryByTestId('fork-state-badge-error')).toBeNull()

        // 删除守卫的 web 侧呈现：待激活 fork 行删除入口可用——删除已收进行内「更多」dropdown，
        // 打开菜单后删除项不 disabled、点击触发 onDelete
        // uiarc menu（Radix）在 pointerdown 上展开，非 click——须先补 pointerdown
        fireEvent.pointerDown(screen.getByTitle('common.more'), { button: 0 })
        const deleteItem = await screen.findByText('session.actions.delete')
        expect(deleteItem.closest('[role="menuitem"]')).not.toHaveAttribute('aria-disabled', 'true')
        fireEvent.click(deleteItem)
        expect(onDelete).toHaveBeenCalledTimes(1)

        // 标题纯 metadata 落库，无 parent 查询开销
        expect(sessionsGet).not.toHaveBeenCalled()
    })

    it('激活失败行：错误徽标（tooltip 映射文案），无待激活徽标', async () => {
        renderRow(
            <SessionRow
                {...baseProps}
                session={makeSession({
                    metadata: {
                        path: '/p', host: 'h', name: '父会话 · 分叉',
                        forkFrom: { parentSessionId: 'parent-1', parentNativeId: 'pn', anchorNativeId: 'an' },
                        forkError: { code: 'anchor-invalidated', at: 1 },
                    },
                }) as Session}
                onDelete={vi.fn()}
            />,
        )
        expect(await screen.findByTestId('fork-state-badge-error')).toBeInTheDocument()
        expect(screen.queryByTestId('fork-state-badge-pending')).toBeNull()
    })

    it('已激活 fork 行（仅 forkedFrom）：仍显示落库「· 分叉」标题，无徽标', () => {
        renderRow(
            <SessionRow
                {...baseProps}
                session={makeSession({
                    metadata: {
                        path: '/p', host: 'h', name: '父会话 · 分叉',
                        forkedFrom: { sessionId: 'parent-1' },
                    },
                }) as Session}
                onDelete={vi.fn()}
            />,
        )
        expect(screen.getByText('父会话 · 分叉')).toBeInTheDocument()
        expect(screen.queryByTestId(/^fork-state-badge/)).toBeNull()
        expect(sessionsGet).not.toHaveBeenCalled()
    })

    it('非 fork 行：常规命名，无徽标', () => {
        sessionsGet.mockResolvedValue({ data: { session: null } })
        renderRow(
            <SessionRow
                {...baseProps}
                session={makeSession({ id: 'normal-1', metadata: { path: '/p', host: 'h', name: '普通会话' } })}
                onDelete={vi.fn()}
            />,
        )
        expect(screen.getByText('普通会话')).toBeInTheDocument()
        expect(screen.queryByTestId(/^fork-state-badge/)).toBeNull()
        // 非 fork 行不发起 parent 查询
        expect(sessionsGet).not.toHaveBeenCalled()
    })

    it('时间不占行内宽度，悬停会话行后放到 tooltip 里与完整标题一起展示', () => {
        vi.useFakeTimers()
        try {
            const fiveMinsAgo = Date.now() - 5 * 60 * 1000
            renderRow(
                <SessionRow
                    {...baseProps}
                    session={makeSession({
                        id: 'time-1',
                        updatedAt: fiveMinsAgo,
                        metadata: { path: '/p', host: 'h', name: '很长的会话标题用来验证提示' },
                    })}
                    onDelete={vi.fn()}
                />,
            )

            // 行内不再显示相对时间
            expect(screen.queryByText('time.minutesAgo')).toBeNull()

            // 鼠标悬停到会话行并越过 0.5s 延迟 → tooltip 里同时出现标题与时间
            const row = screen.getByText('很长的会话标题用来验证提示').closest('[data-glide-row]') as HTMLElement
            fireEvent.pointerEnter(row, { pointerType: 'mouse' })
            act(() => { vi.advanceTimersByTime(600) })

            const tooltip = screen.getByRole('tooltip')
            expect(tooltip).toHaveTextContent('很长的会话标题用来验证提示')
            expect(tooltip).toHaveTextContent('time.minutesAgo')
        } finally {
            vi.useRealTimers()
        }
    })
})

describe('MobileSessionItem fork 行', () => {
    it('待激活行：落库标题 + 待激活徽标', () => {
        renderRow(
            <MobileSessionItem session={makeSession()} active={false} onClick={vi.fn()} onLongPress={vi.fn()} />,
        )
        expect(screen.getByText('父会话 · 分叉')).toBeInTheDocument()
        expect(screen.getByTestId('fork-state-badge-pending')).toBeInTheDocument()
    })
})
