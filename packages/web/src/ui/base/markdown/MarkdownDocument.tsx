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

import { memo, type FC } from 'react'
import type { ComponentProps } from '@ant-design/x-markdown'
import type { Config as DOMPurifyConfig } from 'dompurify'
import AutoDetectCodeBlock from './AutoDetectCodeBlock'
import { MarkdownSurface, markdownCodeLanguage } from './MarkdownSurface'

// 普通 Markdown 链接和相对路径沿用历史协议范围；不发给宿主 ActionLink。
const DOCUMENT_URL = /^(?:(?:https?|ircs?|mailto|xmpp):|[^:/?#]*(?:[/?#]|$))/i
const SANITIZE: DOMPurifyConfig = {
    USE_PROFILES: { html: true },
    ALLOWED_URI_REGEXP: DOCUMENT_URL,
}

function documentUrl(value?: string): string | undefined {
    return value && DOCUMENT_URL.test(value) ? value : undefined
}

const DocumentLink: FC<ComponentProps<{ href?: string; title?: string }>> = ({ href, title, children }) => {
    const url = documentUrl(href)
    return url ? <a href={url} title={title} target="_blank" rel="noopener noreferrer">{children}</a> : <>{children}</>
}
const DocumentImage: FC<ComponentProps<{ src?: string; alt?: string; title?: string }>> = ({ src, alt, title }) =>
    <img src={documentUrl(src)} alt={alt} title={title} />
const DocumentCode: FC<ComponentProps> = ({ block, lang, className, children }) => (
    block && typeof children === 'string'
        ? <AutoDetectCodeBlock code={children} explicitLang={markdownCodeLanguage(lang, className) ?? 'text'} />
        : <code className={className}>{children}</code>
)
const COMPONENTS = { code: DocumentCode, a: DocumentLink, img: DocumentImage }
const CONFIG = { gfm: false }

/** 嵌套正文只解析 Markdown；原始 HTML 按文本呈现，围栏没有宿主动作、绘图或嵌套 UI 能力。 */
export const MarkdownDocument = memo(function MarkdownDocument({ content, className }: { content?: string; className?: string }) {
    return <MarkdownSurface content={content ?? ''} className={className} escapeRawHtml components={COMPONENTS} config={CONFIG} dompurifyConfig={SANITIZE} />
})
