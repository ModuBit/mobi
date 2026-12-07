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

import {
    asString, isObject, LOCAL_WORKFLOW_TASK_TYPE, unwrapOutputMessage, WorkflowAgentSchema, WorkflowPhaseSchema,
    type BackgroundTaskItem, type StopBackgroundTaskRequest, type WorkflowAgent, type WorkflowPhase, type WorkflowTask,
} from '@mobi/shared'

type WorkflowStop = NonNullable<StopBackgroundTaskRequest['workflow']>

/** 检查请求仍指向当前 run；子代理 ID 必须在这一 run 内可唯一定位并且仍在运行。 */
export function canStopWorkflow(task: BackgroundTaskItem, request: WorkflowStop): boolean {
    if (task.toolName !== 'Workflow' || task.status !== 'running' || task.workflow?.runId !== request.runId) return false
    const { agentId } = request
    if (agentId === undefined) return true
    if (agentId === task.taskId) return false
    const matches = task.workflow.progress?.agents.filter(agent => agent.agentId === agentId)
    return matches?.length === 1 && matches[0].status === 'running'
}

function nonEmpty(value: unknown): string | undefined {
    return asString(value) || undefined
}

function childStatus(row: Record<string, unknown>): WorkflowAgent['status'] {
    if (row.state === 'error' && row.skipped === true) return 'stopped'
    switch (row.state) {
        case 'queued': return 'queued'
        case 'start': return 'running'
        case 'done': return 'completed'
        case 'error': return 'failed'
        default: return 'unknown'
    }
}

/** SDK 0.3.337 实际发整组 workflow_progress，类型声明暂未收录。只投影可展示字段，不透传 prompt/result。 */
function readProgress(value: unknown): WorkflowTask['progress'] {
    if (!Array.isArray(value) || value.length > 2048) return undefined
    const phases = new Map<number, WorkflowPhase>()
    const agents = new Map<number, WorkflowAgent>()
    const duplicateAgentIndices = new Set<number>()
    for (const row of value) {
        if (!isObject(row)) continue
        if (row.type === 'workflow_phase') {
            const parsed = WorkflowPhaseSchema.safeParse(row)
            if (parsed.success) phases.set(parsed.data.index, parsed.data)
        } else if (row.type === 'workflow_agent') {
            const parsed = WorkflowAgentSchema.safeParse({
                index: row.index,
                label: asString(row.label) ?? '',
                phaseIndex: typeof row.phaseIndex === 'number' ? row.phaseIndex : undefined,
                agentId: nonEmpty(row.agentId),
                status: childStatus(row),
            })
            if (!parsed.success) continue
            if (agents.has(parsed.data.index)) duplicateAgentIndices.add(parsed.data.index)
            agents.set(parsed.data.index, parsed.data)
        }
    }
    return {
        phases: [...phases.values()].sort((a, b) => a.index - b.index),
        agents: [...agents.values()].sort((a, b) => a.index - b.index)
            .map(agent => duplicateAgentIndices.has(agent.index) ? { ...agent, agentId: undefined } : agent),
    }
}

function isTerminal(task: BackgroundTaskItem): boolean {
    return task.status !== 'running' && task.status !== 'paused'
}

function upsertWorkflow(tasks: BackgroundTaskItem[], data: Record<string, unknown>, now: number): BackgroundTaskItem[] {
    const taskId = nonEmpty(data.task_id)
    if (!taskId || data.ambient === true) return tasks
    const current = tasks.find(task => task.taskId === taskId)
    const previousRun = current?.workflow?.runId
    const runId = nonEmpty(data.run_id)
    // SDK 保证同一 taskId 的 runId 按字典序递增；晚到的启动不会覆盖新 run 或复活终态。
    if (current?.toolName === 'Workflow' && previousRun && (!runId || runId < previousRun)) return tasks
    const sameRun = current?.toolName === 'Workflow' && previousRun === runId ? current : undefined
    if (sameRun && isTerminal(sameRun)) return tasks
    const name = nonEmpty(data.workflow_name) ?? sameRun?.workflow?.name
    const next: BackgroundTaskItem = {
        ...sameRun,
        toolName: 'Workflow',
        taskId,
        toolUseId: nonEmpty(data.tool_use_id) ?? sameRun?.toolUseId ?? null,
        description: asString(data.description) ?? sameRun?.description ?? '',
        status: 'running',
        isBackground: true,
        startedAt: sameRun?.startedAt ?? (typeof data.start_time === 'number' && Number.isFinite(data.start_time) ? data.start_time : now),
        workflow: { ...sameRun?.workflow, name, runId },
    }
    return current ? tasks.map(task => task === current ? next : task) : [...tasks, next]
}

