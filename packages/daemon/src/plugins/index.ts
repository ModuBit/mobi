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

import { basename, dirname, join, parse, resolve, sep } from 'node:path'
import { ALL_BUNDLED_PLUGIN_NAMES, BUNDLED_PLUGINS, bundledPluginPath } from '@mobi/node-core/runtime/bundledPlugins'
import type { MemorySettings } from '@mobi/shared'
import { buildMemoryManagedConfig, resolveSessionMemory } from '../config/memorySettings'
import { parseSkillDetailText, type ParsedSkillDetail } from '../skills/skillDetail'
import { type PluginDefinitionGap, type PluginMcpDefinition, type PluginSkillDefinition, pluginName, readPluginDefinitions } from './pluginDefinitions'
import { absolutePath, canonical, digest, hostPath, type JsonObject, object, PluginFiles, type PluginRead, type PluginReadIssue, under } from './pluginFiles'

export type MarketplaceInstallScope = 'user' | 'project' | 'local'
type SettingsLayer = MarketplaceInstallScope | 'managed'
type EnabledIntent = { state: 'enabled' | 'disabled'; layer: SettingsLayer | 'default' | 'system' } | { state: 'unknown'; layer?: never }
type DefinitionSource = 'directory-marketplace' | 'installed-cache'

interface PluginInstanceFields {
    instanceId: string
    pluginId: string
    version: string | null
    displayName: string
    manifestName: string | null
    enabledIntent: EnabledIntent
    skills: readonly PluginSkillDefinition[]
    mcpServers: readonly PluginMcpDefinition[]
    gaps: readonly PluginDefinitionGap[]
}

export interface MarketplacePluginInstance extends PluginInstanceFields {
    source: 'marketplace'
    scope: MarketplaceInstallScope
    definitionSource: DefinitionSource | null
}

export type PluginInstance = MarketplacePluginInstance
    | (PluginInstanceFields & { source: 'skills-dir'; scope: 'user' | 'project' })
    | (PluginInstanceFields & { source: 'bundled'; scope: 'system'; activation?: 'memory-hindsight' })

export type PluginDiagnostic = {
    source: 'install-registry' | 'marketplaces' | 'user-skills-dir' | 'project-skills-dir' | 'bundled' | SettingsLayer
    reason: PluginReadIssue | 'unsupported-source' | 'case-collision' | 'ambiguous-install'
}

export interface PluginInventory<T extends PluginInstance = PluginInstance> {
    /** 当前环境可能适用的安装证据，含继承的 user 实例；不是有效加载或启动许可。 */
    instances: readonly T[]
    /** 页面归属：个人 user；指定工作区 project/local；系统 system。 */
    ownedInstanceIds: readonly string[]
    diagnostics: readonly PluginDiagnostic[]
}

export type MarketplacePluginInventory = PluginInventory<MarketplacePluginInstance>

export interface MarketplacePluginInventoryInput {
    configDir: string
    workspace?: string
    managedSettingsPath?: string
    /** 宿主选定的 Claude Code 插件根，包含登记和 cache；缺省为 configDir/plugins。 */
    pluginsDir?: string
    /** 独立认可的缓存根；缺省为 pluginsDir/cache。不是登记文件可写入的信任根。 */
    cacheDir?: string
}

export interface SystemPluginDescriptor {
    name: string
    /** 宿主显式选定的目录；缺省使用 system.pluginsDir 下的同名目录。 */
    directory?: string
    enabled?: boolean
}

export interface SystemPluginInventoryInput {
    /** 缺省复用 node-core 的实际内置注册表及运行时路径。 */
    plugins?: readonly SystemPluginDescriptor[]
    pluginsDir?: string
    memory?: MemorySettings
    /** 仅用于系统中性目录；不能传所选工作区代测。 */
    defaultCwd?: string
}

export interface PluginInventoryInput extends MarketplacePluginInventoryInput {
    /** 系统默认环境与个人/工作区互斥；不读个人或项目设置。 */
    system?: true | SystemPluginInventoryInput
}

