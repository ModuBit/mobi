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

import type { ReactNode } from 'react'
import { Layout } from 'antd'
import styled from '@emotion/styled'
import { shouldNotForwardDollarProps } from '@/core/lib/styledUtils'
import { EDGE_WIDTH } from '@/ui/base/interactive/shouldTriggerSwipe'

/**
 * 页面头部左侧区域
 */
export const HeaderLeft = styled.div`
    display: flex;
    align-items: center;
    gap: 12px;
    overflow: hidden;
    flex: 1 1 auto;
    min-width: 0;
`

/**
 * 页面头部右侧区域
 */
export const HeaderRight = styled.div`
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
`

/** 页面头部行高。左右两栏要共用同一个值——聊天页头与检查器页签条并排，
 *  高度不一致时分隔线上下错位（2026-10-13 实见） */
export const PAGE_HEADER_HEIGHT = 48

const StyledHeader = styled(Layout.Header, {
    shouldForwardProp: shouldNotForwardDollarProps,
})<{ $bg: string; $edgeSwipe: boolean }>`
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 16px;
    /* 留出左缘手势抑制条的独占区域，不让菜单触区依赖合成点击穿透。 */
    padding-left: ${p => p.$edgeSwipe ? `${EDGE_WIDTH}px` : '16px'};
    /* 移动端 PWA standalone 顶部贴状态栏，避让刘海区域；桌面（env=0）不影响 */
    @media (hover: none) and (pointer: coarse) {
        padding-top: max(0px, env(safe-area-inset-top));
    }
    height: auto;
    min-height: ${PAGE_HEADER_HEIGHT}px;
    line-height: normal;
    background: ${p => p.$bg};
    margin-bottom: 2px;
`

interface PageHeaderProps {
    left?: ReactNode
    right?: ReactNode
    edgeSwipe?: boolean
}

/**
 * 统一的页面头部组件，基于 antd Layout.Header
 */
export function PageHeader({ left, right, edgeSwipe = false }: PageHeaderProps) {
    return (
        <StyledHeader $bg="transparent" $edgeSwipe={edgeSwipe}>
            <HeaderLeft>{left}</HeaderLeft>
            {right && <HeaderRight>{right}</HeaderRight>}
        </StyledHeader>
    )
}
