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

import { z } from 'zod'
import { getField, isObject } from './utils'

export const TASK_DURATION_SYSTEM_SUBTYPE = 'mobi_task_duration'
export const TASK_DURATION_EVENT_TYPE = 'task-duration'

const payload = z.object({ toolUseId: z.string().min(1), durationMs: z.number().nonnegative() })
const lineSchema = payload.extend({ type: z.literal('system'), subtype: z.literal(TASK_DURATION_SYSTEM_SUBTYPE) })
export type TaskExecutionDuration = z.infer<typeof payload>

export function isTimedShellTool(name: string): boolean {
    return name === 'Bash' || name === 'PowerShell'
}

/** 只持久化原调用 ID 与已完成耗时，不回放带输出路径的原始 SDK 任务通知。 */
export function readTaskNotificationDuration(row: unknown): z.infer<typeof payload> | null {
    if (!isObject(row) || row.type !== 'system' || row.subtype !== 'task_notification' || row.reason !== undefined) return null
    if (row.status !== 'completed' && row.status !== 'failed' && row.status !== 'stopped') return null
    const shellDuration = getField(row, 'duration_ms')
    const agentDuration = isObject(row.usage) ? getField(row.usage, 'duration_ms') : undefined
    const parsed = payload.safeParse({ toolUseId: getField(row, 'tool_use_id'), durationMs: shellDuration ?? agentDuration })
    return parsed.success ? parsed.data : null
}

export function buildTaskDurationLine(timing: z.infer<typeof payload>): z.infer<typeof lineSchema> {
    return { type: 'system', subtype: TASK_DURATION_SYSTEM_SUBTYPE, toolUseId: timing.toolUseId, durationMs: timing.durationMs }
}

export function parseTaskDurationLine(row: unknown): z.infer<typeof payload> | null {
    const parsed = lineSchema.safeParse(row)
    return parsed.success ? { toolUseId: parsed.data.toolUseId, durationMs: parsed.data.durationMs } : null
}
