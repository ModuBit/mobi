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

import { Result } from 'antd'
import styled from '@emotion/styled'
import { Archive, WifiOff } from 'lucide-react'
import { Button } from '@/ui/base/interactive/button/Button'
import { useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from '@tanstack/react-router'
import { classifyRequestFailure, extractApiError } from '@/core/data/api/client'
import { useSession } from '@/core/data/hooks/queries/useSession'
import { useSessionArchive, reportUnarchiveFailure } from '@/core/data/hooks/mutations/useSessionArchive'
import { usePageFeedback } from '@/core/feedback/usePageFeedback'
import { useNotificationBadgeStore } from '@/core/data/stores/notificationBadgeStore'
import { ChatPane } from '@/pages/session/ChatPane'
import { InspectorPane } from '@/pages/session/InspectorPane'
import { WorkspaceSplitter } from '@/pages/session/WorkspaceSplitter'
import { SessionPageHeader } from '@/pages/session/SessionPageHeader'
import { PageFeedbackHeader } from '@/features/layout/PageFeedbackPlacement'
import { getAgentStatus } from '@/ui/pixel-avatar/types'
import { MobiLogo } from '@/ui/base/brand/MobiLogo'
import { getSessionDisplayName } from '@/core/utils/sessionUtils'
import { useWakeLock } from '@/core/pwa/useWakeLock'
import { useCompactAction } from './useCompactAction'

interface SessionDetailProps {
    sessionId: string
}

/**
 * 整页状态页（加载占位 / 加载失败）的居中容器。失败卡与加载占位必须同一落点：重取时
 * 两者交替出现（见 SessionLoadFailed），落点不同内容会跳；贴着页顶还会撞上「页头之下」
 * 的通知——手机上断连提示正好压住卡片的图标和标题。
 */
const CenteredState = styled.div`
    display: flex;
    justify-content: center;
    align-items: center;
    height: 100%;
`

const ArchivedPage = styled.div`
    display: flex;
    flex-direction: column;
    height: 100%;
    overflow-y: auto;
`

/**
 * 会话详情加载失败态。断网 / 服务端故障与会话不存在是两回事：前者会话还在，连通恢复后
 * 自动重新加载（react-query 的联网 / 回前台重取，SSE 重连对账也会失效本查询），所以给重试；
 * 只有服务端明确说会话不存在（404）才引导返回首页。成因判据见 classifyRequestFailure。
 *
 * 重试没有按钮级的在途态：无数据的查询一经重取就回到 pending，本卡片整体让位给加载占位，
 * 再失败才回来——那是 react-query 的既定行为，卡片这边不另记状态。
 */
function SessionLoadFailed({ error, onRetry }: { error: unknown; onRetry: () => void }) {
    const { t } = useTranslation()
    const navigate = useNavigate()
    const failure = classifyRequestFailure(error)
    const notFound = failure === 'not-found'
    const unreachable = failure === 'unreachable'

    const content = {
        title: t(unreachable ? 'session.unreachable' : 'session.loadFailed'),
        subTitle: notFound
            ? t('session.notFound')
            : unreachable
                ? t('session.unreachableDesc')
                // 服务端拒绝：它给的原因最准确（如访问被拒的具体缘由）
                : error ? extractApiError(error) : undefined,
        extra: notFound ? (
            <Button variant="primary" onClick={() => navigate({ to: '/' })}>
                {t('common.backHome')}
            </Button>
        ) : (
            <>
                <Button variant="primary" onClick={onRetry}>
                    {t('common.retry')}
                </Button>
                <Button variant="ghost" onClick={() => navigate({ to: '/' })}>
                    {t('common.backHome')}
                </Button>
            </>
        ),
    }

    // 连不上是可自愈的临时态：用断网图标，不用红色错误态（与下方归档状态页同一画法）
    return (
        <CenteredState>
            {unreachable
                ? <Result icon={<WifiOff size={48} />} {...content} />
                : <Result status="error" {...content} />}
        </CenteredState>
    )
}

export function SessionDetail({ sessionId }: SessionDetailProps) {
    const feedback = usePageFeedback()
    const { t } = useTranslation()
    const { data: session, isLoading, error, refetch } = useSession(sessionId)
    const compactAction = useCompactAction(sessionId, session?.running ?? false)
    // 归档会话深链接状态页的原地取消归档（hooks 须在条件 return 之前）
    const { unarchive } = useSessionArchive()

    // 进入 session 详情页时清零未读角标
    const clearBadge = useNotificationBadgeStore((s) => s.clearBadge)
    useEffect(() => {
        if (sessionId) clearBadge(sessionId)
    }, [sessionId, clearBadge])

    const agentStatus = useMemo(
        () =>
            getAgentStatus({
                active: session?.active ?? false,
                running: session?.running ?? false,
                agentState: session?.agentState ?? null,
            }),
        [session?.active, session?.running, session?.agentState],
    )

    // 输出中或等待权限确认时，保持屏幕常亮（PWA/移动端避免错过进度与权限请求）
    useWakeLock(agentStatus === 'outputting' || agentStatus === 'awaiting_auth')

    if (isLoading) {
        return (
            <CenteredState>
                <MobiLogo size={56} />
            </CenteredState>
        )
    }

    if (error || !session) {
        return <SessionLoadFailed error={error} onRetry={() => { void refetch() }} />
    }

    const displayName = getSessionDisplayName(session)

    // 归档深链接仍用状态页替代消息，只复用页头以保留会话名片入口。
    if (session.status === 'archived') {
        return (
            <ArchivedPage>
                <PageFeedbackHeader active>
                    <SessionPageHeader session={session} displayName={displayName} agentStatus={agentStatus} />
                </PageFeedbackHeader>
                <Result
                    icon={<Archive size={48} />}
                    title={t('session.archived.title')}
                    subTitle={t('session.archived.desc')}
                    extra={
                        <Button
                            variant="primary"
                            loading={unarchive.isPending && unarchive.variables === session.id}
                            onClick={() => unarchive.mutate(session.id, {
                                // 失败必须有反馈（409 gate 逐项原因 / 其余通用错误），与归档页同口径
                                onError: (error) => reportUnarchiveFailure(t, error, feedback),
                            })}
                        >
                            {t('session.archived.unarchive')}
                        </Button>
                    }
                />
            </ArchivedPage>
        )
    }

    return (
        <WorkspaceSplitter
            sessionId={sessionId}
            left={
                <ChatPane
                    sessionId={sessionId}
                    session={session}
                    displayName={displayName}
                    agentStatus={agentStatus}
                    {...compactAction}
                />
            }
            right={
                <InspectorPane
                    sessionId={sessionId}
                    active={session?.active ?? false}
                />
            }
        />
    )
}
