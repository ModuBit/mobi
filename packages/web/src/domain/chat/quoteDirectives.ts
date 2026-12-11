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

import { QUOTE_DIRECTIVE, quoteDedupeKey, pairQuotesToReplies } from '@mobi/shared'
import type { QuotePairingEntry, UserQuoteBlock } from '@mobi/shared'
import { DIRECTIVE_PREFIX, registerDirective } from './directives'
import type { ChatBlock } from './types'

/** 旧 DSL 仅兼容消息内编号；有来源的格式统一走 XML。 */
export const QUOTE_DIRECTIVE_NAME = QUOTE_DIRECTIVE.slice(DIRECTIVE_PREFIX.length)
registerDirective({
    directive: QUOTE_DIRECTIVE,
    parse: ({ index }) => quoteDedupeKey(index === undefined ? {} : { index }),
    dedupeKey: index => index,
})

export type QuoteAnnotationLookup = (agentId: string, index: number, source?: string) => UserQuoteBlock | undefined
const noQuote: QuoteAnnotationLookup = () => undefined

/** 新标签按发送 ID 精确寻址；没有 source 的历史标签才使用回合推导。 */
export function createQuoteAnnotationLookup(chatBlocks: readonly ChatBlock[]): QuoteAnnotationLookup {
    if (!chatBlocks.some(b => b.kind === 'user-text' && b.blocks.some(x => x.type === 'quote'))) return noQuote

    const entries: QuotePairingEntry[] = []
    const positions = new Map<string, number>()
    const sources = new Map<string, { position: number; quotes: UserQuoteBlock[] }>()
    for (const [position, block] of chatBlocks.entries()) {
        switch (block.kind) {
            case 'user-text': {
                // 子代理 prompt / rewind 起点不是用户输入，不改变批注归属。
                if (block.isSynthetic) break
                entries.push({ side: 'user', id: block.id, nativeId: block.nativeId, blocks: block.blocks })
                if (!block.localId) break
                const quotes = block.blocks.filter((b): b is UserQuoteBlock => b.type === 'quote')
                if (quotes.length) sources.set(block.localId, { position, quotes })
                break
            }
            case 'agent-text':
                positions.set(block.id, position)
                entries.push({ side: 'agent', id: block.id, userMessageUuid: block.userMessageUuid, activity: 'text' })
                break
            case 'agent-reasoning':
                entries.push({ side: 'agent', id: block.id, userMessageUuid: block.userMessageUuid, activity: 'work' })
                break
            case 'tool-call':
                entries.push({ side: 'agent', id: block.id, activity: 'work' })
                break
            case 'agent-event':
                if (block.event.type === 'turn-result' || block.event.type === 'aborted') entries.push({ side: 'turn-end' })
                break
        }
    }
    const legacy = pairQuotesToReplies(entries)
    return (agentId, index, source) => {
        const position = positions.get(agentId)
        if (position === undefined) return undefined
        const origin = source === undefined ? undefined : sources.get(source)
        const quote = source === undefined
            ? legacy.get(agentId)?.[index - 1]
            : origin && origin.position < position ? origin.quotes[index - 1] : undefined
        return quote?.role === 'agent' ? quote : undefined
    }
}
