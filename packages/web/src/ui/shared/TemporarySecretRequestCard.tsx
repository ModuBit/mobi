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

import { useId, useLayoutEffect, useRef, useState } from 'react'
import styled from '@emotion/styled'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'
import type { TemporarySecretRequest } from '@/core/data/api/types'
import { answerTemporarySecretRequest } from '@/core/data/api/temporarySecretRequests'
import { isTemporarySecretWriteOrigin } from '@/core/data/api/temporarySecrets'
import { refreshTemporarySecretRequests } from '@/core/data/hooks/queries/useTemporarySecretRequests'
import { captureAuthGeneration, isAuthGenerationCurrent } from '@/core/data/stores/authGeneration'
import { usePageFeedback } from '@/core/feedback/usePageFeedback'
import { AwaitingConfirmBadge } from '@/ui/base/display/AwaitingConfirmBadge'
import { Button } from '@/ui/base/interactive/button/Button'
import { TemporarySecretForm, useTemporarySecretForm } from './TemporarySecretForm'

const Card = styled.section<{ $embedded: boolean }>`
    display: grid;
    gap: var(--space-2);
    min-width: 0;
    padding: ${({ $embedded }) => $embedded ? '0' : 'var(--space-3)'};
    border: ${({ $embedded }) => $embedded ? '0' : '1px solid var(--border)'};
    border-radius: var(--radius-panel);
    background: ${({ $embedded }) => $embedded ? 'transparent' : 'var(--surface-raised)'};
    color: var(--foreground);
    overflow-wrap: anywhere;
`

const Heading = styled.div`
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: var(--space-2);
    font-size: var(--text-sm);
`

const Name = styled.code`
    font-size: var(--text-sm);
    font-weight: 600;
`

const Copy = styled.p`
    margin: 0;
    color: var(--text-muted);
    font-size: var(--text-xs);
    text-wrap: pretty;
    white-space: pre-wrap;
`

const Actions = styled.div`
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: var(--space-2);
    @media (pointer: coarse) { & button { min-height: 44px; } }
`

/** 输入区和跨会话通知共用同一个办理交互。明文仅交给活动表单与一次请求。 */
export function TemporarySecretRequestCard({ request, embedded = false }: {
    request: TemporarySecretRequest
    embedded?: boolean
}) {
    const { t } = useTranslation()
    const feedback = usePageFeedback()
    const client = useQueryClient()
    const draft = useTemporarySecretForm()
    const nameId = useId()
    const openButton = useRef<HTMLButtonElement>(null)
    const returnFocus = useRef(false)
    const [open, setOpen] = useState(false)
    const [denying, setDenying] = useState(false)
    const answering = useRef(false)
    const secure = isTemporarySecretWriteOrigin()

    useLayoutEffect(() => {
        if (!open && returnFocus.current) {
            returnFocus.current = false
            openButton.current?.focus({ preventScroll: true })
        }
    }, [open])

    const decide = async (
        answer: Parameters<typeof answerTemporarySecretRequest>[1],
        signal?: AbortSignal,
    ): Promise<{ ok: true } | { ok: false; error: string }> => {
        if (answering.current) return { ok: false, error: t('temporarySecretRequests.unavailable') }
        const generation = captureAuthGeneration()
        if (generation === null) return { ok: false, error: t('temporarySecretRequests.unavailable') }
        answering.current = true
        try {
            // 过期展示按 daemon 时间锚定；能否提交始终以 daemon 裁决为准。
            const result = await answerTemporarySecretRequest(request.id, answer, signal)
            if (!isAuthGenerationCurrent(generation)) return { ok: true }
            if (result === 'gone' || result === 'settled') {
                if (result === 'gone') feedback.warning(t('temporarySecretRequests.gone'))
                void refreshTemporarySecretRequests(client, request.id)
                return { ok: true }
            }
            if (result === 'insecureOrigin') return { ok: false, error: t('temporarySecrets.form.insecureOrigin') }
            if (result === 'uncertain') void refreshTemporarySecretRequests(client)
            return { ok: false, error: t(`temporarySecretRequests.${result}`) }
        } finally {
            answering.current = false
        }
    }

    const deny = async () => {
        if (answering.current) return
        setDenying(true)
        const result = await decide({ action: 'deny' })
        if (!result.ok) feedback.error(result.error)
        else draft.clear()
        setDenying(false)
    }

    return (
        <Card aria-labelledby={nameId} $embedded={embedded}>
            <Heading>
                {embedded ? <Name id={nameId}>{request.name}</Name> : (
                    <strong id={nameId}>{t('temporarySecretRequests.title')}{' · '}<Name>{request.name}</Name></strong>
                )}
                {!embedded && <AwaitingConfirmBadge />}
            </Heading>
            <Copy>{request.purpose}</Copy>
            {!open && <Copy>{t('temporarySecretRequests.scope')}</Copy>}
            {!secure && <Copy>{t('temporarySecrets.form.insecureOrigin')}</Copy>}
            {open && secure ? (
                <TemporarySecretForm
                    draft={draft}
                    fixedName={request.name}
                    submitLabel={t('temporarySecretRequests.submit')}
                    autoFocus
                    onCancel={() => { returnFocus.current = true; setOpen(false) }}
                    onSuccess={() => setOpen(false)}
                    onSubmit={(_name, value, signal) => decide({ action: 'submit', value }, signal)}
                />
            ) : (
                <Actions>
                    <Button type="button" variant="ghost" size="sm" loading={denying} disabled={!secure} onClick={() => void deny()}>
                        {t('temporarySecretRequests.deny')}
                    </Button>
                    <Button type="button" ref={openButton} variant="primary" size="sm" disabled={!secure || denying} onClick={() => setOpen(true)}>
                        {t('temporarySecretRequests.fill')}
                    </Button>
                </Actions>
            )}
        </Card>
    )
}
