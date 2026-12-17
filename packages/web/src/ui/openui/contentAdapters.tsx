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

import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ComponentRenderProps } from '@openuidev/react-lang'
import { useIsStreaming } from '@openuidev/react-lang'
import { openuiLibrary } from '@openuidev/react-ui'
import { AppImage } from '@/ui/base/display/AppImage'
import { TabStrip, TabStripList, TabStripPanel, TabStripTab } from '@/ui/base/interactive/tabStrip'
import AutoDetectCodeBlock from '@/ui/base/markdown/AutoDetectCodeBlock'
import { MarkdownDocument } from '@/ui/base/markdown/MarkdownDocument'

type TabItem = { props?: { value?: string; trigger?: string; content?: unknown } } | null

function OpenUITabs({ props, renderNode }: ComponentRenderProps) {
    const { t } = useTranslation()
    const items = ((props.items ?? []) as TabItem[]).flatMap(item => {
        const tab = item?.props
        return typeof tab?.value === 'string' ? [{ ...tab, value: tab.value }] : []
    })
    const [active, setActive] = useState<string>()
    const userSelected = useRef(false)
    const sizes = useRef(new Map<string, number>())
    const selected = active !== undefined && items.some(item => item.value === active) ? active : items[0]?.value

    // 保留历史自动跟随：用户选择前，选中最后一个有新增内容的页签；封口后复进也用同一规则。
    useEffect(() => {
        if (userSelected.current) return
        const next = new Map<string, number>()
        let candidate: string | undefined
        for (const item of items) {
            const size = JSON.stringify(item.content)?.length ?? 0
            next.set(item.value, size)
            if (size > (sizes.current.get(item.value) ?? 0)) candidate = item.value
        }
        sizes.current = next
        if (candidate !== undefined && candidate !== selected) setActive(candidate)
    })

    if (selected === undefined) return null
    return (
        <div className="openui-tabs-adapter openui-mobi-control">
            <TabStrip value={selected} onValueChange={value => { userSelected.current = true; setActive(value) }}>
                <TabStripList ariaLabel={t('openuiTabs.label')} wrapNavigation overflowLabels={{ left: t('openuiTabs.left'), right: t('openuiTabs.right') }}>
                    {items.map(({ value, trigger }) => <TabStripTab key={value} value={value}>{trigger}</TabStripTab>)}
                </TabStripList>
                {items.map(({ value, content }) => (
                    <TabStripPanel key={value} value={value} className="openui-tabs-adapter-panel">{renderNode(content)}</TabStripPanel>
                ))}
            </TabStrip>
        </div>
    )
}

function OpenUICodeBlock({ props }: ComponentRenderProps) {
    return <AutoDetectCodeBlock code={(props.codeString as string | undefined) ?? ''} explicitLang={props.language as string | undefined} />
}

function OpenUIMarkdown({ props }: ComponentRenderProps) {
    // 流式期间接 drip 打字机（与聊天正文观感一致）；文本逐帧跳变的生硬由 MarkdownDocument 平滑
    const streaming = useIsStreaming()
    const variant = props.variant === 'card' ? ' openui-markdown-renderer-card' : props.variant === 'sunk' ? ' openui-markdown-renderer-card-sunk' : ''
    return <MarkdownDocument className={`openui-markdown-adapter${variant}`} content={props.textMarkdown as string | undefined} streaming={streaming} />
}

function OpenUIImage({ props }: ComponentRenderProps) {
    const src = props.src as string | undefined
    const [failedSrc, setFailedSrc] = useState<string>()
    return (
        <div className="openui-image-adapter">
            {src && <AppImage
                src={src}
                alt={props.alt as string | undefined}
                preview={false}
                width="100%"
                height="100%"
                style={{ margin: 0, objectFit: 'cover', visibility: src === failedSrc ? 'hidden' : undefined }}
                onLoad={() => setFailedSrc(undefined)}
                onError={() => setFailedSrc(src)}
            />}
        </div>
    )
}

/** 只替换 React 渲染器；OpenUI 的既有签名和历史消息不需要迁移。 */
export const openuiContentAdapters = [
    { ...openuiLibrary.components.Tabs, component: OpenUITabs },
    { ...openuiLibrary.components.CodeBlock, component: OpenUICodeBlock },
    { ...openuiLibrary.components.MarkDownRenderer, component: OpenUIMarkdown },
    { ...openuiLibrary.components.Image, component: OpenUIImage },
]
