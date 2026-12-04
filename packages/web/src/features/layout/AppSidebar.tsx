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

import { useEffect, useRef, type MouseEvent } from 'react'
import { theme as antTheme } from 'antd'
import styled from '@emotion/styled'
import { useUiStore } from '@/core/data/stores/uiStore'
import { useIsMobile } from '@/core/data/hooks/useMediaQuery'
import { SidebarHeader } from './SidebarHeader'
import { SidebarNav } from './SidebarNav'
import { SidebarWorkspaces } from './SidebarWorkspaces'
import { SidebarFooter } from './SidebarFooter'
import { useWco } from './useWindowControlsOverlay'

const { useToken } = antTheme

/**
 * 侧边栏主体：铺满所在分栏面板，包含 Logo、导航、会话列表、底部操作。
 * 宽度（可拖拽调宽的目标宽度）、收起 / 展开的裁剪与淡出都归外层分栏 ResizablePanels——
 * 这里不再自带定宽与宽度动画
 */
const SidebarBody = styled.div<{
    $token: ReturnType<typeof useToken>['token']
}>`
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: ${props => props.$token.colorBgContainer};
`

/** 焦点回到原历史条目，不能拿 pathname 当键（同一 URL 可出现多次）。 */
function routerHistoryKey(state: { __TSR_key?: unknown } | null | undefined): string | undefined {
    const key = state?.__TSR_key
    return typeof key === 'string' ? key : undefined
}

/**
 * 侧边栏主组件
 * 桌面端可调宽侧边栏，包含 Logo、导航、会话列表、底部操作；
 * 宽度跟随所在分栏面板，收起 / 展开由分栏裁剪与淡出
 */
export function AppSidebar() {
    const { token } = useToken()
    const isMobile = useIsMobile()
    const sidebarExpanded = useUiStore((s) => s.sidebarExpanded)
    // WCO 模式下 Logo + 收起按钮已上移到 WcoTitleBar，SidebarHeader 不再渲染
    const isWco = useWco()
    const keyboardOrigins = useRef(new Map<string, HTMLAnchorElement>())

    // 只记从键盘打开会话的历史条目；鼠标切页和普通前进不抢焦点。
    const rememberKeyboardOrigin = (event: MouseEvent<HTMLElement>) => {
        if (event.detail !== 0 || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
        const target = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[data-session-link]') : null
        const key = routerHistoryKey(window.history.state)
        if (!target || key === undefined || target.pathname === window.location.pathname) return
        const origins = keyboardOrigins.current
        origins.delete(key)
        origins.set(key, target)
        if (origins.size > 32) {
            const oldest = origins.keys().next().value
            if (oldest) origins.delete(oldest)
        }
    }

    useEffect(() => {
        if (isMobile || !sidebarExpanded) return
        let frame = 0
        const restore = (event: PopStateEvent) => {
            cancelAnimationFrame(frame)
            const key = routerHistoryKey(event.state)
            if (key === undefined) return
            const target = keyboardOrigins.current.get(key)
            if (!target) return
            keyboardOrigins.current.delete(key)
            frame = requestAnimationFrame(() => {
                if (target.isConnected && target.getClientRects().length > 0) target.focus({ preventScroll: true })
            })
        }
        window.addEventListener('popstate', restore)
        return () => {
            window.removeEventListener('popstate', restore)
            cancelAnimationFrame(frame)
        }
    }, [isMobile, sidebarExpanded])

    // 移动端不渲染（使用 Drawer）
    if (isMobile) {
        return null
    }

    return (
        // 区域标注：dev-only layout-shift 归因观测器（core/lib/layoutShiftObserver）消费
        <SidebarBody $token={token} data-perf-region="sidebar" onClickCapture={rememberKeyboardOrigin}>
            {!isWco && <SidebarHeader />}
            <SidebarNav />
            <SidebarWorkspaces />
            <SidebarFooter />
        </SidebarBody>
    )
}
