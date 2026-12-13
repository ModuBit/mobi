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

import { isObject, type UserContentBlock } from '@mobi/shared'
import type { Store, StoredMessage } from '../store'

const TITLE_LENGTH = 24
const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' })
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/** 只取用户正文首个非空行的第一句；不把附件路径、引用或后续段落写进标题。 */
function titleFromFirstMessage(blocks: readonly UserContentBlock[]): string | undefined {
    for (const block of blocks) {
        if (block.type !== 'text') continue
        const line = block.text.trimStart().split(/\r\n?|\n/u, 1)[0]?.trim()
        if (!line) continue
        const sentence = sentences.segment(line)[Symbol.iterator]().next().value?.segment.trim() ?? line
        let title = ''
        let length = 0
        for (const { segment } of graphemes.segment(sentence.replace(/\s+/gu, ' '))) {
            if (length === TITLE_LENGTH) return `${title.trimEnd()}…`
            title += segment
            length++
        }
        return title
    }
    return undefined
}

/** 首条 Web 用户消息落库后补无名会话的 name；不写 summary，显式改名仍走原路径。 */
export function initializeSessionTitle(store: Store, message: StoredMessage, blocks: readonly UserContentBlock[]): Record<string, unknown> | undefined {
    if (message.seq === null) return
    const session = store.sessions.getSession(message.sessionId)
    if (!session) return
    const metadata = isObject(session.metadata) ? session.metadata : {}
    const summary = isObject(metadata.summary) ? metadata.summary.text : undefined
    if ((typeof metadata.name === 'string' && metadata.name.trim()) || (typeof summary === 'string' && summary.trim())) return
    if (store.messages.hasEarlierUserMessage(message.sessionId, message.seq)) return

    const name = titleFromFirstMessage(blocks)
    if (!name) return
    const next = { ...metadata, name }
    const result = store.sessions.updateSessionMetadata(session.id, next, session.metadataVersion, session.namespace)
    return result.result === 'success' ? next : undefined
}
