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

import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, within, cleanup, fireEvent, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { ConfigProvider } from 'antd'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import type { WorktreeSummary } from '@mobi/shared'
import { SessionContextPopover } from '@/pages/session/SessionContextPopover'
import type { Session, SessionMetadataSummary } from '@/core/data/api/types'
import { feedbackQueue } from '@/core/feedback/feedback'

const { copy, sourceSession } = vi.hoisted(() => ({
    copy: vi.fn().mockResolvedValue(true),
    sourceSession: vi.fn().mockReturnValue({ data: { id: 'parent', metadata: { name: '父会话标题' } } }),
}))
vi.mock('@/core/utils/clipboard', () => ({ copyTextToClipboard: copy }))
vi.mock('@/core/data/hooks/queries/useSession', () => ({ useSession: sourceSession }))
vi.mock('@/core/data/hooks/queries/useWorkspaces', () => ({
    useWorkspaces: () => ({ data: [{ id: 'w1', name: '研发工作区' }] }),
}))
vi.mock('@/core/data/hooks/queries/useSDKMetadata', () => ({
    useSDKMetadata: () => ({ data: { models: [{ value: 'opus', displayName: 'Opus 4.6' }] } }),
}))
vi.mock('@tanstack/react-router', async (importOriginal) => ({
    ...await importOriginal<typeof import('@tanstack/react-router')>(),
    Link: ({ params, children }: { params: { sessionId: string }; children: ReactNode }) => (
        <a href={`/sessions/${params.sessionId}`}>{children}</a>
    ),
}))

// 列表扫描结果按用例注入（真实 hook 会打网络；这里只验弹层呈现与禁用语义）
const worktreeList = vi.hoisted(() => ({ data: undefined as WorktreeSummary[] | undefined }))
vi.mock('@/core/data/hooks/queries/useWorktrees', () => ({
    useWorktrees: () => ({ data: worktreeList.data })
}))

// mock i18next：直接用翻译键断言
vi.mock('react-i18next', () => ({
    initReactI18next: { type: '3rdParty', init: () => {} },
    useTranslation: () => ({ t: (key: string) => key }),
}))

// 合回 Modal 内的动作 hook 需要 QueryClient（即使弹层未打开也已挂载）
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
        <ConfigProvider>{children}</ConfigProvider>
    </QueryClientProvider>
)

function renderContext(metadata: SessionMetadataSummary | null, props: Partial<Session> = {}, compact = false, onCompact?: () => void) {
    const session = { id: 's1', active: true, running: false, metadata, ...props } as Session
    return render(<SessionContextPopover session={session} displayName="会话标题" compact={compact} {...(onCompact && { onCompact })}><span>头像</span></SessionContextPopover>, { wrapper })
}

function openPopover() {
    fireEvent.click(screen.getByRole('button', { name: 'session.details.title' }))
}

function getPopover() {
    return screen.getByRole('dialog')
}

