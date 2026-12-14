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

const Title = styled.span`
    flex: 1 1 auto;
    min-width: 0;
    font-family: var(--font-body);
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
`

/** 归档状态页也能查会话名片，不必为查看信息先取消归档。 */
export function SessionPageHeader({ session, displayName, agentStatus, right }: {
    session: Session
    displayName: string
    agentStatus: AgentStatus
    right?: ReactNode
}) {
    const isMobile = useIsMobile()
    return (
        <PageHeader
            edgeSwipe={isMobile}
            right={right}
            left={(
                <>
                    <SidebarToggle />
                    {isMobile && <MobileMenuButton />}
                    <SessionContextPopover key={session.id} session={session} displayName={displayName} size={isMobile ? 44 : 40}>
                        <PixelAvatar name={session.id} status={agentStatus} size={18} />
                    </SessionContextPopover>
                    <Title>{displayName}</Title>
                </>
            )}
        />
    )
}
