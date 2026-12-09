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

import { asNumber, asString, isObject, extractLiveBackgroundTaskIds } from '@mobi/shared'
import { unwrapRoleWrappedRecordEnvelope } from '@mobi/shared/messages'
import type { BackgroundTaskItem } from '@mobi/shared'

export type { BackgroundTaskItem }

/** 后台任务的 Agent 指标 */
export type AgentMetrics = {
    tokens: number
    toolUses: number
    durationMs: number
}

type TaskTerminalStatus = 'completed' | 'failed' | 'stopped'

/** 原生任务终态释义，前后台共用。SDK patch 的 killed 对应已停止。 */
export function readTaskTerminalStatus(rawStatus: unknown): TaskTerminalStatus | null {
    if (rawStatus === 'killed') return 'stopped'
    return rawStatus === 'completed' || rawStatus === 'failed' || rawStatus === 'stopped' ? rawStatus : null
}

/**
 * 后台任务变更增量。
 * started 带 rebuilt 时，条目由 task_updated 的后台化补建推断得出，背后没有启动声明；
 * 不带时来自 SDK 的 task_started，是一次运行开始的明确声明。
 */
export type BackgroundTaskDelta =
    | { type: 'started'; task: BackgroundTaskItem; rebuilt?: true }
    | { type: 'progress'; taskId: string; metrics: AgentMetrics; summary?: string }
    | { type: 'completed'; taskId: string; status: TaskTerminalStatus; summary?: string }

/** 后台工具名称 */
export type BackgroundToolName = 'Bash' | 'Agent' | 'Monitor'

/**
 * 工具名称 → 后台工具名称映射。
 * SDK tool_use block 的 name 字段与 BackgroundTaskItem.toolName 的对应关系。
 */
const TOOL_NAME_MAP: Record<string, BackgroundToolName | undefined> = {
    Bash: 'Bash',
    Agent: 'Agent',
    Monitor: 'Monitor',
}

/**
 * SDK task_type → 后台工具名映射。仅收录可确证的取值（local_bash 实证于真实会话消息，
 * local_agent 对应 Task tool subagent）；未知 task_type 回落 'unknown' 诚实降级，不冒充。
 */
const TASK_TYPE_TOOL_NAME_MAP: Record<string, BackgroundToolName | undefined> = {
    local_bash: 'Bash',
    local_agent: 'Agent',
}

/**
 * 从 assistant 消息中收集后台工具的 toolUseId。
 * 判定条件：
 *   - Bash: input.run_in_background === true
 *   - Agent: input.run_in_background === true
 *   - Monitor: 始终后台（无 run_in_background 字段）
 *
 * 结果存入 backgroundToolUseIds Map（key=toolUseId, value=toolName）。
 */
export function collectBackgroundToolUseIds(
    content: unknown,
    backgroundToolUseIds: Map<string, BackgroundToolName>,
): void {
    const record = unwrapRoleWrappedRecordEnvelope(content)
    if (!record) return

    const msgContent = record.content
    if (!isObject(msgContent) || msgContent.type !== 'output') return

    // 仅处理 assistant 消息（含 tool_use blocks），通过 data.type 判断而非外层 role
    // CLI 将所有消息包装为 role:'agent'，实际类型由 data.type 区分
    const data = isObject(msgContent.data) ? msgContent.data : null
    if (!data || data.type !== 'assistant') return

    const message = isObject(data.message) ? data.message : null
    if (!message) return

    const blocks = message.content
    if (!Array.isArray(blocks)) return

    for (const block of blocks) {
        if (!isObject(block) || block.type !== 'tool_use') continue

        const toolUseId = typeof block.id === 'string' ? block.id : null
        if (!toolUseId) continue

        const rawName = typeof block.name === 'string' ? block.name : null
        const bgToolName = rawName ? TOOL_NAME_MAP[rawName] : undefined
        if (!bgToolName) continue

        const input = isObject(block.input) ? block.input : null

        if (bgToolName === 'Monitor') {
            // Monitor 始终后台
            backgroundToolUseIds.set(toolUseId, 'Monitor')
        } else if (input?.run_in_background === true && !input?.team_name) {
            // Bash/Agent 仅当 run_in_background === true 且非 team agent
            // team agent（有 team_name）由 teams.ts 管理，不纳入后台任务
            backgroundToolUseIds.set(toolUseId, bgToolName)
        }
    }
}

