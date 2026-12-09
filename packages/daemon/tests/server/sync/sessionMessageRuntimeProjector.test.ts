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

import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import type { RuntimeState } from '@mobi/shared/types'

import { Store } from '../../../src/store'
import { BackgroundTaskTracker } from '../../../src/sync/backgroundTaskTracker'
import { SessionMessageRuntimeProjector } from '../../../src/sync/sessionMessageRuntimeProjector'
import { projectWorkflowTasks } from '../../../src/sync/workflowTasks'

function makeSystemContent(subtype: string, extra: Record<string, unknown> = {}): unknown {
    return {
        role: 'agent',
        content: {
            type: 'output',
            data: { type: 'system', subtype, ...extra },
        },
    }
}

function makeAssistantContent(
    blocks: Array<Record<string, unknown>>,
    extra: Record<string, unknown> = {},
): unknown {
    return {
        role: 'agent',
        content: {
            type: 'output',
            data: {
                type: 'assistant',
                ...extra,
                message: { content: blocks },
            },
        },
    }
}

function makeUserContent(blocks: Array<Record<string, unknown>>): unknown {
    return {
        role: 'agent',
        content: {
            type: 'output',
            data: {
                type: 'user',
                message: { content: blocks },
            },
        },
    }
}

describe('SessionMessageRuntimeProjector', () => {
    let store: Store
    let sessionId: string
    let projector: SessionMessageRuntimeProjector

    beforeEach(() => {
        store = new Store(':memory:')
        sessionId = store.sessions.getOrCreateSession(
            'runtime-projector',
            { path: '/tmp/projector' },
            null,
            'default',
        ).id
        projector = new SessionMessageRuntimeProjector(store, new BackgroundTaskTracker(), {
            now: () => 1_750_000_000_000,
        })
    })

    afterEach(() => {
        store.close()
    })

    function project(content: unknown): RuntimeState[] {
        return projector.project({ sessionId, namespace: 'default', content })
    }

    function storedRuntimeState(): RuntimeState | null {
        return store.sessions.getSession(sessionId)?.runtimeState as RuntimeState | null
    }

    test('Agent tool_use 与 tool_result 跨消息配对，并在全部完成后清除 teamState', () => {
        const started = project(makeAssistantContent([
            {
                type: 'tool_use',
                id: 'tu-1',
                name: 'Agent',
                input: { name: 'analyzer', description: '分析任务' },
            },
        ]))

        expect(started).toHaveLength(1)
        expect(started[0]?.teamState?.members?.[0]).toMatchObject({
            name: 'analyzer',
            status: 'running',
            toolUseIds: ['tu-1'],
        })

        const completed = project(makeUserContent([
            { type: 'tool_result', tool_use_id: 'tu-1', content: 'done' },
        ]))

        expect(completed).toHaveLength(1)
        expect(completed[0]?.teamState).toBeUndefined()
        expect(storedRuntimeState()?.teamState).toBeUndefined()
    })

    test('多个 teammate 仅完成其中一个时保留其余运行成员', () => {
        project(makeAssistantContent([
            {
                type: 'tool_use',
                id: 'tu-1',
                name: 'Agent',
                input: { name: 'analyzer', description: '分析' },
            },
            {
                type: 'tool_use',
                id: 'tu-2',
                name: 'Agent',
                input: { name: 'coder', description: '编码' },
            },
        ]))

        const publications = project(makeUserContent([
            { type: 'tool_result', tool_use_id: 'tu-1', content: 'done' },
        ]))

        const members = publications[0]?.teamState?.members
        expect(members?.find(member => member.name === 'analyzer')?.status).toBe('completed')
        expect(members?.find(member => member.name === 'coder')?.status).toBe('running')
    })

    test('background_tasks_changed 先到时，task_started 被识别为后台任务', () => {
        project(makeSystemContent('background_tasks_changed', {
            tasks: [{ task_id: 'bt-1', task_type: 'local_agent', description: '后台研究' }],
        }))

        const publications = project(makeSystemContent('task_started', {
            task_id: 'bt-1',
            task_type: 'local_agent',
            description: '后台研究',
            subagent_type: 'researcher',
        }))

        expect(publications).toHaveLength(1)
        expect(publications[0]?.backgroundTasks?.[0]).toMatchObject({
            taskId: 'bt-1',
            isBackground: true,
            toolName: 'Agent',
            status: 'running',
        })
    })

    test('未被后台集合或 run_in_background 声明的 task_started 不会建立后台任务', () => {
        const publications = project(makeSystemContent('task_started', {
            task_id: 'bt-foreground',
            task_type: 'local_bash',
            description: '前台 Bash',
            tool_use_id: 'toolu-foreground',
        }))

        expect(publications).toEqual([])
        expect(storedRuntimeState()?.backgroundTasks).toBeUndefined()
    })

    test('前台 Bash 超时转后台：补建条目回填 description/toolName/toolUseId', () => {
        // 真实时序：task_started 时 is_backgrounded=false 判前台 → 120s 超时转后台
        // → background_tasks_changed + task_updated（patch 只有 is_backgrounded，无 description）
        project(makeSystemContent('task_started', {
            task_id: 'bt-timeout',
            task_type: 'local_bash',
            description: 'Clone openclaw',
            tool_use_id: 'toolu-clone',
            is_backgrounded: false,
        }))
        expect(storedRuntimeState()?.backgroundTasks).toBeUndefined()

        project(makeSystemContent('background_tasks_changed', {
            tasks: [{ task_id: 'bt-timeout', task_type: 'local_bash', description: 'Clone openclaw' }],
        }))

        const publications = project(makeSystemContent('task_updated', {
            task_id: 'bt-timeout',
            patch: { is_backgrounded: true },
        }))

        expect(publications[0]?.backgroundTasks?.[0]).toMatchObject({
            taskId: 'bt-timeout',
            description: 'Clone openclaw',
            toolName: 'Bash',
            toolUseId: 'toolu-clone',
            status: 'running',
        })
    })

    test('run_in_background 可在缺少 background_tasks_changed 时识别后台任务', () => {
        project(makeAssistantContent([
            {
                type: 'tool_use',
                id: 'toolu-bg',
                name: 'Bash',
                input: { command: 'sleep 60', run_in_background: true },
            },
        ]))

        const publications = project(makeSystemContent('task_started', {
            task_id: 'bt-explicit',
            task_type: 'local_bash',
            description: 'sleep 60',
            tool_use_id: 'toolu-bg',
        }))

        expect(publications[0]?.backgroundTasks?.[0]).toMatchObject({
            taskId: 'bt-explicit',
            isBackground: true,
            toolName: 'Bash',
        })
    })

    test('后台任务结束时先发布终态，再发布清空状态', () => {
        project(makeSystemContent('background_tasks_changed', {
            tasks: [{ task_id: 'bt-1', task_type: 'local_bash', description: '构建' }],
        }))
        project(makeSystemContent('task_started', {
            task_id: 'bt-1',
            task_type: 'local_bash',
            description: '构建',
        }))
        project(makeSystemContent('background_tasks_changed', { tasks: [] }))

        const publications = project(makeSystemContent('task_notification', {
            task_id: 'bt-1',
            status: 'completed',
            summary: '构建完成',
        }))

        expect(publications).toHaveLength(2)
        expect(publications[0]?.backgroundTasks?.[0]).toMatchObject({
            taskId: 'bt-1',
            status: 'completed',
        })
        expect(publications[1]?.backgroundTasks).toBeUndefined()
        expect(storedRuntimeState()?.backgroundTasks).toBeUndefined()
    })

    test('task_notification 早于后台集合移除时仍能收敛为终态', () => {
        project(makeSystemContent('background_tasks_changed', {
            tasks: [{ task_id: 'bt-1', task_type: 'local_bash', description: '构建' }],
        }))
        project(makeSystemContent('task_started', {
            task_id: 'bt-1',
            task_type: 'local_bash',
            description: '构建',
        }))

        const publications = project(makeSystemContent('task_notification', {
            task_id: 'bt-1',
            status: 'completed',
        }))
        project(makeSystemContent('background_tasks_changed', { tasks: [] }))

        expect(publications[0]?.backgroundTasks?.[0]?.status).toBe('completed')
        expect(publications.at(-1)?.backgroundTasks).toBeUndefined()
        expect(storedRuntimeState()?.backgroundTasks).toBeUndefined()
    })

    test('Workflow 一次运行占一条，阶段与子代理进度可跨投影器重连，终态不受旧 run 影响', () => {
        const running = { task_id: 'wf', run_id: '002', task_type: 'local_workflow', description: '审查' }
        const worker = { type: 'workflow_agent', index: 1, label: 'A', phaseIndex: 1, agentId: 'agent-a' }
        const progress = (state: string, extra: Record<string, unknown> = {}) => makeSystemContent('task_progress', {
            task_id: 'wf', run_id: '002', workflow_progress: [
                { type: 'workflow_phase', index: 1, title: '核对' },
                { ...worker, state, ...extra },
                { type: 'workflow_agent', index: 2, label: 'B', state: 'start' },
                null,
            ],
        })
        project(makeSystemContent('task_started', { ...running, workflow_name: 'review' }))
        project(makeSystemContent('background_tasks_changed', { tasks: [running] }))
        project(progress('start'))
        expect(storedRuntimeState()?.backgroundTasks).toMatchObject([{
            taskId: 'wf', toolName: 'Workflow', status: 'running',
            workflow: {
                name: 'review', runId: '002', progress: {
                    phases: [{ index: 1, title: '核对' }],
                    agents: [
                        { index: 1, label: 'A', phaseIndex: 1, agentId: 'agent-a', status: 'running' },
                        { index: 2, label: 'B', status: 'running' },
                    ],
                },
            },
        }])
        projector = new SessionMessageRuntimeProjector(store, new BackgroundTaskTracker())
        project(makeSystemContent('background_tasks_changed', { tasks: [running] }))
        project(makeSystemContent('task_notification', { task_id: 'wf', run_id: '001', status: 'stopped' }))
        expect(project(progress('error', { skipped: true, promptPreview: '不应进入状态快照' }))).toHaveLength(1)
        const stoppedChild = storedRuntimeState()?.backgroundTasks?.[0]?.workflow?.progress?.agents[0]
        expect(stoppedChild).toEqual({ index: 1, label: 'A', phaseIndex: 1, agentId: 'agent-a', status: 'stopped' })
        expect(storedRuntimeState()?.backgroundTasks?.[0]?.status).toBe('running')
        const publications = project(makeSystemContent('task_notification', {
            task_id: 'wf', run_id: '002', status: 'completed',
        }))
        expect(publications[0]?.backgroundTasks?.[0]?.status).toBe('completed')
        expect(publications[0]?.backgroundTasks?.[0]?.workflow?.progress?.agents[0]?.status).toBe('stopped')
        expect(storedRuntimeState()?.backgroundTasks).toBeUndefined()
    })

    test('Workflow 首个快照可补建漏收的启动，换 run 不继承进度，移出集合不假报停止', () => {
        const snapshot = (run: string) => makeSystemContent('background_tasks_changed', {
            tasks: [{ task_id: 'wf', run_id: run, task_type: 'local_workflow', description: '审查' }],
        })
        project(snapshot('001'))
        project(makeSystemContent('task_progress', {
            task_id: 'wf', run_id: '001', workflow_progress: [
                { type: 'workflow_agent', index: 1, label: 'A', agentId: 'agent-a', state: 'start' },
            ],
        }))
        project(snapshot('002'))
        project(makeSystemContent('task_started', { task_id: 'wf', task_type: 'local_workflow', run_id: '001' }))
        expect(storedRuntimeState()?.backgroundTasks).toMatchObject([
            { taskId: 'wf', description: '审查', toolName: 'Workflow', status: 'running', workflow: { runId: '002' } },
        ])
        expect(storedRuntimeState()?.backgroundTasks?.[0]?.workflow?.progress).toBeUndefined()
        const result = project(makeSystemContent('background_tasks_changed', { tasks: [] }))
        expect(result).toHaveLength(1)
        expect(storedRuntimeState()?.backgroundTasks).toBeUndefined()
    })

    const oldWorkflow = {
        task_id: 'wf', task_type: 'local_workflow', run_id: '001', tool_use_id: 'old-tool', description: '审查',
    }
    const unfinishedWorkflow = {
        task_id: 'wf', task_type: 'local_workflow', tool_use_id: 'old-tool',
        reason: 'unfinished_at_resume', status: 'stopped', summary: '恢复时未找到结束记录',
    }

    test.each(['stopped', 'failed'])('恢复通知无 run_id 时，将旧 Workflow 收尾为 %s 并清理活跃集合', (status) => {
        const tracker = new BackgroundTaskTracker()
        projector = new SessionMessageRuntimeProjector(store, tracker)
        project(makeSystemContent('task_started', oldWorkflow))
        project(makeSystemContent('background_tasks_changed', { tasks: [oldWorkflow] }))
        expect(tracker.hasActive(sessionId)).toBe(true)

        // CLI 重连而 daemon 不重启：连接级证据重建，SQLite 和共享活跃集合仍保留。
        projector = new SessionMessageRuntimeProjector(store, tracker)
        const publications = project(makeSystemContent('task_notification', { ...unfinishedWorkflow, status }))

        expect(publications).toHaveLength(2)
        expect(publications[0]?.backgroundTasks).toMatchObject([{
            taskId: 'wf', toolName: 'Workflow', status, summary: unfinishedWorkflow.summary, workflow: { runId: '001' },
        }])
        expect(publications[1]?.backgroundTasks).toBeUndefined()
        expect(storedRuntimeState()?.backgroundTasks).toBeUndefined()
        expect(tracker.hasActive(sessionId)).toBe(false)
        expect(project(makeSystemContent('task_notification', { ...unfinishedWorkflow, status }))).toEqual([])
    })

    test.each(['task_started', 'background_tasks_changed'])('从 %s 已观察到新 run 时，旧恢复通知不结束新 run', (startEvent) => {
        const tracker = new BackgroundTaskTracker()
        projector = new SessionMessageRuntimeProjector(store, tracker)
        project(makeSystemContent('task_started', oldWorkflow))
        projector = new SessionMessageRuntimeProjector(store, tracker)
        const newRun = { ...oldWorkflow, run_id: '002' }
        // 故意保留相同的 task_id 和 tool_use_id，防止仅靠 ID 匹配而误停。
        project(makeSystemContent(startEvent, startEvent === 'task_started' ? newRun : { tasks: [newRun] }))

        expect(project(makeSystemContent('task_notification', unfinishedWorkflow))).toEqual([])
        expect(storedRuntimeState()?.backgroundTasks).toMatchObject([
            { taskId: 'wf', status: 'running', workflow: { runId: '002' } },
        ])
    })

    test('恢复通知只清理匹配的旧条目，不影响其他活跃任务', () => {
        const tracker = new BackgroundTaskTracker()
        const other = { ...oldWorkflow, task_id: 'other', tool_use_id: 'other-tool' }
        projector = new SessionMessageRuntimeProjector(store, tracker)
        project(makeSystemContent('background_tasks_changed', { tasks: [oldWorkflow, other] }))
        projector = new SessionMessageRuntimeProjector(store, tracker)

        expect(project(makeSystemContent('task_notification', { ...unfinishedWorkflow, tool_use_id: 'wrong-tool' }))).toEqual([])
        expect(project(makeSystemContent('task_notification', { ...unfinishedWorkflow, reason: undefined }))).toEqual([])
        expect(project(makeSystemContent('task_notification', { ...unfinishedWorkflow, task_id: 'unknown' }))).toEqual([])
        project(makeSystemContent('task_notification', unfinishedWorkflow))
        expect(storedRuntimeState()?.backgroundTasks).toMatchObject([
            { taskId: 'wf', status: 'stopped' }, { taskId: 'other', status: 'running' },
        ])
        expect([...tracker.getActive(sessionId)]).toEqual(['other'])
    })

    test('同一连接内 SDK 进程重启（连接未断、投影器不重建）：新进程上报后，上个进程留下的 Workflow 按恢复通知收尾', () => {
        const tracker = new BackgroundTaskTracker()
        projector = new SessionMessageRuntimeProjector(store, tracker)
        project(makeSystemContent('task_started', oldWorkflow))
        project(makeSystemContent('background_tasks_changed', { tasks: [oldWorkflow] }))
        expect(tracker.hasActive(sessionId)).toBe(true)

        projector.beginSdkProcess(sessionId)
        expect(project(makeSystemContent('task_notification', unfinishedWorkflow))).toHaveLength(2)

        expect(storedRuntimeState()?.backgroundTasks).toBeUndefined()
        expect(tracker.hasActive(sessionId)).toBe(false)
    })

    test('进程上报之后才观察到的新 run，恢复通知不结束它', () => {
        const tracker = new BackgroundTaskTracker()
        projector = new SessionMessageRuntimeProjector(store, tracker)
        project(makeSystemContent('task_started', oldWorkflow))
        projector.beginSdkProcess(sessionId)
        project(makeSystemContent('task_started', { ...oldWorkflow, run_id: '002' }))

        expect(project(makeSystemContent('task_notification', unfinishedWorkflow))).toEqual([])
        expect(storedRuntimeState()?.backgroundTasks).toMatchObject([
            { taskId: 'wf', status: 'running', workflow: { runId: '002' } },
        ])
    })

    test.each(['unfinished_at_resume', 'worker_restart'])('恢复通知 %s：普通后台任务收尾后活跃集合同步移除（rewind 闸门放行）', (reason) => {
        const tracker = new BackgroundTaskTracker()
        projector = new SessionMessageRuntimeProjector(store, tracker)
        store.sessions.setRuntimeState(sessionId, {
            backgroundTasks: [{ taskId: 'sh', toolName: 'Bash', description: 'sleep 300', status: 'running', startedAt: 1 }],
        }, Date.now(), 'default')
        tracker.replace(sessionId, ['sh'])

        expect(project(makeSystemContent('task_notification', {
            task_id: 'sh', status: 'stopped', reason, summary: '恢复时未找到结束记录', output_file: '/tmp/sh.out',
        }))).toHaveLength(2)

        expect(storedRuntimeState()?.backgroundTasks).toBeUndefined()
        expect(tracker.hasActive(sessionId)).toBe(false)
    })

    test('worker_restart 通知（无 task_type）同样收尾上个进程留下的 Workflow', () => {
        const tracker = new BackgroundTaskTracker()
        projector = new SessionMessageRuntimeProjector(store, tracker)
        project(makeSystemContent('task_started', oldWorkflow))
        projector = new SessionMessageRuntimeProjector(store, tracker)

        expect(project(makeSystemContent('task_notification', {
            task_id: 'wf', status: 'stopped', reason: 'worker_restart', summary: 'worker 重启', output_file: '/tmp/wf.out',
        }))).toHaveLength(2)
        expect(storedRuntimeState()?.backgroundTasks).toBeUndefined()
        expect(tracker.hasActive(sessionId)).toBe(false)
    })

    test('worker_restart 指向的不是 Workflow 条目 → 交回普通后台任务路径；明确是 Workflow 的恢复通知指向未知任务 → 不补卡', () => {
        const unseen = { has: () => false }
        const restarted = makeSystemContent('task_notification', { task_id: 'sh', status: 'stopped', reason: 'worker_restart' })
        expect(projectWorkflowTasks([], restarted, 1, unseen)).toBeNull()
        expect(projectWorkflowTasks([], makeSystemContent('task_notification', { ...unfinishedWorkflow, task_id: 'unknown' }), 1, unseen)).toEqual({ tasks: [] })
    })

    test('无运行状态变化的普通消息不写库、不产生发布', () => {
        const seqBefore = store.sessions.getSession(sessionId)?.seq

        const publications = project({ role: 'user', content: 'hello' })

        expect(publications).toEqual([])
        expect(store.sessions.getSession(sessionId)?.seq).toBe(seqBefore)
    })

    test('存储层拒绝 namespace 不匹配的写入时不产生发布', () => {
        const publications = projector.project({
            sessionId,
            namespace: 'other',
            content: makeAssistantContent([
                {
                    type: 'tool_use',
                    id: 'tu-1',
                    name: 'Agent',
                    input: { name: 'analyzer', description: '分析任务' },
                },
            ]),
        })

        expect(publications).toEqual([])
        expect(store.sessions.getSession(sessionId)?.runtimeState).toBeNull()
    })

    // ============ foregroundTasks：前台执行中任务清单（foreground-tasks spec） ============

    function makeResultContent(): unknown {
        return {
            role: 'agent',
            content: {
                type: 'output',
                data: { type: 'result', subtype: 'success' },
            },
        }
    }

    test('前台 Agent tool_use 入清单，tool_result 到达移除并删空字段', () => {
        const started = project(makeAssistantContent([
            {
                type: 'tool_use',
                id: 'fg-1',
                name: 'Agent',
                input: { description: '分析任务', subagent_type: 'Explore' },
            },
        ]))

        expect(started).toHaveLength(1)
        expect(storedRuntimeState()?.foregroundTasks).toEqual([
            { toolUseId: 'fg-1', description: '分析任务', subagentType: 'Explore', startedAt: 1_750_000_000_000 },
        ])

        const completed = project(makeUserContent([
            { type: 'tool_result', tool_use_id: 'fg-1', content: 'done' },
        ]))

        expect(completed).toHaveLength(1)
        expect(storedRuntimeState()?.foregroundTasks).toBeUndefined()
    })

    test('并行多个前台 Agent 部分完成时保留其余', () => {
        project(makeAssistantContent([
            { type: 'tool_use', id: 'fg-1', name: 'Agent', input: { description: '分析' } },
            { type: 'tool_use', id: 'fg-2', name: 'Agent', input: { description: '编码' } },
        ]))

        project(makeUserContent([
            { type: 'tool_result', tool_use_id: 'fg-1', content: 'done' },
        ]))

        const tasks = storedRuntimeState()?.foregroundTasks
        expect(tasks).toHaveLength(1)
        expect(tasks?.[0]?.toolUseId).toBe('fg-2')
    })

    test('后台 Agent（run_in_background）不入前台清单', () => {
        const publications = project(makeAssistantContent([
            {
                type: 'tool_use',
                id: 'bg-1',
                name: 'Agent',
                input: { description: '后台任务', run_in_background: true },
            },
        ]))

        expect(publications).toEqual([])
        expect(storedRuntimeState()?.foregroundTasks).toBeUndefined()
    })

    test('非 Agent 工具不进前台清单', () => {
        const publications = project(makeAssistantContent([
            { type: 'tool_use', id: 'bash-1', name: 'Bash', input: { command: 'ls' } },
        ]))

        expect(publications).toEqual([])
        expect(storedRuntimeState()?.foregroundTasks).toBeUndefined()
    })

    test('轮次 result 到达清扫孤儿：未等结果的条目随 result 移除', () => {
        project(makeAssistantContent([
            { type: 'tool_use', id: 'fg-orphan', name: 'Agent', input: { description: '被中断' } },
        ]))
        expect(storedRuntimeState()?.foregroundTasks).toHaveLength(1)

        const publications = project(makeResultContent())

        expect(publications).toHaveLength(1)
        expect(storedRuntimeState()?.foregroundTasks).toBeUndefined()
    })

    test('轮次 result 到达但清单本为空时不产生写库', () => {
        const publications = project(makeResultContent())

        expect(publications).toEqual([])
    })

    test('正常完成的条目不因后续轮次 result 重复写库', () => {
        project(makeAssistantContent([
            { type: 'tool_use', id: 'fg-ok', name: 'Agent', input: { description: '正常' } },
        ]))
        project(makeUserContent([
            { type: 'tool_result', tool_use_id: 'fg-ok', content: 'done' },
        ]))

        // 条目已清、轮次已结束：下一条无关消息不触发前台清单写库
        const publications = project(makeUserContent([
            { type: 'tool_result', tool_use_id: 'unrelated', content: 'x' },
        ]))

        expect(publications).toEqual([])
        expect(storedRuntimeState()?.foregroundTasks).toBeUndefined()
    })

    test('sidechain（嵌套 subagent）消息不入前台清单：前台=主链执行态', () => {
        const content = {
            role: 'agent',
            content: {
                type: 'output',
                data: {
                    type: 'assistant',
                    isSidechain: true,
                    message: { content: [
                        { type: 'tool_use', id: 'fg-sc', name: 'Agent', input: { description: '嵌套子代理' } },
                    ] },
                },
            },
        }

        const publications = project(content)

        expect(publications).toEqual([])
        expect(storedRuntimeState()?.foregroundTasks).toBeUndefined()
    })

    test.each([true, false])('前台 Agent 经 task_started 转后台：此前原生前台已确认=%s', (confirmed) => {
        project(makeAssistantContent([
            { type: 'tool_use', id: 'fg-move', name: 'Agent', input: { description: '将转后台' } },
        ]))
        const task = {
            task_id: 'bt-move', tool_use_id: 'fg-move', task_type: 'local_agent',
            description: '将转后台', subagent_type: 'Explore',
        }
        if (confirmed) project(makeSystemContent('task_started', { ...task, is_backgrounded: false }))
        expect(storedRuntimeState()?.foregroundTasks?.[0]?.taskId).toBe(confirmed ? 'bt-move' : undefined)

        const publications = project(makeSystemContent('task_started', { ...task, is_backgrounded: true }))

        expect(publications).toHaveLength(1)
        expect(publications[0]?.foregroundTasks).toBeUndefined()
        expect(publications[0]?.backgroundTasks).toMatchObject([{ taskId: 'bt-move', toolUseId: 'fg-move', toolName: 'Agent' }])
        // 离开前台的是已确认的前台任务，这次后台条目才是一次「前台转后台」的交接
        const entry = publications[0]?.backgroundTasks?.[0]
        if (confirmed) expect(entry).toHaveProperty('fromForeground', true)
        else expect(entry).not.toHaveProperty('fromForeground')
    })

    test('从头就在后台的任务（默认后台的子代理、显式后台命令）不带交接标记', () => {
        project(foregroundUse('Agent', 'toolu-default-bg'))
        const agent = project(makeSystemContent('task_started', {
            task_id: 'task-default-bg', tool_use_id: 'toolu-default-bg', task_type: 'local_agent', is_backgrounded: true,
        }))
        expect(agent[0]?.foregroundTasks).toBeUndefined()
        expect(agent[0]?.backgroundTasks?.[0]).not.toHaveProperty('fromForeground')

        project(makeAssistantContent([
            { type: 'tool_use', id: 'toolu-explicit-bg', name: 'Bash', input: { command: 'sleep 60', run_in_background: true } },
        ]))
        const bash = project(makeSystemContent('task_started', {
            task_id: 'task-explicit-bg', tool_use_id: 'toolu-explicit-bg', task_type: 'local_bash', is_backgrounded: true,
        }))
        expect(bash[0]?.backgroundTasks?.[1]).not.toHaveProperty('fromForeground')
    })

    function foregroundUse(name: string, id = 'toolu-handoff', extra: Record<string, unknown> = {}): unknown {
        return makeAssistantContent([{ type: 'tool_use', id, name, input: { description: '检查任务' } }], extra)
    }

    function foregroundStart(extra: Record<string, unknown> = {}): unknown {
        return makeSystemContent('task_started', {
            task_id: 'task-handoff', tool_use_id: 'toolu-handoff', task_type: 'local_bash',
            description: '检查任务', is_backgrounded: false, ...extra,
        })
    }

    test.each(['Bash', 'Agent'])('实录顺序：原生启动确认 %s，转后台快照原子替换，随后工具结果不清后台任务', (toolName) => {
        const isAgent = toolName === 'Agent'
        const start = foregroundStart(isAgent ? { task_type: 'local_agent', subagent_type: 'Explore' } : {})
        const use = foregroundUse(toolName)
        project(use)
        const provisional = storedRuntimeState()?.foregroundTasks
        if (isAgent) expect(provisional?.[0]).toHaveProperty('toolUseId', 'toolu-handoff')
        else expect(provisional).toBeUndefined()
        expect(provisional?.[0]?.taskId).toBeUndefined()
        expect(provisional?.[0]?.toolName).toBeUndefined()

        expect(project(start)).toHaveLength(1)
        expect(storedRuntimeState()?.foregroundTasks).toMatchObject([
            { toolUseId: 'toolu-handoff', taskId: 'task-handoff', toolName, description: '检查任务' },
        ])
        expect(project(use)).toEqual([])
        expect(project(start)).toEqual([])

        project(makeSystemContent('background_tasks_changed', {
            tasks: [{ task_id: 'task-handoff', task_type: isAgent ? 'local_agent' : 'local_bash' }],
        }))
        const moved = project(makeSystemContent('task_updated', {
            task_id: 'task-handoff', patch: { is_backgrounded: true },
        }))
        expect(moved).toHaveLength(1)
        expect(moved[0]?.foregroundTasks).toBeUndefined()
        expect(moved[0]?.backgroundTasks).toMatchObject([
            { toolUseId: 'toolu-handoff', taskId: 'task-handoff', toolName, status: 'running', fromForeground: true },
        ])
        project(makeUserContent([{ type: 'tool_result', tool_use_id: 'toolu-handoff' }]))
        project(makeResultContent())
        const finished = project(makeSystemContent('task_updated', {
            task_id: 'task-handoff', patch: { status: 'completed' },
        }))
        expect(finished[0]?.backgroundTasks?.[0]?.status).toBe('completed')
        expect(finished[1]?.backgroundTasks).toBeUndefined()
        project(use)
        project(start)
        project(makeSystemContent('task_updated', { task_id: 'task-handoff', patch: { is_backgrounded: true } }))
        expect(storedRuntimeState()?.foregroundTasks).toBeUndefined()
        expect(storedRuntimeState()?.backgroundTasks).toBeUndefined()
    })

    test.each(['Skill', 'Monitor', 'PowerShell', 'Task'])('即使原生任务看似前台，%s 也不确认', (toolName) => {
        project(foregroundUse(toolName))
        project(foregroundStart({ task_type: 'local_agent' }))
        expect(storedRuntimeState()?.foregroundTasks?.some(task => task.taskId || task.toolName)).not.toBe(true)
    })

    test('只接受主链、同一次调用和明确前台的启动', () => {
        project(foregroundUse('Agent', 'toolu-raw-sidechain', { parent_tool_use_id: 'parent' }))
        project(foregroundUse('Bash', 'toolu-sidechain', { isSidechain: true }))
        project(foregroundUse('Bash', 'toolu-parent', { parentToolUseId: 'parent' }))
        project(foregroundUse('Bash'))
        for (const id of ['toolu-other', 'toolu-raw-sidechain', 'toolu-sidechain', 'toolu-parent']) {
            project(foregroundStart({ task_id: `task-${id}`, tool_use_id: id }))
        }
        project(foregroundStart({ is_backgrounded: undefined }))
        project(foregroundStart({ is_backgrounded: 'false' }))
        project(foregroundStart({ task_id: '' }))
        project(foregroundStart({ parent_tool_use_id: 'parent' }))
        expect(storedRuntimeState()?.foregroundTasks).toBeUndefined()
    })

    test('原生启动先到也能配对，必须等主链工具名确认', () => {
        expect(project(foregroundStart())).toEqual([])
        expect(project(foregroundUse('Bash'))[0]?.foregroundTasks).toMatchObject([
            { taskId: 'task-handoff', toolUseId: 'toolu-handoff', toolName: 'Bash' },
        ])
    })

    test.each(['tool_result', 'task_updated', 'task_notification', 'result'])('前台终态 %s 清理条目，迟到启动不复活', (event) => {
        const use = foregroundUse('Agent')
        const start = foregroundStart({ task_type: 'local_agent' })
        project(use)
        project(start)
        expect(storedRuntimeState()?.foregroundTasks?.[0]?.taskId).toBe('task-handoff')
        switch (event) {
            case 'tool_result': project(makeUserContent([{ type: 'tool_result', tool_use_id: 'toolu-handoff', is_error: true }])); break
            case 'task_updated': project(makeSystemContent(event, { task_id: 'task-handoff', patch: { status: 'killed' } })); break
            case 'task_notification': project(makeSystemContent(event, { task_id: 'task-handoff', status: 'completed' })); break
            case 'result': project(makeResultContent()); break
        }
        expect(storedRuntimeState()?.foregroundTasks).toBeUndefined()
        project(start)
        project(use)
        expect(storedRuntimeState()?.foregroundTasks).toBeUndefined()
    })

    test('原生终态早于启动，或工具结果早于前台确认，都不产生过期条目', () => {
        project(foregroundUse('Bash'))
        project(makeSystemContent('task_notification', { task_id: 'task-handoff', status: 'failed' }))
        expect(project(foregroundStart())).toEqual([])
        project(foregroundUse('Bash', 'toolu-done'))
        project(makeUserContent([{ type: 'tool_result', tool_use_id: 'toolu-done', is_error: true }]))
        expect(project(foregroundStart({ task_id: 'task-other', tool_use_id: 'toolu-done' }))).toEqual([])
        expect(storedRuntimeState()?.foregroundTasks).toBeUndefined()
    })

    test('原生终态早于后台化，不重建已结束的前台任务', () => {
        project(foregroundUse('Bash'))
        project(foregroundStart())
        project(makeSystemContent('task_notification', { task_id: 'task-handoff', status: 'failed' }))

        expect(project(makeSystemContent('task_updated', {
            task_id: 'task-handoff', patch: { is_backgrounded: true },
        }))).toEqual([])
        expect(storedRuntimeState()?.foregroundTasks).toBeUndefined()
        expect(storedRuntimeState()?.backgroundTasks).toBeUndefined()
    })

    test.each(['在前台跑完', '转后台后跑完'].map(firstRun => [firstRun, firstRun === '转后台后跑完'] as const))(
        '子代理%s后被再次唤醒（沿用 task_id、换 tool_use_id）：显式后台启动是新一次运行，不被上一次的终态吞掉',
        (_firstRun, handedOff) => {
            project(foregroundUse('Agent', 'toolu-first'))
            project(foregroundStart({ task_type: 'local_agent', tool_use_id: 'toolu-first' }))
            if (handedOff) {
                project(makeSystemContent('background_tasks_changed', {
                    tasks: [{ task_id: 'task-handoff', task_type: 'local_agent' }],
                }))
                project(makeSystemContent('task_updated', { task_id: 'task-handoff', patch: { is_backgrounded: true } }))
            }
            project(makeUserContent([{ type: 'tool_result', tool_use_id: 'toolu-first' }]))
            expect(project(makeSystemContent('task_notification', { task_id: 'task-handoff', status: 'completed' }))[1]?.backgroundTasks)
                .toBeUndefined()

            // 实录形态（本地库 7 例）：同一子代理被新的 Agent 调用恢复，task_id 不变、tool_use_id 是新的
            project(foregroundUse('Agent', 'toolu-resume'))
            const woken = project(makeSystemContent('task_started', {
                task_id: 'task-handoff', task_type: 'local_agent', subagent_type: 'Explore',
                tool_use_id: 'toolu-resume', is_backgrounded: true,
            }))

            expect(woken).toHaveLength(1)
            expect(woken[0]?.foregroundTasks).toBeUndefined()
            expect(woken[0]?.backgroundTasks).toMatchObject([
                { taskId: 'task-handoff', toolUseId: 'toolu-resume', toolName: 'Agent', status: 'running' },
            ])
            // 新一次运行不是从前台转过去的，不带交接标记
            expect(woken[0]?.backgroundTasks?.[0]).not.toHaveProperty('fromForeground')

            // 新一次运行结束后，没有启动声明的后台化补建仍不能把它重开
            project(makeSystemContent('task_notification', { task_id: 'task-handoff', status: 'completed' }))
            expect(project(makeSystemContent('task_updated', {
                task_id: 'task-handoff', patch: { is_backgrounded: true },
            }))).toEqual([])
            expect(storedRuntimeState()?.backgroundTasks).toBeUndefined()
        },
    )

    test('SDK 重启立即撤销旧条目，不跨进程配对尚未确认的两半证据', () => {
        project(foregroundUse('Bash'))
        project(foregroundStart())
        project(foregroundUse('Bash', 'toolu-old'))
        project(foregroundStart({ task_id: 'task-old-start', tool_use_id: 'toolu-old-start' }))
        expect(storedRuntimeState()?.foregroundTasks?.[0]?.taskId).toBe('task-handoff')

        projector.beginSdkProcess(sessionId)

        expect(storedRuntimeState()?.foregroundTasks).toBeUndefined()
        project(foregroundStart({ task_id: 'task-old', tool_use_id: 'toolu-old' }))
        project(foregroundUse('Bash', 'toolu-old-start'))
        expect(storedRuntimeState()?.foregroundTasks).toBeUndefined()
        project(foregroundUse('Bash', 'toolu-fresh'))
        project(foregroundStart({ task_id: 'task-fresh', tool_use_id: 'toolu-fresh' }))
        expect(storedRuntimeState()?.foregroundTasks).toMatchObject([{ taskId: 'task-fresh' }])
    })

    test('连接重建后后台化补建仍携带已确认前台任务的原工具调用 ID', () => {
        project(foregroundUse('Bash'))
        project(foregroundStart())
        projector = new SessionMessageRuntimeProjector(store, new BackgroundTaskTracker())

        const moved = project(makeSystemContent('task_updated', {
            task_id: 'task-handoff', patch: { is_backgrounded: true },
        }))

        expect(moved).toHaveLength(1)
        expect(moved[0]?.foregroundTasks).toBeUndefined()
        expect(moved[0]?.backgroundTasks).toMatchObject([
            { taskId: 'task-handoff', toolUseId: 'toolu-handoff', toolName: 'Bash' },
        ])
    })

    describe('goal 派生（mods-goal-channel 票 03）', () => {
        function makeGoalContent(attachment: Record<string, unknown>): unknown {
            return {
                role: 'agent',
                content: {
                    type: 'output',
                    data: { type: 'attachment', uuid: 'g-x', attachment },
                },
            }
        }

        test('受理 goal_status 行（met:false）→ runtimeState.goalStatus 写入（sentinel 被 strip）', () => {
            const publications = project(makeGoalContent({
                type: 'goal_status', met: false, condition: '所有测试通过', iterations: 2, sentinel: true,
            }))

            expect(publications).toHaveLength(1)
            expect(publications[0]?.goalStatus).toEqual({
                met: false, condition: '所有测试通过', iterations: 2,
            })
            expect(storedRuntimeState()?.goalStatus).toEqual({
                met: false, condition: '所有测试通过', iterations: 2,
            })
        })

        test('受理 goal_status 行（met:true）→ runtimeState.goalStatus 置空（达成态不驻留）', () => {
            project(makeGoalContent({ type: 'goal_status', met: false, condition: '未达成' }))
            expect(storedRuntimeState()?.goalStatus).toMatchObject({ met: false })

            const publications = project(makeGoalContent({ type: 'goal_status', met: true, condition: '达成' }))
            expect(publications).toHaveLength(1)
            expect(publications[0]?.goalStatus).toBeUndefined()
            expect(storedRuntimeState()?.goalStatus).toBeUndefined()
        })

        test('非 goal 类型的行零投影（不产出 publication 不写库）', () => {
            const publications = project(makeAssistantContent([
                { type: 'text', text: '普通消息' },
            ]))
            expect(publications).toHaveLength(0)
        })

        test('goal 行坏载荷（缺 met/condition）不投影不崩', () => {
            const publications = project(makeGoalContent({ type: 'goal_status', reason: 'broken' }))
            expect(publications).toHaveLength(0)
        })
    })
})
