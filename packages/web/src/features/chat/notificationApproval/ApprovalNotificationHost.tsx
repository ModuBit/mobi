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

import { useCallback, useLayoutEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from '@tanstack/react-router'
import styled from '@emotion/styled'
import { useApprovalNotificationStore, type ApprovalNotificationItem } from '@/core/data/stores/approvalNotificationStore'
import { useTemporarySecretRequests } from '@/core/data/hooks/queries/useTemporarySecretRequests'
import { parseActiveSessionId } from '@/core/notifications/parseActiveSessionId'
import { NotificationViewport, type NotificationPlacement } from '@/ui/base/layout/NotificationViewport'
import { ApprovalNotificationCard } from './ApprovalNotificationCard'
import { ApprovalNoticeFrame } from './ApprovalNoticeFrame'
import { TemporarySecretNotice } from './TemporarySecretNotice'

const Viewport = styled(NotificationViewport)`
    --approval-top: var(--mobi-page-feedback-top, calc(64px + env(safe-area-inset-top, 0px) + env(titlebar-area-height, 0px)));
    --approval-gutter-start: max(12px, env(safe-area-inset-left, 0px));
    --approval-gutter-end: max(12px, env(safe-area-inset-right, 0px));
    /* 键盘已在场时优先保证答题空间；否则下方保留 Sender、提示间隙及至少一条短反馈。 */
    --approval-content-reserve: max(0px, calc(184px - var(--kb-inset, 0px)));
    --approval-room: calc(100dvh - var(--approval-top) - var(--kb-inset, 0px) - max(12px, env(safe-area-inset-bottom, 0px)));
    &[data-placement] {
        --approval-room: calc(100dvh - var(--notification-top-inset) - var(--notification-bottom-inset));
    }
    z-index: var(--mobi-z-approval);
    inset-block-start: var(--approval-top);
    inset-inline-end: var(--approval-gutter-end);
    width: min(420px, calc(100% - var(--approval-gutter-start) - var(--approval-gutter-end)));
    max-height: clamp(0px, calc(var(--approval-room) - var(--approval-content-reserve)), 60dvh);
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    overflow: auto;
    overscroll-behavior: contain;

    @media (max-width: 767px) {
        inset-inline-start: var(--approval-gutter-start);
        margin-inline: auto;
    }
`

interface ApprovalNotificationHostProps {
    placement?: NotificationPlacement
    /** 组装层注入布局的导航协调；菜单不在场就立即执行。 */
    navigateAfterMenu: (go: () => void) => void
}

/** 信箱一条对应主树里的一个可操作面板，无倒计时、无淘汰，也不重建查询或主题 Provider。 */
export function ApprovalNotificationHost({ navigateAfterMenu, placement }: ApprovalNotificationHostProps) {
    const { t } = useTranslation()
    const items = useApprovalNotificationStore(s => s.items)
    const secretRequests = useTemporarySecretRequests()
    const activeSessionId = useLocation({ select: location => parseActiveSessionId(location.pathname) })
    const viewportRef = useRef<HTMLDivElement>(null)
    const hasApprovals = items.length > 0
    const hasOtherSecretRequests = secretRequests.some(request => request.sessionId !== activeSessionId)
    const hasItems = hasApprovals || hasOtherSecretRequests

    useLayoutEffect(() => {
        const viewport = viewportRef.current
        if (placement || !hasItems || !viewport) return
        const root = document.documentElement
        const remeasure = () => {
            // Toast 为卡片的实际可见高度让位；多张卡片滚动时不按全部内容的高度占位。
            const height = Math.ceil(viewport.getBoundingClientRect().height)
            root.style.setProperty('--mobi-approval-notices-height', `${height}px`)
            root.style.setProperty('--mobi-approval-notices-gap', height ? '8px' : '0px')
        }
        remeasure()
        const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(remeasure)
        observer?.observe(viewport)
        return () => {
            observer?.disconnect()
            root.style.removeProperty('--mobi-approval-notices-height')
            root.style.removeProperty('--mobi-approval-notices-gap')
        }
    }, [hasItems, placement])

    return (
        <Viewport ref={viewportRef} placement={placement}>
            <span className="sr-only" role="status">
                {hasApprovals && `${t('chat.tool.waitingForApproval')}: ${items.map(item => item.body).join(' · ')}`}
            </span>
            <span className="sr-only" role="status">
                {hasOtherSecretRequests && t('temporarySecretRequests.title')}
            </span>
            {items.map(item => <ApprovalNotice key={item.key} item={item} navigateAfterMenu={navigateAfterMenu} />)}
            {secretRequests.map(request => (
                <TemporarySecretNotice
                    key={`temporary-secret:${request.id}`}
                    request={request}
                    currentSession={request.sessionId === activeSessionId}
                    navigateAfterMenu={navigateAfterMenu}
                />
            ))}
        </Viewport>
    )
}

function ApprovalNotice({ item, navigateAfterMenu }: ApprovalNotificationHostProps & { item: ApprovalNotificationItem }) {
    const { t } = useTranslation()
    const navigate = useNavigate()
    const remove = useApprovalNotificationStore(s => s.remove)
    const dismiss = useCallback(() => remove(item.key), [item.key, remove])
    const openSession = () => navigateAfterMenu(() => {
        // 重开菜单会取消导航；已经关闭或处理的卡片也不再提交在途跳转。
        if (!useApprovalNotificationStore.getState().items.some(i => i.key === item.key)) return
        // 落地地址由 daemon 随通知下发，不在前端重拼路由。
        void navigate({ to: item.url })
        dismiss()
    })
    const title = t('chat.tool.waitingForApproval')

    return (
        <ApprovalNoticeFrame
            title={title}
            label={item.body ? `${title}: ${item.body}` : title}
            onOpen={openSession}
            onDismiss={dismiss}
            openOnCardClick
        >
            <ApprovalNotificationCard item={item} onResolved={dismiss} onOpen={openSession} />
        </ApprovalNoticeFrame>
    )
}