/**
 * background_tasks_changed 提取结果。
 * - ids：活跃后台任务 id 集合（REPLACE 语义整体替换）
 * - filteredIds：本条消息中被过滤（ambient 家务）的 taskId——调用方据此维护被滤集合，
 *   防被滤任务经 task_updated patch.is_backgrounded 豁免通道复活
 * - taskInfo：活跃任务携带的元信息（description/task_type），供调用方喂给补建回填缓存
 */
export type BackgroundTaskIdsExtraction = {
    ids: Set<string>
    filteredIds: Set<string>
    taskInfo: Map<string, BackgroundTaskInfo>
}

/**
 * 后台任务元信息：task_started / background_tasks_changed 携带的 SDK 权威字段，
 * 供 task_updated 中途后台化补建时回填（patch 本身不带这些字段）。
 */
export type BackgroundTaskInfo = {
    description?: string
    taskType?: string
    /** local_agent 任务的 agent 类型（SDK 0.3.293+，subagent 卡片标题的权威源） */
    subagentType?: string
    toolUseId?: string | null
}

/** task 条目 → 元信息投影（description/taskType/subagentType 三键）：task_started 与
 * background_tasks_changed 两处字段同形，投影收口一处防手写漂移 */
function projectTaskInfo(data: Record<string, unknown>): Pick<BackgroundTaskInfo, 'description' | 'taskType' | 'subagentType'> {
    return {
        description: asString(data.description) ?? undefined,
        taskType: asString(data.task_type) ?? undefined,
        subagentType: asString(data.subagent_type) ?? undefined,
    }
}

/**
 * 从 task_started 消息中提取任务元信息（**无论前后台**）。
 * 前台任务可能中途转后台（如 Bash 120s 超时自动后台化），届时不会再有 task_started，
 * 调用方须在此刻缓存元信息备用。非 task_started 消息返回 null。
 * 注意：缓存信息本身不构成复活通道——ambient / in_process_teammate 仍由 deltas 提取的
 * excludedTaskIds 守卫拦截。
 */
export function extractTaskStartedInfo(
    content: unknown,
): BackgroundTaskInfo & { taskId: string } | null {
    const record = unwrapRoleWrappedRecordEnvelope(content)
    if (!record || record.role !== 'agent') return null

    const msgContent = record.content
    if (!isObject(msgContent) || msgContent.type !== 'output') return null

    const data = isObject(msgContent.data) ? msgContent.data : null
    if (!data || data.type !== 'system' || asString(data.subtype) !== 'task_started') return null

    const taskId = asString(data.task_id)
    if (!taskId) return null

    return {
        taskId,
        ...projectTaskInfo(data),
        toolUseId: asString(data.tool_use_id) ?? null,
    }
}

/**
 * 从 system:background_tasks_changed 消息中提取活跃后台任务 id 集合。
 * SDK 文档（sdk.d.ts SDKBackgroundTasksChangedMessage）：携带全部活跃后台任务的
 * {task_id, task_type, description} 数组，客户端应**整体替换**（replace 语义）自己的集合，
 * 而非增量合并——任务完成/停止后它会从集合中移除，但 backgroundTasks 记录本身仍保留供面板展示终态。
 *
 * 返回 null 表示该消息不是 background_tasks_changed（调用方无需维护集合）。
 */