export interface PluginSnapshot<T extends PluginInstance = PluginInstance> {
    /** 唯一可投影给 Web 的部分。 */
    inventory: PluginInventory<T>
    /** 内容修订只是轮次输入之一，仍须由调用方组合 CLI、信任、环境、凭据等修订。 */
    roundRevision(): string
    /** 仅用于列表去重，不替代原安装实例，不参与进程装配。 */
    displayGroupIds(): ReadonlyMap<string, string>
    /** 仅当前归属的已识别定义可读；已停用仍可从插件详情查看。 */
    readSkillDetail(instanceId: string, definitionKey: string): ParsedSkillDetail | undefined
    /** 原始声明留在 daemon 内；不展开变量、不构成可启动配置或启动许可。 */
    getMcpConfig(instanceId: string, definitionKey: string): JsonObject | undefined
    /** 本轮检查通过的定义根，不能写入 HTTP，不能代替启动前检查。 */
    getPluginRoot(instanceId: string): string | undefined
    /** 原 manifest 的选项声明，不读取已填入的值，也不向 Web 投影。 */
    getPluginUserConfig(instanceId: string): JsonObject | undefined
    /** 归档定义的路径属于原生解包环境，不可当普通 MCP 配置透传。 */
    isArchiveMcp(instanceId: string, definitionKey: string): boolean
}

export type MarketplacePluginSnapshot = PluginSnapshot<MarketplacePluginInstance>

interface Install {
    scope: MarketplaceInstallScope
    workspace?: string
    path?: string
    version: string | null
}

const MAX_INSTALL_RECORDS = 4096
const NON_MARKETPLACES = new Set(['builtin', 'skills-dir', 'synced', 'inline'])
const MARKET_ID_COMPONENT = /^[A-Za-z0-9][-A-Za-z0-9._]{0,127}$/

function parseInstall(record: unknown, workspace: string | undefined): Install | 'outside' | undefined {
    const raw = object(record)
    const scope = raw?.scope
    if (scope !== 'user' && scope !== 'project' && scope !== 'local') return undefined
    let owner: string | undefined
    if (scope !== 'user') {
        if (!absolutePath(raw?.projectPath)) return undefined
        owner = hostPath(raw.projectPath)
        if (owner !== workspace) return 'outside'
    }
    return {
        scope, workspace: owner, path: absolutePath(raw?.installPath) ? normalizeAbsolute(raw.installPath) : undefined,
        version: typeof raw?.version === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,127}$/.test(raw.version) ? raw.version : null,
    }
}

/** 配置根可以走系统别名；登记中的其它软链仍由逐段检查拒绝。 */
function normalizeAbsolute(path: string): string {
    const normalized = resolve(path)
    return process.platform === 'darwin' && /^\/(var|tmp|etc)(\/|$)/.test(normalized) ? `/private${normalized}` : normalized
}

function sameInstall(a: Install, b: Install): boolean {
    return a.path === b.path && a.version === b.version
}

function collectInstalls(registry: JsonObject | undefined, workspace: string | undefined, note: (reason: PluginDiagnostic['reason']) => void) {
    const groups = new Map<string, Array<{ pluginId: string; name: string; marketplace: string; install: Install }>>()
    if (!registry) return groups
    const seenIds = new Map<string, string>()
    const entries = registry.version === 2 ? object(registry.plugins) : undefined
    if (!entries) { note('invalid'); return groups }
    let count = 0
    for (const pluginId of Object.keys(entries).sort()) {
        if (++count > MAX_INSTALL_RECORDS) { note('limit'); break }
        const [name, marketplace, extra] = pluginId.split('@')
        if (extra !== undefined || !name || !marketplace || !MARKET_ID_COMPONENT.test(name) || !MARKET_ID_COMPONENT.test(marketplace)) {
            note('unsupported-source')
            continue
        }
        if (NON_MARKETPLACES.has(marketplace.toLowerCase())) { note('unsupported-source'); continue }
        const records = entries[pluginId]
        if (!Array.isArray(records) || records.length === 0) { note('invalid'); continue }
        for (const raw of records) {
            if (++count > MAX_INSTALL_RECORDS) { note('limit'); break }
            const install = parseInstall(raw, workspace)
            if (install === 'outside') continue
            if (!install) { note('invalid'); continue }
            const folded = pluginId.toLowerCase()
            const previous = seenIds.get(folded)
            if (previous !== undefined && previous !== pluginId) note('case-collision')
            seenIds.set(folded, pluginId)
            const owner = canonical([pluginId, install.scope, install.workspace ?? null])
            const group = groups.get(owner) ?? []
            if (!groups.has(owner)) groups.set(owner, group)
            if (!group.some(item => sameInstall(item.install, install))) group.push({ pluginId, name, marketplace, install })
        }
    }
    return groups
}

