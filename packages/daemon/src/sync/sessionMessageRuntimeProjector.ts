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

import type { RuntimeState } from '@mobi/shared/types'

import type { Store } from '../store'
import type { BackgroundTaskTracker } from './backgroundTaskTracker'
import {
    applyBackgroundTaskDelta,
    collectBackgroundToolUseIds,
    extractBackgroundTaskDeltasFromMessageContent,
    extractBackgroundTaskIdsFromMessageContent,
    extractExcludedTaskStartedIds,
    extractTaskStartedInfo,
    type BackgroundTaskInfo,
    type BackgroundToolName,
} from './backgroundTasks'
import { ForegroundTaskProjection } from './foregroundTasks'
import { applyTaskDelta, extractTaskDeltasFromMessageContent, PendingTaskMap } from './tasks'
import {
    applyTeamStateDelta,
    extractTeamMemberCompletionFromMessageContent,
    extractTeamStateFromMessageContent,
    extractTeamSystemDeltasFromMessageContent,
} from './teams'
import { extractTodoWriteTodosFromMessageContent } from './todos'
import { extractGoalStatusFromMessageContent } from './goalStatusProjection'
import { projectWorkflowTasks } from './workflowTasks'

export type SessionMessageRuntimeProjectionInput = {
    sessionId: string
    namespace: string
    content: unknown
}

/**
 * 将持久化消息投影为会话 runtimeState。
 *
 * 每个 CLI Socket 连接必须持有独立实例：实例内的 Map/Set 用来跨消息配对
 * tool_use/tool_result 以及追踪后台任务，其生命周期与连接一致。
 *
 * 例外是按 SDK 进程划界的状态（workflowsSeenBySdkProcess）：同一连接内 SDK 进程会被重启，
 * CLI 在每个新进程接管前上报 sdk-process-started，届时由 beginSdkProcess 作废。
 *
 * project 在完成存储后返回应按顺序发布的状态快照。后台任务全部终态时会返回
 * 两个快照：先是含终态的状态，再是清除 backgroundTasks 后的状态。
 */
export class SessionMessageRuntimeProjector {
    private readonly pendingTaskMap = new PendingTaskMap()
    private readonly backgroundToolUseIds = new Map<string, BackgroundToolName>()
    private readonly backgroundTaskIds = new Set<string>()
    private readonly filteredTaskIds = new Set<string>()
    /** task 元信息缓存（task_started / background_tasks_changed 喂入）：前台任务可能中途
     * 转后台（Bash 120s 超时自动后台化），届时仅 task_updated patch 可依赖，补建条目
     * 据此回填 description/toolName/toolUseId。与连接生命周期一致 */
    private readonly taskInfoCache = new Map<string, BackgroundTaskInfo>()
    /**
     * 当前 SDK 进程内见过启动或活跃快照的 Workflow 任务——恢复补记的终态没有 run_id，只能靠
     * 「发通知的进程没见过它」确认它属于之前的进程。不能借用 taskInfoCache（与连接同寿命）：
     * 连接不断而 SDK 子进程被重启时（launcher 以 resume 重启），旧进程留下的运行会一直被
     * 当成「当前进程的」而收不了尾。单独成集合并按进程清空。
     */
    private readonly workflowsSeenBySdkProcess = new Set<string>()
    private readonly foregroundBySession = new Map<string, ForegroundTaskProjection>()
    private readonly now: () => number

    constructor(
        private readonly store: Store,
        private readonly backgroundTaskTracker: BackgroundTaskTracker,
        options?: { now?: () => number },
    ) {
        this.now = options?.now ?? Date.now
    }

    /** 新进程上报时立即作废旧前台任务；旧后台任务仍由恢复通知按原规则收尾。 */
    beginSdkProcess(sessionId: string): RuntimeState | null {
        this.workflowsSeenBySdkProcess.clear()
        this.foregroundBySession.delete(sessionId)
        const session = this.store.sessions.getSession(sessionId)
        if (!session) return null
        const result = this.store.sessions.mergeRuntimeState(sessionId, { foregroundTasks: undefined }, this.now(), session.namespace)
        return result?.changed ? result.merged as RuntimeState : null
    }