export function extractBackgroundTaskIdsFromMessageContent(
    content: unknown,
): BackgroundTaskIdsExtraction | null {
    const record = unwrapRoleWrappedRecordEnvelope(content)
    if (!record) return null

    // 仅处理 role === 'agent' 的消息
    if (record.role !== 'agent') return null

    const msgContent = record.content
    if (!isObject(msgContent) || msgContent.type !== 'output') return null

    const data = isObject(msgContent.data) ? msgContent.data : null
    if (!data || data.type !== 'system') return null

    const subtype = asString(data.subtype)
    if (subtype !== 'background_tasks_changed') return null

    // 存活集合规则（task_id 非空字符串 + 跳过 ambient）单源于 shared 的 extractLiveBackgroundTaskIds
    const ids = extractLiveBackgroundTaskIds(data.tasks)
    // 被滤条目单独收集：ambient 家务任务对下游 deltas 是「不得复活」的黑名单而非不存在；
    // 非被滤条目顺路收集元信息（description/task_type/subagent_type），供补建回填缓存使用
    const filteredIds = new Set<string>()
    const taskInfo = new Map<string, BackgroundTaskInfo>()
    const tasks = Array.isArray(data.tasks) ? data.tasks : []
    for (const item of tasks) {
        if (!isObject(item)) continue
        const taskId = asString(item.task_id)
        if (!taskId) continue
        if (item.ambient === true) {
            filteredIds.add(taskId)
            continue
        }
        taskInfo.set(taskId, projectTaskInfo(item))
    }
    return { ids, filteredIds, taskInfo }
}

/**
 * task_started 消息中被 daemon 判定为「入口丢弃」的 taskId（ambient 家务 / in_process_teammate，
 * spec D1/D2）。两处共用同一判定：deltas 提取的 task_started 过滤、以及调用方维护被滤集合。
 * 非丢弃（或 taskId 缺失/非字符串）返回 null。
 */
function droppedTaskStartedId(data: Record<string, unknown>): string | null {
    if (data.ambient !== true && asString(data.task_type) !== 'in_process_teammate') return null
    return asString(data.task_id) ?? null
}

/**
 * 从 task_started 消息中提取被 daemon 过滤丢弃（ambient / in_process_teammate）的 taskId 集合。
 * 调用方（sessionHandlers）将结果并入连接级 filteredTaskIds，作为 deltas 提取的
 * excludedTaskIds——这些任务不得经 task_updated patch.is_backgrounded 豁免通道补建/直落终态。
 * 非 task_started 消息返回空集合。
 */
export function extractExcludedTaskStartedIds(content: unknown): Set<string> {
    const excluded = new Set<string>()
    const record = unwrapRoleWrappedRecordEnvelope(content)
    if (!record || record.role !== 'agent') return excluded

    const msgContent = record.content
    if (!isObject(msgContent) || msgContent.type !== 'output') return excluded

    const data = isObject(msgContent.data) ? msgContent.data : null
    if (!data || data.type !== 'system' || asString(data.subtype) !== 'task_started') return excluded

    const taskId = droppedTaskStartedId(data)
    if (taskId) excluded.add(taskId)
    return excluded
}

/**
 * 从消息内容中提取后台任务增量。
 * 后台任务增量来自 system 类型的消息（task_started / task_progress / task_notification / task_updated）。
 * - task_started：SDK 对**所有** Bash/Agent 任务（无论前后台）都 emit，task_started 本身不代表后台。
 *   后台判定（isBackground）：
 *     a. task_id ∈ activeBackgroundTaskIds（background_tasks_changed 权威后台集合）
 *     b. tool_use_id 命中 backgroundToolUseIds（主 agent 显式 run_in_background=true，覆盖 CLI 重启等
 *        bg_changed 未 emit 的边界）
 *     c. data.is_backgrounded === true（SDK 显式后台标记，0.3.238+，覆盖无集合无入参的新边界）
 *   三信号皆不命中 → 前台任务，不创建 delta（这正是修复「前台任务被识别成后台」的根因）。
 * - task_progress / task_notification / task_updated 默认仅当 taskId 在 knownTaskIds 中时才创建 delta；
 *   唯一豁免是 task_updated 携带 patch.is_backgrounded=true：该任务可能本就不在集合中
 *   （task_started 时被判前台丢弃的同款盲区，spec D3），终态直落 completed 分支、
 *   非终态在「taskId 不在已知集合」前提下补建 started（防正常追踪中的后台任务被降级覆盖）
 * - persistedTaskIds：已持久化的 backgroundTasks taskId（daemon 重启/CLI 重连后连接级 knownTaskIds
 *   清空且不从 DB 回种），补建守卫同 knownTaskIds 一起挡住持久化的真实条目被降级覆盖
 * - excludedTaskIds：被 daemon 过滤丢弃的任务（ambient 家务 / in_process_teammate）——
 *   is_backgrounded 豁免通道（补建 + 终态直落）命中即 return null，防 running 幽灵卡复活
 * - taskInfoCache：task 元信息缓存（task_started / background_tasks_changed 喂入），
 *   补建条目据此回填 description / toolName / toolUseId——超时转后台场景 patch 不带这些字段，
 *   缓存未命中（daemon/CLI 重启且 bg_changed 未再携带）时维持 'unknown' / 空描述的诚实降级
 */
