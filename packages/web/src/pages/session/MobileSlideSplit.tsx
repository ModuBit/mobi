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
 * 移动端滑动分栏：两栏各占满全屏，左右滑动切换（右栏展开 = 滑入全屏盖住左栏）。
 *
 * - 两栏绝对定位全尺寸，只动 transform：零宽度变化 → 零重排零挤压。
 * - 右栏展开时推一条 history 哨兵：全屏手势返回先收起右栏，而不是穿透到路由层退出当前页面。
 * - 减少动态（prefers-reduced-motion）下降级为瞬时切换。
 */

import { useEffect, useRef, type ReactNode } from 'react'
import styled from '@emotion/styled'
import { pushHistoryGuard } from '@/core/lib/drawerHistoryGuard'

/** 滑动时长与缓动（沿用拆出前所在分栏的移动端取值，行为不变） */
const SLIDE_DURATION = '0.3s'
const SLIDE_EASING = 'cubic-bezier(0.4, 0, 0.2, 1)'

/** 两栏绝对定位全尺寸，transform 平移切换 */
const MobileContainer = styled.div`
    position: relative;
    height: 100%;
    overflow: hidden;
`

const MobilePane = styled.div<{ $tx: string }>`
    position: absolute;
    inset: 0;
    transform: translateX(${p => p.$tx});
    transition: transform ${SLIDE_DURATION} ${SLIDE_EASING};

    @media (prefers-reduced-motion: reduce) {
        transition: none;
    }
`

export interface MobileSlideSplitProps {
    /** 左侧内容：收起时全屏可见，展开时向左滑出 */
    left: ReactNode
    /** 右侧内容：收起时停在屏外右侧，展开时滑入全屏 */
    right: ReactNode
    /** 右侧是否展开 */
    expanded: boolean
    /** 展开 / 收起变更（手势返回收起经这里回报） */
    onExpandedChange: (expanded: boolean) => void
}

export function MobileSlideSplit({ left, right, expanded, onExpandedChange }: MobileSlideSplitProps) {
    // 回调用 ref 持有：父组件内联箭头每次渲染都是新引用，直接进依赖会让哨兵反复重推
    const onExpandedChangeRef = useRef(onExpandedChange)
    onExpandedChangeRef.current = onExpandedChange

    useEffect(() => {
        if (!expanded) return
        return pushHistoryGuard(() => onExpandedChangeRef.current(false))
    }, [expanded])

    return (
        <MobileContainer>
            {/* 屏外那一栏 inert + aria-hidden：只靠 transform 移出视口时，它的按钮与输入仍在 Tab 顺序与无障碍树里 */}
            <MobilePane $tx={expanded ? '-100%' : '0'} inert={expanded} aria-hidden={expanded || undefined}>{left}</MobilePane>
            <MobilePane $tx={expanded ? '0' : '100%'} inert={!expanded} aria-hidden={!expanded || undefined}>{right}</MobilePane>
        </MobileContainer>
    )
}