function applicableSettings(files: PluginFiles, input: MarketplacePluginInventoryInput, configDir: string,
    workspace: string | undefined, note: (diagnostic: PluginDiagnostic) => void) {
    const layers: Array<{ layer: SettingsLayer; root: string; file: string }> = []
    if (input.managedSettingsPath) {
        layers.push({ layer: 'managed', root: hostPath(dirname(input.managedSettingsPath)), file: basename(input.managedSettingsPath) })
    }
    if (workspace) {
        layers.push({ layer: 'local', root: workspace, file: '.claude/settings.local.json' },
            { layer: 'project', root: workspace, file: '.claude/settings.json' })
    }
    layers.push({ layer: 'user', root: configDir, file: 'settings.json' })
    return layers.map(({ layer, root, file }) => {
        const read = files.json(root, file)
        if (!read.ok && read.reason !== 'missing') note({ source: layer, reason: read.reason })
        const byFoldedId = new Map<string, string[]>()
        const switches = read.ok ? object(read.value.enabledPlugins) : undefined
        for (const id of Object.keys(switches ?? {})) {
            const folded = id.toLowerCase()
            const group = byFoldedId.get(folded)
            if (group) group.push(id)
            else byFoldedId.set(folded, [id])
        }
        return { layer, read, switches, byFoldedId }
    })
}

type Settings = ReturnType<typeof applicableSettings>

function enabledIntent(pluginId: string, settings: Settings, note: (diagnostic: PluginDiagnostic) => void, defaultEnabled: boolean | undefined): EnabledIntent {
    for (const { layer, read, switches, byFoldedId } of settings) {
        // 更高优先级的设置不可读时，不宣称低层设置生效。
        if (!read.ok) { if (read.reason === 'missing') continue; return { state: 'unknown' } }
        if (read.value.enabledPlugins === undefined) continue
        if (!switches) { note({ source: layer, reason: 'invalid' }); return { state: 'unknown' } }
        const matching = byFoldedId.get(pluginId.toLowerCase())
        if (!matching) continue
        if (matching.length !== 1 || matching[0] !== pluginId) {
            note({ source: layer, reason: 'case-collision' })
            return { state: 'unknown' }
        }
        const value = switches[pluginId]
        if (typeof value !== 'boolean') { note({ source: layer, reason: 'invalid' }); return { state: 'unknown' } }
        return { state: value ? 'enabled' : 'disabled', layer }
    }
    // 只有适用层均可确定且无该插件的配置项，才采用来源的默认规则。
    return defaultEnabled === undefined ? { state: 'unknown' } : { state: defaultEnabled ? 'enabled' : 'disabled', layer: 'default' }
}

const RELEVANT_SETTINGS = ['env', 'allowedMcpServers', 'deniedMcpServers', 'allowManagedMcpServersOnly',
    'strictPluginOnlyCustomization', 'strictKnownMarketplaces', 'blockedMarketplaces', 'disableAllHooks',
    'enabledMcpjsonServers', 'disabledMcpjsonServers', 'enableAllProjectMcpServers'] as const