export function extractBackgroundTaskDeltasFromMessageContent(
    content: unknown,
    backgroundToolUseIds?: Map<string, BackgroundToolName>,
    knownTaskIds?: Set<string>,
    activeBackgroundTaskIds?: ReadonlySet<string>,
    persistedTaskIds?: ReadonlySet<string>,
    excludedTaskIds?: ReadonlySet<string>,
    taskInfoCache?: ReadonlyMap<string, BackgroundTaskInfo>,
): BackgroundTaskDelta | null {
    const record = unwrapRoleWrappedRecordEnvelope(content)
    if (!record) return null

    // 仅处理 role === 'agent' 的消息
    if (record.role !== 'agent') return null

    const msgContent = record.content
    if (!isObject(msgContent) || msgContent.type !== 'output') return null

    const data = isObject(msgContent.data) ? msgContent.data : null
    if (!data || data.type !== 'system') return null

    const subtype = asString(data.subtype)

    // task_started：任务启动（SDK 对前后台任务都 emit，需组合判定是否后台）
    if (subtype === 'task_started') {
        // 家务任务当作不存在（spec D1/D2）；置于一切判定之前
        if (data.ambient === true) return null

        // team agent（in_process_teammate）由 teams.ts 管理，不纳入后台任务
        const taskType = asString(data.task_type)
        if (taskType === 'in_process_teammate') return null

        const taskId = asString(data.task_id)
        if (!taskId) return null

        const toolUseId = asString(data.tool_use_id) ?? null

        // 后台判定：task_id ∈ activeBackgroundTaskIds（background_tasks_changed 权威集合）
        //       ∪ tool_use_id 命中 backgroundToolUseIds（主 agent 显式 run_in_background=true）
        // SDK 对所有 Bash/Agent 任务（无论前后台）都 emit task_started，background_tasks_changed
        // 是「本任务是否后台」的可靠依据；run_in_background 兜底覆盖 bg_changed 未 emit 的边界
        //（CLI 进程重启后 SDK 不 emit bg_changed，见 sdk.d.ts SDKBackgroundTasksChangedMessage）。
        const isBackground =
            (activeBackgroundTaskIds !== undefined && activeBackgroundTaskIds.has(taskId))
            || (toolUseId !== null && backgroundToolUseIds?.has(toolUseId) === true)
            // SDK 显式后台标记（0.3.238+，仅 local_agent/local_bash 设置）——第三 OR 信号，
            // 覆盖「集合未收到 + 无 tool_use_id 入参」的新边界（spec D3）
            || data.is_backgrounded === true

        // 前台任务：不是后台 → 不创建 started delta（修复「前台任务被识别成后台」的根因）
        if (!isBackground) return null

        const description = asString(data.description) ?? ''
        const subagentType = asString(data.subagent_type) ?? undefined

        // toolName 推断：优先用 backgroundToolUseIds（主 agent tool_use，可识别 Monitor），
        // 兜底用 subagent_type（有则 Agent，无则 Bash）
        let toolName: BackgroundToolName
        if (toolUseId && backgroundToolUseIds?.has(toolUseId)) {
            toolName = backgroundToolUseIds.get(toolUseId)!
        } else if (subagentType) {
            toolName = 'Agent'
        } else {
            toolName = 'Bash'
        }

        const task: BackgroundTaskItem = {
            taskId,
            toolUseId,
            toolName,
            description,
            subagentType,
            status: 'running',
            isBackground: true,
            startedAt: Date.now(),
        }

        return { type: 'started', task }
    }

    // task_progress：后台任务进度更新
    if (subtype === 'task_progress') {
        const taskId = asString(data.task_id)
        if (!taskId) return null

        // 过滤非后台任务
        if (knownTaskIds !== undefined && !knownTaskIds.has(taskId)) return null

        const usage = isObject(data.usage) ? data.usage : null
        const metrics: AgentMetrics = {
            tokens: asNumber(usage?.total_tokens) ?? 0,
            toolUses: asNumber(usage?.tool_uses) ?? 0,
            durationMs: asNumber(usage?.duration_ms) ?? 0,
        }

        // summary 仅在 agentProgressSummaries 开启时有值，否则用 description 兜底
        const summary = asString(data.summary) || asString(data.description) || undefined

        return { type: 'progress', taskId, metrics, summary }
    }

    // 后台任务完成/失败/停止：可能通过 task_notification 或 task_updated 到达
    // - task_notification：携带 data.status 和 data.summary（Agent 任务典型路径）
    // - task_updated：携带 data.patch.status（Bash 后台任务典型路径，也可用于其他类型）
    if (subtype === 'task_notification' || subtype === 'task_updated') {
        const taskId = asString(data.task_id)
        if (!taskId) return null

        // task_updated 从 data.patch 取字段（终态与中途后台化补建共用提取）
        const patch = subtype === 'task_updated' ? (isObject(data.patch) ? data.patch : null) : null

        // task_notification 从 data.status 取终态，task_updated 从 data.patch.status 取终态。
        // SDKTaskUpdatedMessage.patch.status 的终止值是 'killed'（用户停止单个后台任务）——
        // BackgroundTaskItem.status 枚举无 killed，映射为 'stopped'（同义终态），
        // 否则无终态 delta → web 卡片永停 running 转圈、后台集合不清除
        const status = readTaskTerminalStatus(subtype === 'task_notification' ? data.status : patch?.status)

        // task_updated 携带的 SDK 显式后台标记：既是补建/豁免判定信号，也是下方
        // knownTaskIds 过滤的豁免条件。task_notification 无 patch，恒 false
        const patchExplicitBg = patch?.is_backgrounded === true

        // 被滤任务（ambient 家务 / in_process_teammate）不得经 is_backgrounded 豁免通道复活：
        // 正常路径由下方 knownTaskIds 过滤兜底，豁免通道（补建 + 终态直落）须显式拦截
        if (patchExplicitBg && excludedTaskIds?.has(taskId) === true) return null

        // ===== 终局分流（terminal-first）=====

        if (!status) {
            // 中途后台化补建（spec D3）：前台任务 task_started 时被丢（判前台 return null），
            // 事后转后台经 patch.is_backgrounded 到达且不会再有 task_started——仅对盲区任务补建。
            // 已在 knownTaskIds 中的任务（写侧 started delta 会收录）说明已被 task_started 正常追踪，
            // 携带真实 toolUseId/subagentType/toolName；persistedTaskIds 同理覆盖 daemon 重启/CLI 重连后
            // 连接级集合清空的场景——两者任一命中即跳过补建，避免持久化的真实条目被降级条目整体覆盖
            if (patchExplicitBg
                && knownTaskIds?.has(taskId) !== true
                && persistedTaskIds?.has(taskId) !== true) {
                // 回填：task_started / background_tasks_changed 曾携带的 SDK 权威元信息。
                // 超时转后台场景 task_started 先于转后台到达且已被判前台丢弃，patch 只带
                // is_backgrounded——无缓存回填时 toolName 诚实降级为 'unknown'（不冒充 Bash）、
                // description 空串（Web 端有兜底文案）、toolUseId null（卡片不可点）
                const info = taskInfoCache?.get(taskId)
                const cachedToolUseId = info?.toolUseId ?? null
                // 'unknown'：缓存未命中时无法确证工具类型的诚实降级
                let toolName: BackgroundToolName | 'unknown'
                if (cachedToolUseId && backgroundToolUseIds?.has(cachedToolUseId)) {
                    toolName = backgroundToolUseIds.get(cachedToolUseId)!
                } else {
                    const mapped = info?.taskType ? TASK_TYPE_TOOL_NAME_MAP[info.taskType] : undefined
                    toolName = mapped ?? 'unknown'
                }
                // status 从 patch.status 诚实映射（枚举无 pending，paused 是最近的诚实表达）
                const patchStatus = asString(patch?.status)
                const rebuiltStatus: BackgroundTaskItem['status']
                    = patchStatus === 'paused' || patchStatus === 'pending' ? 'paused' : 'running'
                return {
                    type: 'started',
                    rebuilt: true,
                    task: {
                        taskId,
                        toolUseId: cachedToolUseId,
                        toolName,
                        description: info?.description || asString(patch.description) || '',
                        subagentType: info?.subagentType,
                        status: rebuiltStatus,
                        isBackground: true,
                        startedAt: Date.now(),
                    },
                }
            }

            // 其余非终态：非补建路径一律不产 delta（已追踪任务的进行中增量本就不经此 subtype 合并）
            return null
        }

        // 终态直落 completed。
        // patchExplicitBg 时跳过 knownTaskIds 过滤：SDK 已显式标注后台，且该任务可能本就不在
        // knownTaskIds 中（task_started 时被判前台丢弃的同款盲区，spec D3），无需集合背书。
        // persistedTaskIds 同样放行：daemon/CLI 换血重启后连接级 knownTaskIds 清空，但终态消息
        // （Bash 任务典型路径 task_updated.patch.status）仍会晚到——不认持久化条目的话，
        // 跨重启完成的任务永卡 running（2026-09-23 实测：部署换血后完成的两个后台任务幽灵卡死）。
        // knownTaskIds 未传（undefined）= 旧调用方契约不过滤，保持不变
        const taskTracked = knownTaskIds === undefined
            || knownTaskIds.has(taskId)
            || persistedTaskIds?.has(taskId) === true
        if (!patchExplicitBg && !taskTracked) {
            return null
        }

        // task_notification 从 data.summary 取，task_updated 优先从 data.patch.summary 取
        const summary = (subtype === 'task_updated'
            ? asString(patch?.summary)
            : null) || asString(data.summary) || undefined

        return { type: 'completed', taskId, status, summary }
    }

    // 其他 system 子类型不涉及后台任务
    return null
}

