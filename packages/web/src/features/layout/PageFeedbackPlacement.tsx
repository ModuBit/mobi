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
import { createPortal } from 'react-dom'
import styled from '@emotion/styled'
import { useTranslation } from 'react-i18next'
import { useSseDisconnectNoticeStore } from '@/core/data/stores/sseDisconnectNoticeStore'
import { Alert } from '@/ui/shadcn/alert/alert'
import { PAGE_HEADER_HEIGHT } from './PageHeader'

const ChatSlotContext = createContext<RefCallback<HTMLDivElement> | null>(null)

const ContentWell = styled.div`
    display: flex;
    flex: 1;
    min-width: 0;
    min-height: 0;
`

const AlertGutter = styled.div`
    padding-inline: max(12px, env(safe-area-inset-left, 0px)) max(12px, env(safe-area-inset-right, 0px));
`

const FallbackAlert = styled(Alert)`
    padding-top: calc(var(--space-4) + env(safe-area-inset-top, 0px));
`

function DisconnectAlert({ fallback }: { fallback: boolean }) {
    const { t } = useTranslation()
    const open = useSseDisconnectNoticeStore(s => s.notice === 'visible')
    const dismiss = useSseDisconnectNoticeStore(s => s.dismiss)
    const Notice = fallback ? FallbackAlert : Alert
    return (
        <AlertGutter>
            <Notice open={open} tone="warning" title={t('notification.sseDisconnected')} dismissLabel={t('common.close')} onDismiss={dismiss}>
                {t('notification.sseDisconnectedDesc')}
            </Notice>
        </AlertGutter>
    )
}

/** 聊天页头与状态行同属正常布局；聊天栏被检查器挡住时，应用壳接管。 */
export function PageFeedbackHeader({ active, children }: { active: boolean; children: ReactNode }) {
    const setChatSlot = useContext(ChatSlotContext)
    return (
        <div style={{ flexShrink: 0 }}>
            {children}
            <div ref={active ? setChatSlot : null} />
        </div>
    )
}

/**
 * 唯一断连行移到当前可见页头下方，无聊天页头时走应用壳。
 * 独立的浮层只消费几何值，不随锚点换位重挂（审批表单和焦点不丢）。
 */
export function PageFeedbackPlacement({ children }: { children: ReactNode }) {
    const [chatSlot, setChatSlot] = useState<HTMLDivElement | null>(null)
    const [fallbackSlot, setFallbackSlot] = useState<HTMLDivElement | null>(null)
    const content = useRef<HTMLDivElement>(null)
    const slot = chatSlot ?? fallbackSlot

    useLayoutEffect(() => {
        const page = content.current
        if (!page) return
        const root = document.documentElement
        const remeasure = () => {
            // 有聊天页头时以真实行底为准，包含页头、断连行和窗口标题栏。
            // 其它页没有统一页头，预留一行净空；内容容器的实际顶边已包含壳上的胶囊和断连行。
            const top = chatSlot
                ? `${Math.ceil(chatSlot.getBoundingClientRect().bottom) + 8}px`
                : `calc(${Math.ceil(page.getBoundingClientRect().top) + PAGE_HEADER_HEIGHT + 16}px + env(safe-area-inset-top, 0px))`
            if (root.style.getPropertyValue('--mobi-page-feedback-top') !== top) {
                root.style.setProperty('--mobi-page-feedback-top', top)
            }
        }
        remeasure()
        const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(remeasure)
        observer?.observe(page)
        if (chatSlot?.parentElement) observer?.observe(chatSlot.parentElement)
        window.addEventListener('resize', remeasure)
        return () => {
            observer?.disconnect()
            window.removeEventListener('resize', remeasure)
            root.style.removeProperty('--mobi-page-feedback-top')
        }
    }, [chatSlot])

    return (
        <ChatSlotContext.Provider value={setChatSlot}>
            <div ref={setFallbackSlot} />
            <ContentWell ref={content}>{children}</ContentWell>
            {slot && createPortal(<DisconnectAlert fallback={!chatSlot} />, slot)}
        </ChatSlotContext.Provider>
    )
}
