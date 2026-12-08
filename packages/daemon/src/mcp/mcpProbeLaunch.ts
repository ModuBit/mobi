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

import { join } from 'node:path'
import { resolveSettings, type Options, type ResolvedSettings } from '@anthropic-ai/claude-agent-sdk'
import type { McpServerInfo } from '@mobi/shared'
import { childEnvWithoutDebugger } from '@mobi/node-core/utils/spawnMobiCli'
import { buildMemoryManagedConfig, resolveSessionMemory } from '../config/memorySettings'
import type { PluginSnapshot } from '../plugins'
import { planSkippedToolDiagnostics } from './mcpProbeDiagnostics'
import { readMcpProbePolicy } from './mcpProbePolicy'
import { readSystemMcpMemory, type McpProbeView, type McpScanRoots } from './mcpScanner'

type Document = Record<string, unknown>
export type ProbeQueryOptions = Pick<Options, 'env' | 'extraArgs' | 'persistSession' | 'plugins' | 'settingSources' | 'settings' | 'strictMcpConfig'>
export interface ProbeExecution {
    targets: McpServerInfo[]
    options: ProbeQueryOptions
    files: [string, string][]
    explicitOrdinary: ReadonlySet<string>
    skippedToolDiagnostics?: ReturnType<typeof planSkippedToolDiagnostics>
}

/** 由 SDK 的同源解析器报告 MDM／远端缓存等真实策略；不运行策略脚本。 */
export async function readProbeMachinePolicy(): Promise<ResolvedSettings> {
    return resolveSettings({ settingSources: [] })
}

/** 把插件根变量固定在已核对的原始根，其他变量留给原生插件装配。 */
function pinPluginRoot(value: unknown, root: string): unknown {
    if (typeof value === 'string') return value.replaceAll('${CLAUDE_PLUGIN_ROOT}', () => root)
    if (Array.isArray(value)) return value.map(item => pinPluginRoot(item, root))
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, pinPluginRoot(item, root)]))
    return value
}

