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

import { Layout } from 'antd'
import { AppTooltip } from '@/ui/base/interactive/AppTooltip'
import { IconButton } from '@/ui/base/interactive/IconButton'
import { useTranslation } from 'react-i18next'
import { PanelRight } from 'lucide-react'
import styled from '@emotion/styled'
import { PageHeader } from '@/features/layout/PageHeader'
import { PageFeedbackHeader } from '@/features/layout/PageFeedbackPlacement'
import { ReadyNotificationHeaderSlot } from '@/features/layout/ReadyNotificationHeader'
import { LiveSystemNoticeBar } from '@/pages/session/LiveSystemNoticeBar'
import { SessionContextBar } from '@/pages/session/SessionContextBar'
import { ChatContainer } from '@/pages/session/ChatContainer'
import { ContextRing } from '@/ui/shared/ContextRing'
import { MobileMenuButton } from '@/features/layout/mobileMenu'
import { SidebarToggle } from '@/features/layout/SidebarToggle'
import { PixelAvatar } from '@/ui/pixel-avatar/PixelAvatar'
import { EdgeSwipeBack } from '@/ui/base/interactive/EdgeSwipeBack'
import { useIsMobile } from '@/core/data/hooks/useMediaQuery'
import { useSendMessage } from '@/core/data/hooks/mutations/useSendMessage'
import { emptySegments } from '@/domain/chat/composerSegments'
import { COMPACT_COMMAND } from '@/domain/chat/presentation'
import { useWorkspaceStore } from '@/core/data/stores/workspaceStore'
import type { Session, SessionMetadataSummary } from '@/core/data/api/types'
import type { AgentStatus } from '@/ui/pixel-avatar/types'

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
}

/**
 * 会话页左侧聊天面板（聊天 ↔ 检查器分栏的左栏）
 *
 * 承载 PageHeader（SidebarToggle / 移动端 MobileMenuButton / PixelAvatar / 会话名 /
 * 展开按钮）+ SessionContextBar + ChatContainer。
 * - 展开按钮仅在检视面板收起（!expanded）时显示
 * - 归档会话入口移至会话列表（SidebarWorkspaces / MobileWorkspaceList），避免误触
 * - 移动端另挂 EdgeSwipeBack（左缘右滑开菜单）
 */
export function ChatPane({ sessionId, session, displayName, agentStatus }: ChatPaneProps) {
    const { t } = useTranslation()
    const isMobile = useIsMobile()
    const expanded = useWorkspaceStore((s) => s.getSession(sessionId).expanded)
    const chatHidden = useWorkspaceStore((s) => s.getSession(sessionId).chatHidden)
    const setExpanded = useWorkspaceStore((s) => s.setExpanded)
    // 移动端水位环挂在 header、不经过 composer：压缩动作就地走同一条发送管线
    const running = session.running ?? false
    const compactSend = useSendMessage(sessionId, running)

    const showExpand = !expanded
    // 小屏展开检查器、或桌面检查器独占时，通知交回应用壳，不挂进不可见的聊天栏。
    const showHeaderNotices = !(expanded && (isMobile || chatHidden))

    // header 内容两分支复用（同一时刻只渲染一支，元素复用安全）
    const headerLeft = (
        <>
            <SidebarToggle />
            {isMobile && <MobileMenuButton />}
            <PixelAvatar name={sessionId} status={agentStatus} size={18} />
            <span
                style={{
                    fontFamily: 'var(--font-body)',
                    fontWeight: 500,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    minWidth: 0,
                    flex: '1 1 auto',
                }}
            >
                {displayName}
            </span>
        </>
    )

    const headerRight = (
        <>
            {showHeaderNotices && <ReadyNotificationHeaderSlot />}
            {/* 移动端水位圆环（PC 挂 composer 工具栏）——参照 codex/chatgpt 双端分流 */}
            {isMobile && session.runtimeState?.contextUsage ? (
                <ContextRing
                    usage={session.runtimeState.contextUsage}
                    size={22}
                    placement="bottomRight"
                    onCompact={() => compactSend.mutate({ ...emptySegments(), text: COMPACT_COMMAND })}
                    compactDisabled={running}
                />
            ) : null}
            {showExpand && (
                <AppTooltip title={t('session.inspector.expand')}>
                    <IconButton
                        icon={<PanelRight size={16} />}
                        size={isMobile ? 44 : 24}
                        aria-label={t('session.inspector.expand')}
                        onClick={() => setExpanded(sessionId, true)}
                    />
                </AppTooltip>
            )}
        </>
    )

    // key={sessionId}：切会话必须重新挂载，不能复用组件实例。
    // 聊天容器内部有一批「只在挂载时生效」或「跨会话必须归零」的状态——
    // Virtuoso 的 initialTopMostItemIndex（仅首次挂载定位到底部）、
    // firstItemIndex 累减游标、reconcile 的 prevById 缓存、后台任务完成卡片。
    // 复用实例会让这些状态跨会话泄漏（表现为切会话后停在顶部而非最新消息）。
    // 用 key 交给 React 统一重置，胜过逐个字段手写 reset effect。
    const chatContainer = <ChatContainer key={sessionId} sessionId={sessionId} />

    return (
        <Layout style={{ height: '100%' }}>
            <PageFeedbackHeader active={showHeaderNotices}>
                <PageHeader left={headerLeft} right={headerRight} edgeSwipe={isMobile} />
            </PageFeedbackHeader>

            {/* 实时系统提示横幅（02 票）：warning informational 的 SSE 到达提示，纯内存态刷新即消失 */}
            <LiveSystemNoticeBar sessionId={sessionId} />

            <SessionContextBar
                metadata={session.metadata as SessionMetadataSummary | null}
            />

            <Layout.Content style={{ position: 'relative', overflow: 'hidden' }}>
                <ChatWrapper>
                    {chatContainer}
                </ChatWrapper>
            </Layout.Content>

            {/* 左缘右滑开侧栏（仅移动端；fixed 定位不参与 flex 布局） */}
            {isMobile && <EdgeSwipeBack />}
        </Layout>
    )
}