/**
 * 将后台任务增量应用到现有列表。
 * - started：按 taskId upsert（新增或覆盖）
 * - progress：按 taskId 查找并合并 metrics 和 summary
 * - completed：按 taskId 标记为终态（供 Web 端检测状态变化后自行清理）
 */
export function applyBackgroundTaskDelta(
    existing: BackgroundTaskItem[] | undefined,
    delta: BackgroundTaskDelta,
): BackgroundTaskItem[] {
    const tasks = existing ? [...existing] : []

    switch (delta.type) {
        case 'started': {
            // upsert：存在则覆盖，不存在则添加
            const idx = tasks.findIndex(t => t.taskId === delta.task.taskId)
            if (idx >= 0) {
                tasks[idx] = delta.task
            } else {
                tasks.push(delta.task)
            }
            return tasks
        }

        case 'progress': {
            // 合并 metrics 和 summary 到已有任务
            return tasks.map(t => {
                if (t.taskId !== delta.taskId) return t
                return {
                    ...t,
                    metrics: delta.metrics,
                    ...(delta.summary !== undefined ? { summary: delta.summary } : {}),
                }
            })
        }

        case 'completed': {
            // 标记任务为终态（不移除），供 Web 端检测状态变化后自行清理
            const idx = tasks.findIndex(t => t.taskId === delta.taskId)
            if (idx < 0) {
                // 无匹配任务（消息乱序）：创建最小终态条目
                tasks.push({
                    taskId: delta.taskId,
                    toolUseId: null,
                    toolName: 'Bash',
                    description: '',
                    status: delta.status,
                    isBackground: true,
                    startedAt: 0,
                    ...(delta.summary !== undefined ? { summary: delta.summary } : {}),
                    completedAt: Date.now(),
                })
            } else {
                tasks[idx] = {
                    ...tasks[idx],
                    status: delta.status,
                    ...(delta.summary !== undefined ? { summary: delta.summary } : {}),
                    completedAt: Date.now(),
                }
            }
            return tasks
        }
    }
}