function settingsRevision(settings: Settings, ids: ReadonlySet<string>, markets: ReadonlySet<string>): string {
    function selected(value: unknown, keys: ReadonlySet<string>) {
        const doc = object(value)
        if (!doc) return value
        const matched = Object.keys(doc).filter(id => keys.has(id.toLowerCase()))
        return matched.length ? Object.fromEntries(matched.map(id => [id, doc[id]])) : undefined
    }
    return digest(canonical(settings.map(({ layer, read }) => {
        if (!read.ok && read.reason !== 'missing') return [layer, read.reason]
        const doc = read.ok ? read.value : {}
        return [layer, selected(doc.enabledPlugins, ids), selected(doc.pluginConfigs, ids),
            selected(doc.extraKnownMarketplaces, markets), RELEVANT_SETTINGS.map(key => doc[key])]
    })))
}

type Root = { path: string; source: DefinitionSource; marketRoot: boolean; metadataGap?: boolean }
type RootLookup = { ok: true; value: Root } | { ok: false; reason: PluginDefinitionGap['reason'] }

function localMarketRoot(files: PluginFiles, known: JsonObject, marketplace: string, name: string,
    readMarket: (root: string) => PluginRead<JsonObject>): RootLookup | undefined {
    if (!Object.hasOwn(known, marketplace)) return undefined
    const entry = object(known[marketplace])
    const source = object(entry?.source)
    if (!source) return { ok: false, reason: 'unresolved' }
    if (source.source !== 'directory') {
        // 只有 directory 的直读语义取证；其他已知市场从受控缓存读，不根据登记克隆或下载。
        return typeof source.source === 'string' && ['github', 'git', 'url'].includes(source.source)
            ? undefined : { ok: false, reason: 'unsupported-reference' }
    }
    if (!absolutePath(source.path) || !absolutePath(entry?.installLocation)) return { ok: false, reason: 'unresolved' }
    const path = normalizeAbsolute(source.path)
    if (path !== normalizeAbsolute(entry.installLocation)) return { ok: false, reason: 'unresolved' }
    const fsRoot = parse(path).root
    const market = files.directory(fsRoot, path.slice(fsRoot.length))
    if (!market.ok) return market
    const doc = readMarket(market.value)
    if (!doc.ok) return doc
    if (doc.value.name !== marketplace || !Array.isArray(doc.value.plugins)) return { ok: false, reason: 'unresolved' }
    const matches = doc.value.plugins.map(object).filter(candidate => candidate?.name === name)
    if (matches.length !== 1) return { ok: false, reason: 'unresolved' }
    const match = matches[0]!
    const plugin = match.source
    if (typeof plugin !== 'string') return { ok: false, reason: 'unsupported-reference' }
    if (plugin !== '.' && !plugin.startsWith('./')) return { ok: false, reason: 'unsupported-reference' }
    const resolved = files.directory(market.value, plugin)
    if (!resolved.ok) return resolved
    return { ok: true, value: { path: resolved.value, source: 'directory-marketplace', marketRoot: resolved.value === market.value,
        metadataGap: match.strict === false || Object.hasOwn(match, 'mcpServers') || Object.hasOwn(match, 'skills') } }
}

function cacheRoot(files: PluginFiles, cache: string, install: Install, name: string, marketplace: string): RootLookup {
    const pluginCache = join(marketplace, name)
    const recorded = install.path ? under(cache, install.path) : undefined
    const recognized = recorded && recorded.startsWith(`${pluginCache}${sep}`)
    if (recognized) {
        const checked = files.directory(cache, recorded)
        if (checked.ok) return { ok: true, value: { path: checked.value, source: 'installed-cache', marketRoot: false } }
        // 仍能定位到的坏路径不应悄悄被其他目录代替。
        if (checked.reason !== 'missing') return checked
    }
    if (install.version) {
        // 只补查同 ID、同登记版本，不枚举目录或取任意“最新”版本。
        const checked = files.directory(cache, join(pluginCache, install.version))
        if (checked.ok) return { ok: true, value: { path: checked.value, source: 'installed-cache', marketRoot: false } }
        if (checked.reason !== 'missing') return checked
    }
    return { ok: false, reason: recognized ? 'missing' : install.path ? 'unsafe-path' : 'unresolved' }
}

/** 只盘点市场登记；保留旧入口，不额外扫描目录插件。 */
export function readMarketplacePluginInventory(input: MarketplacePluginInventoryInput): MarketplacePluginSnapshot {
    return readUserPluginInventory(input, false)
}

