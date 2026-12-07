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

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'

// Bun jsdom 环境下 navigator.language 未定义，uiStore 初始化需要
vi.hoisted(() => {
    try {
        if (!(globalThis as Record<string, unknown>).navigator || !(navigator as Record<string, unknown>).language) {
            Object.defineProperty(navigator, 'language', { value: 'zh-CN', configurable: true })
        }
    } catch {
        Object.defineProperty(globalThis, 'navigator', {
            value: { language: 'zh-CN', languages: ['zh-CN', 'en'] },
            writable: true,
            configurable: true,
        })
    }
})

import { render } from '@testing-library/react'
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { ConfigProvider } from 'antd'
import { TasksPanel } from '@/features/composer/TasksPanel'
import type { MobiApi } from '@/core/data/api/client'
import type { BackgroundTask } from '@/domain/chat/types'
import type { WorkflowTask } from '@mobi/shared'
import en from '@/core/config/i18n/locales/en.json'

const { status: workflowStatuses, feedback: workflowFeedback, ...workflowLabels } = en.chat.workflowTask
const workflowTranslations: Record<string, string> = Object.fromEntries([
    ...Object.entries(workflowLabels),
    ...Object.entries(workflowStatuses).map(([key, text]) => [`status.${key}`, text]),
    ...Object.entries(workflowFeedback).map(([key, text]) => [`feedback.${key}`, text]),
])

// mock i18next
vi.mock('react-i18next', () => ({
    initReactI18next: { type: '3rdParty', init: vi.fn() },
    useTranslation: () => ({
        t: (key: string, options?: { name?: string }) => {
            const map: Record<string, string> = {
                'chat.runningTasks.panelTitle': 'Running Tasks',
                'chat.team.panelTitle': 'Team',
                'chat.clearState.runningTasks': '清理运行中任务？',
                'chat.clearState.runningTasksAndTeam': '清理运行中任务与团队状态？',
                'chat.clearState.teamState': '清理团队状态？',
                'chat.clearState.label': '清理',
                'chat.clearState.confirm': '确认清理',
                'chat.clearState.cancel': '取消',
            }
            const workflowEntry = key.startsWith('chat.workflowTask.')
                ? workflowTranslations[key.slice('chat.workflowTask.'.length)]
                : undefined
            return (workflowEntry ?? map[key] ?? key).replace('{{name}}', options?.name ?? '')
        },
    }),
}))

// mock PixelAvatar，jsdom 不支持 canvas
vi.mock('@/ui/pixel-avatar/PixelAvatar', () => ({
    PixelAvatar: () => null,
}))

const mockApi = {
    sessions: {
        stopTask: vi.fn(),
    },
} as unknown as MobiApi

const wrapper = ({ children }: { children: React.ReactNode }) => (
    <ConfigProvider>{children}</ConfigProvider>
)

// jsdom 没有 ResizeObserver
beforeAll(() => {
    vi.stubGlobal('ResizeObserver', class {
        observe() {}
        unobserve() {}
        disconnect() {}
    })
})

// vitest 未开 globals，渲染型测试需显式 cleanup
afterEach(() => {
    cleanup()
})

async function loadStores() {
    const { useForegroundTasksStore } = await import('@/core/data/stores/foregroundTasksStore')
    const { useBackgroundTasksStore } = await import('@/core/data/stores/backgroundTasksStore')
    const { useChatBlocksByIdStore } = await import('@/core/data/stores/chatBlocksByIdStore')
    const { useTeamAgentsStore } = await import('@/core/data/stores/teamAgentsStore')
    return { useForegroundTasksStore, useBackgroundTasksStore, useChatBlocksByIdStore, useTeamAgentsStore }
}

function makeFgTask(toolUseId: string, description = '前台研究') {
    return { toolUseId, description, subagentType: 'Explore', startedAt: Date.now() }
}

function makeAgentBlock(id: string) {
    return {
        kind: 'tool-call' as const,
        id,
        localId: null,
        createdAt: Date.now(),
        tool: {
            id,
            name: 'Task',
            state: 'running' as const,
            input: { subagent_type: 'Explore', description: '前台研究' },
            createdAt: Date.now(),
            startedAt: Date.now(),
            completedAt: null,
            description: null,
        },
        children: [],
    }
}

function makeBgTask(taskId: string, overrides: Partial<BackgroundTask> = {}) {
    return {
        taskId,
        toolUseId: 'toolu-1',
        toolName: 'Agent',
        description: '后台研究',
        status: 'running' as const,
        isBackground: true,
        startedAt: Date.now(),
        ...overrides,
    }
}

