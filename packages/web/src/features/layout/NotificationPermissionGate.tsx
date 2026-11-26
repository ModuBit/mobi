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

import { useMemo, useState } from 'react'
import styled from '@emotion/styled'
import { Button } from '@/ui/base/interactive/button/Button'
import { useTranslation } from 'react-i18next'
import { useNotificationSetup } from '@/core/data/hooks/useNotificationSetup'
import { dismissPermissionPrompt, isPermissionPromptDismissed } from '@/core/notifications/permissionPrompt'

const Prompt = styled.aside`
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px 12px;
    padding: 4px 8px;
    margin: 0 8px;
    border-radius: var(--radius-control);
    background: var(--mobi-hover);
    color: var(--mobi-ink-secondary);
    font-size: var(--text-sm);
    line-height: 1.45;

    strong { color: var(--mobi-ink); }
`

/** 先让用户看到一次真实回复，再就地解释权限用途，不遮挡导航或发出原生弹窗。 */
export function NotificationPermissionGate({ messagesReady, hasCompletedReply }: {
    messagesReady: boolean
    hasCompletedReply: () => boolean
}) {
    const [dismissed, setDismissed] = useState(isPermissionPromptDismissed)
    const canOffer = messagesReady && !dismissed && typeof Notification !== 'undefined' && Notification.permission === 'default'
    const eligible = useMemo(() => canOffer && hasCompletedReply(), [canOffer, hasCompletedReply])
    if (!eligible) return null

    return <PermissionOffer onDismiss={() => {
        dismissPermissionPrompt()
        setDismissed(true)
    }} />
}

function PermissionOffer({ onDismiss }: { onDismiss: () => void }) {
    const { t } = useTranslation()
    const { permission, enable } = useNotificationSetup('', { readSubscription: false })
    if (permission !== 'default') return null

    return (
        <Prompt aria-label={t('notification.permissionRequest')}>
            <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                <strong>{t('notification.permissionRequest')}</strong>{' '}
                {t('notification.permissionRequestDesc')}
            </div>
            <div style={{ display: 'flex', gap: 4, marginInlineStart: 'auto' }}>
                <Button variant="ghost" size="sm" onClick={onDismiss}>{t('notification.permissionLater')}</Button>
                <Button variant="secondary" size="sm" onClick={() => { void enable() }}>
                    {t('notification.permissionRequestBtn')}
                </Button>
            </div>
        </Prompt>
    )
}
