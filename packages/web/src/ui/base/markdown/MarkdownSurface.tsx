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
import { XMarkdown, type XMarkdownProps } from '@ant-design/x-markdown'
import { isXMarkdownDebugEnabled } from '@/core/lib/xMarkdownDebug'
// 必须排在 '@ant-design/x-markdown' 导入之后（同名 keyframes 后定义者胜，见文件内注释）。
import './markdownOverride.css'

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
