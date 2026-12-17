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

import { useRef, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import type { TemporarySecretRequest } from '@/core/data/api/types'
import { TemporarySecretRequestCardBinding } from '../TemporarySecretRequestCardBinding'
import { ApprovalNoticeFrame } from './ApprovalNoticeFrame'

export function TemporarySecretNotice({ request, currentSession, navigateAfterMenu }: {
    request: TemporarySecretRequest
    currentSession: boolean
    navigateAfterMenu: (go: () => void) => void
}) {
    const { t } = useTranslation()
    const navigate = useNavigate()
    const [dismissed, setDismissed] = useState(false)
    const surfaceRef = useRef<HTMLElement>(null)
    if (dismissed || currentSession) return null

    const title = t('temporarySecretRequests.title')
    return (
        <ApprovalNoticeFrame
            title={title}
            label={`${title}: ${request.name}`}
            surfaceRef={surfaceRef}
            onOpen={() => navigateAfterMenu(() => {
                // 菜单退场时可能已关闭卡片或在另一端办结；不要再提交旧导航。
                if (!surfaceRef.current) return
                void navigate({ to: '/sessions/$sessionId', params: { sessionId: request.sessionId } })
            })}
            onDismiss={() => setDismissed(true)}
        >
            <TemporarySecretRequestCardBinding request={request} embedded />
        </ApprovalNoticeFrame>
    )
}
