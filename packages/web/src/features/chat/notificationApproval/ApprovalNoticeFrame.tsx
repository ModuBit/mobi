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

import type { ReactNode, Ref } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowRight, X } from 'lucide-react'
import styled from '@emotion/styled'
import { Button } from '@/ui/base/interactive/button/Button'
import { IconButton } from '@/ui/base/interactive/IconButton'

const Surface = styled.article`
    pointer-events: auto;
    display: flex;
    flex: none;
    flex-direction: column;
    gap: var(--space-2);
    min-width: 0;
    padding: var(--space-4);
    border: 1px solid var(--border);
    border-radius: var(--radius-panel);
    background: var(--surface-raised);
    color: var(--foreground);
    box-shadow: var(--shadow-resting);
`

const Heading = styled.header`
    display: flex;
    align-items: center;
    gap: var(--space-2);
`

const Title = styled.strong`
    flex: 1;
    min-width: 0;
    font-size: var(--text-sm);
    font-weight: 500;
    overflow-wrap: anywhere;
`

const VisitButton = styled(Button)`
    flex-shrink: 0;
    @media (pointer: coarse) { min-height: 44px; }
`

const DismissButton = styled(IconButton)`
    flex-shrink: 0;
    @media (pointer: coarse) { min-width: 44px; min-height: 44px; }
`

/** 跨会话待处理通知共用浮动卡壳与导航/关闭锚位。 */
export function ApprovalNoticeFrame({ title, label, onOpen, onDismiss, openOnCardClick, surfaceRef, children }: {
    title: string
    label: string
    onOpen: () => void
    onDismiss: () => void
    openOnCardClick?: boolean
    surfaceRef?: Ref<HTMLElement>
    children: ReactNode
}) {
    const { t } = useTranslation()
    return (
        <Surface ref={surfaceRef} aria-label={label} onClick={openOnCardClick ? onOpen : undefined}>
            <Heading>
                <Title>{title}</Title>
                <VisitButton variant="ghost" size="sm" onClick={e => { e.stopPropagation(); onOpen() }}>
                    {t('notification.openSession')} <ArrowRight size={14} aria-hidden="true" />
                </VisitButton>
                <DismissButton
                    type="button"
                    size={32}
                    icon={<X size={16} strokeWidth={1.75} aria-hidden="true" />}
                    aria-label={t('common.close')}
                    onClick={e => { e.stopPropagation(); onDismiss() }}
                />
            </Heading>
            {children}
        </Surface>
    )
}
