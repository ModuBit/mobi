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

import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AppImage } from '@/ui/base/display/AppImage'
import { ensureRendered, readMermaid } from '@/ui/base/markdown/mermaidRender'
import { useMermaidStreamPreview } from '@/ui/base/markdown/useMermaidStreamPreview'

interface Props {
    /** mermaid 源码 */
    code: string
    /** 流式期间已接收的完整行，允许为空。undefined 表示按原文渲染最终结果。 */
    previewCode?: string
}

/**
 * mermaid 图渲染（React 组件，只读预览用）。与编辑器 decoration 共享 mermaidRender
 * 的 svg 缓存，同一份 code 不重复跑 dagre。
 *
 * 缩略图和全屏预览共用同一份 SVG data URL，不在消息列表展开 SVG 节点。
 */
export function MermaidDiagram({ code, previewCode }: Props) {
    const { t } = useTranslation()
    const preview = useMermaidStreamPreview(previewCode)
    const finalCode = previewCode === undefined ? code : undefined
    // ensureRendered 异步完成后 bump tick 重渲染（读缓存已是 ready）
    const [, setTick] = useState(0)
    useEffect(() => {
        if (finalCode === undefined || readMermaid(finalCode).status !== 'loading') return
        let cancelled = false
        void ensureRendered(finalCode).then(() => { if (!cancelled) setTick((t) => t + 1) })
        return () => { cancelled = true }
    }, [finalCode])

    const final = finalCode === undefined ? undefined : readMermaid(finalCode)
    if (final?.status === 'error') {
        return <pre style={{ color: 'var(--ant-color-error, #ff4d4f)', margin: 0, fontSize: 12 }}>{final.error}</pre>
    }
    const dataUrl = final?.dataUrl ?? (preview && code.startsWith(preview.code) ? preview.dataUrl : undefined)
    if (!dataUrl) {
        // 骨架占位（全局 .render-placeholder）：视觉上是图片占位块，aria 补回原文字语义
        return <div className="render-placeholder" role="status" aria-label={t('mermaid.rendering')} />
    }
    const previewLabel = t('mermaid.enlarge')
    return (
        <AppImage
            className="mermaid-diagram"
            classNames={{ root: 'mermaid-preview-trigger', popup: { body: 'mermaid-preview-canvas' } }}
            src={dataUrl}
            alt={t('mermaid.diagram')}
            aria-label={previewLabel}
            data-preview-label={previewLabel}
            draggable={false}
        />
    )
}