    /** 喂入任务元信息：合并而非整体覆盖——background_tasks_changed 不携带 tool_use_id，
     *  整体覆盖会把 task_started 曾提供的 toolUseId 抹成缺失，补建条目退化为不可点 */
    private feedTaskInfo(taskId: string, info: BackgroundTaskInfo): void {
        const prev = this.taskInfoCache.get(taskId)
        this.taskInfoCache.set(taskId, prev
            ? { ...prev, ...info, toolUseId: info.toolUseId ?? prev.toolUseId }
            : { ...info, toolUseId: info.toolUseId ?? null })
    }

    project(input: SessionMessageRuntimeProjectionInput): RuntimeState[] {
        const { sessionId, namespace, content } = input
        const existingSession = this.store.sessions.getSession(sessionId)
        if (!existingSession || existingSession.namespace !== namespace) return []

        const existingRuntimeState: RuntimeState = {
            ...((existingSession.runtimeState as RuntimeState) ?? {}),
        }

        // 常规 task 的 tool_use/tool_result 依赖连接级 pending map 跨消息配对。
        const todos = extractTodoWriteTodosFromMessageContent(content)
        const taskDeltas = extractTaskDeltasFromMessageContent(content, this.pendingTaskMap)
        const teamDelta = extractTeamStateFromMessageContent(content)
        // goal 派生（mods-goal-channel 票 03）：attachment.goal_status 原始行 →
        // runtimeState.goalStatus（进行中写入 / 达成清空）；非该类型行零开销短路
        const goalProjection = extractGoalStatusFromMessageContent(content)

        let foreground = this.foregroundBySession.get(sessionId)
        if (!foreground) {
            foreground = new ForegroundTaskProjection()
            this.foregroundBySession.set(sessionId, foreground)
        }
        const existingForeground = existingRuntimeState.foregroundTasks ?? []
        let foregroundTasks = foreground.observe(existingForeground, content, existingRuntimeState.backgroundTasks ?? [], this.now)

        // 必须先收集 tool_use，后到的 task_started 才能根据 run_in_background 判定。
        collectBackgroundToolUseIds(content, this.backgroundToolUseIds)

        // 连接重建后内存集合为空，已持久化的任务 ID 用来防止降级补建覆盖。
        const persistedTaskIds: ReadonlySet<string> = new Set(
            existingRuntimeState.backgroundTasks?.map(task => task.taskId) ?? [],
        )

        // background_tasks_changed 是权威全量集合，必须在 task_started 提取前 replace。
        const activeBackgroundIds = extractBackgroundTaskIdsFromMessageContent(content)
        if (activeBackgroundIds !== null) {
            this.backgroundTaskTracker.replace(sessionId, activeBackgroundIds.ids)
            this.filteredTaskIds.clear()
            for (const id of activeBackgroundIds.filteredIds) this.filteredTaskIds.add(id)
            for (const [id, info] of activeBackgroundIds.taskInfo) {
                this.feedTaskInfo(id, info)
                this.workflowsSeenBySdkProcess.add(id)
            }
        }
        // task_started 元信息无条件入缓存（无论前后台判定结果）：前台任务可能中途转后台，
        // 届时不会再有 task_started，缓存是补建回填的唯一信息源
        const startedTaskInfo = extractTaskStartedInfo(content)
        if (startedTaskInfo) {
            this.feedTaskInfo(startedTaskInfo.taskId, startedTaskInfo)
            this.workflowsSeenBySdkProcess.add(startedTaskInfo.taskId)
        }
        for (const id of extractExcludedTaskStartedIds(content)) this.filteredTaskIds.add(id)

        const workflowProjection = projectWorkflowTasks(
            existingRuntimeState.backgroundTasks ?? [], content, this.now(), this.workflowsSeenBySdkProcess,
        )
        const workflowTasks = workflowProjection?.tasks ?? null
        let backgroundTaskDelta = workflowTasks === null ? extractBackgroundTaskDeltasFromMessageContent(
            content,
            this.backgroundToolUseIds,
            this.backgroundTaskIds,
            this.backgroundTaskTracker.getActive(sessionId),
            persistedTaskIds,
            this.filteredTaskIds,
            this.taskInfoCache,
        ) : null

        if (backgroundTaskDelta?.type === 'started') {
            const task = backgroundTaskDelta.task
            // 显式 task_started 是新一次运行的启动声明（同一子代理被再次唤醒时沿用 task_id），
            // 上一次运行的终态不再约束它。只有后台化补建是推断「此刻在后台」，才受下方的约束。
            const declaredStart = !backgroundTaskDelta.rebuilt
            if (declaredStart) foreground.reopen(task.taskId)
            if (!declaredStart && foreground.isFinishedHandoff(task.taskId)) {
                backgroundTaskDelta = null
            } else {
                // 连接重建后，后台化 patch 可能没有 task_started 缓存；同 taskId 的持久化前台证据
                // 仍能还原原工具调用。已有 tool_use_id 不一致时，不用另一调用的证据覆盖。
                const confirmed = foregroundTasks.find(row => row.taskId === task.taskId && row.toolName
                    && (!task.toolUseId || row.toolUseId === task.toolUseId))
                if (confirmed?.toolName) {
                    task.toolUseId = confirmed.toolUseId
                    task.toolName = confirmed.toolName
                    task.description ||= confirmed.description ?? ''
                    task.subagentType ??= confirmed.subagentType ?? undefined
                }
                if (task.toolUseId) this.backgroundToolUseIds.delete(task.toolUseId)
                this.backgroundTaskIds.add(task.taskId)
                // 后台条目建立的同时移除同源前台条目，不发双占或暂空快照。
                const handoff = foreground.moveToBackground(foregroundTasks, task)
                foregroundTasks = handoff.tasks
                // 只有「已确认的前台任务 → 后台」的交接打标记：Web 原工具行据此显示后台运行中，
                // 从头就在后台的任务（默认后台的子代理、显式 run_in_background）不显示
                if (handoff.fromForeground) task.fromForeground = true
            }
        } else if (backgroundTaskDelta?.type === 'completed') {
            this.backgroundTaskIds.delete(backgroundTaskDelta.taskId)
        }
        const foregroundChanged = foregroundTasks !== existingForeground

        const teamSystemDelta = extractTeamSystemDeltasFromMessageContent(
            content,
            existingRuntimeState.teamState,
        )
        const teamCompletionDelta = extractTeamMemberCompletionFromMessageContent(
            content,
            existingRuntimeState.teamState,
        )

        if (
            !todos
            && taskDeltas.length === 0
            && !teamDelta
            && !backgroundTaskDelta
            && workflowTasks === null
            && !teamSystemDelta
            && !teamCompletionDelta
            && !foregroundChanged
            && !goalProjection
        ) {
            return []
        }

        if (todos) existingRuntimeState.todos = todos

        // goal 投影：达成（空投影）删字段不驻留；进行中写入完整 GoalStatus
        if (goalProjection) {
            if (goalProjection.goalStatus) {
                existingRuntimeState.goalStatus = goalProjection.goalStatus
            } else {
                delete existingRuntimeState.goalStatus
            }
        }

        // team 必须先更新，下方新建 task 才能标记正确的 teamName。
        if (teamDelta) {
            const existingTeamState = existingRuntimeState.teamState ?? null
            const deletedTeamName = teamDelta._action === 'delete' && existingTeamState
                ? existingTeamState.teamName
                : null

            existingRuntimeState.teamState = applyTeamStateDelta(
                existingTeamState,
                teamDelta,
                sessionId,
            ) ?? undefined

            if (deletedTeamName && existingRuntimeState.tasks) {
                existingRuntimeState.tasks = existingRuntimeState.tasks.map(task =>
                    task.metadata?._teamName === deletedTeamName
                        && task.status !== 'completed'
                        && task.status !== 'deleted'
                        ? { ...task, status: 'completed' as const }
                        : task
                )
            }
        }

        if (teamSystemDelta) {
            existingRuntimeState.teamState = applyTeamStateDelta(
                existingRuntimeState.teamState ?? null,
                teamSystemDelta,
                sessionId,
            ) ?? undefined
        }

        if (teamCompletionDelta) {
            existingRuntimeState.teamState = applyTeamStateDelta(
                existingRuntimeState.teamState ?? null,
                teamCompletionDelta,
                sessionId,
            ) ?? undefined
        }

        for (const taskDelta of taskDeltas) {
            existingRuntimeState.tasks = applyTaskDelta(existingRuntimeState.tasks, taskDelta)
        }

        if (existingRuntimeState.teamState && existingRuntimeState.tasks) {
            const currentTeamName = existingRuntimeState.teamState.teamName
            const createdIds = new Set(
                taskDeltas
                    .filter((delta): delta is Extract<typeof delta, { type: 'create' }> => delta.type === 'create')
                    .map(delta => delta.task.id),
            )
            if (createdIds.size > 0) {
                existingRuntimeState.tasks = existingRuntimeState.tasks.map(task =>
                    createdIds.has(task.id)
                        ? { ...task, metadata: { ...task.metadata, _teamName: currentTeamName } }
                        : task
                )
            }
        }

        if (workflowTasks !== null) {
            if (workflowTasks.length > 0) existingRuntimeState.backgroundTasks = workflowTasks
            else delete existingRuntimeState.backgroundTasks
        } else if (backgroundTaskDelta) {
            existingRuntimeState.backgroundTasks = applyBackgroundTaskDelta(
                existingRuntimeState.backgroundTasks,
                backgroundTaskDelta,
            )
        }

        if (foregroundChanged) {
            if (foregroundTasks.length > 0) {
                existingRuntimeState.foregroundTasks = foregroundTasks
            } else {
                delete existingRuntimeState.foregroundTasks
            }
        }

        const shouldAutoClearBackgroundTasks = existingRuntimeState.backgroundTasks
            ?.every(task => task.status !== 'running')

        // 本次投影确认进入终态的后台任务：写库成功后就不在途了。普通终态之后 SDK 会用
        // background_tasks_changed 重报活跃集合，但恢复补记的终态不伴随活跃快照——不在这里移除，
        // rewind 闸门会一直拦着（Shell / Monitor / Agent 与 Workflow 同理）
        const closedTaskIds = [
            ...(workflowProjection?.closedOnResume ? [workflowProjection.closedOnResume] : []),
            ...(backgroundTaskDelta?.type === 'completed' ? [backgroundTaskDelta.taskId] : []),
        ]

        if (existingRuntimeState.tasks
            ?.every(task => task.status === 'completed' || task.status === 'deleted')) {
            delete existingRuntimeState.tasks
        }
        if (existingRuntimeState.todos?.every(todo => todo.status === 'completed')) {
            delete existingRuntimeState.todos
        }

        // 无变化短路：setRuntimeState 是全量替换、无 changed 检测（与 mergeRuntimeState
        // 不同）——投影未产生任何差异时照常写库会触发下游 publications 全量广播
        if (
            JSON.stringify(existingRuntimeState) ===
            JSON.stringify((existingSession.runtimeState as RuntimeState | undefined) ?? {})
        ) {
            return []
        }

        const publications: RuntimeState[] = []
        const updated = this.store.sessions.setRuntimeState(
            sessionId,
            existingRuntimeState,
            this.now(),
            namespace,
        )
        if (updated) {
            for (const taskId of closedTaskIds) this.backgroundTaskTracker.remove(sessionId, taskId)
            publications.push({ ...existingRuntimeState })
        }

        if (updated && shouldAutoClearBackgroundTasks && existingRuntimeState.backgroundTasks) {
            delete existingRuntimeState.backgroundTasks
            const cleared = this.store.sessions.setRuntimeState(
                sessionId,
                existingRuntimeState,
                this.now(),
                namespace,
            )
            if (cleared) publications.push({ ...existingRuntimeState })
        }

        return publications
    }
}