describe('TasksPanel', () => {
    afterEach(() => {
        // zustand store 是模块级单例，跨用例清场防串染
    })

    it('无前台任务和后台任务时返回 null', async () => {
        const { container } = render(
            <TasksPanel sessionId="test-session" api={mockApi} onOpenToolUseId={() => {}} onClear={async () => {}} />,
            { wrapper }
        )
        expect(container.innerHTML).toBe('')
    })

    it('有前台任务（DB 清单）时渲染卡片', async () => {
        const { useForegroundTasksStore } = await loadStores()
        useForegroundTasksStore.getState().set('test-session', [makeFgTask('fg-1')])

        const { container } = render(
            <TasksPanel sessionId="test-session" api={mockApi} onOpenToolUseId={() => {}} onClear={async () => {}} />,
            { wrapper }
        )
        expect(container.innerHTML).not.toBe('')
        expect(container.textContent).toContain('Running Tasks')
        expect(container.textContent).toContain('前台研究')
    })

    it('前台任务详情 block 未加载（消息空窗）时卡片仍渲染', async () => {
        // 纯 DB 单源的核心价值：展示不依赖消息到达性（foreground-tasks spec D2）
        const { useForegroundTasksStore } = await loadStores()
        useForegroundTasksStore.getState().set('test-session', [makeFgTask('fg-missing')])

        const { container } = render(
            <TasksPanel sessionId="test-session" api={mockApi} onOpenToolUseId={() => {}} onClear={async () => {}} />,
            { wrapper }
        )
        expect(container.textContent).toContain('前台研究')
    })

    it('有后台任务时渲染卡片并显示闪电图标', async () => {
        const { useBackgroundTasksStore } = await loadStores()
        useBackgroundTasksStore.getState().setTasks('test-session', [makeBgTask('bt-1')])

        const { container } = render(
            <TasksPanel sessionId="test-session" api={mockApi} onOpenToolUseId={() => {}} onClear={async () => {}} />,
            { wrapper }
        )
        expect(container.innerHTML).not.toBe('')
        expect(container.textContent).toContain('后台研究')
    })

    it('后台任务 description 为空串时显示兜底文案（超时转后台补建条目）', async () => {
        const { useBackgroundTasksStore } = await loadStores()
        useBackgroundTasksStore.getState().setTasks('test-session', [makeBgTask('bt-empty', { description: '' })])

        const { container } = render(
            <TasksPanel sessionId="test-session" api={mockApi} onOpenToolUseId={() => {}} onClear={async () => {}} />,
            { wrapper }
        )
        expect(container.textContent).toContain('Background task')
    })

    it('前台任务与后台任务合并渲染在同一面板', async () => {
        const { useForegroundTasksStore, useBackgroundTasksStore } = await loadStores()
        useForegroundTasksStore.getState().set('test-session', [makeFgTask('fg-1')])
        useBackgroundTasksStore.getState().setTasks('test-session', [makeBgTask('bt-1', { description: '后台研究' })])

        const { container } = render(
            <TasksPanel sessionId="test-session" api={mockApi} onOpenToolUseId={() => {}} onClear={async () => {}} />,
            { wrapper }
        )
        expect(container.textContent).toContain('前台研究')
        expect(container.textContent).toContain('后台研究')
        // 计数徽标显示 2
        expect(container.textContent).toContain('2')
    })

    it('点击前台任务把 toolUseId 交给调用方（解析与守卫由 useToolDetailDrawer 承担）', async () => {
        const { useForegroundTasksStore } = await loadStores()
        useForegroundTasksStore.getState().set('test-session', [makeFgTask('agent-1')])

        const onOpenToolUseId = vi.fn()
        render(
            <TasksPanel sessionId="test-session" api={mockApi} onOpenToolUseId={onOpenToolUseId} onClear={async () => {}} />,
            { wrapper }
        )
        const card = document.querySelector('[data-testid="agent-card-agent-1"]') as HTMLElement
        expect(card).toBeTruthy()
        card.click()
        expect(onOpenToolUseId).toHaveBeenCalledWith('agent-1')
    })
})

