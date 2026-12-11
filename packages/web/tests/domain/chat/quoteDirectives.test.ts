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

import { describe, expect, it } from 'vitest'
import { createQuoteAnnotationLookup } from '@/domain/chat/quoteDirectives'
import type { UserQuoteBlock } from '@mobi/shared'
import type { ChatBlock, UserTextBlock } from '@/domain/chat/types'

const quote = (messageId: string, role: 'user' | 'agent' = 'agent'): UserQuoteBlock =>
    ({ type: 'quote', messageId, role, excerpt: `摘录-${messageId}` })
const user = (id: string, quotes: UserQuoteBlock[] = [], nativeId?: string): UserTextBlock =>
    ({ kind: 'user-text', id, localId: `local-${id}`, createdAt: 0, blocks: [...quotes, { type: 'text', text: '正文' }], nativeId })
const reply = (id: string, userMessageUuid?: string): ChatBlock =>
    ({ kind: 'agent-text', id, localId: id, createdAt: 0, text: `回复-${id}`, userMessageUuid })
const work = (userMessageUuid?: string): ChatBlock =>
    ({ kind: 'agent-reasoning', id: 'thinking', localId: null, createdAt: 0, text: '思考', userMessageUuid })
const end: ChatBlock = {
    kind: 'agent-event', id: 'end', localId: null, createdAt: 0,
    event: { type: 'turn-result', durationMs: 100, tokens: 10 },
}

describe('回应批注来源', () => {
    it('显式来源按发送 ID 定位，不使用邻近消息、回戳或尚未发出的消息', () => {
        const lookup = createQuoteAnnotationLookup([
            user('u1', [quote('m1')], 'A'), user('u2', [quote('m2'), quote('user', 'user')], 'B'),
            reply('r1', 'B'), user('future', [quote('m3')]),
        ])
        expect(lookup('r1', 1, 'local-u1')?.messageId).toBe('m1')
        expect(lookup('r1', 1, 'local-u2')?.messageId).toBe('m2')
        expect(lookup('r1', 1, 'unknown')).toBeUndefined()
        expect(lookup('r1', 1, 'local-future')).toBeUndefined()
        expect(lookup('r1', 2, 'local-u2')).toBeUndefined()
    })

    it('同轮追发不丢唯一来源；两个不同来源的旧编号冲突时不猜', () => {
        const first = user('u1', [quote('m1'), quote('m2')])
        const overlapping = createQuoteAnnotationLookup([first, work(), user('u2'), user('u3'), reply('r')])
        expect(overlapping('r', 1)?.messageId).toBe('m1')
        const ambiguous = createQuoteAnnotationLookup([first, work(), user('u2', [quote('other')]), reply('r')])
        expect(ambiguous('r', 1)).toBeUndefined()
        expect(ambiguous('r', 2)?.messageId).toBe('m2')
    })

    it('轮次结束后不沿用旧编号，常规多段回复仍共享本轮引用', () => {
        const lookup = createQuoteAnnotationLookup([
            user('u1', [quote('m1')]), work(), reply('r1'), reply('r2'), end, user('u2'), reply('r3'),
        ])
        expect(lookup('r1', 1)?.messageId).toBe('m1')
        expect(lookup('r2', 1)?.messageId).toBe('m1')
        expect(lookup('r3', 1)).toBeUndefined()
        const interrupted = createQuoteAnnotationLookup([user('u1', [quote('m1')]), work(), end, user('u2'), reply('r3')])
        expect(interrupted('r3', 1)).toBeUndefined()
    })

    it('未处理的输入不残留，缺少任何归属证据的旧消息保持顺序兼容', () => {
        const lookup = createQuoteAnnotationLookup([
            user('u1', [quote('m1')]), user('u2', [quote('m2')]), reply('r2'), user('u3', [quote('m3')]), reply('r3'),
        ])
        expect(lookup('r2', 1)?.messageId).toBe('m2')
        expect(lookup('r3', 1)?.messageId).toBe('m3')
    })

    it('原生回戳命中优先，思考帧可传递回戳且合成消息不改变归属', () => {
        const synthetic: UserTextBlock = { ...user('synthetic'), isSynthetic: true }
        const lookup = createQuoteAnnotationLookup([
            user('u1', [quote('m1')], 'A'), work(), user('u2', [], 'B'), work('A'), synthetic, reply('r1'), reply('r2', 'B'),
        ])
        expect(lookup('r1', 1)?.messageId).toBe('m1')
        expect(lookup('r2', 1)).toBeUndefined()
    })
})