describe('SessionContextPopover 会话信息', () => {
    afterEach(cleanup)

    it('名片可以纵向滚动，但不显示滚动条', () => {
        renderContext(null)
        openPopover()
        const panel = getPopover()
        expect(getComputedStyle(panel).overflowY).toBe('auto')
        expect(getComputedStyle(panel).scrollbarWidth).toBe('none')
    })

    it('没有目录元数据也可从头像查看会话身份并复制会话链接', async () => {
        renderContext(null)
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
        openPopover()
        const panel = within(getPopover())
        expect(panel.getByRole('heading', { name: '会话标题' })).toBeInTheDocument()
        expect(panel.queryByText('session.details.title')).not.toBeInTheDocument()
        expect(panel.getByText('session.details.status.idle')).toBeInTheDocument()
        expect(panel.queryByText('session.details.environment')).not.toBeInTheDocument()
        const button = panel.getByRole('button', { name: 'session.details.copyLink' })
        const before = feedbackQueue.getSnapshot()
        fireEvent.click(button)
        await waitFor(() => expect(button).toHaveAttribute('data-copy-state', 'copied'))
        expect(copy).toHaveBeenCalledWith(`${window.location.origin}/sessions/s1`, undefined)
        expect(panel.getByText(/session\.details\.copyLink: chat\.copied/)).toBeInTheDocument()
        expect(feedbackQueue.getSnapshot()).toBe(before)

        copy.mockResolvedValueOnce(false)
        fireEvent.click(button)
        await waitFor(() => expect(button).toHaveAttribute('data-copy-state', 'error'))
        expect(panel.getByText(/session\.details\.copyLink: chat\.copyFailed/)).toBeInTheDocument()
        expect(feedbackQueue.getSnapshot()).toBe(before)
    })

    it('紧凑页头的头像和会话标题共用一个名片入口', () => {
        renderContext(null, {}, true)
        const trigger = screen.getByRole('button', { name: /会话标题.*session\.details\.title/ })
        expect(trigger).toHaveAttribute('aria-expanded', 'false')
        expect(trigger).toContainElement(screen.getByText('头像'))
        fireEvent.click(within(trigger).getByText('会话标题'))
        expect(trigger).toHaveAttribute('aria-expanded', 'true')
        expect(within(getPopover()).getByRole('heading', { name: '会话标题' })).toBeInTheDocument()
    })

    it('移动标题只展示标题和末尾用量环，工作区留在名片', () => {
        const onCompact = vi.fn()
        renderContext({ path: '/p', host: 'localhost', gitBranch: 'topic/demo' }, {
            workspaceId: 'w1', runtimeState: { contextUsage: { totalTokens: 65000, maxTokens: 100000, percentage: 65 } },
        }, true, onCompact)
        const trigger = screen.getByRole('button', { name: /会话标题.*session\.details\.title/ })
        expect(screen.getAllByRole('button')).toEqual([trigger])
        expect(within(trigger).queryByText('研发工作区')).not.toBeInTheDocument()
        expect(trigger).toHaveAccessibleDescription(/65%/)
        expect(screen.queryByText('topic/demo')).not.toBeInTheDocument()
        const ring = trigger.querySelector('svg[data-tone]')!
        expect(trigger.lastElementChild).toBe(ring)
        fireEvent.click(ring)
        const panel = within(getPopover())
        expect(panel.getByText('研发工作区')).toBeInTheDocument()
        expect(panel.getByText('topic/demo')).toBeInTheDocument()
        expect(panel.getByText('session.contextUsage.used')).toBeInTheDocument()
        fireEvent.click(panel.getByRole('button', { name: 'session.contextUsage.compact' }))
        expect(onCompact).toHaveBeenCalledOnce()
        expect(trigger).toHaveAttribute('aria-expanded', 'false')
    })

    it.each(['running', 'archived'] as const)('移动名片在 %s 状态下不执行压缩', (state) => {
        const onCompact = vi.fn()
        renderContext(null, {
            ...(state === 'running' ? { running: true } : { status: 'archived' }),
            runtimeState: { contextUsage: { totalTokens: 80000, maxTokens: 100000, percentage: 80 } },
        }, true, onCompact)
        fireEvent.click(screen.getByRole('button', { name: /会话标题.*session\.details\.title/ }))
        const panel = within(getPopover())
        expect(panel.getByText('session.contextUsage.used')).toBeInTheDocument()
        const button = panel.queryByRole('button', { name: 'session.contextUsage.compact' })
        if (state === 'running') expect(button).toBeDisabled()
        else expect(button).not.toBeInTheDocument()
        expect(onCompact).not.toHaveBeenCalled()
    })

    it('桌面页头的标题不属于头像按钮', () => {
        renderContext(null)
        const trigger = screen.getByRole('button', { name: 'session.details.title' })
        expect(trigger).not.toContainElement(screen.getByText('会话标题'))
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })

    it('待确认优先于运行中，并回显工作区、模型、档位和权限', () => {
        renderContext({ path: '/home/user/project', host: 'localhost', gitBranch: 'main' }, {
            workspaceId: 'w1', running: true, permissionMode: 'plan',
            runtimeState: { model: 'opus', effort: 'high' },
            agentState: { requests: { ask: { tool: 'AskUserQuestion', arguments: {} } } },
        })
        openPopover()
        const panel = within(getPopover())
        expect(panel.getByText('session.details.status.awaiting')).toBeInTheDocument()
        expect(panel.queryByText('session.details.status.running')).not.toBeInTheDocument()
        expect(panel.getByText('研发工作区')).toBeInTheDocument()
        expect(panel.getByText('Opus 4.6')).toBeInTheDocument()
        expect(panel.getByText('composer.effortLevels.high')).toBeInTheDocument()
        expect(panel.getByText('composer.permissionModes.plan')).toBeInTheDocument()
    })

    it.each(['dormant', 'archived'] as const)('保留状态 %s 不被旧运行信号覆盖', (status) => {
        renderContext(null, { status, running: true })
        openPopover()
        expect(within(getPopover()).getByText(`session.details.status.${status}`)).toBeInTheDocument()
    })

    it.each([
        { forkedFrom: { sessionId: 'parent' } },
        { forkFrom: { parentSessionId: 'parent', parentNativeId: 'native', anchorNativeId: 'anchor' } },
    ])('活跃分叉和待激活分叉均链接到原会话', (source) => {
        renderContext({ path: '/home/user/project', host: 'localhost', ...source })
        openPopover()
        expect(within(getPopover()).getByRole('link', { name: '父会话标题' })).toHaveAttribute('href', '/sessions/parent')
    })

    it('非 Git 会话只显示工作目录，收起后不留信息条', async () => {
        renderContext({ path: '/home/user/project', host: 'localhost' })
        expect(screen.queryByText('/home/user/project')).not.toBeInTheDocument()
        openPopover()
        const panel = getPopover()
        expect(within(panel).getByText('/home/user/project')).toBeInTheDocument()
        expect(within(panel).queryByText('settings.worktrees.columns.branch')).not.toBeInTheDocument()
        openPopover()
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })

    it('工作树与会话当前目录和分支不同时，保留两组值', () => {
        renderContext({
            path: '/home/user/project',
            host: 'localhost',
            gitBranch: 'main',
            worktree: {
                basePath: '/home/user/main-repo',
                worktreePath: '/home/user/main-repo-worktrees/feat-a',
                branch: 'feature/auth',
                name: 'auth-worktree',
            },
        })
        openPopover()
        const panel = within(getPopover())
        expect(panel.getByText('main')).toBeInTheDocument()
        expect(panel.getByText('/home/user/project')).toBeInTheDocument()
        expect(panel.getByText('feature/auth')).toBeInTheDocument()
        expect(panel.getByText('/home/user/main-repo-worktrees/feat-a')).toBeInTheDocument()
    })
})