describe('TasksPanel 后台任务点击（批次 B，spec D5）', () => {
    afterEach(cleanup)

    it('toolUseId 非空时点击回调携带 toolUseId', async () => {
        const { useBackgroundTasksStore } = await loadStores()
        useBackgroundTasksStore.getState().setTasks('test-session', [
            makeBgTask('bt-1', { toolUseId: 'tu-1' }),
        ])

        const onOpenToolUseId = vi.fn()
        render(
            <TasksPanel sessionId="test-session" api={mockApi} onOpenToolUseId={onOpenToolUseId} onClear={async () => {}} />,
            { wrapper }
        )
        fireEvent.click(screen.getByText('后台研究'))
        expect(onOpenToolUseId).toHaveBeenCalledWith('tu-1')
    })

    it('toolUseId 为 null 时点击不回调，且卡片不可点（cursor 非 pointer）', async () => {
        const { useBackgroundTasksStore } = await loadStores()
        useBackgroundTasksStore.getState().setTasks('test-session', [
            makeBgTask('bt-2', { toolUseId: null }),
        ])

        const onOpenToolUseId = vi.fn()
        render(
            <TasksPanel sessionId="test-session" api={mockApi} onOpenToolUseId={onOpenToolUseId} onClear={async () => {}} />,
            { wrapper }
        )
        fireEvent.click(screen.getByText('后台研究'))
        // 行为层断言：不设任何禁用 prop 也要成立——守卫由 BackgroundTaskCard 内聚
        expect(onOpenToolUseId).not.toHaveBeenCalled()
        // 不可点卡与可点卡 cursor 行为不同（非 pointer）
        const disabledCard = document.querySelector('[data-testid="bg-task-card-bt-2"]') as HTMLElement
        expect(disabledCard).toBeTruthy()
        expect(disabledCard.style.cursor).not.toBe('pointer')
    })

    it('可点卡（toolUseId 非空）cursor 为 pointer，与禁用卡行为区分', async () => {
        const { useBackgroundTasksStore } = await loadStores()
        useBackgroundTasksStore.getState().setTasks('test-session', [
            makeBgTask('bt-ok', { toolUseId: 'tu-ok' }),
        ])

        render(
            <TasksPanel sessionId="test-session" api={mockApi} onOpenToolUseId={() => {}} onClear={async () => {}} />,
            { wrapper }
        )
        const card = document.querySelector('[data-testid="bg-task-card-bt-ok"]') as HTMLElement
        expect(card).toBeTruthy()
        expect(card.style.cursor).toBe('pointer')
    })
})

