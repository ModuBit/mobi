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

import { asString, isAgentToolName, isBackgroundAgentInput, isObject } from '@mobi/shared'
import { isTurnResultUnwrapped, unwrapOutputMessage } from '@mobi/shared/messages'
import type { BackgroundTaskItem, ForegroundTaskItem } from '@mobi/shared/types'

import { readTaskTerminalStatus } from './backgroundTasks'

type ToolUse = {
    task: ForegroundTaskItem
    toolName?: ForegroundTaskItem['toolName']
    provisional: boolean
}

type NativeStart = Pick<ForegroundTaskItem, 'description' | 'subagentType'> & { taskId: string }

/** 前台交接只认主链调用：兼容原生帧和转换后日志的父调用字段。 */
function isSidechain(data: Record<string, unknown>): boolean {
    return data.isSidechain === true || Boolean(asString(data.parentToolUseId) || asString(data.parent_tool_use_id))
}

/**
 * 进程内前台运行态。主链 tool_use 与明确 is_backgrounded=false 的 task_started 必须同 ID 配对；
 * 旧 Agent/Task 调用仍可临时展示，但只有确证的精确 Bash/Agent 写入交接字段。已关闭的调用留一枚
 * ID 记录，防同一进程迟到或重复的消息把调用放回清单。
 */
export class ForegroundTaskProjection {
    private readonly toolUses = new Map<string, ToolUse>()
    private readonly nativeStarts = new Map<string, NativeStart>()
    private readonly closedToolUseIds = new Set<string>()
    private readonly closedTaskIds = new Set<string>()
    private readonly confirmedTaskIds = new Set<string>()

    /** 留存的关闭记录条数。记录只为挡住迟到或重复的 tool_use，随登记过的 Bash/Agent 调用增长。 */
    get closedToolUseCount(): number {
        return this.closedToolUseIds.size
    }

    /** 原先确认为前台的任务收到终态后，迟到的后台化补建不能重开。 */
    isFinishedHandoff(taskId: string): boolean {
        return this.confirmedTaskIds.has(taskId) && this.closedTaskIds.has(taskId)
    }

    /** SDK 再次声明同一任务启动：这是新的一次运行，上一次运行留下的终态不再约束它。 */
    reopen(taskId: string): void {
        this.closedTaskIds.delete(taskId)
    }

    /**
     * 在后台条目写入的同一快照离开前台，且之后不能再被补投的 tool_use 拉回。
     * fromForeground 表示离开的是已确认的前台任务：这次后台条目是一次「前台转后台」的交接。
     */
    moveToBackground(tasks: ForegroundTaskItem[], task: BackgroundTaskItem): { tasks: ForegroundTaskItem[]; fromForeground: boolean } {
        const toolUseId = task.toolUseId
        if (!toolUseId) return { tasks, fromForeground: false }
        const fromForeground = tasks.some(row => row.toolUseId === toolUseId && row.taskId === task.taskId && row.toolName)
        if (fromForeground) this.confirmedTaskIds.add(task.taskId)
        this.closeToolUse(toolUseId)
        return { tasks: withoutTask(tasks, row => row.toolUseId === toolUseId), fromForeground }
    }

