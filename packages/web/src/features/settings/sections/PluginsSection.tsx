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

import styled from '@emotion/styled'
import { ChevronRight } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { usePlugins } from '@/core/data/hooks/queries/usePlugins'
import { useWorkspaces } from '@/core/data/hooks/queries/useWorkspaces'
import { SearchField } from '@/ui/base/interactive/search-field/SearchField'
import { Skeleton } from '@/ui/shadcn/skeleton/skeleton'
import { ManageRow, ManageRowTag } from '../blocks/ManageRow'
import { ScopeTabbedSection } from '../blocks/ScopeTabbedSection'
import { SettingGroupCard } from '../blocks/SettingGroupCard'
import { useScopeOptions } from '../blocks/useScopeOptions'
import { CapabilityHint, CapabilityRouteLink, CapabilityStack, PluginVariantHint } from '../blocks/capabilityRows'
import { useCapabilityFilter, useCapabilityLocation } from '../blocks/capabilityLocation'
import { collapsePluginRows, matchesCapability, pluginDisplayKey, pluginsForView, separatePluginVersions } from '../blocks/pluginView'
import { PluginDetail } from './PluginDetail'

const RowLink = styled(CapabilityRouteLink)`
    display: block;
    color: inherit;
    text-decoration: none;

    &:hover { background: var(--mobi-hover); }
    &:focus-visible { outline-offset: -2px; }
`

export function PluginsSection() {
    const { t } = useTranslation()
    const { workspaceId, instanceId, changeScope } = useCapabilityLocation('plugins')
    const { keyword, setKeyword } = useCapabilityFilter(workspaceId, instanceId)
    const { data: workspaces } = useWorkspaces()
    const { tabOptions } = useScopeOptions({ workspaces, systemValue: 'system', bundledLabel: t('settings.plugins.tabSystem'), personalLabel: t('settings.plugins.tabGlobal') })
    const plugins = usePlugins(workspaceId)
    const instances = pluginsForView(plugins.data?.instances, workspaceId)
    const incomplete = plugins.data?.incomplete
    const selected = instances.find(instance => instance.instanceId === instanceId)
    const installationScopes = selected ? instances.filter(plugin => pluginDisplayKey(plugin) === pluginDisplayKey(selected)).map(plugin => plugin.scope) : []
    const separate = separatePluginVersions(instances)
    const visible = collapsePluginRows(instances.filter(plugin => matchesCapability(keyword, plugin.displayName, plugin.pluginId, plugin.manifestName)),
        plugin => ({ plugin }))

    return (
        <CapabilityStack>
            <ScopeTabbedSection options={tabOptions} activeScope={workspaceId} onScopeChange={changeScope} tabsAriaLabel={t('settings.plugins.tabsAria')}>
                {plugins.isError && <CapabilityHint role="alert">{t('settings.plugins.listFailed')}</CapabilityHint>}
                {incomplete && <CapabilityHint role="status">{t('settings.plugins.listPartial')}</CapabilityHint>}
                {plugins.isPending ? (
                    <SettingGroupCard><div className="px-4 py-3"><Skeleton avatar lines={2} label={t('common.loading')} /></div></SettingGroupCard>
                ) : selected ? (
                    <PluginDetail plugin={selected} workspaceId={workspaceId} installationScopes={installationScopes} />
                ) : (
                    <>
                        {instanceId && !plugins.isError && !incomplete && <CapabilityHint role="status">{t('settings.plugins.targetMissing')}</CapabilityHint>}
                        <SearchField value={keyword} onValueChange={setKeyword} placeholder={t('settings.plugins.searchPlaceholder')} aria-label={t('settings.plugins.searchPlaceholder')} />
                        {visible.length > 0 ? (
                            <SettingGroupCard>
                                {visible.map(plugin => (
                                    <RowLink key={pluginDisplayKey(plugin)} to="/settings/plugins" search={{ workspaceId, instanceId: plugin.instanceId }}>
                                        <ManageRow name={plugin.displayName} description={plugin.pluginId} badges={<>
                                            <ManageRowTag>{t(`settings.plugins.source.${plugin.source}`)}</ManageRowTag>
                                            {plugin.enabledIntent.state !== 'enabled' && <ManageRowTag>{t(`settings.plugins.intent.${plugin.enabledIntent.state}`)}</ManageRowTag>}
                                            {plugin.gaps.length > 0 && <ManageRowTag>{t('settings.plugins.partial')}</ManageRowTag>}
                                        </>} supporting={separate.has(plugin.pluginId) ? <PluginVariantHint plugin={plugin} /> : undefined}
                                        right={<ChevronRight size={14} aria-hidden="true" />} />
                                    </RowLink>
                                ))}
                            </SettingGroupCard>
                        ) : !plugins.isError && !incomplete && <CapabilityHint>{t(keyword.trim() ? 'settings.plugins.searchEmpty' : 'settings.plugins.empty')}</CapabilityHint>}
                    </>
                )}
            </ScopeTabbedSection>
        </CapabilityStack>
    )
}
