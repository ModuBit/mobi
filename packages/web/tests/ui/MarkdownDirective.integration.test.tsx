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
 * 内联指令 → 渲染组件全链路（真实 x-markdown 管线，模式同 MarkdownActionLink.integration）：
 * 组件测试（quoteAnnotation.test）mock 不了 marked tokenizer / sanitize / components
 * 映射——directive 渲染回归（如 renderer 输出形态变更）只有管线级测试能抓。
 */

import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QUOTE_DIRECTIVE } from '@mobi/shared'
import { createQuoteAnnotationLookup } from '@/domain/chat/quoteDirectives'
import type { AgentTextBlock, ChatBlock, UserTextBlock } from '@/domain/chat/types'
import { renderChatBlock } from '@/features/chat/blocks'
import { Markdown } from '@/ui/base/markdown/Markdown'
import { QuoteAnnotationLookupContext, QuoteAnnotationsProvider } from '@/ui/shared/quoteDirectiveComponents'

afterEach(cleanup)

const quotes = [
    { type: 'quote', messageId: 'm1', role: 'agent', excerpt: '被引用的内容', comment: '为什么？' },
] as const

function withQuoteLookup(timeline: readonly ChatBlock[], children: React.ReactNode) {
    return <QuoteAnnotationLookupContext.Provider value={createQuoteAnnotationLookup(timeline)}>{children}</QuoteAnnotationLookupContext.Provider>
}

