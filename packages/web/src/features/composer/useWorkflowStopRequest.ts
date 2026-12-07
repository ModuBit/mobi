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

import { create } from 'zustand'
import type { StopBackgroundTaskRequest, WorkflowAgent } from '@mobi/shared'
import type { MobiApi } from '@/core/data/api/client'
import { useBackgroundTasksStore } from '@/core/data/stores/backgroundTasksStore'
import type { BackgroundTask } from '@/domain/chat/types'

type WorkflowTarget = NonNullable<StopBackgroundTaskRequest['workflow']>
type RequestPhase = 'sending' | 'requested' | 'timedOut' | 'failed'
type StopRequest = { id: symbol; phase: RequestPhase }

const STOP_CONFIRMATION_TIMEOUT_MS = 10_000
const FEEDBACK_DURATION_MS = 8_000

// 请求反馈独立于运行态；气泡或子列表折叠重开时，不丢失进行中的请求。
const useRequests = create<{ byTarget: Record<string, StopRequest> }>(() => ({ byTarget: {} }))

/** null 表示同一 ID 在本次运行中有歧义，不能用它停止任一子项。 */
function indexAgents(task: BackgroundTask): Map<string, WorkflowAgent | null> {
    const agents = new Map<string, WorkflowAgent | null>()
    for (const agent of task.workflow?.progress?.agents ?? []) {
        if (!agent.agentId?.trim()) continue
        agents.set(agent.agentId, agents.has(agent.agentId) ? null : agent)
    }
    return agents
}

export function getWorkflowStopOptions(task: BackgroundTask | undefined) {
    if (task?.toolName !== 'Workflow' || task.status !== 'running') return undefined
    const runId = task.workflow?.runId
    if (!runId?.trim()) return undefined
    const runningAgents = new Set<string>()
    for (const [id, agent] of indexAgents(task)) {
        if (agent?.status === 'running') runningAgents.add(id)
    }
    return { runId, runningAgents }
}

function hasRuntimeOutcome(task: BackgroundTask | undefined, { runId, agentId }: WorkflowTarget): boolean {
    if (task?.toolName !== 'Workflow' || task.status !== 'running') return true
    if (task.workflow?.runId !== runId) return Boolean(task.workflow?.runId)
    if (agentId === undefined) return false
    const status = indexAgents(task).get(agentId)?.status
    // 可选快照或 ID 暂失不能证明子项已停止；继续等运行态或超时。
    return status !== undefined && status !== 'unknown' && status !== 'running'
}

function isPending(phase: RequestPhase | undefined): boolean {
    return phase === 'sending' || phase === 'requested'
}

function requestStop(api: MobiApi, key: string, sessionId: string, taskId: string, workflow: WorkflowTarget) {
    const current = () => useRequests.getState().byTarget[key]
    const readTask = (tasks: BackgroundTask[] | undefined) => tasks?.find(task => task.taskId === taskId)
    // 以点击确认那一刻的清单复验，不依赖按钮渲染时捕获的快照。
    const stop = getWorkflowStopOptions(readTask(useBackgroundTasksStore.getState().tasksBySession.get(sessionId)))
    if (stop?.runId !== workflow.runId || isPending(current()?.phase)) return
    if (workflow.agentId !== undefined && !stop.runningAgents.has(workflow.agentId)) return

    const id = Symbol()
    const publish = (phase: RequestPhase) => useRequests.setState(({ byTarget }) => ({
        byTarget: { ...byTarget, [key]: { id, phase } },
    }))
    const forget = () => {
        if (current()?.id !== id) return
        useRequests.setState(({ byTarget }) => {
            const next = { ...byTarget }
            delete next[key]
            return { byTarget: next }
        })
    }
    publish('sending')

    const unsubscribe = useBackgroundTasksStore.subscribe((state, previous) => {
        const tasks = state.tasksBySession.get(sessionId)
        // ChatContainer 同步下一帧前会先清掉旧缓存；没有该 key 不等于收到空快照。
        if (!tasks || tasks === previous.tasksBySession.get(sessionId)) return
        if (hasRuntimeOutcome(readTask(tasks), workflow)) dispose()
    })
    const dispose = () => {
        clearTimeout(timer)
        unsubscribe()
        forget()
    }
    const showUnconfirmed = (phase: 'timedOut' | 'failed') => {
        clearTimeout(timer)
        publish(phase)
        timer = setTimeout(dispose, FEEDBACK_DURATION_MS)
    }
    let timer = setTimeout(() => showUnconfirmed('timedOut'), STOP_CONFIRMATION_TIMEOUT_MS)
    const stillPending = () => current()?.id === id && isPending(current()?.phase)
    void (async () => {
        try {
            await api.sessions.stopTask(sessionId, taskId, workflow)
            // HTTP 200 只确认派发；晚到的响应不能覆盖运行态或超时反馈。
            if (stillPending()) publish('requested')
        } catch {
            if (stillPending()) showUnconfirmed('failed')
        }
    })()
}

export function useWorkflowStopRequest(api: MobiApi, sessionId: string, taskId: string, target: WorkflowTarget | undefined) {
    const key = target && JSON.stringify([sessionId, taskId, target.runId, target.agentId])
    const phase = useRequests(state => key ? state.byTarget[key]?.phase : undefined)
    return {
        key,
        phase,
        pending: isPending(phase),
        request: () => { if (target && key) requestStop(api, key, sessionId, taskId, target) },
    }
}
