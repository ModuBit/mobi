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
import type { SystemNoticeContent } from './types'

type InformationalPresentation =
    | { placement: 'hidden' }
    | { placement: 'live-banner'; content: string }
    | { placement: 'timeline'; notice: SystemNoticeContent }

/** 2.1.337 仅在正文提供路径。只读取已验证的句式；上游变更文案时仍显示失败，不猜路径。 */
function readPermissionSettingsPath(content: string): string | undefined {
    const heading = "Couldn't save this change to "
    const tail = ', so it may stop applying when settings change or Claude Code restarts.'
    if (!content.startsWith(heading)) return undefined
    const end = content.indexOf(tail, heading.length)
    if (end === -1) return undefined
    const path = content.slice(heading.length, end).trim()
    return path && !/[\r\n]/.test(path) ? path : undefined
}

/** 原生通知只占一个位置；渲染侧只拿正文和样式，不从正文、级别或标签重新推断。 */
export function interpretInformational(data: unknown): InformationalPresentation {
    const rec = isObject(data) ? data : {}
    const content = asString(rec.content) ?? ''
    const blocked = getField(rec, 'preventContinuation') === true

    if (rec.tag === 'permission_rule_not_saved') {
        const path = readPermissionSettingsPath(content)
        const lines: SystemNoticeContent['lines'] = [
            [{ key: 'chat.systemNotice.permissionRuleNotSaved.message' }],
            ...(path ? [[{ key: 'chat.systemNotice.permissionRuleNotSaved.settingsPath' }, ' ', { code: path }]] : []),
        ]
        return { placement: 'timeline', notice: { tone: blocked ? 'blocked' : 'notice', lines } }
    }
    if (blocked) return { placement: 'timeline', notice: { tone: 'blocked', lines: [[content]] } }
    if (rec.level === 'warning' && content.length > 0) return { placement: 'live-banner', content }
    return { placement: 'hidden' }
}
