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

import type { BundledSkillInfo } from '@mobi/shared'
import type { PluginInstance, PluginSkillDefinition } from '@/core/data/api/types'
import { normalizeNeedle } from '@/ui/base/interactive/optionSearch'

const NO_PLUGINS: PluginInstance[] = []

/** 工作区 ID 的归属由 daemon 决定；Web 不把个人或系统项搬到工作区。 */
export function pluginsForView(instances: PluginInstance[] | undefined, workspaceId: string) {
    if (!instances) return NO_PLUGINS
    return instances.filter(({ scope }) => workspaceId === 'system' ? scope === 'system'
        : workspaceId === 'global' ? scope === 'user' : scope === 'local' || scope === 'project')
}

// 管理页只隐藏明确停用的插件；插件详情仍保留整份定义。
export function isPluginVisibleInCapabilityList(plugin: PluginInstance) {
    return plugin.enabledIntent.state !== 'disabled'
}

export function matchesCapability(keyword: string, ...fields: (string | null | undefined)[]) {
    const needle = normalizeNeedle(keyword)
    return !needle || fields.some(field => field?.toLocaleLowerCase().includes(needle))
}

export function pluginDefinitionKey(instanceId: string, definitionKey: string) {
    return JSON.stringify([instanceId, definitionKey])
}

export function pluginDisplayKey(plugin: PluginInstance, definitionKey?: string) {
    const id = plugin.displayGroupId ?? plugin.instanceId
    return definitionKey === undefined ? id : pluginDefinitionKey(id, definitionKey)
}

/** 只按 daemon 确认的展示组折叠；有精确链接时保留该行原身份和数据。 */
export function collapsePluginRows<T>(rows: readonly T[], identify: (row: T) => { plugin: PluginInstance; definitionKey?: string },
    isTarget: (row: T) => boolean = () => false): T[] {
    const groups = new Map<string, { row: T; priority: number }>()
    for (const row of rows) {
        const { plugin, definitionKey } = identify(row)
        const key = pluginDisplayKey(plugin, definitionKey)
        const priority = isTarget(row) ? 2 : plugin.displayGroupId === plugin.instanceId ? 1 : 0
        const existing = groups.get(key)
        if (!existing || existing.priority < priority) groups.set(key, { row, priority })
    }
    return [...groups.values()].map(({ row }) => row)
}

/** 同 ID 的不同内容仍分开显示；只有这类行需要给版本及范围提示。 */
export function separatePluginVersions(instances: readonly PluginInstance[]): ReadonlySet<string> {
    const first = new Map<string, string>()
    const separate = new Set<string>()
    for (const plugin of instances) {
        const key = pluginDisplayKey(plugin)
        const existing = first.get(plugin.pluginId)
        if (existing === undefined) first.set(plugin.pluginId, key)
        else if (existing !== key) separate.add(plugin.pluginId)
    }
    return separate
}

export interface PluginSkillRowData {
    plugin: PluginInstance
    definition: PluginSkillDefinition
}

/** 已有捆绑插件行保留正文入口。只合并来源和名字均能唯一对齐的行，不把独立 Skill 按裸名去重。 */
export function mergeBundledPluginSkills(bundled: BundledSkillInfo[], pluginSkills: PluginSkillRowData[]) {
    const matched = new Set<PluginSkillRowData>()
    const rows = bundled.map(skill => {
        const provider = skill.pluginName ?? skill.skill?.pluginName
        if (provider && skill.skill) {
            const candidates = pluginSkills.filter(({ plugin, definition }) => plugin.source === 'bundled' && plugin.scope === 'system'
                && (plugin.pluginId === provider || plugin.manifestName === provider)
                && definition.name === skill.skill?.name)
            if (candidates.length === 1 && !matched.has(candidates[0])) {
                matched.add(candidates[0])
                return { skill, match: candidates[0] }
            }
        }
        return { skill }
    })
    return { rows, unmerged: pluginSkills.filter(row => !matched.has(row)) }
}
