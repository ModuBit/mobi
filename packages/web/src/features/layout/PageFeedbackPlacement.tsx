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

import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode, type RefCallback } from 'react'
import styled from '@emotion/styled'
import { useTranslation } from 'react-i18next'
import { useSseDisconnectNoticeStore } from '@/core/data/stores/sseDisconnectNoticeStore'
import { Alert, AlertViewport } from '@/ui/shadcn/alert/alert'
import { Z_NAVIGATION_SHEET } from '@/core/config/theme/cssVars'
import { PAGE_HEADER_HEIGHT } from './PageHeader'

const ChatSlotContext = createContext<RefCallback<HTMLDivElement> | null>(null)

const ContentWell = styled.div`
    display: flex;
    flex: 1;
    min-width: 0;
    min-height: 0;
`

const FloatingNotices = styled(AlertViewport)`
    --notice-gutter-start: max(12px, env(safe-area-inset-left, 0px));
    --notice-gutter-end: max(12px, env(safe-area-inset-right, 0px));
    /* 页级提示在菜单和对话框之下；审批与短 Toast 保留自己的层级。 */
    z-index: ${Z_NAVIGATION_SHEET - 1};
    inset-inline-end: var(--notice-gutter-end);
    width: min(420px, calc(100% - var(--notice-gutter-start) - var(--notice-gutter-end)));
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: var(--space-2);
    pointer-events: none;

    @media (max-width: 767px) {
        inset-inline-start: var(--notice-gutter-start);
        margin-inline: auto;
        align-items: center;
    }
`

const AlertSlot = styled.div`
    align-self: stretch;
    &:empty { display: none; }
`

function DisconnectAlert() {
    const { t } = useTranslation()
    const open = useSseDisconnectNoticeStore(s => s.notice === 'visible')
    const dismiss = useSseDisconnectNoticeStore(s => s.dismiss)
    return (
        <AlertSlot>
            <Alert open={open} tone="warning" title={t('notification.sseDisconnected')} dismissLabel={t('common.close')} onDismiss={dismiss}>
                {t('notification.sseDisconnectedDesc')}
            </Alert>
        </AlertSlot>
    )
}

/** 聊天页头只提供几何锚点，提示不渲染到页头内部。 */
export function PageFeedbackHeader({ active, children }: { active: boolean; children: ReactNode }) {
    const setChatSlot = useContext(ChatSlotContext)
    return <div ref={active ? setChatSlot : null} style={{ flexShrink: 0 }}>{children}</div>
}

/**
 * 页头下方共用一条浮层，后续审批与 Toast 只消费它的几何值。
 * 切换可见页头时只移动浮层，不重挂提示或审批表单。
 */
export function PageFeedbackPlacement({ readyNotice, children }: { readyNotice?: ReactNode; children: ReactNode }) {
    const [chatSlot, setChatSlot] = useState<HTMLDivElement | null>(null)
    const content = useRef<HTMLDivElement>(null)
    const notices = useRef<HTMLDivElement>(null)

    useLayoutEffect(() => {
        const page = content.current
        const viewport = notices.current
        if (!page || !viewport) return
        const root = document.documentElement
        const remeasure = () => {
            // 没有可见聊天页头时，按应用内容顶边预留一行头部净空。
            const top = chatSlot
                ? `${Math.ceil(chatSlot.getBoundingClientRect().bottom) + 8}px`
                : `calc(${Math.ceil(page.getBoundingClientRect().top) + PAGE_HEADER_HEIGHT + 16}px + env(safe-area-inset-top, 0px))`
            if (viewport.style.top !== top) viewport.style.top = top
            const height = Math.ceil(viewport.getBoundingClientRect().height)
            const nextTop = height ? `calc(${top} + ${height + 8}px)` : top
            if (root.style.getPropertyValue('--mobi-page-feedback-top') !== nextTop) {
                root.style.setProperty('--mobi-page-feedback-top', nextTop)
            }
        }
        remeasure()
        const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(remeasure)
        observer?.observe(page)
        observer?.observe(viewport)
        if (chatSlot) observer?.observe(chatSlot)
        window.addEventListener('resize', remeasure)
        return () => {
            observer?.disconnect()
            window.removeEventListener('resize', remeasure)
            root.style.removeProperty('--mobi-page-feedback-top')
        }
    }, [chatSlot])

    return (
        <ChatSlotContext.Provider value={setChatSlot}>
            <ContentWell ref={content}>{children}</ContentWell>
            <FloatingNotices ref={notices}>
                <DisconnectAlert />
                {readyNotice}
            </FloatingNotices>
        </ChatSlotContext.Provider>
    )
}