/** 清单仅盘点定义：不启动 CLI、不访问网络，也不改写插件或配置。 */
export function readPluginInventory(input: PluginInventoryInput): PluginSnapshot {
    if (input.system) return readSystemPluginInventory(input.system === true ? {} : input.system)
    return readUserPluginInventory(input, true)
}

function readUserPluginInventory(input: MarketplacePluginInventoryInput, includeSkillsDirs: false): MarketplacePluginSnapshot
function readUserPluginInventory(input: MarketplacePluginInventoryInput, includeSkillsDirs: true): PluginSnapshot
function readUserPluginInventory(input: MarketplacePluginInventoryInput, includeSkillsDirs: boolean): PluginSnapshot {
    const files = new PluginFiles()
    const configDir = hostPath(input.configDir)
    const pluginsDir = input.pluginsDir ? hostPath(input.pluginsDir) : join(configDir, 'plugins')
    const cache = input.cacheDir ? hostPath(input.cacheDir) : join(pluginsDir, 'cache')
    const workspace = input.workspace ? hostPath(input.workspace) : undefined
    const scan = createInventoryScan()
    const { note, add } = scan
    const installs = files.json(pluginsDir, 'installed_plugins.json')
    if (!installs.ok && installs.reason !== 'missing') note({ source: 'install-registry', reason: installs.reason })
    const groups = collectInstalls(installs.ok ? installs.value : undefined, workspace, reason => note({ source: 'install-registry', reason }))
    const known = files.json(pluginsDir, 'known_marketplaces.json')
    if (!known.ok && known.reason !== 'missing') note({ source: 'marketplaces', reason: known.reason })
    const settings = applicableSettings(files, input, configDir, workspace, note)
    const ids = new Set<string>()
    const markets = new Set<string>()
    const definitionsByRoot = new Map<string, ReturnType<typeof readPluginDefinitions>>()
    const marketFiles = new Map<string, PluginRead<JsonObject>>()
    function readMarket(root: string) {
        const existing = marketFiles.get(root)
        if (existing) return existing
        const result = files.json(root, '.claude-plugin/marketplace.json')
        marketFiles.set(root, result)
        return result
    }
    for (const [owner, entries] of groups) {
        if (entries.length > 1) note({ source: 'install-registry', reason: 'ambiguous-install' })
        for (const { pluginId, name, marketplace, install } of entries) {
            ids.add(pluginId.toLowerCase())
            markets.add(marketplace.toLowerCase())
            // 正常情况下升级不改变 ID；同一归属出现多份真实但冲突的登记时才附加区分键。
            const discriminator = entries.length === 1 ? null : [install.path, install.version]
            const instanceId = `marketplace:${digest(canonical([pluginsDir, owner, discriminator]))}`
            const local = known.ok ? localMarketRoot(files, known.value, marketplace, name, readMarket) : undefined
            const root = local ?? cacheRoot(files, cache, install, name, marketplace)
            const definitionCacheKey = root.ok ? canonical([root.value.path, root.value.marketRoot]) : null
            let parsed = definitionCacheKey ? definitionsByRoot.get(definitionCacheKey) : undefined
            if (root.ok && definitionCacheKey && !parsed) {
                parsed = readPluginDefinitions(files, root.value.path, { marketRoot: root.value.marketRoot })
                definitionsByRoot.set(definitionCacheKey, parsed)
            }
            const fields = parsed?.fields
            const gaps: PluginDefinitionGap[] = fields ? [...fields.gaps] : []
            if (!root.ok) gaps.push({ area: 'root', reason: root.reason })
            else if (root.value.metadataGap || (!known.ok && known.reason !== 'missing')) gaps.push({ area: 'root', reason: 'unresolved' })
            const instance: MarketplacePluginInstance = {
                instanceId, pluginId, source: 'marketplace', scope: install.scope, version: install.version,
                displayName: fields?.displayName ?? name, manifestName: fields?.manifestName ?? null,
                definitionSource: root.ok ? root.value.source : null,
                // 市场安装登记不是启用开关。原生 CLI 2.1.289/2.1.328 均将适用层缺键的安装列为未启用。
                enabledIntent: enabledIntent(pluginId, settings, note, false),
                skills: fields?.skills ?? [], mcpServers: fields?.mcpServers ?? [], gaps,
            }
            add(instance, root.ok ? root.value.path : undefined, parsed, [install, root])
        }
    }
    if (includeSkillsDirs) {
        for (const { root, scope, name, manifest } of discoverSkillsDirPlugins(files, configDir, workspace, note)) {
            const pluginId = `${name}@skills-dir`
            const parsed = readPluginDefinitions(files, root, { manifest, projectSkillsDir: scope === 'project' })
            const declaredDefault = manifest.value.defaultEnabled
            const defaultEnabled = declaredDefault === undefined || typeof declaredDefault === 'boolean'
                ? declaredDefault !== false : undefined
            const instanceId = `skills-dir:${digest(canonical([scope, root, pluginId]))}`
            ids.add(pluginId.toLowerCase())
            const instance: PluginInstance = {
                instanceId, pluginId, source: 'skills-dir', scope,
                ...parsed.fields, displayName: parsed.fields.displayName ?? name,
                enabledIntent: enabledIntent(pluginId, settings, note, defaultEnabled),
            }
            add(instance, root, parsed)
        }
    }
    return scan.finish(i => workspace ? i.scope === 'project' || i.scope === 'local' : i.scope === 'user',
        [configDir, pluginsDir, workspace, settingsRevision(settings, ids, markets)])
}

