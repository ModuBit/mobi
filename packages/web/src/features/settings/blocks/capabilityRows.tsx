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

import type { ComponentProps, ReactNode } from 'react'
import styled from '@emotion/styled'
import { Link } from '@tanstack/react-router'
import { ArrowUpRight } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { PluginInstance } from '@/core/data/api/types'
import { useCapabilityTargetRef, type CapabilitySearch } from './capabilityLocation'

export const CapabilityStack = styled.div`
    display: flex;
    min-width: 0;
    flex-direction: column;
    gap: 12px;
`

export const CapabilityHint = styled.div`
    color: var(--mobi-ink-secondary);
    font-size: 13px;
    line-height: 1.5;
    overflow-wrap: anywhere;
`

export const CapabilityCode = styled.code`
    color: var(--mobi-ink-secondary);
    font-size: 12px;
    overflow-wrap: anywhere;
`

type SettingsLinkProps = Omit<ComponentProps<'a'>, 'href'> & {
    to: '/settings/plugins' | '/settings/skills' | '/settings/mcp'
    search: CapabilitySearch
}

/** 先绑定设置路由搜索协议，再交给样式层，避免丢失 Link 的路由泛型。 */
export function CapabilityRouteLink({ to, search, ...props }: SettingsLinkProps) {
    return <Link {...props} to={to} search={search} resetScroll={!search.definitionKey} />
}

export const CapabilityLink = styled(CapabilityRouteLink)`
    display: inline-flex;
    align-items: center;
    align-self: flex-start;
    min-width: 0;
    gap: 4px;
    padding-block: 5px;
    color: var(--mobi-ink-secondary);
    font-size: 12px;
    text-decoration: underline;
    text-underline-offset: 3px;
    overflow-wrap: anywhere;

    &:hover, &:focus-visible { color: var(--mobi-ink); }
    svg { flex-shrink: 0; }
    @media (pointer: coarse) { min-height: 44px; }
`

export function PluginProviderLink({ plugin, workspaceId }: { plugin: PluginInstance; workspaceId: string }) {
    const { t } = useTranslation()
    return (
        <CapabilityLink to="/settings/plugins" search={{ workspaceId, instanceId: plugin.instanceId }} onClick={e => e.stopPropagation()}>
            <span>{t('settings.plugins.providedBy', { name: plugin.displayName })}</span>
            <ArrowUpRight size={12} aria-hidden="true" />
        </CapabilityLink>
    )
}

/** 同一插件确有不同内容时才在列表提示区别，无需每行重复当前标签的归属。 */
export function PluginVariantHint({ plugin }: { plugin: PluginInstance }) {
    const { t } = useTranslation()
    return (
        <CapabilityHint>
            {plugin.version && <>{t('settings.plugins.version', { version: plugin.version })} · </>}
            {t(`settings.plugins.variantScope.${plugin.scope}`)}
        </CapabilityHint>
    )
}

const Target = styled.div`
    scroll-margin-block: 12px;

    &[data-capability-target] {
        border-inline-start: 2px solid var(--mobi-ink-secondary);
        background: var(--mobi-hover);
    }
`

export function CapabilityTarget({ selected, children }: { selected: boolean; children: ReactNode }) {
    const ref = useCapabilityTargetRef()
    return <Target ref={selected ? ref : undefined} data-capability-target={selected ? '' : undefined}>{children}</Target>
}
