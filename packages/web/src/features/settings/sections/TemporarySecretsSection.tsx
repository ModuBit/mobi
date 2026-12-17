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
import { Ellipsis, Plus } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useMediaQuery } from '@/core/data/hooks/useMediaQuery'
import { useTemporarySecrets } from '@/core/data/hooks/queries/useTemporarySecrets'
import { isTemporarySecretWriteOrigin } from '@/core/data/api/temporarySecrets'
import { Button } from '@/ui/base/interactive/button/Button'
import { IconButton } from '@/ui/base/interactive/IconButton'
import { ManageRow } from '../blocks/ManageRow'
import { SettingGroupCard } from '../blocks/SettingGroupCard'
import { SettingsHeaderActions } from '../blocks/settingsHeaderSlot'
import { TemporarySecretsDialog } from '../temporary-secrets/TemporarySecretsDialog'
import type { TemporarySecretsView } from '../temporary-secrets/TemporarySecretsDialog'
import { SETTINGS_WIDE_QUERY } from './registry'

export function TemporarySecretsSection() {
    const secrets = useTemporarySecrets()
    // 登录身份更换时连同打开的填写表单和草稿一起退场。
    return <TemporarySecretsSettings key={secrets.generation ?? 'signed-out'} {...secrets} />
}

function TemporarySecretsSettings({ entries, pending, failed, refresh, save, remove }: ReturnType<typeof useTemporarySecrets>) {
    const { t, i18n } = useTranslation()
    const mobile = !useMediaQuery(SETTINGS_WIDE_QUERY)
    const canWrite = isTemporarySecretWriteOrigin()
    const [view, setView] = useState<TemporarySecretsView | null>(null)
    const returnFocus = useRef<HTMLElement>(null)
    const addRef = useRef<HTMLButtonElement>(null)
    const date = new Intl.DateTimeFormat(i18n.resolvedLanguage, { dateStyle: 'medium', timeStyle: 'short' })

    const open = (next: TemporarySecretsView, trigger: HTMLButtonElement) => {
        if (!canWrite) return
        returnFocus.current = trigger
        setView(next)
    }
    const add = (
        <Button ref={addRef} block={mobile} className={mobile ? 'min-h-11' : undefined} type="button"
            disabled={!canWrite} aria-haspopup="dialog" onClick={event => open({ kind: 'create' }, event.currentTarget)}>
            <Plus size={16} />{t('temporarySecrets.manage.create')}
        </Button>
    )

    return (
        <section className="flex min-h-0 min-w-0 flex-1 flex-col gap-4">
            {!mobile && <SettingsHeaderActions>{add}</SettingsHeaderActions>}
            <div className="min-h-0 flex-1 overflow-y-auto">
                <p className="mb-4 text-sm text-(--mobi-ink-secondary) text-pretty">{t('temporarySecrets.manage.description')}</p>
                {!canWrite && <p className="mb-4 text-sm text-(--mobi-danger) text-pretty">{t('temporarySecrets.form.insecureOrigin')}</p>}
                <SettingGroupCard>
                    {pending ? (
                        <p className="px-4 py-5 text-sm text-(--mobi-ink-secondary)" role="status">{t('common.loading')}</p>
                    ) : failed ? (
                        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                            <p role="alert" className="text-sm text-(--mobi-danger)">{t('temporarySecrets.manage.loadFailed')}</p>
                            <Button size="sm" variant="secondary" onClick={() => { void refresh() }}>{t('common.retry')}</Button>
                        </div>
                    ) : entries.length === 0 ? (
                        <p className="px-4 py-5 text-sm text-(--mobi-ink-secondary)" role="status">{t('temporarySecrets.manage.empty')}</p>
                    ) : entries.map(({ name, expiresAt }) => (
                        <ManageRow key={name} name={name} title={name}
                            supporting={<time className="text-xs text-(--mobi-ink-secondary) tabular-nums" dateTime={new Date(expiresAt).toISOString()}>
                                {t('temporarySecrets.manage.expiresAt', { date: date.format(expiresAt) })}
                            </time>}
                            right={mobile ? (
                                <IconButton size={44} icon={<Ellipsis size={20} />} type="button" disabled={!canWrite} aria-haspopup="dialog"
                                    aria-label={t('temporarySecrets.manage.actionsFor', { name })}
                                    onClick={event => open({ kind: 'actions', name }, event.currentTarget)} />
                            ) : (
                                <>
                                    <Button variant="ghost" size="sm" disabled={!canWrite} aria-haspopup="dialog"
                                        aria-label={t('temporarySecrets.manage.replaceName', { name })}
                                        onClick={event => open({ kind: 'replace', name }, event.currentTarget)}>{t('temporarySecrets.manage.replace')}</Button>
                                    <Button variant="ghost" size="sm" disabled={!canWrite} aria-haspopup="dialog"
                                        aria-label={t('temporarySecrets.manage.removeName', { name })}
                                        onClick={event => open({ kind: 'remove', name }, event.currentTarget)}>{t('temporarySecrets.manage.remove')}</Button>
                                </>
                            )} />
                    ))}
                </SettingGroupCard>
            </div>
            {mobile && <div className="shrink-0">{add}</div>}
            <TemporarySecretsDialog view={view} mobile={mobile} onViewChange={setView} returnFocusRef={returnFocus} save={save}
                remove={async (name, signal) => {
                    const result = await remove(name, signal)
                    if (result?.ok && !signal.aborted) returnFocus.current = addRef.current
                    return result
                }} />
        </section>
    )
}