const WORKTREE_META = {
    path: '/home/user/main-repo-worktrees/feat-a',
    host: 'localhost',
    gitBranch: 'mobi/feat-a',
    worktree: {
        basePath: '/home/user/main-repo',
        branch: 'mobi/feat-a',
        name: 'feat-a',
        worktreePath: '/home/user/main-repo-worktrees/feat-a'
    }
} as SessionMetadataSummary

const SUMMARY: WorktreeSummary = {
    name: 'feat-a',
    branch: 'mobi/feat-a',
    worktreePath: '/home/user/main-repo-worktrees/feat-a',
    repoRoot: '/home/user/main-repo',
    repoBranch: 'main',
    sessionId: 's1',
    state: 'dirty',
    dirtyFileCount: 2,
    sizeBytes: 100
}

describe('SessionContextPopover 工作树信息与合回入口', () => {
    afterEach(() => {
        cleanup()
        worktreeList.data = undefined
    })

    it('点头像展示工作树状态，重复的目录和分支只显示一次', async () => {
        worktreeList.data = [SUMMARY]
        renderContext(WORKTREE_META)
        openPopover()

        expect(await screen.findByText('session.worktree.title')).toBeInTheDocument()
        const panel = within(getPopover())
        expect(panel.getByText('/home/user/main-repo-worktrees/feat-a')).toBeInTheDocument()
        expect(panel.getByText('mobi/feat-a')).toBeInTheDocument()
        expect(panel.getByText('settings.worktrees.dirtyFiles')).toBeInTheDocument()
        expect(panel.getByText('settings.worktrees.state.dirty')).toBeInTheDocument()
        const merge = panel.getByRole('button', { name: 'session.worktree.mergeBack' })
        expect(merge).toBeEnabled()
        fireEvent.click(merge)
        expect(screen.getByRole('button', { name: 'session.details.title' })).toHaveAttribute('aria-expanded', 'false')
        expect(await screen.findByText('settings.worktrees.mergeTitle')).toBeInTheDocument()
    })

    it('运行中：合回禁用并给运行提示', async () => {
        worktreeList.data = [{ ...SUMMARY, state: 'running' }]
        renderContext(WORKTREE_META)
        openPopover()

        expect(await screen.findByText('session.worktree.runningHint')).toBeInTheDocument()
        expect(screen.getByText('session.worktree.mergeBack').closest('button')).toBeDisabled()
    })

    it('列表未命中（如扫描失败/会话已迁移）：提示不可用并禁用合回', async () => {
        worktreeList.data = []
        renderContext(WORKTREE_META)
        openPopover()

        expect(await screen.findByText('session.worktree.unavailableHint')).toBeInTheDocument()
        expect(screen.getByText('session.worktree.mergeBack').closest('button')).toBeDisabled()
    })

    it('路径归一差异时按 name+branch+repoRoot 兜底命中', async () => {
        // 元数据路径与扫描路径不同（如 /var vs /private/var），但同仓库同名同分支
        worktreeList.data = [{ ...SUMMARY, worktreePath: '/private/var/main-repo-worktrees/feat-a' }]
        renderContext(WORKTREE_META)
        openPopover()

        expect(await screen.findByText('settings.worktrees.state.dirty')).toBeInTheDocument()
        expect(screen.getByText('session.worktree.mergeBack').closest('button')).toBeEnabled()
    })

    it('同名同分支但不同仓库：不兜底命中（避免合回打错工作树）', async () => {
        worktreeList.data = [{ ...SUMMARY, worktreePath: '/private/var/other-repo-worktrees/feat-a', repoRoot: '/home/user/other-repo' }]
        renderContext(WORKTREE_META)
        openPopover()

        expect(await screen.findByText('session.worktree.unavailableHint')).toBeInTheDocument()
        expect(screen.getByText('session.worktree.mergeBack').closest('button')).toBeDisabled()
    })
})
