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

/** 引用协议：进向 XML 和出向批注共用 index 与 source；无 source 的历史标记再走回合配对。 */
import type { UserContentBlock, UserQuoteBlock } from './userContentSchema'
import { MOBI_XML_NS, MOBI_XML_OPEN, opensOf, parseTagAttrs } from './mobiXml'

export { MOBI_XML_NS, MOBI_XML_OPEN, parseTagAttrs }

/** 旧版裸 <quote/> 已移除，只识别带命名空间的形态。 */
export const QUOTE_TAG_NS = `${MOBI_XML_NS}quote`
export const QUOTE_TAG_NAMES: readonly string[] = [QUOTE_TAG_NS]
export const QUOTE_TAG_OPENS: readonly string[] = opensOf(QUOTE_TAG_NAMES)

/** 消息内一基编号，允许前置零，拒绝不能准确表示的整数。 */
export function parseQuoteIndexAttr(value: string | undefined): number | null {
    if (value === undefined || !/^\d+$/.test(value)) return null
    const index = Number(value)
    return Number.isSafeInteger(index) && index > 0 ? index : null
}

/** 同一来源同一编号才算重复；不同消息里的「引用 1」不能互相吞掉。 */
export function quoteDedupeKey(attrs: Record<string, string>): string | null {
    const index = parseQuoteIndexAttr(attrs.index)
    if (index === null) return null
    return attrs.source === undefined ? String(index) : JSON.stringify([attrs.source, index])
}

export type QuotePairingEntry =
    | { side: 'user'; id: string; blocks?: readonly UserContentBlock[]; nativeId?: string }
    | { side: 'agent'; id: string; userMessageUuid?: string; activity?: 'work' | 'text' }
    | { side: 'turn-end' }

/** 位置与消息内编号对齐，冲突编号留空，不用相邻编号顶替。 */
export type QuoteAnnotationSlots = readonly (UserQuoteBlock | undefined)[]
export const EMPTY_QUOTES_MAP: ReadonlyMap<string, QuoteAnnotationSlots> = new Map()

/**
 * 仅供没有 source 的历史标记：原生回戳命中优先，否则按顺序推导。
 * 如果助手已开始工作、尚未输出正文，就收到另一条输入，保留同一执行轮内各输入的
 * 候选。没有回戳时，同编号只在候选唯一时可用，回合终态清空候选。
 */
export function pairQuotesToReplies(entries: readonly QuotePairingEntry[]): ReadonlyMap<string, QuoteAnnotationSlots> {
    if (!entries.some(e => e.side === 'user' && e.blocks?.some(b => b.type === 'quote'))) return EMPTY_QUOTES_MAP
    const byId = new Map<string, QuoteAnnotationSlots>()
    const byNativeId = new Map<string, UserQuoteBlock[]>()
    let current: UserQuoteBlock[] = []
    let lastStamp: string | undefined
    let phase: 'waiting' | 'working' | 'replied' = 'waiting'
    let overlapping: QuoteAnnotationSlots | undefined

    for (const entry of entries) {
        if (entry.side === 'turn-end') {
            current = []
            lastStamp = undefined
            phase = 'waiting'
            overlapping = undefined
            continue
        }
        if (entry.side === 'user') {
            const next = (entry.blocks ?? []).filter((b): b is UserQuoteBlock => b.type === 'quote')
            if (phase === 'working' || (phase === 'waiting' && overlapping !== undefined)) {
                const prior = overlapping ?? current
                // 引用数组每次合并后保持密集；undefined 表示已经冲突，不能让后来的输入补位。
                overlapping = Array.from({ length: Math.max(prior.length, next.length) }, (_, i) =>
                    i < prior.length ? (i < next.length ? undefined : prior[i]) : next[i])
            } else {
                overlapping = undefined
            }
            current = next
            phase = 'waiting'
            if (entry.nativeId !== undefined) byNativeId.set(entry.nativeId, current)
            lastStamp = undefined
            continue
        }
        if (entry.activity === 'text') phase = 'replied'
        else if (entry.activity === 'work' && phase === 'waiting') phase = 'working'
        if (entry.userMessageUuid !== undefined) lastStamp = entry.userMessageUuid
        const exact = lastStamp === undefined ? undefined : byNativeId.get(lastStamp)
        const quotes = exact ?? overlapping ?? current
        if (quotes.some(Boolean)) byId.set(entry.id, quotes)
    }
    return byId
}

/** XML 自由文本与属性值统一转义；& 先转义，避免双重编码。 */
export function escapeXmlText(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** source 是携带引用的用户消息 localId，而不是被选中的原文消息 ID。 */
export function buildQuoteXml(block: UserQuoteBlock, index: number, source?: string): string {
    const excerpt = escapeXmlText(block.excerpt.replace(/\s*\n\s*/g, ' '))
    const inner = block.comment !== undefined
        ? `${excerpt}<user-comment>${escapeXmlText(block.comment)}</user-comment>`
        : excerpt
    // 发送 ID 使用模型可以原样回传的标识符，不引入 XML 实体的读写歧义。
    const origin = block.role === 'agent' && source && /^[\w-]+$/.test(source) ? ` source="${source}"` : ''
    return `<${QUOTE_TAG_NS} index="${index}"${origin} role="${block.role}">${inner}</${QUOTE_TAG_NS}>`
}

/** 只在请求含 agent 引用时注入。source 缺省的旧调用方仍可使用 index-only 形态。 */
export const QUOTE_ANNOTATION_PROTOCOL = [
    '<system-reminder>',
    'The role="agent" <mobi:quote> elements are excerpts the user selected from your earlier replies.',
    'Address each annotation and its optional <user-comment>. At the relevant point in your reply,',
    'emit <mobi:quote index="N" source="S"/> with the original index and source copied exactly.',
    'Copy source from the quote you are answering, even when a later user message has arrived.',
    'Only if the original quote has no source, emit <mobi:quote index="N"/>.',
    'Emit these tags only for role="agent" quotes, never for role="user" quotes. Do not use backticks.',
    '</system-reminder>',
].join('\n')
