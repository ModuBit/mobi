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

import { asString, getField, isObject } from '@mobi/shared'
import type { AutoReviewStatus, NormalizedMessage, PermissionDenialEvidence } from './types'

// 2.1.337 的 classifier 类型同时涵盖「明确拒绝」和「无结论」。只认原生拒绝帧中
// 明确拒绝分支的固定前缀，不匹配后面的动态原因，也不从助手正文或工具输出辨认。
const AUTO_DENIED_PREFIX = 'Permission for this action was denied by the Claude Code auto mode classifier. Reason: '

export function readAutoDenial(data: Record<string, unknown>): string | undefined {
    if (getField(data, 'decision_reason_type') !== 'classifier' ||
        !asString(data.message)?.startsWith(AUTO_DENIED_PREFIX)) return undefined
    return asString(getField(data, 'tool_use_id')) || undefined
}

export function readPermissionDenials(data: Record<string, unknown>): PermissionDenialEvidence[] {
    const denials = getField(data, 'permission_denials')
    if (!Array.isArray(denials)) return []
    const evidence: PermissionDenialEvidence[] = []
    for (const denial of denials) {
        if (!isObject(denial)) continue
        const toolUseId = asString(getField(denial, 'tool_use_id'))
        if (!toolUseId) continue
        const marker = getField(denial, 'auto_mode_unchecked')
        // 新版本可能增加枚举，不能把未知值当成未带标记的普通拒绝。
        if (marker === undefined) evidence.push({ toolUseId, unchecked: false })
        else if (marker === 'no_verdict' || marker === 'no_check_in_session') evidence.push({ toolUseId, unchecked: true })
    }
    return evidence
}

/** 终态按同一调用 ID 对账；无检查的正向证据优先，快照和到达顺序不影响结果。 */
export function collectAutoReviewStatuses(messages: readonly NormalizedMessage[]): ReadonlyMap<string, AutoReviewStatus> {
    const explicitlyDenied = new Set<string>()
    const statuses = new Map<string, AutoReviewStatus>()
    const reported = new Set<string>()
    for (const message of messages) {
        if (message.snapshot) continue
        if (message.role === 'auto-review-denied') explicitlyDenied.add(message.content.toolUseId)
        if (message.role !== 'event' || !message.permissionDenials) continue
        for (const { toolUseId, unchecked } of message.permissionDenials) {
            if (unchecked) statuses.set(toolUseId, 'unchecked')
            else reported.add(toolUseId)
        }
    }
    for (const toolUseId of explicitlyDenied) {
        if (reported.has(toolUseId) && !statuses.has(toolUseId)) statuses.set(toolUseId, 'denied')
    }
    return statuses
}
