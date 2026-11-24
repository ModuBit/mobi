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

/**
 * result 错误卡与概要分属两个气泡——结构不变式，走真实渲染链
 * （装配器 buildChatBubbleItems → renderChatBlock → antdx Bubble.List）。
 *
 * 背景（2026-11-24 用户报）：result 携带 errorDetail 时，错误卡与概要排在同一个气泡里。
 * 气泡是 shrink-to-fit 的宽度单元（borderless 内容链按最宽子级定宽，其余块级子级被拉伸到
 * 同一宽度），长原文的错误卡把气泡撑到近满宽，概要跟着被拉宽、详情行 label 与 value 被推到两端。
 *
 * jsdom 不做布局——「两个气泡各按自身内容定宽」这层几何只能在真浏览器验（E2E）；
 * 这里锁的是它的前提：错误卡与概要不在同一个气泡里。退回同气泡即红。
 */

import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest'
import { render, screen, within, cleanup } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { ConfigProvider } from 'antd'
import { Bubble } from '@ant-design/x'
import type { NormalizedErrorEvent } from '@mobi/shared'
import i18n from '@/core/config/i18n'
import { BUBBLE_ROLES } from '@/ui/base/display/bubbleRoles'
import type { ChatBlock } from '@/domain/chat'
import type { ChatBlockContext } from '@/features/chat/blocks'
import { renderChatBlock } from '@/features/chat/blocks'
import { buildChatBubbleItems } from '@/features/chat/buildBubbleItems'
import { AgentEventBlock } from '@/features/chat/blocks/AgentEventBlock'

/** 事件块的数据类型（与同名组件区分） */
type AgentEventBlockData = Extract<ChatBlock, { kind: 'agent-event' }>

// jsdom 无 IntersectionObserver，Bubble.List 依赖它（同 BubbleListChat.test 的桩法）
const origIO = globalThis.IntersectionObserver
class FakeIO {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() { return [] }
}
beforeEach(() => {
    globalThis.IntersectionObserver = FakeIO as unknown as typeof IntersectionObserver
})
afterEach(() => {
    globalThis.IntersectionObserver = origIO
    cleanup()
})

beforeAll(async () => {
    await i18n.changeLanguage('zh')
})

const ERROR_MESSAGE = 'API Error: Request rejected (429) · You have no credits remaining. '
    + 'Add credits to continue using the API at https://platform.openai.com/settings/organization/billing/.'

const quotaError: NormalizedErrorEvent = {
    attempt: 0,
    maxRetries: 0,
    status: 429,
    message: ERROR_MESSAGE,
    isNetworkDown: false,
    category: 'quota_exhausted',
    evidence: { matchedBy: 'status', value: '429' },
    raw: { subtype: 'success', is_error: true },
}

/** 带错误的 turn 结束概要（形状取自真实 result 载荷；display 同 reducer getEventDisplay） */
function erroredResultBlock(errorDetail?: NormalizedErrorEvent): AgentEventBlockData {
    return {
        kind: 'agent-event',
        id: 'turn-result-1',
        createdAt: Date.now(),
        display: { align: 'left' },
        event: {
            type: 'turn-result',
            durationMs: 3447292,
            tokens: 1938500,
            numTurns: 371,
            model: '<synthetic>',
            ...(errorDetail && { error: errorDetail.message, errorDetail }),
        },
    }
}

/** 经装配器成气泡并用真实 antdx Bubble.List 渲染（与 BubbleListChat 同一壳） */
function renderBubbles(blocks: ChatBlock[], ctx: Partial<ChatBlockContext> = {}) {
    const items = buildChatBubbleItems(
        blocks,
        { metadata: null, isThinking: false, ...ctx },
        false,
        {
            contextResetLabel: 'Context cleared',
            rewoundToHereLabel: 'Rewound to here',
            rewindFailedLabel: 'Rewind failed',
            rewindFailedReasonLabel: 'Rewind failed',
            skippedLinksLabel: '{{count}} skipped',
            wakeupLabels: { loop_wakeup: 'Loop wakeup', schedule_wakeup: 'Scheduled wakeup' },
            renderBlock: renderChatBlock,
            renderToolGroup: () => null,
        },
    )
    return render(
        <ConfigProvider>
            <Bubble.List items={items} role={BUBBLE_ROLES} autoScroll={false} />
        </ConfigProvider>,
    )
}

describe('result 错误卡与概要分属两个气泡', () => {
    it('错误卡气泡与概要气泡各只含其一', () => {
        renderBubbles([erroredResultBlock(quotaError)])

        const card = screen.getByRole('alert')
        const summary = screen.getByText(/57m 27s · 1938\.5k tokens/)
        const cardBubble = card.closest('.ant-bubble')
        const summaryBubble = summary.closest('.ant-bubble')
        expect(cardBubble).not.toBeNull()
        expect(summaryBubble).not.toBeNull()
        expect(cardBubble).not.toBe(summaryBubble)

        // 错误卡气泡里没有概要；概要气泡里没有错误卡
        expect(within(cardBubble as HTMLElement).queryByText(/57m 27s/)).toBeNull()
        expect(within(summaryBubble as HTMLElement).queryByRole('alert')).toBeNull()
    })

    it('概要仍可展开详情、不重复铺错误原文（原文只由错误卡承载）', () => {
        renderBubbles([erroredResultBlock(quotaError)])
        const summaryBubble = screen.getByText(/57m 27s · 1938\.5k tokens/).closest('.ant-bubble') as HTMLElement
        expect(within(summaryBubble).getByText('耗时')).toBeInTheDocument()
        expect(within(summaryBubble).queryByText(ERROR_MESSAGE)).toBeNull()
        expect(screen.getAllByText(ERROR_MESSAGE)).toHaveLength(1)
    })

    it('概要行尾操作组只落概要气泡，错误卡气泡不带', () => {
        renderBubbles([erroredResultBlock(quotaError)], {
            turnResultActions: () => <span data-testid="turn-actions" />,
        })
        const cardBubble = screen.getByRole('alert').closest('.ant-bubble') as HTMLElement
        const summaryBubble = screen.getByText(/57m 27s · 1938\.5k tokens/).closest('.ant-bubble') as HTMLElement
        expect(within(summaryBubble).getByTestId('turn-actions')).toBeInTheDocument()
        expect(within(cardBubble).queryByTestId('turn-actions')).toBeNull()
    })

    it('无错误的 turn-result 不多出气泡', () => {
        renderBubbles([erroredResultBlock()])
        expect(document.querySelectorAll('.ant-bubble')).toHaveLength(1)
        expect(screen.queryByRole('alert')).toBeNull()
    })
})

describe('AgentEventBlock 分面渲染的缺省行为', () => {
    it('未指定 part 时整块同画（不经装配器的直接渲染不丢错误卡）', () => {
        render(
            <ConfigProvider>
                <AgentEventBlock block={erroredResultBlock(quotaError)} />
            </ConfigProvider>,
        )
        expect(screen.getByRole('alert')).toBeInTheDocument()
        expect(screen.getByText(/57m 27s · 1938\.5k tokens/)).toBeInTheDocument()
    })
})