describe('Markdown 内联指令（真实渲染管线）', () => {
    it(':mobi-quote{index="1"} 渲染为「引用 1」标注按钮，无原文残留', async () => {
        render(
            <QuoteAnnotationsProvider quotes={quotes} onLocate={() => {}}>
                <Markdown content={`前文 ${QUOTE_DIRECTIVE}{index="1"} 后文`} />
            </QuoteAnnotationsProvider>,
        )
        const marker = await screen.findByTestId('quote-annotation-1')
        expect(marker).toBeInTheDocument()
        // jsdom navigator.language → en，i18n 文案随 locale（引用 N / Quote N）
        expect(marker.textContent).toMatch(/引用 1|Quote 1/)
        // 正文其余部分正常渲染，directive 原文不残留（「前文 」带尾随空格，逐字断言用全文匹配）
        const body = document.body.textContent ?? ''
        expect(body).toContain('前文')
        expect(body).toContain('后文')
        expect(body).not.toContain(`${QUOTE_DIRECTIVE}{index="1"}`)
    })

    // 协议统一出向 → XML 命名空间化（spec .scratch/mobi-xml-namespace 票 01）：
    // 现行 `<mobi:quote index="N"/>` 与旧形态（`:mobi-quote{}`、一天龄 `<quote/>`）
    // 同管线收敛到「引用 N」标注
    it('<mobi:quote index="1"/> 自闭合渲染为「引用 1」标注，无原文残留', async () => {
        render(
            <QuoteAnnotationsProvider quotes={quotes} onLocate={() => {}}>
                <Markdown content={'前文 <mobi:quote index="1"/> 后文'} />
            </QuoteAnnotationsProvider>,
        )
        const marker = await screen.findByTestId('quote-annotation-1')
        expect(marker).toBeInTheDocument()
        expect(marker.textContent).toMatch(/引用 1|Quote 1/)
        const body = document.body.textContent ?? ''
        expect(body).toContain('前文')
        expect(body).toContain('后文')
        expect(body).not.toContain('<mobi:quote')
    })

    it.each(['<mobi:quote index="1"/>', `${QUOTE_DIRECTIVE}{index="1"}`])('本轮没有引用时，不把上轮的编号标记 %s 漏到回复正文', async (marker) => {
        const previousUser: UserTextBlock = {
            kind: 'user-text', id: 'u1', localId: 'u1', createdAt: 1, blocks: [...quotes],
        }
        const currentUser: UserTextBlock = {
            ...previousUser, id: 'u2', localId: 'u2', createdAt: 2, blocks: [{ type: 'text', text: '继续解释。' }],
        }
        const reply: AgentTextBlock = {
            kind: 'agent-text', id: 'a2', localId: 'a2', createdAt: 3, isSnapshot: false,
            text: `1. 退出时回收进程。\n\n${marker} **这次放宽的是退出时限。**`,
        }
        const onQuoteLocate = vi.fn()
        const { container } = render(withQuoteLookup(
            [previousUser, currentUser, reply], renderChatBlock(reply, { metadata: null, isThinking: false, onQuoteLocate }),
        ))
        await waitFor(() => expect(container.querySelector('strong')).toHaveTextContent('这次放宽的是退出时限。'))
        expect(container.textContent).not.toContain(marker)
        const badge = screen.getByText(/引用 1|Quote 1/).closest('sup')!
        expect(badge).toHaveAttribute('data-quote-unavailable')
        fireEvent.pointerOver(badge, { pointerType: 'mouse' })
        fireEvent.click(badge)
        expect(onQuoteLocate).not.toHaveBeenCalled()
        expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    })

    it('同一轮中插入无引用的用户消息，历史标记仍可定位唯一来源', async () => {
        const first: UserTextBlock = {
            kind: 'user-text', id: 'u1', localId: 'u1', createdAt: 1, blocks: [...quotes],
        }
        const reply: AgentTextBlock = {
            kind: 'agent-text', id: 'a2', localId: 'a2', createdAt: 4, isSnapshot: false,
            text: '<mobi:quote index="1"/> 补充说明。',
        }
        const timeline = [
            first,
            { kind: 'agent-reasoning', id: 'thinking', localId: null, createdAt: 2, text: '处理第一条消息' } as const,
            { ...first, id: 'u2', localId: 'u2', createdAt: 3, blocks: [{ type: 'text' as const, text: '再补一条。' }] },
            reply,
        ]
        render(withQuoteLookup(timeline, renderChatBlock(reply, { metadata: null, isThinking: false })))
        expect(await screen.findByTestId('quote-annotation-1')).toBeInTheDocument()
    })

    it('两条消息各有一个引用 1：按 source 找各自原文，迟到的来源不需要重挂气泡', async () => {
        const first: UserTextBlock = {
            kind: 'user-text', id: 'row-a', localId: 'local-a', createdAt: 1, blocks: [...quotes],
        }
        const second: UserTextBlock = {
            ...first, id: 'row-b', localId: 'local-b', createdAt: 2, blocks: [{ ...quotes[0], messageId: 'm2' }],
        }
        const reply: AgentTextBlock = {
            kind: 'agent-text', id: 'reply', localId: null, createdAt: 3, text:
                '第一条 <mobi:quote index="1" source="local-a"/> 第二条 <mobi:quote index="1" source="local-b"/> 重复 <mobi:quote index="1" source="local-a"/>。',
        }
        const onQuoteLocate = vi.fn()
        const bubble = renderChatBlock(reply, { metadata: null, isThinking: false, onQuoteLocate })
        const { rerender } = render(withQuoteLookup([second, reply], bubble))
        expect(await screen.findByTestId('quote-annotation-1')).toBeInTheDocument()
        const fallback = screen.getAllByText(/引用 1|Quote 1/)[0].closest('sup')!
        expect(fallback).toHaveAttribute('data-quote-unavailable')
        fireEvent.click(fallback)
        expect(onQuoteLocate).not.toHaveBeenCalled()

        rerender(withQuoteLookup([first, second, reply], bubble))
        const links = await screen.findAllByTestId('quote-annotation-1')
        expect(links).toHaveLength(2)
        links.forEach(link => fireEvent.click(link))
        expect(onQuoteLocate.mock.calls.map(([id]) => id)).toEqual(['m1', 'm2'])
    })

    it('没有引用时仍保留行内代码示例及含正文的完整回显', async () => {
        const code = '<mobi:quote index="1"/>'
        const echo = '<mobi:quote index="2">回显内容</mobi:quote>'
        const { container } = render(
            <QuoteAnnotationsProvider onLocate={() => {}}>
                <Markdown content={`用法示例：\`${code}\`。全文回显：${echo}`} />
            </QuoteAnnotationsProvider>,
        )
        await waitFor(() => expect(container.querySelector('code')).toHaveTextContent(code))
        expect(container.textContent).toContain(echo)
    })

    it('未启用回应批注的 Markdown 保留引用标签原文', async () => {
        const literal = '<mobi:quote index="1"/>'
        const { container } = render(<Markdown content={`用法示例：${literal}`} />)
        await waitFor(() => expect(container.textContent).toContain(literal))
    })

    it('legacy 无命名空间 <quote/> 已移除：不渲染标注（标签走 marked 泛 HTML 管线剥除，同 <div> 等未知标签）', async () => {
        const { container } = render(
            <QuoteAnnotationsProvider quotes={quotes} onLocate={() => {}}>
                <Markdown content={'前文 <quote index="1"/> 后文'} />
            </QuoteAnnotationsProvider>,
        )
        await waitFor(() => expect(container.textContent).toContain('前文'))
        expect(container.querySelector('[data-testid="quote-annotation-1"]')).toBeNull()
        expect(container.textContent).toContain('后文')
    })

    it('完整回显形态只取 index：渲染标注且回显内容不重复显示', async () => {
        render(
            <QuoteAnnotationsProvider quotes={quotes} onLocate={() => {}}>
                <Markdown content={'前文 <mobi:quote index="1">被回显的内容</mobi:quote> 后文'} />
            </QuoteAnnotationsProvider>,
        )
        expect(await screen.findByTestId('quote-annotation-1')).toBeInTheDocument()
        const body = document.body.textContent ?? ''
        expect(body).toContain('前文')
        expect(body).toContain('后文')
        // 完整形态被整体替换为标注：内容与标签都不残留
        expect(body).not.toContain('被回显的内容')
        expect(body).not.toContain('<mobi:quote')
    })

    it('降级矩阵：无效编号保留原文，有效但越界的编号显示静态标记', async () => {
        const { container: c0 } = render(
            <QuoteAnnotationsProvider quotes={quotes} onLocate={() => {}}>
                <Markdown content={'前文 <mobi:quote index="0"/> 后文'} />
            </QuoteAnnotationsProvider>,
        )
        await waitFor(() => expect(c0.textContent).toContain('前文'))
        expect(c0.textContent).toContain('<mobi:quote index="0"/>')
        expect(c0.querySelector('[data-testid="quote-annotation-0"]')).toBeNull()

        cleanup()
        // 越界（ctx 只有 1 条引用）
        const { container: c9 } = render(
            <QuoteAnnotationsProvider quotes={quotes} onLocate={() => {}}>
                <Markdown content={'前文 <mobi:quote index="9"/> 后文'} />
            </QuoteAnnotationsProvider>,
        )
        await waitFor(() => expect(c9.textContent).toContain('前文'))
        expect(c9.textContent).not.toContain('<mobi:quote')
        expect(c9.querySelector('[data-quote-unavailable]')).toHaveTextContent(/引用 9|Quote 9/)
        expect(c9.querySelector('[data-testid="quote-annotation-9"]')).toBeNull()
    })

    it('旧 directive index 非法（"1.5"）→ 原文诚实降级，不渲染标注（code-review #4：校验单源）', async () => {
        // parseInt 截断会把 1.5 当合法 1 渲染引用钮——旧路径必须与新 XML 路径同走 parseQuoteIndexAttr
        const { container } = render(
            <QuoteAnnotationsProvider quotes={quotes} onLocate={() => {}}>
                <Markdown content={`前文 ${QUOTE_DIRECTIVE}{index="1.5"} 后文`} />
            </QuoteAnnotationsProvider>,
        )
        await waitFor(() => expect(container.textContent).toContain('前文'))
        expect(container.querySelector('[data-testid="quote-annotation-1"]')).toBeNull()
        expect(container.textContent).toContain(`${QUOTE_DIRECTIVE}{index="1.5"}`)
    })
})