function applyLiveWorkflowSnapshot(tasks: BackgroundTaskItem[], snapshot: unknown[], now: number): BackgroundTaskItem[] {
    const live = new Map<string, Record<string, unknown>>()
    for (const item of snapshot) {
        if (!isObject(item) || item.task_type !== LOCAL_WORKFLOW_TASK_TYPE || item.ambient === true) continue
        const id = nonEmpty(item.task_id)
        if (id) live.set(id, item)
    }
    // 快照是完整的活跃集合；缺席但没收到终态时只移除，不猜测完成或停止。
    let next = tasks.filter(task => task.toolName !== 'Workflow' || isTerminal(task) || live.has(task.taskId))
    for (const item of live.values()) next = upsertWorkflow(next, item, now)
    return next
}

type WorkflowProjection = { tasks: BackgroundTaskItem[]; closedOnResume?: string }

/**
 * 恢复补记的终态：由恢复后的进程发出（SDK 只在这时带 reason），没有 run_id——不是当前进程发出的
 * 普通终态。两种原因语义相同：`unfinished_at_resume`（transcript 里没有结束记录）带 task_type；
 * `worker_restart`（worker 重启后任务失联）不带 task_type，是不是 Workflow 只能由库里的条目认定。
 */
function readResumeCloseReason(data: Record<string, unknown>): 'unfinished_at_resume' | 'worker_restart' | null {
    if (data.subtype !== 'task_notification' || data.run_id !== undefined) return null
    if (data.reason === 'unfinished_at_resume') return data.task_type === LOCAL_WORKFLOW_TASK_TYPE ? 'unfinished_at_resume' : null
    return data.reason === 'worker_restart' ? 'worker_restart' : null
}

/** 为 Workflow 保留整次运行与子代理的从属关系。`null` 表示交给普通后台任务路径。 */
export function projectWorkflowTasks(
    tasks: BackgroundTaskItem[],
    content: unknown,
    now: number,
    tasksSeenBySdkProcess: { has(taskId: string): boolean },
): WorkflowProjection | null {
    const output = unwrapOutputMessage(content)
    if (output?.role !== 'agent' || output.data.type !== 'system') return null
    const { data } = output
    if (data.subtype === 'background_tasks_changed' && Array.isArray(data.tasks)) {
        return { tasks: applyLiveWorkflowSnapshot(tasks, data.tasks, now) }
    }
    if (data.subtype === 'task_started' && data.task_type === LOCAL_WORKFLOW_TASK_TYPE) {
        return { tasks: upsertWorkflow(tasks, data, now) }
    }
    const resumeClose = readResumeCloseReason(data)
    const current = tasks.find(task => task.toolName === 'Workflow' && task.taskId === data.task_id)
    if (!current) {
        // 明确是 Workflow 的恢复通知指向未知任务：不补卡，也不交给普通路径。worker_restart 不带类型，
        // 库里没有对应的 Workflow 条目就说明是别的任务——交回普通后台任务路径
        return resumeClose === 'unfinished_at_resume' ? { tasks } : null
    }
    if (resumeClose) {
        // 只收旧库里仍活跃的条目。当前 SDK 进程一旦见过该任务的启动或活跃快照，就不能用无轮次通知关掉它
        // （证据按进程划界，见 SessionMessageRuntimeProjector.workflowsSeenBySdkProcess）。
        const toolUseId = nonEmpty(data.tool_use_id)
        if (current.status !== 'running' || tasksSeenBySdkProcess.has(current.taskId)
            || (toolUseId && current.toolUseId && toolUseId !== current.toolUseId)
            || (data.status !== 'stopped' && data.status !== 'failed')) return { tasks }
    } else if (nonEmpty(data.run_id) !== current.workflow?.runId) return { tasks }
    if (data.subtype === 'task_progress' && current.status === 'running') {
        const progress = readProgress(data.workflow_progress)
        if (!progress) return { tasks }
        return { tasks: tasks.map(task => task !== current ? task : { ...task, workflow: { ...task.workflow, progress } }) }
    }
    if (data.subtype !== 'task_notification' && data.subtype !== 'task_updated') return { tasks }
    const patch = isObject(data.patch) ? data.patch : undefined
    const status = data.subtype === 'task_notification' ? data.status : patch?.status
    switch (status) {
        case 'failed': case 'completed': case 'stopped': case 'killed':
            return {
                tasks: tasks.map(task => task !== current ? task : {
                    ...task, status: status === 'killed' ? 'stopped' : status,
                    summary: nonEmpty(data.summary ?? patch?.summary) ?? task.summary,
                    completedAt: task.completedAt ?? now,
                }),
                ...(resumeClose ? { closedOnResume: current.taskId } : {}),
            }
        default:
            return { tasks }
    }
}
