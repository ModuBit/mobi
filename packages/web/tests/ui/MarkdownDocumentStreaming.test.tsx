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
import { act, cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { MarkdownDocument } from '@/ui/base/markdown/MarkdownDocument'

/**
 * jsdom 无 rAF（见 memory/jsdom 纪律）：流式揭示必须 stub rAF + 假时钟 + 手动泵帧，
 * 否则 drip 不转、断言拿到的是空壳假象。时钟三件套与 useStreamingContent.test.ts
 * 同构：rAF / performance.now 一并 stub（tick 内计时走 performance.now，不同步 stub
 * 则 dt 恒 0、揭示永不推进），泵动包 act 让 setState 真正 flush 到 DOM。
 */
function stubRaf() {
    let callback: FrameRequestCallback | null = null
    let now = 0
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { callback = fn; return 1 })
    vi.stubGlobal('cancelAnimationFrame', () => { callback = null })
    vi.stubGlobal('performance', { now: () => now })
    return {
        pump(ms = 16) {
            now += ms
            const fn = callback
            callback = null
            act(() => { fn?.(now) })
        },
        restore() {
            vi.unstubAllGlobals()
        },
    }
}

describe('MarkdownDocument 流式档（嵌套正文的打字机平滑）', () => {
    let raf: ReturnType<typeof stubRaf>
    beforeEach(() => { raf = stubRaf() })
    afterEach(() => { raf.restore(); cleanup() })

    it('非流式（默认）立即全显——历史消息与静态渲染零开销，语义不变', () => {
        const { container } = render(<MarkdownDocument content="# Hello\n\nWorld body" />)
        expect(container.textContent).toContain('World body')
    })

    it('mount 时已有内容对齐全显（drip 只揭示 mount 后的增量，不重放旧内容）', () => {
        const { container, rerender } = render(<MarkdownDocument content="# Already here" streaming />)
        expect(container.textContent).toContain('Already here')
        // 增量到达后泵帧：新内容渐进揭示，不瞬间全显
        const grown = `# Already here\n\n${'more text '.repeat(30)}`
        rerender(<MarkdownDocument content={grown} streaming />)
        raf.pump(16)
        raf.pump(16)
        raf.pump(16)
        expect(container.textContent).not.toContain('more text more text more text')
    })

    it('持续泵帧后收敛到全显（流式期间追平缓冲）', () => {
        const { container, rerender } = render(<MarkdownDocument content="# Start" streaming />)
        const grown = `# Start\n\n${'content chunk '.repeat(40)}`
        rerender(<MarkdownDocument content={grown} streaming />)
        for (let i = 0; i < 400; i++) raf.pump(16)
        expect(container.textContent).toContain('content chunk content chunk content chunk')
    })

    it('streaming 翻 false 后继续逐字收敛到全显（不被打断性全显覆盖）', () => {
        const { container, rerender } = render(<MarkdownDocument content="# Start" streaming />)
        const grown = `# Start\n\n${'tail text '.repeat(20)}`
        rerender(<MarkdownDocument content={grown} streaming />)
        raf.pump(16)
        rerender(<MarkdownDocument content={grown} />)
        for (let i = 0; i < 200; i++) raf.pump(16)
        expect(container.textContent).toContain('tail text tail text tail text')
    })

    it('流式期间未闭合的强调不隐身（incomplete 占位渐进可见）', () => {
        // hasNextChunk 流式缓存把未闭合 token 扣进 pending，无占位组件时整段隐身到闭合
        //（主聊天线已修的观感问题）；MarkdownDocument 须并入同款占位组件
        render(<MarkdownDocument content="正文 **很长的强调内容" streaming />)
        expect(screen.getByText('很长的强调内容').closest('strong')).not.toBeNull()
    })
})
