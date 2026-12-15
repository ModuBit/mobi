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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import '@/core/config/i18n'
import { Markdown } from '@/ui/base/markdown/Markdown'
import { resetMermaidCache } from '@/ui/base/markdown/mermaidRender'

const FIRST = '```mermaid\nflowchart TD\nA[First] --> B[Second]\n'
const image = (container: HTMLElement) => container.querySelector<HTMLImageElement>('img.mermaid-diagram')
const svg = (container: HTMLElement) => decodeURIComponent(image(container)?.getAttribute('src') ?? '')
const waitForImage = (container: HTMLElement, label: string) =>
    waitFor(() => expect(svg(container)).toContain(label), { timeout: 3000 })

function frame(content: string, streaming = true, typing = false) {
    return <Markdown content={content} streaming={streaming} typing={typing} />
}

describe('聊天 Markdown 的 Mermaid 流式预览', () => {
    beforeEach(() => {
        resetMermaidCache()
        // 使用真实 Mermaid；jsdom 缺失实际排版，只补渲染依赖的 SVG 几何接口。
        Object.defineProperty(SVGElement.prototype, 'getBBox', { configurable: true, value: () => ({ x: 0, y: 0, width: 60, height: 20 }) })
        Object.defineProperty(SVGElement.prototype, 'getComputedTextLength', { configurable: true, value: () => 60 })
    })
    afterEach(() => {
        cleanup()
        Reflect.deleteProperty(SVGElement.prototype, 'getBBox')
        Reflect.deleteProperty(SVGElement.prototype, 'getComputedTextLength')
        vi.unstubAllGlobals()
    })

    it('逐步加入新行；半截标签和未闭合分组不会擦掉已显示的图', async () => {
        const { container, rerender } = render(frame(FIRST))
        await waitForImage(container, 'Second')
        const first = image(container)!
        const firstSrc = first.getAttribute('src')
        const broken = `${FIRST}subgraph Group\nB --> C[Thi`
        rerender(frame(broken))
        expect(image(container)).toBe(first)
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 250)) })
        expect(image(container)).toBe(first)
        expect(first.getAttribute('src')).toBe(firstSrc)
        expect(container.textContent).not.toMatch(/parse error|syntax error/i)

        const complete = `${broken}rd]\nend\n`
        rerender(frame(complete))
        await waitForImage(container, 'Third')
        expect(image(container)).toBe(first)
        rerender(frame(`${complete}\`\`\`\n后续正文`))
        await waitForImage(container, 'Third')
        expect(container.textContent).toContain('后续正文')
        expect(image(container)).toBe(first)
    })

    it('首次进入时从已完整的行向前回退，不擅自补写缺失的 end', async () => {
        const source = '```mermaid\nsequenceDiagram\nAlice->>Bob: First reply\nloop Repeating\nBob->>Alice: Next reply\n'
        const { container } = render(frame(source))
        await waitForImage(container, 'First reply')
        expect(svg(container)).not.toContain('Next reply')
        expect(container.textContent).not.toMatch(/parse error|syntax error/i)
    })

    it.each([
        ['围栏闭合、整条消息仍在继续', '\n```\n后续正文', true],
        ['消息中断、围栏仍没闭合', '', false],
    ])('%s时恢复最终错误提示', async (_label, suffix, streaming) => {
        const invalid = `${FIRST}B --> C[未闭合`
        const { container, rerender } = render(frame(invalid))
        await waitForImage(container, 'Second')
        rerender(frame(`${invalid}${suffix}`, streaming))
        await waitFor(() => expect(container.textContent).toMatch(/parse error|syntax error/i))
        expect(image(container)).toBeNull()
    })

    it('最终消息先到时，逐字揭示的半截源码仍不报错', async () => {
        vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 8))
        vi.stubGlobal('cancelAnimationFrame', clearTimeout)
        const { container, rerender } = render(frame(FIRST, true, true))
        await waitForImage(container, 'Second')
        const first = image(container)
        const broken = `${FIRST}B --> C[Third`
        const errors: string[] = []
        const observer = new MutationObserver(() => {
            if (/parse error|syntax error/i.test(container.textContent ?? '')) errors.push(container.textContent ?? '')
            if (!image(container)) errors.push('图消失')
        })
        observer.observe(container, { childList: true, subtree: true, characterData: true })
        try {
            rerender(frame(`${broken} with a longer label]\n\`\`\``, false, true))
            await waitForImage(container, 'Third with a longer label')
            expect(image(container)).toBe(first)
            expect(errors).toEqual([])
        } finally {
            observer.disconnect()
        }
    })
})
