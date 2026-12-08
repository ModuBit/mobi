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
import { theme as antTheme } from 'antd'
import { ArrowLeft, ArrowUpRight, TriangleAlert } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import styled from '@emotion/styled'
import type { PluginInstance } from '@/core/data/api/types'
import { usePluginCompatibility } from '@/core/data/hooks/queries/usePlugins'
import { HoverGlideLayer } from '@/ui/base/motion/GlideLayer'
import { ManageRow, ManageRowTag } from '../blocks/ManageRow'
import { SettingGroupCard } from '../blocks/SettingGroupCard'
import { CapabilityCode, CapabilityHint, CapabilityLink, CapabilityStack } from '../blocks/capabilityRows'
import { isPluginVisibleInCapabilityList } from '../blocks/pluginView'
import { SkillDetailSheet } from '../skills/SkillDetailSheet'

const { useToken } = antTheme

/** 技能卡外层：滑移底色层（HoverGlideLayer）的定位与指针监听范围（技能管理页的列表容器同款） */
const CardArea = styled.div`
    position: relative;
`

const VersionWarning = styled(CapabilityHint)`
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 10px 12px;
    border-radius: var(--radius-control);
    border: 1px solid var(--ant-color-warning-border);
    background: var(--ant-color-warning-bg);
    color: var(--mobi-ink);

    svg {
        flex: none;
        margin-block-start: 2px;
        color: var(--ant-color-warning-text);
    }
`

export function PluginDetail({ plugin, workspaceId, installationScopes }: {
    plugin: PluginInstance
    workspaceId: string
    installationScopes: readonly PluginInstance['scope'][]
}) {
    const { t } = useTranslation()
    const { token } = useToken()
    const { instanceId } = plugin
    const compatibility = usePluginCompatibility(workspaceId, plugin)
    const incompatibility = compatibility.isSuccess && !compatibility.isFetching ? compatibility.data.incompatibility : null
    /** 只挂在技能卡上：滑移层按它定位，MCP 卡的行没有整行动作、不参与悬停 */
    const skillsCardRef = useRef<HTMLDivElement>(null)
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
            {incompatibility && (
                <VersionWarning role="alert">
                    <TriangleAlert size={15} aria-hidden="true" />
                    <span>{t('settings.plugins.versionIncompatible', incompatibility)}</span>
                </VersionWarning>
            )}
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
            {definitions.map(({ page, rows }) => {
                const card = rows.length === 0 ? null : (
                    <SettingGroupCard>
                        {rows.map(row => (
                            <ManageRow
                                key={row.definitionKey}
                                name={row.name}
                                // 技能行与技能管理页同一交互：整行可点、就地看正文；MCP 行只保留去 MCP 页的链接
                                onActivate={page === 'skills' ? () => openSkill(row.definitionKey) : undefined}
                                data-skill-name={page === 'skills' ? row.name : undefined}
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
                )
                return (
                    <section key={page} aria-label={t(`settings.plugins.children.${page}`)}>
                        <h3 className="mb-2 text-sm font-medium">{t(`settings.plugins.children.${page}`)}</h3>
                        {!card ? (
                            <CapabilityHint>{t(plugin.gaps.length ? 'settings.plugins.emptyPartial' : 'settings.plugins.emptyDefinitions')}</CapabilityHint>
                        ) : page === 'skills' ? (
                            <CardArea ref={skillsCardRef}>
                                {/* 滑移底色层：与技能管理页同一悬停反馈（整行可点的行才登记） */}
                                <HoverGlideLayer containerRef={skillsCardRef} $background={token.colorBgTextHover} $radius="var(--radius-control-sm)" />
                                {card}
                            </CardArea>
                        ) : card}
                    </section>
                )
            })}
            {skill && <SkillDetailSheet pluginSkill={{ plugin, definition: skill }} scope={workspaceId} open={skillOpen} onClose={() => setSkillOpen(false)} />}
        </CapabilityStack>
    )
}
