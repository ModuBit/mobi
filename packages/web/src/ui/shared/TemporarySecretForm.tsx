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

import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { TemporarySecretNameSchema, TemporarySecretValueSchema } from '@mobi/shared/temporarySecrets'
import { isTemporarySecretWriteOrigin } from '@/core/data/api/temporarySecrets'
import { Button } from '@/ui/base/interactive/button/Button'

const FIELD_CLASS = 'w-full rounded-(--radius-control) border border-(--mobi-hairline-strong) bg-(--mobi-paper) px-3 py-2 text-base text-(--mobi-ink) focus-visible:outline-2 focus-visible:outline-(--mobi-primary) aria-invalid:border-(--mobi-danger)'

type FormError = { text: string; field?: 'name' | 'value' }
export type TemporarySecretSubmitResult = { ok: true } | { ok: false; error: string }
type Submission = (name: string, value: string, signal: AbortSignal) => Promise<TemporarySecretSubmitResult>

/** 由活动交互持有的非持久草稿。放在自适应弹层外，切换壳形态不重发请求。 */
export function useTemporarySecretForm() {
    const [name, setName] = useState('')
    const [value, setValue] = useState('')
    const [error, setError] = useState<FormError | null>(null)
    const [pending, setPending] = useState(false)
    const inFlight = useRef<AbortController | null>(null)

    const clear = useCallback(() => {
        inFlight.current?.abort()
        inFlight.current = null
        setName('')
        setValue('')
        setError(null)
        setPending(false)
    }, [])

    useEffect(() => {
        window.addEventListener('pagehide', clear)
        return () => {
            window.removeEventListener('pagehide', clear)
            inFlight.current?.abort()
            inFlight.current = null
        }
    }, [clear])

    const submit = async (request: (signal: AbortSignal) => ReturnType<Submission>, fallback: string) => {
        if (inFlight.current) return false
        const operation = new AbortController()
        inFlight.current = operation
        setError(null)
        setPending(true)
        let result: Awaited<ReturnType<Submission>>
        try {
            result = await request(operation.signal)
        } catch {
            // 不保留异常对象：意外抛出的异常也可能含提交原文。
            result = { ok: false, error: fallback }
        }
        if (inFlight.current !== operation) return false
        inFlight.current = null
        if (result.ok) {
            clear()
            return true
        }
        setError({ text: result.error })
        setPending(false)
        return false
    }

    return { name, value, error, pending, setName, setValue, setError, clear, submit }
}

type TemporarySecretDraft = ReturnType<typeof useTemporarySecretForm>
const DraftContext = createContext<TemporarySecretDraft | null>(null)

/** 离场动画保留上一份子节点时，通过上下文照常收到清空后的草稿，不保留含原文的 props。 */
export function TemporarySecretDraftScope({ draft, children }: { draft: TemporarySecretDraft; children: ReactNode }) {
    return <DraftContext.Provider value={draft}>{children}</DraftContext.Provider>
}

interface TemporarySecretFormProps {
    /** 申请和替换传固定引用名；新增不传，由用户填写。 */
    fixedName?: string
    submitLabel: string
    onSubmit: Submission
    onSuccess?: () => void
    onCancel: () => void
    extraActions?: ReactNode
    autoFocus?: boolean
}

export function TemporarySecretForm({ fixedName, submitLabel, onSubmit, onSuccess, onCancel, extraActions, autoFocus }: TemporarySecretFormProps) {
    const draft = useContext(DraftContext)
    const { t } = useTranslation()
    const nameId = useId()
    const valueId = useId()
    const errorId = useId()
    const nameField = useRef<HTMLInputElement>(null)
    const valueField = useRef<HTMLTextAreaElement>(null)
    if (!draft) throw new Error('TemporarySecretForm requires an active draft')
    const name = fixedName ?? draft.name
    const canWrite = isTemporarySecretWriteOrigin()

    const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        if (!canWrite || draft.pending) return
        if (!TemporarySecretNameSchema.safeParse(name).success) {
            draft.setError({ text: t('temporarySecrets.form.invalidName'), field: 'name' })
            nameField.current?.focus()
            return
        }
        // 失败只映射固定文案，不保存、记录或呈现原始校验结果。
        if (!TemporarySecretValueSchema.safeParse(draft.value).success) {
            draft.setError({ text: t('temporarySecrets.form.invalidValue'), field: 'value' })
            valueField.current?.focus()
            return
        }
        if (await draft.submit(signal => onSubmit(name, draft.value, signal), t('temporarySecrets.form.failed'))) onSuccess?.()
    }

    return (
        <form className="grid gap-3" autoComplete="off" onSubmit={handleSubmit} aria-busy={draft.pending}>
            <div className="grid gap-1.5">
                <label htmlFor={nameId} className="text-sm font-medium">{t('temporarySecrets.form.name')}</label>
                <input id={nameId} ref={nameField} className={FIELD_CLASS} value={name}
                    readOnly={fixedName !== undefined || draft.pending} autoFocus={autoFocus && fixedName === undefined}
                    autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                    aria-invalid={draft.error?.field === 'name'}
                    aria-describedby={`${nameId}-hint${draft.error?.field === 'name' ? ` ${errorId}` : ''}`}
                    onChange={event => { draft.setName(event.target.value); draft.setError(null) }} />
                <p id={`${nameId}-hint`} className="text-xs text-(--mobi-ink-secondary) text-pretty">
                    {t(fixedName === undefined ? 'temporarySecrets.form.nameHint' : 'temporarySecrets.form.fixedNameHint')}
                </p>
            </div>
            <div className="grid gap-1.5">
                <label htmlFor={valueId} className="text-sm font-medium">{t('temporarySecrets.form.value')}</label>
                <textarea id={valueId} ref={valueField} className={`${FIELD_CLASS} resize-y`} rows={3} value={draft.value}
                    readOnly={draft.pending} autoFocus={autoFocus && fixedName !== undefined}
                    autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                    aria-invalid={draft.error?.field === 'value'}
                    aria-describedby={`${valueId}-hint${draft.error?.field === 'value' ? ` ${errorId}` : ''}`}
                    onChange={event => { draft.setValue(event.target.value); draft.setError(null) }} />
                <p id={`${valueId}-hint`} className="text-xs text-(--mobi-ink-secondary) text-pretty">
                    {t('temporarySecrets.form.scope')}{' '}{t('temporarySecrets.form.lineEndingsHint')}
                </p>
            </div>
            {(!canWrite || draft.error) && (
                <p id={errorId} role="alert" className="text-sm text-(--mobi-danger) text-pretty">
                    {!canWrite ? t('temporarySecrets.form.insecureOrigin') : draft.error?.text}
                </p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
                {extraActions}
                <Button type="button" variant="secondary" className="min-h-11" disabled={draft.pending} onClick={() => { draft.clear(); onCancel() }}>
                    {t('common.cancel')}
                </Button>
                <Button type="submit" className="min-h-11" loading={draft.pending} disabled={!canWrite}>{submitLabel}</Button>
            </div>
        </form>
    )
}
