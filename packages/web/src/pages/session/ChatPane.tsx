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

import { useLayoutEffect, useRef, type CSSProperties } from 'react'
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

// 只描述装饰层，不参与消息列表的首尾留白或贴底计算。
const CHAT_GLASS_FADE = {
    top: {
        inward: 14, outward: 22,
        ramp: [[0, 0], [8, 0], [20, 5], [36, 18], [52, 39], [68, 63], [84, 85], [95, 98], [100, 100]],
    },
    bottom: {
        inward: 38, outward: 28,
        // 输入卡会遮住中间的装饰层：在卡边前仅凭底色就减弱正文，不能把主要过渡藏在卡后。
        ramp: [[0, 0], [8, 0], [18, 19], [30, 43], [42, 69], [56, 81], [73, 91], [90, 98], [100, 100]],
    },
} as const

function glassTint(edge: keyof typeof CHAT_GLASS_FADE) {
    return CHAT_GLASS_FADE[edge].ramp.map(([at, strength]) =>
        `color-mix(in srgb, var(--chat-glass-color, var(--ant-color-bg-layout)) ${strength}%, transparent) ${at}%`,
    ).join(', ')
}

const ChatLayout = styled(Layout)`
    position: relative;
    height: 100%;
    overflow: hidden;

    /* 实底和渐隐带在控件区内接合：只铺装饰层，不动输入卡或列表的布局。 */
    & [data-chat-glass] {
        position: absolute;
        inset-inline: 0;
        pointer-events: none;

        &::before, &::after {
            content: '';
            position: absolute;
            inset-inline: 0;
        }

        &::before {
            height: calc(var(--chat-glass-inward) + var(--chat-glass-outward));
            /* 背景只用色彩渐隐，滚动时不对消息成像做模糊。 */
            background: linear-gradient(var(--chat-glass-direction), var(--chat-glass-tint));
        }

        &::after {
            background-color: var(--chat-glass-color, var(--ant-color-bg-layout));
        }
    }

    & [data-chat-glass='top'] {
        --chat-glass-direction: to top;
        --chat-glass-tint: ${glassTint('top')};
        --chat-glass-inward: ${CHAT_GLASS_FADE.top.inward}px;
        --chat-glass-outward: ${CHAT_GLASS_FADE.top.outward}px;
        inset-block: 0;
        z-index: -1;

        &::before { inset-block-start: calc(100% - var(--chat-glass-inward)); }
        &::after { inset-block: 0 var(--chat-glass-inward); }
    }

    & [data-chat-glass='bottom'] {
        --chat-glass-direction: to bottom;
        --chat-glass-tint: ${glassTint('bottom')};
        --chat-glass-inward: min(${CHAT_GLASS_FADE.bottom.inward}px, var(--chat-composer-height, 0px));
        --chat-glass-outward: ${CHAT_GLASS_FADE.bottom.outward}px;
        inset-block-end: 0;
        height: var(--chat-composer-height, 0px);
        z-index: 1;

        &::before { inset-block-end: calc(100% - var(--chat-glass-inward)); }
        &::after { inset-block: var(--chat-glass-inward) 0; }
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

    const canvasStyle = isMobile
        ? { backgroundColor: chromeBackground, '--chat-glass-color': chromeBackground } as CSSProperties
        : undefined

    return (
        <ChatLayout style={canvasStyle}>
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
