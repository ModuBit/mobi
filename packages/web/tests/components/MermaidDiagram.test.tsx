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

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { render, waitFor, cleanup, fireEvent, screen, within } from '@testing-library/react'
import i18n from '@/core/config/i18n'
import { resetMermaidCache } from '@/ui/base/markdown/mermaidRender'

// mock mermaid（懒加载动态 import 也被拦截）
const renderMock = vi.fn(async (_id: string, _code: string) => ({ svg: '<svg class="mock-svg">mock</svg>' }))
vi.mock('mermaid', () => ({
    default: {
        initialize: vi.fn(),
        render: renderMock,
    },
}))

import { MermaidDiagram } from '@/ui/base/markdown/MermaidDiagram'

describe('MermaidDiagram', () => {
    // svg 缓存是模块级，跨用例残留会令后续用例命中缓存不触发 render；每例前清空
    beforeEach(() => { renderMock.mockClear(); resetMermaidCache() })
    // vitest 未开 globals，RTL 不自动 cleanup——残留 DOM 会被后续用例的 document 查询误中
    afterEach(() => { cleanup() })

    it('code 变化触发 mermaid.render + 以 <img> data URL 注入 svg（不进内联 DOM）', async () => {
        // 性能关键：mermaid 输出的 SVG 动辄上千 DOM 节点，若内联进 ProseMirror 文档，
        // 每次事务的 view.update 扫过大 SVG 子树会卡死（移动端尤甚）。
        // 故渲染成单个 <img>（src=svg data URL），把上千节点压成 1 个。
        render(<MermaidDiagram code="graph TD; A-->B" />)
        await waitFor(() => expect(renderMock).toHaveBeenCalledWith(expect.any(String), 'graph TD; A-->B'))

        const img = await waitFor(() => {
            const el = document.querySelector('img.mermaid-diagram') as HTMLImageElement | null
            expect(el).not.toBeNull()
            return el!
        })
        // src 是 svg data URL，且包含 mermaid 渲染出的 svg 内容
        const src = img.getAttribute('src') ?? ''
        expect(src.startsWith('data:image/svg+xml')).toBe(true)
        expect(src).toContain('mock-svg')
        // 关键不变量：原始 SVG 不再作为内联 DOM 子树存在
        expect(document.querySelector('svg.mock-svg')).toBeNull()
    })

    it.each(['click', 'Enter'])('用 %s 打开同一张图的预览，不重复渲染', async (input) => {
        await i18n.changeLanguage('zh')
        render(<MermaidDiagram code="graph LR; A-->B" />)
        const trigger = await screen.findByRole('button', { name: '放大查看图表' })
        const thumbnail = within(trigger).getByRole('img', { name: 'Mermaid 图表' })
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

        trigger.focus()
        if (input === 'click') fireEvent.click(thumbnail)
        else fireEvent.keyDown(trigger, { key: 'Enter' })

        const preview = await screen.findByRole('dialog', { name: 'Mermaid 图表' })
        expect(within(preview).getByRole('img', { name: 'Mermaid 图表' })).toHaveAttribute('src', thumbnail.getAttribute('src'))
        expect(renderMock).toHaveBeenCalledTimes(1)
    })

    it('渲染期间显示骨架占位（.render-placeholder，status 语义），完成后被图替换', async () => {
        // 占位是图片占位形态的骨架块（与编辑器 decoration、OpenUIBlock 共用全局类）；
        // 原文字占位读屏可读，换成空色块后 aria-label 必须补回「渲染中」语义
        render(<MermaidDiagram code="graph TD; A-->B" />)
        const placeholder = document.querySelector('.render-placeholder')
        expect(placeholder).not.toBeNull()
        expect(placeholder).toHaveAttribute('role', 'status')
        expect(placeholder!.getAttribute('aria-label')).toBeTruthy()

        await waitFor(() => expect(document.querySelector('img.mermaid-diagram')).not.toBeNull())
        expect(document.querySelector('.render-placeholder')).toBeNull()
    })

    it('渲染失败时保留错误提示，不出现预览入口', async () => {
        renderMock.mockRejectedValueOnce(new Error('Invalid diagram'))
        render(<MermaidDiagram code="not a diagram" />)
        expect(await screen.findByText('Invalid diagram')).toBeInTheDocument()
        expect(screen.queryByRole('button')).not.toBeInTheDocument()
    })

    it('code 变化 → 重新 render', async () => {
        const { rerender } = render(<MermaidDiagram code="graph TD; A-->B" />)
        await waitFor(() => expect(renderMock).toHaveBeenCalledTimes(1))
        renderMock.mockClear()
        rerender(<MermaidDiagram code="sequenceDiagram; A->>B: x" />)
        await waitFor(() => expect(renderMock).toHaveBeenCalledWith(expect.any(String), 'sequenceDiagram; A->>B: x'))
    })

    it('mermaid 输出裸 <br>（DOMPurify HTML void 语法）时，data URL 里的 SVG 仍 XML 合法（自闭合）', async () => {
        // 回归（2026-11-20）：mermaid v12 securityLevel:'strict' 下 label 经 DOMPurify 按
        // HTML 语法序列化，foreignObject 内换行是裸 <br>（无斜杠）；SVG data URL 被浏览器
        // 按 XML 解析，裸 <br> 是未闭合开标签 → 整图加载失败（naturalWidth=0，视觉空白）。
        // 纯 ASCII 单行 label 的图不含 br 所以能渲染，带 <br/> 换行的多行 label 图全炸。
        renderMock.mockImplementationOnce(async () => ({
            svg: '<svg width="100%" viewBox="0 0 227.5 518"><foreignObject><div><p>甲行<br>乙行<img src="x.png"></p></div></foreignObject></svg>',
        }))
        render(<MermaidDiagram code="graph TD; A[多行<br>label]-->B" />)
        const img = await waitFor(() => {
            const el = document.querySelector('img.mermaid-diagram') as HTMLImageElement | null
            expect(el).not.toBeNull()
            return el!
        })
        const svg = decodeURIComponent(img.getAttribute('src')!.slice('data:image/svg+xml,'.length))
        // 裸 void 元素全部规整为自闭合——用 XML 解析器验证（与浏览器加载 data URL SVG 的判定同源）
        const doc = new DOMParser().parseFromString(svg, 'image/svg+xml')
        expect(doc.querySelector('parsererror')).toBeNull()
        expect(svg).toContain('甲行<br/>乙行')
        expect(svg).toContain('<img src="x.png"/>')
        // 回归二（同日）：根 width="100%" 的 SVG 无固有宽 → 气泡宽与 img max-width:100%
        // 双向死锁塌 0×0；须钉成 viewBox 固有宽
        expect(svg).toMatch(/<svg[^>]*width="227.5"/)
        expect(svg).not.toContain('width="100%"')
    })
})
