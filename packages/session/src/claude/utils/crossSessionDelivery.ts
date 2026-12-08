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

import { setTimeout as delay } from 'node:timers/promises'
import { logger } from '@mobi/node-core/logger'
import { CrossSessionDeliverySchema, isObject, type CrossSessionDelivery, type CrossSessionDeliveryStatus } from '@mobi/shared'
import { scanTailLines } from './tailReader'

const NOTICE_PREFIX = '[Cross-session delivery notice] Your message to another session '
const NOTICE_STATUS: Readonly<Record<string, CrossSessionDeliveryStatus>> = {
    'was held by that session': 'held',
    'was approved and released to that session': 'released',
    'was refused': 'refused',
    'was not approved before expiry': 'expired',
}
const NOTICE_HEADER = /^([^\r\n]+?) \(recipient: [^;\r\n]+; msg_id: ([\da-f-]+)\)[.:](?:\s|$)/i
const RETRY_DELAYS_MS = [0, 30, 100, 250, 600, 1200]

interface PromptObservation {
    prompt: string
    prompt_id?: string
    session_id: string
    transcript_path: string
}

function parseNotice(prompt: string): CrossSessionDelivery | null {
    if (!prompt.startsWith(NOTICE_PREFIX)) return null
    const match = NOTICE_HEADER.exec(prompt.slice(NOTICE_PREFIX.length))
    if (!match || !Object.hasOwn(NOTICE_STATUS, match[1])) return null
    const parsed = CrossSessionDeliverySchema.safeParse({ status: NOTICE_STATUS[match[1]], messageId: match[2] })
    return parsed.success ? parsed.data : null
}

/**
 * SDK hook 只作唤醒信号：普通输入可以逐字复制通知，唯有同一个 promptId 的
 * 原生落盘行才证明系统来源。hook 先于落盘，异步小窗重试，不阻塞提交。
 */
export async function observeCrossSessionDelivery(input: PromptObservation, signal?: AbortSignal): Promise<CrossSessionDelivery | null> {
    const { prompt, prompt_id: promptId, transcript_path: path, session_id: sessionId } = input
    if (signal?.aborted || !promptId || !path || !sessionId) return null
    const receipt = parseNotice(prompt)
    if (!receipt) return null

    const hitTest = (line: string) => line.includes(promptId)
    try {
        for (const wait of RETRY_DELAYS_MS) {
            if (wait > 0) await delay(wait, undefined, { signal })
            if (signal?.aborted) return null
            const scan = await scanTailLines(path, { hitTest })
            if (signal?.aborted) return null
            for (const line of scan.lines) {
                if (!hitTest(line)) continue
                let row: unknown
                try { row = JSON.parse(line) } catch { continue }
                if (!isObject(row) || row.type !== 'user' || row.promptId !== promptId || row.sessionId !== sessionId) continue
                if (!isObject(row.message) || row.message.role !== 'user' || row.message.content !== prompt) continue
                // 普通输入或第三方文本一旦对上该行，直接终止，不借用别轮的真通知。
                return row.isMeta === true && row.promptSource === 'system' && row.rowSource === 'harness' && row.turnOrigin === 'system'
                    ? receipt : null
            }
        }
    } catch (error) {
        if (!signal?.aborted) logger.debug('[CROSS_SESSION_DELIVERY] 无法确认通知来源', error)
    }
    return null
}
