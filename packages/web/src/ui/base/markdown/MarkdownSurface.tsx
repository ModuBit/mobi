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

import type { CSSProperties, ReactNode } from 'react'
import { XMarkdown, type StreamingOption, type XMarkdownProps } from '@ant-design/x-markdown'
import { isXMarkdownDebugEnabled } from '@/core/lib/xMarkdownDebug'
// 必须排在 '@ant-design/x-markdown' 导入之后（同名 keyframes 后定义者胜，见文件内注释）。
import './markdownOverride.css'

/**
 * StreamingOption 直接用 x-markdown 顶层的对象配置接口（纯对象，不含 boolean）。
 * 不用 NonNullable<XMarkdownProps['streaming']> 建模：上游 streaming 字段是
 * `boolean | StreamingOption`，索引出的联合含 false，凡访问 hasNextChunk 的地方
 * 都要在布尔分支上报错（曾因 tsc 增量缓存未重查而潜伏，2026-12-17 暴露）。
 */

/**
 * 流式渲染默认配置：逐字揭示 + 短淡入。
 *
 * 性能承载（流式渲染开销封顶的两道闸，两处消费方——聊天主线 Markdown 与嵌套正文
 * MarkdownDocument——共用，勿单方面撤）：
 * - `incremental: true` 块级 memo（流式时只重渲染最后一段）：x-markdown 2.10.0 正式包
 *   已自带，不再需要仓库级补丁；但只有 streaming={true} 的布尔预设会附加它，这里传的
 *   是对象配置，必须显式打开——不要因为补丁撤了就删这一行（升级 x-markdown 时的核对项
 *   见 upgrade-deps skill 的 references/x-markdown-patch.md）
 * - 速率平滑由 useStreamingContent（drip）承担：rAF 节流 + 长度自适应间隔，把每帧
 *   re-parse 的量封在缓冲推进量上，内容超长时揭示间隔逐级拉长
 */
export const MARKDOWN_STREAMING_CONFIG: StreamingOption = {
    hasNextChunk: true,
    enableAnimation: true,
    animationConfig: { fadeDuration: 100 },
    incremental: true,
}

/** 聊天与嵌套文档共用排版和渲染引擎；各自声明内容可使用的扩展。 */
export function MarkdownSurface({ className, style, after, ...props }: XMarkdownProps & { style?: CSSProperties; after?: ReactNode }) {
    return (
        <div className={className ? `x-markdown ${className}` : 'x-markdown'} style={{ maxWidth: '100%', ...style }}>
            <XMarkdown {...props} debug={isXMarkdownDebugEnabled()} />
            {after}
        </div>
    )
}

export function markdownCodeLanguage(lang?: string, className?: string): string | undefined {
    // info string 可能附带参数（如 "ts twoslash"），仅取首个 token 作语言。
    return (lang ?? '').split(/\s+/)[0] || className?.match(/language-([^\s]+)/)?.[1]
}