/** 只合并同一工作区的两种登记，且必须确认它们读取的是同版本的同一本地定义根。 */
function displayGroups(instances: readonly PluginInstance[], roots: ReadonlyMap<string, string>, owned: ReadonlySet<string>) {
    const candidates = new Map<string, PluginInstance[]>()
    for (const instance of instances) {
        const { instanceId, pluginId, scope, version, source, enabledIntent, gaps } = instance
        if (!owned.has(instanceId) || source !== 'marketplace' || (scope !== 'project' && scope !== 'local') || !version || gaps.length) continue
        const root = roots.get(instanceId)
        if (!root) continue
        // 定义扫描按同一根及读取方式复用快照，正文和私有 MCP 配置也相同；路径不出 daemon。
        const key = canonical([pluginId, version, root, instance.definitionSource, enabledIntent.state])
        const group = candidates.get(key)
        if (group) group.push(instance)
        else candidates.set(key, [instance])
    }
    const ids = new Map<string, string>()
    for (const group of candidates.values()) {
        if (group.length !== 2) continue
        const local = group.find(instance => instance.scope === 'local')
        const project = group.find(instance => instance.scope === 'project')
        if (!local || !project) continue
        ids.set(project.instanceId, local.instanceId)
        ids.set(local.instanceId, local.instanceId)
    }
    return ids
}

