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

import { useId, useLayoutEffect, useRef, type CSSProperties } from 'react'
import { Layout } from 'antd'
import { AppTooltip } from '@/ui/base/interactive/AppTooltip'
import { IconButton } from '@/ui/base/interactive/IconButton'
import { useTranslation } from 'react-i18next'
import { PanelRight } from 'lucide-react'
import styled from '@emotion/styled'
import { PageFeedbackHeader } from '@/features/layout/PageFeedbackPlacement'
import { LiveSystemNoticeBar } from '@/pages/session/LiveSystemNoticeBar'
import { SessionPageHeader } from '@/pages/session/SessionPageHeader'
import { ChatContainer } from '@/pages/session/ChatContainer'
import { EdgeSwipeBack } from '@/ui/base/interactive/EdgeSwipeBack'
import { useIsMobile } from '@/core/data/hooks/useMediaQuery'
import { CHROME_BG } from '@mobi/shared'
import { resolveTheme, useUiStore } from '@/core/data/stores/uiStore'
import { useWorkspaceStore } from '@/core/data/stores/workspaceStore'
import type { Session } from '@/core/data/api/types'
import type { AgentStatus } from '@/ui/pixel-avatar/types'

const CHAT_GLASS_EDGES = ['top', 'bottom'] as const
// 从阅读区侧到屏幕边缘。内侧留一小段零贡献区，让模糊和底色在裁边前都已完全退出。
const CHAT_GLASS_RAMP = [[0, 0], [18, 0], [36, 18], [65, 74], [90, 100]] as const
const chatGlassTint = CHAT_GLASS_RAMP.map(([at, strength]) =>
    `color-mix(in srgb, var(--chat-glass-color, var(--ant-color-bg-layout)) ${strength * 0.82}%, transparent) ${at}%`,
).join(', ')

