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
 * 「左侧主栏 | 右侧可收起的副栏」分栏壳，建在 ResizablePanels 上。
 *
 * - 左栏只挡最小宽度，不可收起：向左拖进阻力区松手弹回；右栏可收起（向右拖过收起线、键盘），收起期间内容保持挂载，
 *   只被裁剪并退出交互——重开的入口在消费方（如标题栏按钮），所以不带恢复小标签，收起态分隔线不可拖、不可聚焦
 * - 右栏展开态受控：`expanded` 驱动收起 / 展开，分栏组自己落定的收起变化经 `onExpandedChange` 回报
 * - 副栏的目标宽度由分栏组自记（pinWidth="auto"）：首次展开落定时的像素宽（默认份额 80 / 20，受下限约束）就是目标宽度，
 *   之后只有用户显式调宽（拖拽落定、键盘、双击复位）才改它——外层分栏（聊天 ↔ 检查器）、侧栏开关、窗口缩放都由主栏吸收，
 *   副栏宽度不变；检查器窄到主栏放不下 320 时副栏临时让位，拉宽自动恢复。细则在分栏组件；
 *   拖拽期间两栏内容与外层父组件都不重渲
 * - 分隔线平时一条细线，交互时只出握把与两端短线；抓手命中区左右各 6px（组件默认，不继承外层分栏的偏置）
 * - 两侧面板的无障碍名称由消费方传入，本层不含业务语义
 */

import { useId, useRef, type ReactNode } from 'react'
import styled from '@emotion/styled'
import { useTranslation } from 'react-i18next'
import {
    ResizablePanel,
    ResizablePanels,
    type ResizablePanelsHandle,
} from '@/ui/shadcn/resizable-panels/resizable-panels'
import { usePanelsCollapseSync } from '@/ui/base/layout/usePanelsCollapseSync'

/** 左栏最小宽度（px）：到这里开始有阻力，再往左只弹回 */
const LEFT_MIN_WIDTH = 320
/** 右栏最小宽度（px）：再往右拖过收起线即预览收起（收起线由分栏组按最小宽度折算） */
const RIGHT_MIN_WIDTH = 200
/** 默认份额（左 / 右）：相对值，折算成像素时只取两者的比例 */
const DEFAULT_SHARE = { left: 80, right: 20 }

export interface CollapsibleSplitLayoutProps {
    /** 左侧（主）栏内容 */
    left: ReactNode
    /** 右侧（副）栏内容：收起期间保持挂载，只被裁剪并退出交互 */
    right: ReactNode
    /** 右栏是否展开 */
    expanded: boolean
    /** 展开 / 收起变更：分隔线拖过收起线、键盘收起都经这里回报 */
    onExpandedChange: (expanded: boolean) => void
    /** 左栏的无障碍名称（分隔线读它） */
    leftLabel: string
    /** 右栏的无障碍名称 */
    rightLabel: string
}

/** 外壳：在父级的纵向排布里占满剩余高度，分栏组在其中拿到确定高度 */
const Shell = styled.div`
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
`

export function CollapsibleSplitLayout({ left, right, expanded, onExpandedChange, leftLabel, rightLabel }: CollapsibleSplitLayoutProps) {
    const { t } = useTranslation()
    const panelsRef = useRef<ResizablePanelsHandle>(null)
    // 面板 id 内部生成：同一页面可能同时挂多组（检查器里并存多个视图）
    const leftId = useId()
    const rightId = useId()
    const handleCollapsedChange = usePanelsCollapseSync(panelsRef, [false, !expanded], (collapsed) =>
        onExpandedChange(!collapsed[1]),
    )

    return (
        <Shell>
            <ResizablePanels
                ref={panelsRef}
                label={t('common.paneSplit', { left: leftLabel, right: rightLabel })}
                restoreTab={false}
                dividerVisibility="subtle"
                onCollapsedChange={handleCollapsedChange}
            >
                <ResizablePanel
                    id={leftId}
                    label={leftLabel}
                    defaultSize={DEFAULT_SHARE.left}
                    minSize={LEFT_MIN_WIDTH}
                    // 内容贴左不动、只从右侧被裁剪（与侧栏一致）；上游首栏默认贴右，被挤压时内容会跟着分隔线横移
                    anchor="start"
                >
                    {left}
                </ResizablePanel>
                <ResizablePanel
                    id={rightId}
                    label={rightLabel}
                    defaultSize={DEFAULT_SHARE.right}
                    minSize={RIGHT_MIN_WIDTH}
                    collapsible
                    defaultCollapsed={!expanded}
                    // 目标宽度由分栏组自记：外层分栏、侧栏、窗口的变化都由主栏吸收（见头注）
                    pinWidth="auto"
                >
                    {right}
                </ResizablePanel>
            </ResizablePanels>
        </Shell>
    )
}
