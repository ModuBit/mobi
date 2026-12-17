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
import { MarkdownSurface, markdownCodeLanguage, MARKDOWN_STREAMING_CONFIG } from './MarkdownSurface'
import { INCOMPLETE_COMPONENTS } from './markdownIncomplete'
import { useStreamingContent } from '@/ui/shared/useStreamingContent'

// 普通 Markdown 链接和相对路径沿用历史协议范围；不发给宿主 ActionLink。
const DOCUMENT_URL = /^(?:(?:https?|ircs?|mailto|xmpp):|[^:/?#]*(?:[/?#]|$))/i
const SANITIZE: DOMPurifyConfig = {
    USE_PROFILES: { html: true },
    ALLOWED_URI_REGEXP: DOCUMENT_URL,
}

function documentUrl(value?: string): string | undefined {
    return value && DOCUMENT_URL.test(value) ? value : undefined
}

/** HTML 转义(与 x-markdown escapeRawHtml 的 html token 转义同形) */
function escapeHtmlToken(s: string): string {
    return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
}

/** 管线自身产出的流式占位标签(React 组件按名路由),其余原始 HTML 一律转义 */
const INCOMPLETE_TAG_RE = /^<(incomplete-emphasis|incomplete-link|incomplete-inline-code)[\s/>]/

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
// 流式占位组件并入（主聊天线同款）：hasNextChunk 流式缓存把未闭合的强调/链接/行内码
// 序列化成 incomplete-* 标签进 content，无占位组件时整段隐身到闭合——嵌套正文接 drip
// 后同样暴露该观感。占位组件只渲染纯文本（IncompleteLink 的 <a> 无 href 且 pointerEvents:none），
// 不引入宿主动作能力
const COMPONENTS = { code: DocumentCode, a: DocumentLink, img: DocumentImage, ...INCOMPLETE_COMPONENTS }

/**
 * escapeRawHtml 的 html 转义器对管线产出的 incomplete-* 占位标签也一并转义，组件路由
 * 永远不触发（半截语法「隐身」）。在 user config 里再注册 html renderer 覆盖它——Parser
 * 构造序保证 markedConfig 最后 use（同名 renderer 后者胜）：incomplete-* 放行原文交给
 * 组件路由，其余 HTML 维持转义，「原始 HTML 按文本呈现」的安全语义不变。
 */
const CONFIG = {
    gfm: false,
    renderer: {
        html: (token: { raw?: string; text?: string }) => {
            const raw = token.raw ?? token.text ?? ''
            return INCOMPLETE_TAG_RE.test(raw.trim()) ? raw : escapeHtmlToken(raw)
        },
    },
}

/**
 * 嵌套正文只解析 Markdown；原始 HTML 按文本呈现，围栏没有宿主动作、绘图或嵌套 UI 能力。
 *
 * streaming：与聊天主线同构的两层平滑（drip 速率缓冲 + x-markdown 流式动画/块级 memo），
 * 供「内容逐帧跳变」的嵌套语境（openui MarkDownRenderer）消生硬。性能不另设档位——
 * drip 的 rAF 节流与长度自适应揭示间隔、incremental 块级 memo 就是开销封顶（见
 * MARKDOWN_STREAMING_CONFIG 注释）；mount 对齐语义保证历史内容全显、只揭示增量。
 */
export const MarkdownDocument = memo(function MarkdownDocument({ content, className, streaming }: { content?: string; className?: string; streaming?: boolean }) {
    const displayContent = useStreamingContent(content ?? '', streaming)
    return (
        <MarkdownSurface
            content={displayContent}
            className={className}
            escapeRawHtml
            components={COMPONENTS}
            config={CONFIG}
            dompurifyConfig={SANITIZE}
            streaming={streaming ? MARKDOWN_STREAMING_CONFIG : undefined}
        />
    )
})