describe('TasksPanel Workflow', () => {
    const sessionId = 'workflow-test-session'
    const taskId = 'workflow-task'
    const runId = 'workflow-run'
    const progress: NonNullable<WorkflowTask['progress']> = {
        phases: [{ index: 0, title: 'Collect' }, { index: 1, title: 'Review' }],
        agents: [
            { index: 0, label: 'Collector', phaseIndex: 0, agentId: 'collector', status: 'running' },
            { index: 1, label: 'Reviewer', phaseIndex: 1, agentId: 'reviewer', status: 'queued' },
            { index: 2, label: 'Reporter', phaseIndex: 42, status: 'unknown' },
        ],
    }
    const stopTask = vi.fn<MobiApi['sessions']['stopTask']>()
    const onOpenToolUseId = vi.fn()
    const panel = () => (
        <TasksPanel sessionId={sessionId} api={{ ...mockApi, sessions: { ...mockApi.sessions, stopTask } }}
            onOpenToolUseId={onOpenToolUseId} onClear={async () => {}} />
    )
    const makeWorkflow = () => ({
        ...makeBgTask(taskId),
        toolName: 'Workflow' as const,
        workflow: { name: 'Release checks', runId, progress: { ...progress, agents: [...progress.agents] } },
    })
    const rootStop = () => screen.getByRole('button', { name: 'Stop workflow: Release checks' })
    const childStop = () => screen.getByRole('button', { name: 'Stop agent: Collector' })
    const expand = () => fireEvent.click(screen.getByRole('button', { name: 'Release checks' }))
    const confirm = () => fireEvent.click(screen.getByRole('button', { name: 'Confirm stop' }))
    async function publish(tasks: BackgroundTask[]) {
        const { useBackgroundTasksStore } = await loadStores()
        act(() => useBackgroundTasksStore.getState().setTasks(sessionId, tasks))
    }

    beforeEach(() => {
        stopTask.mockReset()
        onOpenToolUseId.mockClear()
    })

    afterEach(async () => {
        await publish([])
        vi.useRealTimers()
    })

    it('只计一个顶层任务；展开后按阶段展示子项，也保留无法归组的子项', async () => {
        await publish([makeWorkflow()])
        render(panel(), { wrapper })
        expect(screen.getByText('1', { exact: true })).toBeInTheDocument()
        const disclosure = screen.getByRole('button', { name: 'Release checks' })
        expect(disclosure).toHaveAttribute('aria-expanded', 'false')
        expect(screen.queryByText('Collector')).not.toBeInTheDocument()
        disclosure.focus()
        expand()
        expect(disclosure).toHaveFocus()
        expect(disclosure).toHaveAttribute('aria-expanded', 'true')
        expect(within(screen.getByRole('group', { name: 'Collect' })).getByText('Collector')).toBeVisible()
        expect(within(screen.getByRole('group', { name: 'Review' })).getByText('Reviewer')).toBeVisible()
        expect(screen.getByText('Reporter')).toBeVisible()
        expect(screen.getByText('1', { exact: true })).toBeInTheDocument()
        expect(onOpenToolUseId).not.toHaveBeenCalled()
        expand()
        expect(screen.queryByText('Collector')).not.toBeInTheDocument()
    })

    it('缺少进度时只提供根停止；缺 runId 时不降级成普通停止请求', async () => {
        const task = makeWorkflow()
        await publish([{ ...task, workflow: { name: 'Release checks', runId } }])
        render(panel(), { wrapper })
        expect(rootStop()).toBeEnabled()
        expect(screen.queryByRole('button', { name: 'Release checks' })).not.toBeInTheDocument()
        await publish([{ ...task, workflow: { name: 'Release checks', progress: task.workflow.progress } }])
        expand()
        expect(screen.getByText('Collector')).toBeVisible()
        expect(screen.queryByRole('button', { name: /^(Stop workflow|Stop agent):/ })).not.toBeInTheDocument()
        expect(stopTask).not.toHaveBeenCalled()
    })

    it('子停止要求根和子都在运行，且标识存在并在整次运行中唯一', async () => {
        const task = makeWorkflow()
        task.workflow.progress = {
            phases: progress.phases,
            agents: [
                ...progress.agents,
                { index: 3, label: 'Duplicate', agentId: 'collector', status: 'completed' },
                { index: 4, label: 'No ID', agentId: '', status: 'running' },
            ],
        }
        await publish([task])
        render(panel(), { wrapper })
        expand()
        expect(screen.queryByRole('button', { name: /^Stop agent:/ })).not.toBeInTheDocument()
        await publish([{ ...makeWorkflow(), status: 'completed' }])
        expect(screen.getByText('Collector')).toBeVisible()
        expect(screen.queryByRole('button', { name: /^(Stop workflow|Stop agent):/ })).not.toBeInTheDocument()
    })

    it('分别请求子与根停止；HTTP 受理不改运行态，运行时事件先到也不会被晚响应覆盖', async () => {
        let acknowledgeChild!: (value: Awaited<ReturnType<MobiApi['sessions']['stopTask']>>) => void
        stopTask.mockReturnValueOnce(new Promise(resolve => { acknowledgeChild = resolve }))
        stopTask.mockResolvedValue({} as Awaited<ReturnType<MobiApi['sessions']['stopTask']>>)
        const task = makeWorkflow()
        await publish([task])
        render(panel(), { wrapper })
        expand()
        fireEvent.click(childStop())
        expect(stopTask).not.toHaveBeenCalled()
        expect(screen.getByRole('button', { name: 'Confirm stop' })).toHaveFocus()
        fireEvent.keyDown(screen.getByRole('button', { name: 'Confirm stop' }), { key: 'Escape' })
        expect(childStop()).toHaveFocus()
        expect(stopTask).not.toHaveBeenCalled()
        fireEvent.click(childStop())
        confirm()
        expect(stopTask).toHaveBeenNthCalledWith(1, sessionId, taskId, { runId, agentId: 'collector' })
        expect(childStop()).toHaveAttribute('aria-disabled', 'true')
        expect(rootStop()).not.toHaveAttribute('aria-disabled', 'true')
        fireEvent.click(rootStop())
        await act(async () => { confirm() })
        expect(stopTask).toHaveBeenNthCalledWith(2, sessionId, taskId, { runId })
        expect(screen.getByText('Stop requested; waiting for update')).toBeVisible()
        expect(screen.getAllByText('Running')).toHaveLength(2)
        expect(screen.queryByText('Stopped')).not.toBeInTheDocument()

        const next = {
            ...task,
            workflow: { ...task.workflow, progress: { ...task.workflow.progress, agents: task.workflow.progress.agents.map(agent =>
                agent.index === 0 ? { ...agent, status: 'stopped' as const } : agent) } },
        }
        await publish([next])
        await act(async () => { acknowledgeChild({} as Awaited<ReturnType<MobiApi['sessions']['stopTask']>>) })
        expect(screen.getByText('Stopped')).toBeVisible()
        expect(screen.queryByText('Sending stop request…')).not.toBeInTheDocument()
        expect(rootStop()).toHaveAttribute('aria-disabled', 'true')
        await publish([{ ...next, status: 'completed' }])
        expect(screen.getByText('Completed')).toBeVisible()
        expect(screen.queryByText('Stop requested; waiting for update')).not.toBeInTheDocument()
    })

    it('子项进度暂时缺失不代表停止；同一运行的进度恢复后仍等待确认', async () => {
        stopTask.mockResolvedValue({} as Awaited<ReturnType<MobiApi['sessions']['stopTask']>>)
        const task = makeWorkflow()
        await publish([task])
        render(panel(), { wrapper })
        expand()
        fireEvent.click(childStop())
        await act(async () => { confirm() })
        await publish([{ ...task, workflow: { name: task.workflow.name, runId } }])
        expect(screen.queryByRole('button', { name: /^Stop agent:/ })).not.toBeInTheDocument()
        await publish([task])
        expect(childStop()).toHaveAttribute('aria-disabled', 'true')
        expect(screen.getByText('Stop requested; waiting for update')).toBeVisible()
        expect(screen.queryByText('Stopped')).not.toBeInTheDocument()
    })

    it('同一任务切换 runId 后不会发出此前准备的停止请求', async () => {
        stopTask.mockResolvedValue({} as Awaited<ReturnType<MobiApi['sessions']['stopTask']>>)
        const task = makeWorkflow()
        await publish([task])
        render(panel(), { wrapper })
        fireEvent.click(rootStop())
        expect(screen.getByRole('button', { name: 'Confirm stop' })).toBeVisible()
        await publish([{ ...task, workflow: { ...task.workflow, runId: 'new-run' } }])
        expect(screen.queryByRole('button', { name: 'Confirm stop' })).not.toBeInTheDocument()
        expect(screen.getByRole('group', { name: 'Release checks' })).toHaveFocus()
        expect(stopTask).not.toHaveBeenCalled()
        fireEvent.click(rootStop())
        await act(async () => { confirm() })
        expect(stopTask).toHaveBeenCalledExactlyOnceWith(sessionId, taskId, { runId: 'new-run' })
    })

    it('面板重新打开仍显示等待；无运行时确认时诚实超时并允许重试', async () => {
        vi.useFakeTimers()
        stopTask.mockResolvedValue({} as Awaited<ReturnType<MobiApi['sessions']['stopTask']>>)
        await publish([makeWorkflow()])
        const view = render(panel(), { wrapper })
        fireEvent.click(rootStop())
        await act(async () => { confirm() })
        view.unmount()
        render(panel(), { wrapper })
        expect(screen.getByText('Stop requested; waiting for update')).toBeVisible()
        fireEvent.click(rootStop())
        expect(stopTask).toHaveBeenCalledTimes(1)
        act(() => vi.advanceTimersByTime(10_000))
        expect(screen.getByText('No stop confirmation received')).toBeVisible()
        expect(screen.getByText('Running')).toBeVisible()
        expect(rootStop()).not.toHaveAttribute('aria-disabled', 'true')
        fireEvent.click(rootStop())
        await act(async () => { confirm() })
        expect(stopTask).toHaveBeenCalledTimes(2)
    })

    it('请求失败不伪造终态，显示未确认并可再试', async () => {
        stopTask.mockRejectedValue(new Error('dispatch unavailable'))
        await publish([makeWorkflow()])
        render(panel(), { wrapper })
        fireEvent.click(rootStop())
        await act(async () => { confirm() })
        expect(screen.getByText('Could not confirm the stop request')).toBeVisible()
        expect(screen.getByText('Running')).toBeVisible()
        expect(rootStop()).not.toHaveAttribute('aria-disabled', 'true')
    })
})

