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

import { useState } from 'react'
import { ArrowLeft, ArrowUpRight } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { PluginInstance } from '@/core/data/api/types'
import { ManageRow, ManageRowTag } from '../blocks/ManageRow'
import { SettingGroupCard } from '../blocks/SettingGroupCard'
import { CapabilityCode, CapabilityHint, CapabilityLink, CapabilityStack } from '../blocks/capabilityRows'
import { isPluginVisibleInCapabilityList } from '../blocks/pluginView'
import { SkillDetailSheet } from '../skills/SkillDetailSheet'

export function PluginDetail({ plugin, workspaceId, installationScopes }: {
    plugin: PluginInstance
    workspaceId: string
    installationScopes: readonly PluginInstance['scope'][]
}) {
    const { t } = useTranslation()
    const { instanceId } = plugin
    const [skillTarget, setSkillTarget] = useState<{ instanceId: string; definitionKey: string } | null>(null)
    const [skillOpen, setSkillOpen] = useState(false)
    const skill = skillTarget?.instanceId === instanceId
        ? plugin.skills.find(row => row.definitionKey === skillTarget.definitionKey)
        : undefined
    const openSkill = (definitionKey: string) => {
        setSkillTarget({ instanceId, definitionKey })
        setSkillOpen(true)
    }
    const definitions = [
        { page: 'skills', rows: plugin.skills.map(definition => ({ ...definition, fullName: definition.invocationName })) },
        { page: 'mcp', rows: plugin.mcpServers.map(definition => ({ ...definition, fullName: definition.runtimeName, description: undefined })) },
    ] as const

    return (
        <CapabilityStack aria-label={plugin.displayName}>
            <CapabilityLink to="/settings/plugins" search={{ workspaceId }}>
                <ArrowLeft size={14} aria-hidden="true" />
                {t('settings.plugins.backToList')}
            </CapabilityLink>
            <SettingGroupCard>
                <ManageRow
                    name={plugin.displayName}
                    description={plugin.pluginId}
                    badges={<>
                        <ManageRowTag>{t(`settings.plugins.source.${plugin.source}`)}</ManageRowTag>
                        <ManageRowTag>{t(`settings.plugins.intent.${plugin.enabledIntent.state}`)}</ManageRowTag>
                        {plugin.version && <ManageRowTag>{plugin.version}</ManageRowTag>}
                    </>}
                    supporting={plugin.manifestName && plugin.manifestName !== plugin.displayName
                        ? <CapabilityCode>{plugin.manifestName}</CapabilityCode> : undefined}
                />
            </SettingGroupCard>
            <section aria-labelledby="plugin-installation-heading">
                <h3 id="plugin-installation-heading" className="mb-2 text-sm font-medium">{t('settings.plugins.installation.title')}</h3>
                <CapabilityHint as="ul" className="list-disc space-y-1 ps-5">
                    {installationScopes.map(scope => <li key={scope}>{t(`settings.plugins.installation.${scope}`)}</li>)}
                </CapabilityHint>
            </section>
            {plugin.activation === 'memory-hindsight' && (
                <CapabilityHint>{t('settings.plugins.memoryMount')}</CapabilityHint>
            )}
            {plugin.gaps.length > 0 && (
                <CapabilityHint role="status">
                    {t('settings.plugins.partial')}
                    <ul>{plugin.gaps.map(({ area, reason }, index) => (
                        <li key={`${area}:${reason}:${index}`}>{t(`settings.plugins.gapArea.${area}`, { defaultValue: area })} · {t(`settings.plugins.gapReason.${reason}`, { defaultValue: reason })}</li>
                    ))}</ul>
                </CapabilityHint>
            )}
            {definitions.map(({ page, rows }) => (
                <section key={page} aria-label={t(`settings.plugins.children.${page}`)}>
                    <h3 className="mb-2 text-sm font-medium">{t(`settings.plugins.children.${page}`)}</h3>
                    {rows.length === 0 ? (
                        <CapabilityHint>{t(plugin.gaps.length ? 'settings.plugins.emptyPartial' : 'settings.plugins.emptyDefinitions')}</CapabilityHint>
                    ) : (
                        <SettingGroupCard>
                            {rows.map(row => (
                                <ManageRow
                                    key={row.definitionKey}
                                    name={row.name}
                                    onOpenName={page === 'skills' ? () => openSkill(row.definitionKey) : undefined}
                                    description={row.description}
                                    supporting={<>
                                        {row.fullName && <CapabilityCode>{row.fullName}</CapabilityCode>}
                                        {page === 'mcp' && isPluginVisibleInCapabilityList(plugin) && (
                                            <CapabilityLink
                                                to="/settings/mcp"
                                                search={{ workspaceId, instanceId, definitionKey: row.definitionKey }}
                                                aria-label={t('settings.plugins.openDefinition', { name: row.name })}
                                            >
                                                {t('settings.plugins.openIn.mcp')}
                                                <ArrowUpRight size={12} aria-hidden="true" />
                                            </CapabilityLink>
                                        )}
                                    </>}
                                />
                            ))}
                        </SettingGroupCard>
                    )}
                </section>
            ))}
            {skill && <SkillDetailSheet pluginSkill={{ plugin, definition: skill }} scope={workspaceId} open={skillOpen} onClose={() => setSkillOpen(false)} />}
        </CapabilityStack>
    )
}
