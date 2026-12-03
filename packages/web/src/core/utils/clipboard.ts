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

import { Marked } from 'marked'
import DOMPurify from 'dompurify'

/**
 * 写剪贴板（navigator.clipboard 失败时降级 execCommand——非安全上下文/旧内核）。
 * 复制按钮与移动端消息长按操作菜单等全站复制场景共用。
 *
 * 传 html 时按浏览器原生（划词）复制语义写 **双格式**：text/plain + text/html。
 * 富文本目标（Tiptap sender 等）读 html 槽保住样式；纯文本目标读 plain 槽拿原文。
 * 这正是「划词复制粘贴 sender 保留样式、复制按钮丢样式」差异的根——原生复制恒带
 * html 槽，writeText 只有 plain 槽。ClipboardItem 值用 Blob（Safari 不收裸字符串）。
 */
export async function copyTextToClipboard(text: string, html?: string): Promise<boolean> {
    try {
        if (html !== undefined && typeof ClipboardItem === 'function') {
            await navigator.clipboard.write([
                new ClipboardItem({
                    'text/plain': new Blob([text], { type: 'text/plain' }),
                    'text/html': new Blob([html], { type: 'text/html' }),
                }),
            ])
            return true
        }
        await navigator.clipboard.writeText(text)
        return true
    } catch {
        // 降级 execCommand（非安全上下文/旧内核/富文本写入被拒——纯文本兜底）；
        // execCommand 本身不可用时按失败处理
        try {
            const textarea = document.createElement('textarea')
            textarea.value = text
            document.body.appendChild(textarea)
            textarea.select()
            const ok = document.execCommand('copy')
            document.body.removeChild(textarea)
            return ok
        } catch {
            return false
        }
    }
}

/**
 * 消息复制专用 marked 实例（gfm + breaks:true 对齐气泡渲染配置，见 Markdown.tsx）：
 * 独立实例不与 composer / 文件编辑器共享单例——避免 options 互相覆盖（ChatInput.tsx 同款理由）。
 */
const clipboardMarked = new Marked({ gfm: true, breaks: true })

/**
 * 消息原文（markdown）→ 剪贴板富文本槽 HTML：marked 直出 + DOMPurify 清洗。
 *
 * 刻意不走气泡的 x-markdown 渲染管线（directive / components 映射）：剪贴板 html 要的是
 * 标准 markdown 语义（code/bold/fence/链接），mobi 私有语法（:mobi-artifact、mobi:// 链接）
 * 保持字面文本——粘到任何地方都不丢原文。DOMPurify 必过：产物会被任意编辑器消费，
 * 消息内嵌的原生 HTML（<img onerror> 等）不得外泄。
 */
export function markdownToClipboardHtml(text: string): string {
    return DOMPurify.sanitize(clipboardMarked.parse(text, { async: false }))
}
