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

import { useRef } from 'react'
import type { RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { RefreshCw, Trash2 } from 'lucide-react'
import type { useTemporarySecrets } from '@/core/data/hooks/queries/useTemporarySecrets'
import { AdaptiveDialog } from '@/ui/base/interactive/adaptiveDialog/AdaptiveDialog'
import { Button } from '@/ui/base/interactive/button/Button'
import { TemporarySecretDraftScope, TemporarySecretForm, useTemporarySecretForm } from '@/ui/shared/TemporarySecretForm'

export type TemporarySecretsView =
    | { kind: 'create' }
    | { kind: 'actions'; name: string }
    | { kind: 'replace'; name: string }
    | { kind: 'remove'; name: string }

interface TemporarySecretsDialogProps extends Pick<ReturnType<typeof useTemporarySecrets>, 'save' | 'remove'> {
    view: TemporarySecretsView | null
    onViewChange: (view: TemporarySecretsView | null) => void
    mobile: boolean
    returnFocusRef: RefObject<HTMLElement | null>
}

export function TemporarySecretsDialog({ view, onViewChange, mobile, returnFocusRef, save, remove }: TemporarySecretsDialogProps) {
    const { t } = useTranslation()
    const draft = useTemporarySecretForm()
    const panel = useRef<HTMLDivElement>(null)
    const close = () => {
        if (draft.pending) return
        draft.clear()
        onViewChange(null)
    }
    const complete = () => onViewChange(null)
    const title = view ? t(`temporarySecrets.manage.${view.kind}Title`) : ''
    const changeAction = (next: TemporarySecretsView) => {
        // 点击菜单项后它会卸载；先把焦点交给同一张 sheet 的内容，避免无故弹出键盘。
        panel.current?.focus({ preventScroll: true })
        onViewChange(next)
    }

    return (
        <TemporarySecretDraftScope draft={draft}>
            <AdaptiveDialog open={view !== null} mobile={mobile} onOpenChange={open => { if (!open) close() }}
                title={title} returnFocusRef={returnFocusRef} showMobileClose={view?.kind === 'actions'}
                body={view && (
                    <div ref={panel} tabIndex={-1} className="focus:outline-none">
                        {view.kind === 'actions' && (
                            <div className="grid gap-2">
                                <p className="text-sm break-all text-(--mobi-ink-secondary)">{view.name}</p>
                                <Button variant="secondary" className="min-h-11" onClick={() => changeAction({ kind: 'replace', name: view.name })}>
                                    <RefreshCw size={16} />{t('temporarySecrets.manage.replace')}
                                </Button>
                                <Button variant="ghost" danger className="min-h-11" onClick={() => changeAction({ kind: 'remove', name: view.name })}>
                                    <Trash2 size={16} />{t('temporarySecrets.manage.remove')}
                                </Button>
                            </div>
                        )}
                        {(view.kind === 'create' || view.kind === 'replace') && (
                            <TemporarySecretForm fixedName={view.kind === 'replace' ? view.name : undefined}
                                submitLabel={t(`temporarySecrets.manage.${view.kind}`)} onSuccess={complete} onCancel={close}
                                onSubmit={async (name, value, signal) => {
                                    const result = await save(view.kind, name, value, signal)
                                    return !result || result.ok ? { ok: true } : { ok: false, error: t(`temporarySecrets.manage.errors.${result.reason}`) }
                                }} />
                        )}
                        {view.kind === 'remove' && (
                            <div className="grid gap-3 text-sm" aria-busy={draft.pending}>
                                <p className="wrap-anywhere text-pretty">{t('temporarySecrets.manage.removePrompt', { name: view.name })}</p>
                                {draft.error && <p role="alert" className="text-(--mobi-danger)">{draft.error.text}</p>}
                                <div className="flex flex-wrap justify-end gap-2">
                                    <Button variant="secondary" className="min-h-11" disabled={draft.pending} onClick={close}>{t('common.cancel')}</Button>
                                    <Button variant="danger" className="min-h-11" loading={draft.pending} onClick={async () => {
                                        const ok = await draft.submit(async signal => {
                                            const result = await remove(view.name, signal)
                                            return !result || result.ok ? { ok: true } : { ok: false, error: t(`temporarySecrets.manage.errors.${result.reason}`) }
                                        }, t('temporarySecrets.manage.errors.failed'))
                                        if (ok) complete()
                                    }}>{t('temporarySecrets.manage.remove')}</Button>
                                </div>
                            </div>
                        )}
                    </div>
                )} />
        </TemporarySecretDraftScope>
    )
}
