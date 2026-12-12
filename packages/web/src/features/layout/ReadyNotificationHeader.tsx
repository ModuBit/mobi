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

import { createContext, useContext, useEffect, useState, type ReactNode, type RefCallback } from 'react'
import { createPortal } from 'react-dom'
import { useLocation, useNavigate } from '@tanstack/react-router'
import styled from '@emotion/styled'
import { Check } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useReadyNotificationStore, type ReadyNotificationItem } from '@/core/data/stores/readyNotificationStore'
import { parseActiveSessionId } from '@/core/notifications'
import { Button } from '@/ui/base/interactive/button/Button'
import { DropdownMenu, type DropdownMenuAnchor } from '@/ui/base/interactive/dropdown-menu/DropdownMenu'
import { useMenuNavigate } from './useMenuNavigate'

const DISPLAY_MS = 6000
const SlotContext = createContext<RefCallback<HTMLDivElement> | null>(null)

const InlineSlot = styled.div`
    display: flex;
    &:empty { display: none; }
`

/** 当前可见的聊天页头提供内联落点。无聊天页头的页面继续由应用壳提示。 */
export function ReadyNotificationHeaderSlot() {
    const ref = useContext(SlotContext)
    return ref ? <InlineSlot ref={ref} /> : null
}

const FallbackRail = styled.div`
    display: flex;
    flex: none;
    justify-content: flex-end;
    padding-inline: 16px;
    padding-top: env(safe-area-inset-top, 0px);
`

const PillButton = styled(Button)`
    max-width: min(216px, 36vw);
    min-height: 40px;
    font-variant-numeric: tabular-nums;
    @media (max-width: 767px) {
        min-height: 44px;
    }
`

export function ReadyNotificationHeader({ children }: { children: ReactNode }) {
    const [slot, setSlot] = useState<HTMLDivElement | null>(null)
    return (
        <SlotContext.Provider value={setSlot}>
            <ReadyPill slot={slot} />
            {children}
        </SlotContext.Provider>
    )
}

function ReadyPill({ slot }: { slot: HTMLDivElement | null }) {
    const { t } = useTranslation()
    const sessionId = useLocation({ select: location => parseActiveSessionId(location.pathname) })
    const items = useReadyNotificationStore(s => s.items)
    const remove = useReadyNotificationStore(s => s.remove)
    useEffect(() => {
        if (sessionId) remove(sessionId)
    }, [sessionId, remove])

    const first = items[0]
    const label = !first ? '' : items.length > 1
        ? t('notification.replyReadyCount', { count: items.length })
        : first.sessionName
            ? t('notification.replyReadyNamed', { name: first.sessionName })
            : t('notification.replyReady')
    const control = first && <PillControl first={first} items={items} label={label} />
    return (
        <>
            <span className="sr-only" role="status" aria-atomic="true">{label}</span>
            {control && (slot ? createPortal(control, slot) : <FallbackRail>{control}</FallbackRail>)}
        </>
    )
}

function PillControl({ first, items, label }: { first: ReadyNotificationItem; items: ReadyNotificationItem[]; label: string }) {
    const navigate = useNavigate()
    const navigateAfterMenu = useMenuNavigate()
    const [hovered, setHovered] = useState(false)
    const [focused, setFocused] = useState(false)
    const [anchor, setAnchor] = useState<DropdownMenuAnchor | null>(null)
    const [menuOpen, setMenuOpen] = useState(false)
    const multiple = items.length > 1

    // 合计展示最新一批；浏览列表或键盘操作时不让提醒从手下消失。
    // 计时只清本批胶囊，不碰独立的会话未读角标。
    useEffect(() => {
        if (hovered || focused || menuOpen) return
        const timer = window.setTimeout(() => useReadyNotificationStore.getState().clear(), DISPLAY_MS)
        return () => window.clearTimeout(timer)
    }, [items, hovered, focused, menuOpen])

    const visit = (item: ReadyNotificationItem) => navigateAfterMenu(() => {
        useReadyNotificationStore.getState().remove(item.sessionId)
        void navigate({ to: item.url })
    })

    return (
        <div
            onPointerEnter={e => { if (e.pointerType === 'mouse') setHovered(true) }}
            onPointerLeave={() => setHovered(false)}
            onFocus={e => setFocused(e.target.matches(':focus-visible'))}
            onBlur={() => setFocused(false)}
        >
            <PillButton
                type="button"
                variant="secondary"
                size="sm"
                labelOverflow="truncate"
                style={{ borderRadius: 999 }}
                aria-label={label}
                aria-haspopup={multiple ? 'menu' : undefined}
                aria-expanded={multiple ? menuOpen : undefined}
                title={multiple ? label : first.sessionName || first.body || label}
                onClick={e => {
                    if (!multiple) {
                        visit(first)
                        return
                    }
                    // 单条与多条共用同一个按钮：新提醒到达时保留正在使用的焦点。
                    setAnchor({ element: e.currentTarget })
                    setMenuOpen(true)
                }}
            >
                <Check size={14} strokeWidth={1.5} />
                {label}
            </PillButton>
            {anchor && (
                <DropdownMenu
                    anchor={anchor}
                    label={label}
                    side="bottom"
                    align="end"
                    open={menuOpen}
                    onOpenChange={setMenuOpen}
                    onClosed={() => setAnchor(null)}
                    items={items.map(item => ({
                        key: item.sessionId,
                        label: item.sessionName || item.body || item.sessionId,
                        title: item.sessionName || item.body,
                        onSelect: () => visit(item),
                    }))}
                />
            )}
        </div>
    )
}