describe('TasksPanel 团队成员合并（原 TeamAgentPanel）', () => {
    afterEach(cleanup)

    // zustand store 是模块级单例：前置用例遗留的前台/后台任务会串染本组用例
    async function resetStores() {
        const { useForegroundTasksStore, useBackgroundTasksStore, useTeamAgentsStore } = await loadStores()
        useForegroundTasksStore.getState().set('test-session', [])
        useBackgroundTasksStore.getState().setTasks('test-session', [])
        useTeamAgentsStore.getState().clearSession('test-session')
    }

    beforeEach(resetStores)

    it('仅有团队成员时显示团队标题与成员卡片', async () => {
        const { useTeamAgentsStore } = await loadStores()
        useTeamAgentsStore.getState().setTeamState(
            'test-session',
            [{ name: 'Alice', status: 'active' }],
            'Alpha',
        )

        const { container } = render(
            <TasksPanel sessionId="test-session" api={mockApi} onOpenToolUseId={() => {}} onClear={async () => {}} />,
            { wrapper }
        )
        expect(container.textContent).toContain('Team: Alpha')
        expect(container.textContent).toContain('Alice')
        // 计数徽标显示 1
        expect(container.textContent).toContain('1')

        useTeamAgentsStore.getState().clearSession('test-session')
    })

    it('任务与团队成员合并进同一块面板：标题取任务标题、计数合并', async () => {
        const { useForegroundTasksStore, useTeamAgentsStore } = await loadStores()
        useForegroundTasksStore.getState().set('test-session', [makeFgTask('fg-1')])
        useTeamAgentsStore.getState().setTeamState(
            'test-session',
            [{ name: 'Alice', status: 'active' }],
            'Alpha',
        )

        const { container } = render(
            <TasksPanel sessionId="test-session" api={mockApi} onOpenToolUseId={() => {}} onClear={async () => {}} />,
            { wrapper }
        )
        expect(container.textContent).toContain('Running Tasks')
        expect(container.textContent).toContain('前台研究')
        expect(container.textContent).toContain('Alice')
        // 计数徽标显示 2
        expect(container.textContent).toContain('2')

        useTeamAgentsStore.getState().clearSession('test-session')
    })

    it('无 teamName 时不展示团队成员（守卫与合并前一致）', async () => {
        const { useTeamAgentsStore } = await loadStores()
        useTeamAgentsStore.getState().setTeamState(
            'test-session',
            [{ name: 'Alice', status: 'active' }],
            null,
        )

        const { container } = render(
            <TasksPanel sessionId="test-session" api={mockApi} onOpenToolUseId={() => {}} onClear={async () => {}} />,
            { wrapper }
        )
        expect(container.innerHTML).toBe('')

        useTeamAgentsStore.getState().clearSession('test-session')
    })
})

