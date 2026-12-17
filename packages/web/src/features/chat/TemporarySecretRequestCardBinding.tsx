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

import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import type { TemporarySecretRequest } from '@/core/data/api/types'
import { isTemporarySecretWriteOrigin } from '@/core/data/api/temporarySecrets'
import { decideTemporarySecretRequest, useTemporarySecretGeneration } from '@/core/data/temporarySecretProjection'
import { usePageFeedback } from '@/core/feedback/usePageFeedback'
import { TemporarySecretRequestCard } from '@/ui/shared/TemporarySecretRequestCard'

/** 将本登录期的办理与反馈绑定到会话内、跨会话共用的申请卡。 */
export function TemporarySecretRequestCardBinding({ request, embedded }: {
    request: TemporarySecretRequest
    embedded?: boolean
}) {
    const { t } = useTranslation()
    const feedback = usePageFeedback()
    const client = useQueryClient()
    const generation = useTemporarySecretGeneration()

    const decide = async (answer: Parameters<typeof decideTemporarySecretRequest>[3], signal?: AbortSignal) => {
        const result = await decideTemporarySecretRequest(client, generation, request.id, answer, signal)
        if (result === 'gone') feedback.warning(t('temporarySecretRequests.gone'))
        if (!result || result === 'gone' || result === 'settled') return null
        if (result === 'insecureOrigin') return t('temporarySecrets.form.insecureOrigin')
        return t(`temporarySecretRequests.${result}`)
    }

    return (
        <TemporarySecretRequestCard
            name={request.name}
            purpose={request.purpose}
            canWrite={isTemporarySecretWriteOrigin()}
            embedded={embedded}
            onSubmit={async (value, signal) => {
                const error = await decide({ action: 'submit', value }, signal)
                return error === null ? { ok: true } : { ok: false, error }
            }}
            onDeny={async () => {
                const error = await decide({ action: 'deny' })
                if (error === null) return true
                feedback.error(error)
                return false
            }}
        />
    )
}
