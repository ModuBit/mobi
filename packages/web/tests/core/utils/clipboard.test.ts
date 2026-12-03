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
 * 剪贴板写入工具：
 * - 双格式（text/plain + text/html）与降级链——「复制按钮粘贴丢样式」的根修
 *   （Tiptap sender 只在剪贴板带 text/html 槽时才解析富文本，writeText 只有 plain 槽）；
 * - markdownToClipboardHtml：消息原文 → 富文本槽 HTML（inline 标记成标签、内嵌 HTML 清洗）。
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { copyTextToClipboard, markdownToClipboardHtml } from '@/core/utils/clipboard'

/** 双格式路径的 ClipboardItem 桩（jsdom 无此构造器）：按 MIME 收 Blob，暴露给断言读内容 */
const clipboardItems: Array<Record<string, Blob>> = []
const writeSpy = vi.fn<(items: ClipboardItem[]) => Promise<void>>()
const writeTextSpy = vi.fn<(text: string) => Promise<void>>()

function stubClipboardItem() {
    vi.stubGlobal('ClipboardItem', class {
        constructor(entries: Record<string, Blob>) {
            clipboardItems.push(entries)
        }
    })
}

beforeEach(() => {
    Object.defineProperty(navigator, 'clipboard', {
        value: { write: writeSpy, writeText: writeTextSpy },
        configurable: true,
        writable: true,
    })
})

afterEach(() => {
    vi.unstubAllGlobals()
    clipboardItems.length = 0
    writeSpy.mockReset()
    writeTextSpy.mockReset()
    vi.restoreAllMocks()
    delete (document as { execCommand?: unknown }).execCommand
})

describe('copyTextToClipboard 双格式', () => {
    it('传 html 且 ClipboardItem 可用 → write 一条 item 含 plain+html 两槽，内容与入参一致', async () => {
        stubClipboardItem()
        writeSpy.mockResolvedValue(undefined)

        const ok = await copyTextToClipboard('需要都支持 `:N`', '<p>需要都支持 <code>:N</code></p>')

        expect(ok).toBe(true)
        expect(writeSpy).toHaveBeenCalledTimes(1)
        expect(writeTextSpy).not.toHaveBeenCalled()
        expect(clipboardItems).toHaveLength(1)
        const entries = clipboardItems[0]!
        expect(Object.keys(entries).sort()).toEqual(['text/html', 'text/plain'])
        expect(await entries['text/plain']!.text()).toBe('需要都支持 `:N`')
        expect(await entries['text/html']!.text()).toBe('<p>需要都支持 <code>:N</code></p>')
    })

    it('不传 html → 走 writeText（纯文本复制行为不变）', async () => {
        writeTextSpy.mockResolvedValue(undefined)

        await copyTextToClipboard('plain only')

        expect(writeTextSpy).toHaveBeenCalledWith('plain only')
        expect(writeSpy).not.toHaveBeenCalled()
    })

    it('ClipboardItem 不可用（旧内核）→ 传了 html 也退回 writeText', async () => {
        writeTextSpy.mockResolvedValue(undefined)

        const ok = await copyTextToClipboard('text', '<p>html</p>')

        expect(ok).toBe(true)
        expect(writeTextSpy).toHaveBeenCalledWith('text')
        expect(writeSpy).not.toHaveBeenCalled()
    })

    it('write 被拒（权限/手势过期）→ 降级 execCommand 写纯文本，仍算成功', async () => {
        stubClipboardItem()
        writeSpy.mockRejectedValue(new DOMException('denied', 'NotAllowedError'))
        // jsdom 没有 execCommand，直接赋值桩（afterEach 删除）
        const execCopy = vi.fn(() => true)
        ;(document as { execCommand?: unknown }).execCommand = execCopy

        const ok = await copyTextToClipboard('fallback', '<p>html</p>')

        expect(ok).toBe(true)
        expect(execCopy).toHaveBeenCalledWith('copy')
    })
})

describe('markdownToClipboardHtml', () => {
    it('行内标记转标签：inline code 成 <code>，加粗成 <strong>——sender 粘贴样式的来源', () => {
        const html = markdownToClipboardHtml('需要都支持 `:N` 和 **加粗**')
        expect(html).toContain('<code>:N</code>')
        expect(html).toContain('<strong>加粗</strong>')
        expect(html).not.toContain('`:N`')
    })

    it('fence 成 <pre><code> 代码块', () => {
        const html = markdownToClipboardHtml('```ts\nconst a = 1\n```')
        expect(html).toContain('<pre><code')
        expect(html).toContain('const a = 1')
    })

    it('breaks:true 对齐气泡渲染（单换行成 <br>）', () => {
        const html = markdownToClipboardHtml('第一行\n第二行')
        expect(html).toContain('第一行<br>第二行')
    })

    it('消息内嵌的原生 HTML 被清洗（事件处理器剥除）——产物会被任意编辑器消费', () => {
        const html = markdownToClipboardHtml('前文 <img src=x onerror="alert(1)"> 后文')
        expect(html).not.toContain('onerror')
        expect(html).toContain('前文')
    })

    it('mobi:// 私有协议 href 剥除（<a> 降为文本），字面文本保留', () => {
        const html = markdownToClipboardHtml('[打开](mobi://file/open?path=demo.ts)')
        expect(html).not.toContain('mobi://')
        expect(html).toContain('打开')
    })

    it('mobi 私有 directive 保持字面文本（不解析不丢失；marked 段落文本不转义引号）', () => {
        const text = '产物 :mobi-artifact{path="/tmp/demo.png"} 在此'
        const html = markdownToClipboardHtml(text)
        expect(html).toContain(':mobi-artifact{path="/tmp/demo.png"}')
    })
})
