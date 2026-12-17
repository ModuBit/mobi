/*
 * Copyright Maner·Fan
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { Markdown } from '@/ui/base/markdown/Markdown'
import OpenUIRenderer from '@/ui/openui/OpenUIRenderer'

const image = 'data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%2F%3E'
const fence = '```'

const code = (first: string, second?: string) => `root = Stack([tabs])
tabs = Tabs([${second ? 'a, b' : 'a'}])
a = TabItem("a", "Overview", [TextContent(${JSON.stringify(first)})])
${second ? `b = TabItem("b", "Details", [TextContent(${JSON.stringify(second)})])` : ''}`

afterEach(cleanup)

describe('OpenUI 内容复用 Mobi 基础件', () => {
    it('页签保留流式跟随；用户选过后不再抢走，方向键端点循环且内容仍按页切换', async () => {
        const { rerender } = render(<OpenUIRenderer code={code('First')} streaming />)
        expect(await screen.findByRole('tabpanel', { name: 'Overview' })).toHaveTextContent('First')
        rerender(<OpenUIRenderer code={code('First', 'Second')} streaming />)
        expect(await screen.findByRole('tabpanel', { name: 'Details' })).toHaveTextContent('Second')
        const details = screen.getByRole('tab', { name: 'Details' })
        const overview = screen.getByRole('tab', { name: 'Overview' })
        details.focus()
        fireEvent.keyDown(details, { key: 'ArrowRight' })
        expect(overview).toHaveFocus()
        expect(screen.getByRole('tabpanel', { name: 'Overview' })).toHaveTextContent('First')
        rerender(<OpenUIRenderer code={code('First', 'Second grows')} streaming={false} />)
        expect(overview).toHaveAttribute('aria-selected', 'true')
        expect(screen.queryByText('Second grows')).not.toBeInTheDocument()
    })

    it('孤立代理项的页签仍各自关联面板，不影响同围栏的正文', async () => {
        const source = `root = Stack([tabs, TextContent("Sibling content")])
tabs = Tabs([a, b])
a = TabItem(${JSON.stringify('\ud800')}, "First tab", [TextContent("First panel")])
b = TabItem(${JSON.stringify('\ud801')}, "Second tab", [TextContent("Second panel")])`
        render(<OpenUIRenderer code={source} streaming={false} />)
        expect(await screen.findByText('Sibling content')).toBeInTheDocument()
        const first = screen.getByRole('tab', { name: 'First tab' })
        const second = screen.getByRole('tab', { name: 'Second tab' })
        expect(first.id).not.toBe(second.id)
        for (const [tab, name, text] of [[first, 'First tab', 'First panel'], [second, 'Second tab', 'Second panel']] as const) {
            fireEvent.click(tab)
            const panel = screen.getByRole('tabpanel', { name })
            expect(panel).toHaveTextContent(text)
            expect(tab).toHaveAttribute('aria-controls', panel.id)
            expect(panel).toHaveAttribute('aria-labelledby', tab.id)
        }
    })

    it('Markdown 保留普通图片、链接、文本和代码，但不注册嵌套的 OpenUI 控件或宿主动作', async () => {
        const markdown = [
            '## Nested document',
            '![Figure](/figure.svg)',
            '[relative](/docs) · [mail](mailto:docs@example.invalid) · [host](mobi://file/open?path=readme)',
            '<button>HTML sample</button>',
            `${fence}openui\nroot = Stack([Button("Nested action")])\n${fence}`,
        ].join('\n\n')
        render(<OpenUIRenderer streaming={false} code={`root = Stack([MarkDownRenderer(${JSON.stringify(markdown)}, "sunk")])`} />)
        const heading = await screen.findByRole('heading', { name: 'Nested document' })
        expect(heading.closest('.x-markdown')).toBeInTheDocument()
        expect(screen.getByRole('img', { name: 'Figure' })).toHaveAttribute('src', '/figure.svg')
        expect(screen.getByRole('link', { name: 'relative' })).toHaveAttribute('href', '/docs')
        expect(screen.getByRole('link', { name: 'mail' })).toHaveAttribute('href', 'mailto:docs@example.invalid')
        expect(screen.queryByRole('link', { name: 'host' })).not.toBeInTheDocument()
        expect(screen.getByText(/<button>HTML sample<\/button>/)).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'Nested action' })).not.toBeInTheDocument()
        expect(screen.getByText(/root = Stack/).closest('pre')).toBeInTheDocument()
    })

    it('聊天围栏不会把嵌套正文的行内代码误算为块代码，普通代码围栏仍是 pre', async () => {
        const source = `root = Stack([MarkDownRenderer("See \`config.ts\`.")])`
        const { container } = render(<Markdown content={`${fence}openui\n${source}\n${fence}\n\n${fence}\nordinary code\n${fence}`} />)
        expect((await screen.findByText('config.ts', { selector: 'code' })).closest('pre')).toBeNull()
        expect(container.querySelector('pre')).toHaveTextContent('ordinary code')
    })

    it('流式期间嵌套 markdown 走 drip 渐进揭示（不全量瞬显），翻 false 后收敛', async () => {
        // 锁 useIsStreaming 接线：streaming 时 MarkDownRenderer 内容经 useStreamingContent
        // 速率揭示（与聊天正文观感一致），静态路径（非流式）不受影响
        const mdSource = (md: string) => `root = Stack([MarkDownRenderer(${JSON.stringify(md)}, "sunk")])`
        // jsdom 无 rAF：stub rAF + 假时钟 + act 泵（与 useStreamingContent.test.ts 同构）
        let callback: FrameRequestCallback | null = null
        let now = 0
        vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { callback = fn; return 1 })
        vi.stubGlobal('cancelAnimationFrame', () => { callback = null })
        vi.stubGlobal('performance', { now: () => now })
        try {
            const { rerender } = render(<OpenUIRenderer streaming code={mdSource('# Doc')} />)
            await screen.findByRole('heading', { name: 'Doc' })
            const grown = `# Doc\n\n${'paragraph text '.repeat(30)}`
            rerender(<OpenUIRenderer streaming code={mdSource(grown)} />)
            // 少量帧：增量在揭示中，未全显
            for (let i = 0; i < 3; i++) {
                now += 16
                const fn = callback
                callback = null
                act(() => { fn?.(now) })
            }
            const body = screen.getByRole('heading', { name: 'Doc' }).parentElement ?? document.body
            expect(body.textContent).not.toContain('paragraph text paragraph text paragraph text')
            // 封口（streaming 翻 false）：drip 不被中断，继续逐字收敛到全显
            rerender(<OpenUIRenderer code={mdSource(grown)} />)
            // 持续泵帧收敛全显
            for (let i = 0; i < 400; i++) {
                now += 16
                const fn = callback
                callback = null
                act(() => { fn?.(now) })
            }
            expect(screen.getByRole('heading', { name: 'Doc' }).parentElement!.textContent).toContain('paragraph text paragraph text paragraph text')
        } finally {
            vi.unstubAllGlobals()
        }
    })

    it('单图加载失败时保留画框，换来源后不继承失败状态', async () => {
        const source = (src: string) => `root = Stack([Image("Original figure", ${JSON.stringify(src)})])`
        const { rerender } = render(<OpenUIRenderer code={source('/unavailable.png')} streaming />)
        const broken = await screen.findByRole('img', { name: 'Original figure' })
        const frame = broken.closest('.openui-image-adapter')
        fireEvent.error(broken)
        expect(broken).toHaveStyle({ visibility: 'hidden' })
        expect(frame).toBeInTheDocument()
        rerender(<OpenUIRenderer code={source(image)} streaming={false} />)
        const recovered = await screen.findByRole('img', { name: 'Original figure' })
        expect(recovered).toHaveAttribute('src', image)
        expect(recovered.closest('.openui-image-adapter')).toBe(frame)
    })

    it('代码块带 Mobi 语言栏与复制入口，单图不打开预览', async () => {
        const source = `root = Stack([CodeBlock("text", "verbatim sample"), Image("Original figure", ${JSON.stringify(image)})])`
        const { container } = render(<OpenUIRenderer code={source} streaming={false} />)
        const img = await screen.findByRole('img', { name: 'Original figure' })
        expect(img).toHaveAttribute('src', image)
        expect(img.closest('[role="button"]')).toBeNull()
        fireEvent.click(img)
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
        const header = container.querySelector('.code-block-header')
        expect(header).toBeInTheDocument()
        expect(within(header as HTMLElement).getByRole('button')).toBeInTheDocument()
        expect(container.querySelector('code')).toHaveTextContent('verbatim sample')
    })
})