function encodeGlassRamp(edge: typeof CHAT_GLASS_EDGES[number]) {
    const stops = CHAT_GLASS_RAMP.map(([at, strength]) => `<stop offset="${at}%" stop-opacity="${strength / 100}"/>`).join('')
    const [start, end] = edge === 'top' ? [1, 0] : [0, 1]
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><defs><linearGradient id="ramp" x1="0" x2="0" y1="${start}" y2="${end}">${stops}</linearGradient></defs><path d="M0 0h100v100H0z" fill="url(#ramp)"/></svg>`
    return `data:image/svg+xml,${encodeURIComponent(svg)}`
}

const chatGlassRamps = { top: encodeGlassRamp('top'), bottom: encodeGlassRamp('bottom') }

function ChatGlassFilters({ id }: { id: string }) {
    return (
        <svg aria-hidden="true" width="0" height="0" style={{ position: 'absolute' }}>
            <defs>
                {CHAT_GLASS_EDGES.map(edge => (
                    // 直接对滤镜的输出衰减。不能用 CSS mask-image 给 backdrop 收尾：
                    // 在实际会话的叠层里 Chromium 仍把模糊画满矩形，直到边界才一刀切。
                    <filter key={edge} id={`${id}-${edge}`} x="0" y="0" width="1" height="1"
                        filterUnits="objectBoundingBox" primitiveUnits="objectBoundingBox" colorInterpolationFilters="sRGB">
                        <feImage href={chatGlassRamps[edge]} x="0" y="0" width="1" height="1"
                            preserveAspectRatio="none" result="ramp" />
                        <feGaussianBlur in="SourceGraphic" stdDeviation=".014 .13" edgeMode="duplicate" result="frost" />
                        <feComposite in="frost" in2="ramp" operator="in" />
                    </filter>
                ))}
            </defs>
        </svg>
    )
}

const ChatLayout = styled(Layout)`
    position: relative;
    height: 100%;
    overflow: hidden;

    /* 磨砂只在装饰层上做：不改变输入框、浮层的定位坐标，也不拦截下面的滚动。 */
    & [data-chat-glass] {
        position: absolute;
        inset-inline: 0;
        pointer-events: none;
        /* 不实现 SVG backdrop 滤镜的浏览器仍可用连续的渐变底色，不回退成矩形模糊。 */
        background: linear-gradient(var(--chat-glass-direction), ${chatGlassTint});
        -webkit-backdrop-filter: var(--chat-glass-filter);
        backdrop-filter: var(--chat-glass-filter);
    }

    & [data-chat-glass='top'] {
        --chat-glass-direction: to top;
        --chat-glass-filter: var(--chat-glass-top-filter);
        inset-block: 0;
        z-index: -1;
    }

    & [data-chat-glass='bottom'] {
        --chat-glass-direction: to bottom;
        --chat-glass-filter: var(--chat-glass-bottom-filter);
        inset-block-end: 0;
        height: var(--chat-composer-height, 0px);
        z-index: 1;
    }
`

const HeaderChrome = styled.div`
    position: relative;
    flex: none;
    z-index: 11;
    pointer-events: none;

    & button, & a, & [data-chat-live-notice] { pointer-events: auto; }
`

const ChatWrapper = styled.div`
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
`

export interface ChatPaneProps {
    sessionId: string
    session: Session
    displayName: string
    agentStatus: AgentStatus
    onCompact: () => void
    compactDisabled: boolean
}

/**
 * 会话页左侧聊天面板（聊天 ↔ 检查器分栏的左栏）
 *
 * 承载 PageHeader（SidebarToggle / 移动端 MobileMenuButton / PixelAvatar / 会话名 /
 * 展开按钮）+ ChatContainer；工作目录、分支和工作树由页头头像打开。
 * - 展开按钮仅在检视面板收起（!expanded）时显示
 * - 归档会话入口移至会话列表（SidebarWorkspaces / MobileWorkspaceList），避免误触
 * - 移动端另挂 EdgeSwipeBack（左缘右滑开菜单）
 */
export function ChatPane({ sessionId, session, displayName, agentStatus, onCompact, compactDisabled }: ChatPaneProps) {
    const { t } = useTranslation()
    const isMobile = useIsMobile()
    // 手机会话画布贴住状态栏：浅色容器面与系统栏同色，深色沿用原画布；桌面不换底色。
    const chromeBackground = useUiStore((s) => CHROME_BG[resolveTheme(s.theme, s.systemIsDark)])
    const expanded = useWorkspaceStore((s) => s.getSession(sessionId).expanded)
    const chatHidden = useWorkspaceStore((s) => s.getSession(sessionId).chatHidden)
    const setExpanded = useWorkspaceStore((s) => s.setExpanded)
    const glassId = useId()
    const headerRef = useRef<HTMLDivElement>(null)
    const chatRef = useRef<HTMLDivElement>(null)

    useLayoutEffect(() => {
        const header = headerRef.current
        const chat = chatRef.current
        if (!header || !chat) return
        // 原页头（含安全区和实时提示）仍参与版面。只把它的实际高度借给滚动绘制层。
        const measure = () => chat.style.setProperty('--chat-header-height', `${header.getBoundingClientRect().height}px`)
        measure()
        const observer = new ResizeObserver(measure)
        observer.observe(header)
        return () => observer.disconnect()
    }, [])

    const showExpand = !expanded
    // 小屏展开检查器、或桌面检查器独占时，通知交回应用壳，不挂进不可见的聊天栏。
    const showHeaderNotices = !(expanded && (isMobile || chatHidden))

    const headerRight = showExpand ? (
        <AppTooltip title={t('session.inspector.expand')}>
            <IconButton
                icon={<PanelRight size={16} />}
                size={isMobile ? 44 : 24}
                aria-label={t('session.inspector.expand')}
                onClick={() => setExpanded(sessionId, true)}
            />
        </AppTooltip>
    ) : null

    // key={sessionId}：切会话必须重新挂载，不能复用组件实例。
    // 聊天容器内部有一批「只在挂载时生效」或「跨会话必须归零」的状态——
    // Virtuoso 的 initialTopMostItemIndex（仅首次挂载定位到底部）、
    // firstItemIndex 累减游标、reconcile 的 prevById 缓存、后台任务完成卡片。
    // 复用实例会让这些状态跨会话泄漏（表现为切会话后停在顶部而非最新消息）。
    // 用 key 交给 React 统一重置，胜过逐个字段手写 reset effect。
    const chatContainer = <ChatContainer key={sessionId} sessionId={sessionId} onCompact={onCompact} compactDisabled={compactDisabled} />

    const canvasStyle = {
        '--chat-glass-top-filter': `url("#${glassId}-top")`,
        '--chat-glass-bottom-filter': `url("#${glassId}-bottom")`,
        ...(isMobile && { backgroundColor: chromeBackground, '--chat-glass-color': chromeBackground }),
    } as CSSProperties

    return (
        <ChatLayout style={canvasStyle}>
            <ChatGlassFilters id={glassId} />
            <HeaderChrome ref={headerRef}>
                <div data-chat-glass="top" aria-hidden="true" />
                <PageFeedbackHeader active={showHeaderNotices}>
                    <SessionPageHeader
                        session={session}
                        displayName={displayName}
                        agentStatus={agentStatus}
                        right={headerRight}
                        onCompact={isMobile ? onCompact : undefined}
                        compactDisabled={compactDisabled}
                    />
                </PageFeedbackHeader>

                {/* 实时系统提示保持原位并可操作，也计入阅读区上方占位。 */}
                <div data-chat-live-notice><LiveSystemNoticeBar sessionId={sessionId} /></div>
            </HeaderChrome>

            <Layout.Content style={{ position: 'relative' }}>
                <ChatWrapper ref={chatRef}>
                    {chatContainer}
                </ChatWrapper>
            </Layout.Content>

            {/* 左缘右滑开侧栏（仅移动端；fixed 定位不参与 flex 布局） */}
            {isMobile && <EdgeSwipeBack />}
        </ChatLayout>
    )
}