/** 统一收口归属投影、内部数据与轮次哈希；原定义和路径只在闭包里。 */
function createInventoryScan() {
    const instances: PluginInstance[] = []
    const diagnostics: PluginDiagnostic[] = []
    const revisions: Array<readonly [string, string]> = []
    const definitions = new Map<string, ReturnType<typeof readPluginDefinitions>>()
    const roots = new Map<string, string>()
    return {
        note(issue: PluginDiagnostic) {
            if (!diagnostics.some(d => d.source === issue.source && d.reason === issue.reason)) diagnostics.push(issue)
        },
        add(instance: PluginInstance, root: string | undefined, parsed: ReturnType<typeof readPluginDefinitions> | undefined,
            sourceRevision?: unknown) {
            instances.push(instance)
            if (root) roots.set(instance.instanceId, root)
            if (parsed) definitions.set(instance.instanceId, parsed)
            revisions.push([instance.instanceId, digest(canonical([instance, root, parsed?.content, sourceRevision]))])
        },
        finish(owned: (instance: PluginInstance) => boolean, environmentRevision: unknown): PluginSnapshot {
            instances.sort((a, b) => a.instanceId < b.instanceId ? -1 : a.instanceId > b.instanceId ? 1 : 0)
            diagnostics.sort((a, b) => `${a.source}:${a.reason}`.localeCompare(`${b.source}:${b.reason}`))
            const revision = digest(canonical([environmentRevision, diagnostics, revisions.sort()]))
            const ownedInstanceIds = instances.filter(owned).map(i => i.instanceId)
            return {
                inventory: { instances, ownedInstanceIds, diagnostics },
                roundRevision: () => revision,
                displayGroupIds: () => displayGroups(instances, roots, new Set(ownedInstanceIds)),
                readSkillDetail(instanceId, definitionKey) {
                    if (!ownedInstanceIds.includes(instanceId)) return undefined
                    const root = roots.get(instanceId)
                    const file = definitions.get(instanceId)?.skillFiles.get(definitionKey)
                    if (!root || !file) return undefined
                    const read = new PluginFiles().text(root, file.path)
                    if (!read.ok || digest(read.value) !== file.revision) return undefined
                    return parseSkillDetailText(read.value) ?? undefined
                },
                getMcpConfig(instanceId, definitionKey) {
                    const raw = definitions.get(instanceId)?.mcpDefinitions.get(definitionKey)?.config
                    return raw ? structuredClone(raw) : undefined
                },
                getPluginRoot: instanceId => roots.get(instanceId),
                getPluginUserConfig(instanceId) {
                    const raw = definitions.get(instanceId)?.userConfig
                    return raw ? structuredClone(raw) : undefined
                },
                isArchiveMcp: (instanceId, definitionKey) => definitions.get(instanceId)?.mcpDefinitions.get(definitionKey)?.archive === true,
            }
        },
    }
}

type SkillsDirPlugin = { root: string; scope: 'user' | 'project'; name: string; manifest: Extract<PluginRead<JsonObject>, { ok: true }> }

/** 原生只将含 .claude-plugin/plugin.json 的目录纳为插件；普通 Skill 和账号同步领取的目录不归这里。 */
function discoverSkillsDirPlugins(files: PluginFiles, configDir: string, workspace: string | undefined,
    note: (diagnostic: PluginDiagnostic) => void): SkillsDirPlugin[] {
    const roots = [{ root: configDir, ref: 'skills', scope: 'user' as const },
        ...(workspace && join(workspace, '.claude/skills') !== join(configDir, 'skills')
            ? [{ root: workspace, ref: '.claude/skills', scope: 'project' as const }] : [])]
    const result: SkillsDirPlugin[] = []
    for (const { root, ref, scope } of roots) {
        const source = scope === 'user' ? 'user-skills-dir' : 'project-skills-dir'
        const entries = files.list(root, ref)
        if (!entries.ok) {
            if (entries.reason !== 'missing') note({ source, reason: entries.reason })
            continue
        }
        let claimed = new Set<string>()
        if (scope === 'user') {
            const read = readSyncOwnedSkills(files, root, ref)
            // 原生同步 manifest 不可读时不接管任何个人目录，避免误把同步目录当插件。
            if (!read.ok) { note({ source, reason: read.reason }); continue }
            claimed = read.value
        }
        for (const entry of entries.value) {
            if (scope === 'user') {
                const folded = foldSyncSkillName(entry.name)
                if (folded.startsWith('.') || folded.replace(/[. ]+$/, '') === 'synced' || claimed.has(folded)) continue
            }
            if (entry.symlink) { note({ source, reason: 'unsafe-path' }); continue }
            if (!entry.directory) continue
            const path = `${ref}/${entry.name}`
            const directory = files.directory(root, path)
            if (!directory.ok) { note({ source, reason: directory.reason }); continue }
            const manifest = files.json(directory.value, '.claude-plugin/plugin.json')
            if (!manifest.ok) {
                if (manifest.reason !== 'missing') note({ source, reason: manifest.reason })
                continue
            }
            const name = pluginName(manifest.value.name)
            if (!name) { note({ source, reason: 'invalid' }); continue }
            result.push({ root: directory.value, scope, name, manifest })
        }
    }
    return result
}