    observe(
        existing: ForegroundTaskItem[],
        content: unknown,
        backgroundTasks: readonly BackgroundTaskItem[],
        now: () => number,
    ): ForegroundTaskItem[] {
        const message = unwrapOutputMessage(content)
        if (!message || message.role !== 'agent' || isSidechain(message.data)) return existing
        const { data, blocks } = message

        if (isTurnResultUnwrapped(message)) {
            for (const id of this.toolUses.keys()) this.closeToolUse(id)
            for (const id of this.nativeStarts.keys()) this.closeToolUse(id)
            for (const task of existing) this.closeToolUse(task.toolUseId)
            return existing.length ? [] : existing
        }

        let tasks = existing
        if (data.type === 'assistant' && blocks) {
            for (const block of blocks) {
                if (!isObject(block) || block.type !== 'tool_use') continue
                const toolUseId = asString(block.id)
                const name = asString(block.name) ?? ''
                if (!toolUseId || this.closedToolUseIds.has(toolUseId)) continue
                const provisional = isAgentToolName(name) && !isBackgroundAgentInput(block.input)
                const toolName = name === 'Bash' || name === 'Agent' ? name : undefined
                if (!provisional && !toolName) continue
                const input = isObject(block.input) ? block.input : null
                if (!this.toolUses.has(toolUseId)) {
                    this.toolUses.set(toolUseId, { provisional, toolName, task: {
                        toolUseId,
                        description: asString(input?.description),
                        subagentType: asString(input?.subagent_type),
                        startedAt: now(),
                    } })
                }
                tasks = this.updateTask(tasks, toolUseId, backgroundTasks)
            }
        } else if (data.type === 'user' && blocks) {
            for (const block of blocks) {
                if (!isObject(block) || block.type !== 'tool_result') continue
                const toolUseId = asString(block.tool_use_id)
                if (!toolUseId) continue
                this.closeToolUse(toolUseId)
                tasks = withoutTask(tasks, task => task.toolUseId === toolUseId)
            }
        } else if (data.type === 'system') {
            const taskId = asString(data.task_id)
            const toolUseId = asString(data.tool_use_id)
            if (!taskId) return existing
            if (data.subtype === 'task_started' && toolUseId && data.is_backgrounded === false
                && data.ambient !== true && data.task_type !== 'in_process_teammate') {
                if (this.closedTaskIds.has(taskId)) {
                    // 无 tool_use_id 的终态可能先到，等启动给出关联键后再收尾旧的临时 Agent 条目。
                    if (this.toolUses.get(toolUseId)?.toolName) this.confirmedTaskIds.add(taskId)
                    this.closeToolUse(toolUseId)
                    return withoutTask(tasks, task => task.toolUseId === toolUseId)
                }
                if (this.closedToolUseIds.has(toolUseId)) return tasks
                if (!this.nativeStarts.has(toolUseId)) {
                    this.nativeStarts.set(toolUseId, {
                        taskId, description: asString(data.description), subagentType: asString(data.subagent_type),
                    })
                }
                return this.updateTask(tasks, toolUseId, backgroundTasks)
            }
            const status = data.subtype === 'task_notification' ? data.status
                : data.subtype === 'task_updated' && isObject(data.patch) ? data.patch.status : undefined
            if (!readTaskTerminalStatus(status)) return existing

            this.closedTaskIds.add(taskId)
            for (const [id, start] of this.nativeStarts) {
                if (start.taskId === taskId) this.closeToolUse(id)
            }
            if (toolUseId) this.closeToolUse(toolUseId)
            return withoutTask(tasks, task => {
                if (task.taskId !== taskId && task.toolUseId !== toolUseId) return false
                if (task.taskId === taskId && task.toolName) this.confirmedTaskIds.add(taskId)
                this.closeToolUse(task.toolUseId)
                return true
            })
        }
        return tasks
    }

    /** 只有登记过的调用才留关闭记录：没登记过的调用本就进不了清单，逐条工具结果都记会让记录随会话只增不减。 */
    private closeToolUse(toolUseId: string): void {
        const wasTracked = this.toolUses.delete(toolUseId) || this.nativeStarts.delete(toolUseId)
        if (wasTracked) this.closedToolUseIds.add(toolUseId)
    }

    private updateTask(
        tasks: ForegroundTaskItem[],
        toolUseId: string,
        backgroundTasks: readonly BackgroundTaskItem[],
    ): ForegroundTaskItem[] {
        const use = this.toolUses.get(toolUseId)
        if (!use) return tasks
        const start = this.nativeStarts.get(toolUseId)
        if (backgroundTasks.some(task => task.toolUseId === toolUseId || task.taskId === start?.taskId)) {
            this.closeToolUse(toolUseId)
            return tasks
        }
        const prior = tasks.find(task => task.toolUseId === toolUseId)
        if (prior?.taskId && prior.toolName) return tasks
        if (start && use.toolName) {
            this.confirmedTaskIds.add(start.taskId)
            const task: ForegroundTaskItem = {
                ...use.task, startedAt: prior?.startedAt ?? use.task.startedAt,
                description: use.task.description ?? start.description,
                subagentType: use.task.subagentType ?? start.subagentType,
                taskId: start.taskId, toolName: use.toolName,
            }
            return prior ? tasks.map(row => row === prior ? task : row) : [...tasks, task]
        }
        return !prior && use.provisional ? [...tasks, use.task] : tasks
    }
}

/** 没有匹配时保留原引用，外层据此跳过写库。 */
function withoutTask(tasks: ForegroundTaskItem[], matches: (task: ForegroundTaskItem) => boolean): ForegroundTaskItem[] {
    const remaining = tasks.filter(task => !matches(task))
    return remaining.length === tasks.length ? tasks : remaining
}
