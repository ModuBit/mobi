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
import styled from '@emotion/styled'
import type { Session } from '@/core/data/api/types'
import { useIsMobile } from '@/core/data/hooks/useMediaQuery'
import { MobileMenuButton } from '@/features/layout/mobileMenu'
import { PageHeader } from '@/features/layout/PageHeader'
import { SidebarToggle } from '@/features/layout/SidebarToggle'
import { PixelAvatar } from '@/ui/pixel-avatar/PixelAvatar'
import type { AgentStatus } from '@/ui/pixel-avatar/types'
import { SessionContextPopover } from './SessionContextPopover'

const MobileHeader = styled.div`
    display: flex;
    align-items: center;
    flex: 1 1 auto;
    min-width: 0;
    gap: 6px;
`

const HeaderAction = styled.span`
    display: inline-flex;
    flex: none;

    & button {
        border-radius: 50%;
        box-shadow: inset 0 0 0 1px var(--border-subtle);
        background: var(--surface-muted);
        --icon-button-pressed-bg: var(--ant-color-fill-secondary);
    }
`

/** 归档状态页也能查会话名片，不必为查看信息先取消归档。 */
export function SessionPageHeader({ session, displayName, agentStatus, right, onCompact, compactDisabled }: {
    session: Session
    displayName: string
    agentStatus: AgentStatus
    right?: ReactNode
    onCompact?: () => void
    compactDisabled?: boolean
}) {
    const isMobile = useIsMobile()
    const context = (
        <SessionContextPopover key={session.id} session={session} displayName={displayName} compact={isMobile} onCompact={onCompact} compactDisabled={compactDisabled}>
            <PixelAvatar name={session.id} status={agentStatus} size={18} />
        </SessionContextPopover>
    )
    return (
        <PageHeader
            edgeSwipe={isMobile}
            right={isMobile ? undefined : right}
            left={isMobile ? (
                <MobileHeader>
                    <HeaderAction><MobileMenuButton /></HeaderAction>
                    {context}
                    {right && <HeaderAction>{right}</HeaderAction>}
                </MobileHeader>
            ) : (
                <>
                    <SidebarToggle />
                    {context}
                </>
            )}
        />
    )
}