describe('TasksPanel flat 模式（气泡 Popover 详情）', () => {
    afterEach(cleanup)

    it('不限高、直接平铺全部卡片', async () => {
        const { useForegroundTasksStore, useBackgroundTasksStore, useTeamAgentsStore } = await loadStores()
        useForegroundTasksStore.getState().set('test-session', [makeFgTask('fg-1')])
        useBackgroundTasksStore.getState().setTasks('test-session', [makeBgTask('bt-1')])
        useTeamAgentsStore.getState().clearSession('test-session')

        const { container } = render(
            <TasksPanel
                sessionId="test-session"
                api={mockApi}
                onOpenToolUseId={() => {}}
                onClear={async () => {}}
            />,
            { wrapper },
        )

        expect(container.textContent).toContain('前台研究')
        expect(container.textContent).toContain('后台研究')

        useForegroundTasksStore.getState().set('test-session', [])
        useBackgroundTasksStore.getState().setTasks('test-session', [])
    })

    it('任务与团队并存时清理确认文案说明组合范围', async () => {
        const { useForegroundTasksStore, useTeamAgentsStore } = await loadStores()
        useForegroundTasksStore.getState().set('test-session', [makeFgTask('fg-1')])
        useTeamAgentsStore.getState().setTeamState(
            'test-session',
            [{ name: 'Alice', status: 'running' }],
            '发布核对',
        )

        render(
            <TasksPanel
                sessionId="test-session"
                api={mockApi}
                onOpenToolUseId={() => {}}
                onClear={async () => {}}
            />,
            { wrapper },
        )

        fireEvent.click(screen.getByLabelText('清理'))
        expect(await screen.findByText('清理运行中任务与团队状态？')).toBeInTheDocument()

        useForegroundTasksStore.getState().set('test-session', [])
        useTeamAgentsStore.getState().clearSession('test-session')
    })
})