function foldSyncSkillName(name: string): string {
    return name.replace(/[\u{200c}-\u{200f}\u{202a}-\u{202e}\u{206a}-\u{206f}\u{feff}]/gu, '').replace(/ẞ/g, 'ß')
        .normalize('NFD').toUpperCase().toLowerCase()
}

function readSyncOwnedSkills(files: PluginFiles, root: string, ref: string): PluginRead<Set<string>> {
    const raw = files.json(root, `${ref}/manifest.json`)
    if (!raw.ok) return raw.reason === 'missing' ? { ok: true, value: new Set() } : raw
    const { skills, staleDirs = [], pendingClaims = [] } = raw.value
    if (!Array.isArray(skills) || !Array.isArray(staleDirs) || !Array.isArray(pendingClaims)) return { ok: false, reason: 'invalid' }
    const names = new Set<string>()
    for (const name of [...skills.map(skill => object(skill)?.name), ...staleDirs, ...pendingClaims.map((claim: unknown) =>
        typeof claim === 'string' ? claim.slice(claim.indexOf('/') + 1) : undefined)]) {
        if (typeof name !== 'string') continue
        names.add(foldSyncSkillName(name))
        names.add(foldSyncSkillName(name.replace(/[<>:"|?*\\/]/g, '_').replace(/[. ]+$/, '')))
    }
    return { ok: true, value: names }
}

function readSystemPluginInventory(input: SystemPluginInventoryInput): PluginSnapshot {
    const files = new PluginFiles()
    const scan = createInventoryScan()
    const alwaysEnabled = new Set<string>(BUNDLED_PLUGINS)
    const memory = input.memory
    // 没有中性 cwd 的清单不套用任何工作区排除规则；启停仍由实际记忆配置裁决。
    const memoryResolution = resolveSessionMemory(input.defaultCwd ? memory : memory && { ...memory, disabledWorkspaces: undefined },
        input.defaultCwd ?? '/', '')
    const descriptions: readonly SystemPluginDescriptor[] = input.plugins ?? ALL_BUNDLED_PLUGIN_NAMES.map(name => ({
        name, directory: input.pluginsDir === undefined ? bundledPluginPath(name) : undefined,
    }))
    const seen = new Set<string>()
    const bundledDir = input.pluginsDir === undefined ? undefined : hostPath(input.pluginsDir)
    for (const { name, directory, enabled } of descriptions) {
        if (!pluginName(name)) { scan.note({ source: 'bundled', reason: 'invalid' }); continue }
        if (seen.has(name)) { scan.note({ source: 'bundled', reason: 'ambiguous-install' }); continue }
        seen.add(name)
        const root = directory !== undefined
            ? absolutePath(directory) ? files.directory(hostPath(dirname(directory)), basename(directory)) : { ok: false as const, reason: 'unsafe-path' as const }
            : bundledDir ? files.directory(bundledDir, name) : { ok: false as const, reason: 'unresolved' as const }
        const parsed = root.ok ? readPluginDefinitions(files, root.value) : undefined
        const activation = name === 'memory-hindsight' ? 'memory-hindsight' : undefined
        const active = enabled ?? (activation ? memoryResolution.active : input.plugins !== undefined || alwaysEnabled.has(name))
        const fields = parsed?.fields
        const instance: PluginInstance = {
            ...fields,
            instanceId: `bundled:${digest(name)}`, pluginId: name, source: 'bundled', scope: 'system', activation,
            manifestName: fields?.manifestName ?? null, displayName: fields?.displayName ?? name, version: fields?.version ?? null,
            enabledIntent: { state: active ? 'enabled' : 'disabled', layer: 'system' },
            skills: fields?.skills ?? [], mcpServers: fields?.mcpServers ?? [],
            gaps: root.ok ? fields?.gaps ?? [] : [{ area: 'root', reason: root.reason }],
        }
        const memoryRevision = activation && active && memoryResolution.active && memory
            ? digest(canonical([memoryResolution.env, buildMemoryManagedConfig(memory)])) : undefined
        scan.add(instance, root.ok ? root.value : undefined, parsed, memoryRevision)
    }
    return scan.finish(() => true, 'system')
}
