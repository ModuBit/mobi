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
import { AwaitingConfirmBadge } from '@/ui/base/display/AwaitingConfirmBadge'
import { Button } from '@/ui/base/interactive/button/Button'
import { TemporarySecretDraftScope, TemporarySecretForm, useTemporarySecretForm, type TemporarySecretSubmitResult } from './TemporarySecretForm'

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

/** 输入区和跨会话通知共用同一个办理交互；由调用方注入提交及拒绝动作。 */
export function TemporarySecretRequestCard({ name, purpose, canWrite, onSubmit, onDeny, embedded = false }: {
    name: string
    purpose: string
    canWrite: boolean
    onSubmit: (value: string, signal: AbortSignal) => Promise<TemporarySecretSubmitResult>
    onDeny: () => Promise<boolean>
    embedded?: boolean
}) {
    const { t } = useTranslation()
    const draft = useTemporarySecretForm()
    const nameId = useId()
    const openButton = useRef<HTMLButtonElement>(null)
    const returnFocus = useRef(false)
    const [open, setOpen] = useState(false)
    const [denying, setDenying] = useState(false)
    const answering = useRef(false)

    useLayoutEffect(() => {
        if (!open && returnFocus.current) {
            returnFocus.current = false
            openButton.current?.focus({ preventScroll: true })
        }
    }, [open])

    const withAnswerLock = async <T,>(action: () => Promise<T>) => {
        if (answering.current) return
        answering.current = true
        try {
            return await action()
        } finally {
            answering.current = false
        }
    }

    const deny = () => withAnswerLock(async () => {
        setDenying(true)
        try {
            if (await onDeny()) draft.clear()
        } finally {
            setDenying(false)
        }
    })

    const submit = async (_name: string, value: string, signal: AbortSignal): Promise<TemporarySecretSubmitResult> =>
        await withAnswerLock(() => onSubmit(value, signal)) ?? { ok: false, error: t('temporarySecretRequests.unavailable') }

    return (
        <Card aria-labelledby={nameId} $embedded={embedded}>
            <Heading>
                {embedded ? <Name id={nameId}>{name}</Name> : (
                    <strong id={nameId}>{t('temporarySecretRequests.title')}{' · '}<Name>{name}</Name></strong>
                )}
                {!embedded && <AwaitingConfirmBadge />}
            </Heading>
            <Copy>{purpose}</Copy>
            {!open && <Copy>{t('temporarySecretRequests.scope')}</Copy>}
            {!canWrite && <Copy>{t('temporarySecrets.form.insecureOrigin')}</Copy>}
            {open && canWrite ? (
                <TemporarySecretDraftScope draft={draft}>
                    <TemporarySecretForm
                        fixedName={name}
                        submitLabel={t('temporarySecretRequests.submit')}
                        autoFocus
                        onCancel={() => { returnFocus.current = true; setOpen(false) }}
                        onSuccess={() => setOpen(false)}
                        onSubmit={submit}
                    />
                </TemporarySecretDraftScope>
            ) : (
                <Actions>
                    <Button type="button" variant="ghost" size="sm" loading={denying} disabled={!canWrite} onClick={() => void deny()}>
                        {t('temporarySecretRequests.deny')}
                    </Button>
                    <Button type="button" ref={openButton} variant="primary" size="sm" disabled={!canWrite || denying} onClick={() => setOpen(true)}>
                        {t('temporarySecretRequests.fill')}
                    </Button>
                </Actions>
            )}
        </Card>
    )
}