/** 仅把获准目标的定义快照交给独立 keeper，不让 SDK 重新扫描/加载整个插件。 */
export function prepareProbeExecution(input: {
    roots: McpScanRoots
    view: McpProbeView
    snapshot: PluginSnapshot
    candidates: readonly McpServerInfo[]
    privateRoot: string
    version: string
    machinePolicy: ResolvedSettings
}): ProbeExecution {
    const { roots, view, snapshot, candidates, privateRoot, version, machinePolicy } = input
    const policy = readMcpProbePolicy(roots, view, machinePolicy)
    const files: ProbeExecution['files'] = []
    const ordinary = new Map<string, Document>()
    const targets: McpServerInfo[] = []
    type PluginSelection = { definitions: Map<string, unknown>; targets: McpServerInfo[] }
    const selected = new Map<string, PluginSelection>()
    const instances = new Map(snapshot.inventory.instances.map(instance => [instance.instanceId, instance]))
    const idCounts = new Map<string, number>()
    for (const instance of instances.values()) {
        if (instance.enabledIntent.state === 'disabled') continue
        const key = instance.pluginId.toLowerCase()
        idCounts.set(key, (idCounts.get(key) ?? 0) + 1)
    }
    for (const row of candidates) {
        if (!policy.allows({ name: row.name, scope: row.scope, pluginId: row.plugin?.id })) continue
        if (!row.plugin) {
            ordinary.set(row.name, row.config)
            targets.push(row)
            continue
        }
        // 原生 ID 限制是版本相关能力；不能因未知版本碰巧返回同名就放行。
        if (!/^2\.1\.328(?:\s|$)/.test(version)) continue
        const instance = instances.get(row.plugin.instanceId)
        if (!instance || !instance.manifestName || (idCounts.get(instance.pluginId.toLowerCase()) ?? 0) !== 1) continue
        if (instance.gaps.some(gap => gap.area !== 'skills') || snapshot.isArchiveMcp(instance.instanceId, row.plugin.definitionKey)) continue
        const root = snapshot.getPluginRoot(instance.instanceId)
        const config = snapshot.getMcpConfig(instance.instanceId, row.plugin.definitionKey)
        if (!root || !config) continue
        const bucket: PluginSelection = selected.get(instance.instanceId) ?? { definitions: new Map(), targets: [] }
        const pinned = pinPluginRoot(config, root) as Document
        if (row.transport === 'stdio') {
            const inherited = pinned.env && typeof pinned.env === 'object' && !Array.isArray(pinned.env) ? pinned.env : {}
            pinned.env = { ...inherited, CLAUDE_PLUGIN_ROOT: root }
        }
        bucket.definitions.set(row.plugin.serverName, pinned)
        bucket.targets.push(row)
        selected.set(instance.instanceId, bucket)
    }
    const enabledPlugins: Record<string, boolean> = Object.assign(Object.create(null), {
        'cc-plugin-agents-md@builtin': false,
        'cc-plugin-privacy@builtin': false,
        'cc-plugin-plugin-authoring@builtin': false,
        'cc-plugin-sec-default@builtin': false,
    })
    const configs: Document = Object.create(null)
    const registry: Document = Object.create(null)
    const markets = new Map<string, { relative: string; entries: { name: string; source: string }[] }>()
    const plugins: NonNullable<Options['plugins']> = []
    const allowedIds = new Set<string>()
    const memory = view.kind === 'system' ? readSystemMcpMemory(roots) : undefined
    const memoryConfig = 'memory.json'
    const memoryResolution = resolveSessionMemory(memory, privateRoot, join(privateRoot, memoryConfig))
    let directorySource = false
    let i = 0
    for (const [id, { definitions, targets: entries }] of selected) {
        const instance = instances.get(id)!
        const pluginId = instance.pluginId
        let relative: string
        if (instance.source === 'skills-dir') {
            if (!/^[\w.-]+@skills-dir$/.test(pluginId) || pluginId !== `${instance.manifestName}@skills-dir`) continue
            directorySource = true
            relative = `claude/skills/${i++}`
            allowedIds.add(pluginId)
            enabledPlugins[pluginId] = true
        } else if (instance.source === 'bundled') {
            if (instance.activation === 'memory-hindsight' && !memoryResolution.active) continue
            relative = `definitions/${i++}`
            plugins.push({ type: 'local', path: join(privateRoot, relative) })
            allowedIds.add(`${instance.manifestName}@inline`)
        } else {
            const [name, market] = pluginId.split('@')
            // 只接受文件名安全且非内建的原生市场身份，路径本身不使用安装记录字节。
            if (!name || !market || !/^[\w.-]+@[\w.-]+$/.test(pluginId) || ['builtin', 'inline', 'synced', 'skills-dir'].includes(market.toLowerCase())) continue
            let projected = markets.get(market)
            if (!projected) {
                projected = { relative: `markets/${i++}`, entries: [] }
                markets.set(market, projected)
            }
            const folder = String(i++)
            relative = `${projected.relative}/${folder}`
            projected.entries.push({ name, source: `./${folder}` })
            allowedIds.add(pluginId)
            enabledPlugins[pluginId] = true
            registry[pluginId] = [{ scope: 'user', version: instance.version ?? '0.0.0', installPath: join(privateRoot, relative) }]
        }
        if (Object.hasOwn(policy.pluginConfigs, pluginId)) configs[pluginId] = policy.pluginConfigs[pluginId]
        const manifest = { name: instance.manifestName, version: instance.version ?? '0.0.0',
            userConfig: snapshot.getPluginUserConfig(instance.instanceId),
        }
        files.push([`${relative}/.claude-plugin/plugin.json`, JSON.stringify(manifest)])
        files.push([`${relative}/.mcp.json`, JSON.stringify({ mcpServers: Object.fromEntries(definitions) })])
        targets.push(...entries)
    }
    const knownMarkets = Object.fromEntries([...markets].map(([name, { relative, entries }]) => {
        const path = join(privateRoot, relative)
        files.push([`${relative}/.claude-plugin/marketplace.json`, JSON.stringify({ name, owner: { name: 'Mobi' }, plugins: entries })])
        return [name, { source: { source: 'directory', path }, installLocation: path, lastUpdated: new Date().toISOString() }]
    }))
    const env = {
        ...childEnvWithoutDebugger(),
        ...(view.kind === 'system' ? memoryResolution.env : {}),
        CLAUDE_SECURESTORAGE_CONFIG_DIR: process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR || roots.claudeConfigDir,
        CLAUDE_CONFIG_DIR: join(privateRoot, 'claude'),
        CLAUDE_CODE_PLUGIN_CACHE_DIR: join(privateRoot, 'plugins'),
        CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: '1',
        CLAUDEAI_CONNECTORS_DISABLED: '1',
        CLAUDE_CODE_SKIP_PLUGIN_MCP_SERVERS: '1',
        CLAUDE_CODE_SKIP_PLUGIN_MCP_SERVERS_EXCEPT: [...allowedIds].join(','),
    }
    const settings = {
        disableAllHooks: true,
        disableClaudeAiConnectors: true,
        disableCommandPluginSources: !directorySource,
        enabledPlugins,
        pluginConfigs: configs,
    }
    if (memoryResolution.active && memory) files.push([memoryConfig, buildMemoryManagedConfig(memory)])
    files.push(['claude/settings.json', '{}'])
    files.push(['plugins/installed_plugins.json', JSON.stringify({ version: 2, plugins: registry })])
    files.push(['plugins/known_marketplaces.json', JSON.stringify(knownMarkets)])
    files.push(['settings.json', JSON.stringify(settings)])
    files.push(['mcp.json', JSON.stringify({ mcpServers: Object.fromEntries(ordinary) })])
    return {
        targets, files, explicitOrdinary: new Set(ordinary.keys()),
        skippedToolDiagnostics: planSkippedToolDiagnostics(version, privateRoot, targets),
        options: {
            env, plugins, persistSession: false, settingSources: directorySource ? ['user'] : [], settings: join(privateRoot, 'settings.json'),
            extraArgs: { 'mcp-config': join(privateRoot, 'mcp.json') }, strictMcpConfig: !allowedIds.size,
        },
    }
}
