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

/**
 * MCP 磁盘扫描器（mcp-mgmt 票 01）：管理页配置清单的单一事实源（纯读，无写通道）。
 *
 * 职责边界：只读扫描与合成（三档 scope / 同名裁决 / 批准态 / 冲突标记 / 系统名单），
 * 拨测状态归票 02、写操作（CLI 包装）归票 04，均不在本模块。
 *
 * 结构：纯函数核心（resolveEffectiveServers / resolveApprovalState / detectMcpTransport /
 * listMcpServers，输入为已解析配置源，零 fs 依赖、单测直喂对象）+ fs 收集侧
 * （collectGlobalSources / collectWorkspaceSources，容错读文件喂给核心）。
 *
 * 语义依据（2026-11-19 CLI 沙箱实测 + CC 官方文档，详见 .scratch/mcp-mgmt/spec.md）：
 * - 数据源直读 JSON 文件不经 CLI：user = claude.json 顶层 mcpServers；
 *   local = projects[cwd].mcpServers；project = workspace 根 .mcp.json；
 *   批准态 = settings 各层 enabledMcpjsonServers / disabledMcpjsonServers
 * - 同名裁决 local > project > user（CLI warning 语义），生效层定义 + 冲突标记同行下发
 * - 批准态归并：任一层 disabled 即 rejected（跨层压 enabled 双向实测成立）；
 *   否则任一层 enabled 即 approved；均未提及 = pending
 * - ${VAR} 环境变量引用原样读出不展开（对齐 CLI 自身防泄露语义）
 * - plugin 携带与 claude.ai connector 不展示（dynamic 观测面拿不到稳定清单，不猜）
 * - 系统名单（mobi-core / mobi-apps）静态只读，不参与扫描（shared 单源常量）
 */
import { readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
    MOBI_SYSTEM_MCP_SERVERS,
    MemorySettingsSchema,
    type McpApprovalState,
    type McpServerInfo,
    type McpServerScope,
    type McpTransport,
    type McpWriteScope,
    type McpServerListResponse,
} from '@mobi/shared'
import { resolveClaudeConfigDir, resolveManagedSettingsPath } from '@mobi/node-core/claudeSdk/claudeConfigDir'
import { daemonLogger } from '../logger'
import { getConfiguration } from '../configuration'
import { readPluginInventory, type SystemPluginInventoryInput } from '../plugins'

/** 扫描根（生产缺省值见 defaultMcpScanRoots；测试注入 fixture） */
export interface McpScanRoots {
    /** claude.json 路径（user scope 顶层 mcpServers + projects[cwd] local scope） */
    claudeJsonPath: string
    /** claude 配置目录（user 层 settings.json） */
    claudeConfigDir: string
    /** managed settings 路径（批准态读取层之一；可能不存在） */
    managedSettingsPath?: string
    systemPlugins?: Omit<SystemPluginInventoryInput, 'memory'>
    systemSettingsFile?: string | (() => string)
}

/**
 * 管理域视角（清单 / 拨测 / OAuth 三面共用）：global = user 级全局视角；workspace =
 * 该 cwd 三层合并视角。类型归 scanner（读面单源），prober 域 re-export 兼容。
 */
export type McpConfigView = { kind: 'global' } | { kind: 'workspace'; path: string }
export type McpProbeView = McpConfigView | { kind: 'system' }

/**
 * 生产缺省扫描根。claude.json 位置按 CLI 实测钉死：配了 CLAUDE_CONFIG_DIR 时
 * CLI 把它写在配置目录下（$CLAUDE_CONFIG_DIR/.claude.json）；未配置时在宿主家目录根
 * （~/.claude.json，不在 ~/.claude 里）。
 */
export function defaultMcpScanRoots(): McpScanRoots {
    const claudeConfigDir = resolveClaudeConfigDir()
    return {
        claudeJsonPath: process.env.CLAUDE_CONFIG_DIR
            ? join(claudeConfigDir, '.claude.json')
            : join(homedir(), '.claude.json'),
        claudeConfigDir,
        managedSettingsPath: resolveManagedSettingsPath(),
        systemSettingsFile: () => getConfiguration().settingsFile,
    }
}

// ── 配置源（纯函数核心的输入；fs 收集侧产出） ──

/** settings 单层的批准态名单 */
export interface McpApprovalLayer {
    enabled: readonly string[]
    disabled: readonly string[]
}

/** 一轮扫描的全部配置源（scope 三层原始定义 + 批准态层，高→低） */
export interface McpConfigSources {
    /** user scope（claude.json 顶层 mcpServers） */
    user: Record<string, unknown>
    /** local scope（claude.json projects[cwd].mcpServers；global 视角恒空） */
    local: Record<string, unknown>
    /** project scope（workspace 根 .mcp.json；global 视角恒空） */
    project: Record<string, unknown>
    /** 批准态读取层（高→低：managed > local > project > user） */
    approvalLayers: McpApprovalLayer[]
}

// ── 纯函数核心 ──

/** 同名裁决的优先级（高→低）：CLI warning 语义「local definition overrides project and user」 */
const EFFECTIVE_PRIORITY = ['local', 'project', 'user'] as const
type EffectiveScope = (typeof EFFECTIVE_PRIORITY)[number]

/** 单个 server 的生效裁决结果（listMcpServers 的中间态） */
export interface ResolvedServer {
    name: string
    /** 生效定义所在 scope */
    scope: EffectiveScope
    /** 生效配置原样 */
    config: Record<string, unknown>
    /** 其余也定义了此名的 scope（冲突标记，优先级序） */
    conflictScopes: McpServerScope[]
}

/**
 * 同名裁决：三档 scope 的并集逐名取胜者（local > project > user 首个命中），
 * 冲突标记 = 除生效层外的其余定义层。空名条目跳过（无键名，CLI 同样不加载）。
 */
export function resolveEffectiveServers(
    sources: Pick<McpConfigSources, 'user' | 'local' | 'project'>,
): ResolvedServer[] {
    const byScope: Record<EffectiveScope, Record<string, unknown>> = {
        local: sources.local,
        project: sources.project,
        user: sources.user,
    }
    const names = new Set<string>()
    for (const scope of EFFECTIVE_PRIORITY) {
        for (const name of Object.keys(byScope[scope])) {
            if (name) names.add(name)
        }
    }
    const resolved: ResolvedServer[] = []
    for (const name of names) {
        const scope = EFFECTIVE_PRIORITY.find(s => Object.hasOwn(byScope[s], name))
        if (!scope) continue
        resolved.push({
            name,
            scope,
            config: serverRecord(byScope[scope][name]),
            conflictScopes: EFFECTIVE_PRIORITY.filter(s => s !== scope && Object.hasOwn(byScope[s], name)),
        })
    }
    return resolved
}

/**
 * 批准态归并（真机沙箱实锤语义，见模块注释）：disabled 恒胜（任一层提及即 rejected，
 * 同层既启又禁同样 rejected）；否则 enabled 任一层提及即 approved；均无 = pending。
 */
export function resolveApprovalState(name: string, layers: readonly McpApprovalLayer[]): McpApprovalState {
    if (layers.some(l => l.disabled.includes(name))) return 'rejected'
    return layers.some(l => l.enabled.includes(name)) ? 'approved' : 'pending'
}

/**
 * 传输类型识别：显式 type（stdio/http/sse/ws）原样取；缺省/未知 type 时
 * 有 command → stdio（CC 缺省语义），仅 url → http（早期手写格式兜底）。
 * 三者皆无 → null（无法识别的损坏条目，调用方隐藏——CLI 同样不加载）。
 */
export function detectMcpTransport(config: Record<string, unknown>): McpTransport | null {
    const type = typeof config.type === 'string' ? config.type : null
    if (type === 'stdio' || type === 'http' || type === 'sse' || type === 'ws') return type
    if (typeof config.command === 'string' && config.command) return 'stdio'
    if (typeof config.url === 'string' && config.url) return 'http'
    return null
}

/**
 * 完整清单合成：生效裁决 → 行装配（损坏隐藏、批准态仅 project 生效行、按名排序）
 * → 尾部恒量追加系统名单（静态只读，不参与扫描与冲突裁决）。
 * config 原样透传（含 ${VAR} 引用，不展开不脱敏——回显与下发同形，对齐 CLI 防泄露语义）。
 */
export function listMcpServers(sources: McpConfigSources): McpServerInfo[] {
    const rows: McpServerInfo[] = resolveEffectiveServers(sources)
        .map(entry => {
            const transport = detectMcpTransport(entry.config)
            if (!transport) return null
            const row: McpServerInfo = {
                name: entry.name,
                scope: entry.scope,
                transport,
                config: entry.config,
                // 批准态只属于 .mcp.json（project scope）准入：生效层是 user/local/system 时无需批准
                approval: entry.scope === 'project' ? resolveApprovalState(entry.name, sources.approvalLayers) : null,
                conflictScopes: entry.conflictScopes,
            }
            return row
        })
        .filter((row): row is McpServerInfo => row !== null)
    rows.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

    const systemRows: McpServerInfo[] = MOBI_SYSTEM_MCP_SERVERS.map(server => ({
        name: server.name,
        scope: 'system',
        transport: 'sdk',
        config: {},
        approval: null,
        conflictScopes: [],
        description: server.description,
    }))
    return [...rows, ...systemRows]
}

// ── fs 收集侧（容错读，喂纯核心） ──

function readConfigObject(path: string): Record<string, unknown> | null {
    try {
        const parsed: unknown = JSON.parse(readFileSync(path, 'utf-8'))
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not a JSON object')
        return parsed as Record<string, unknown>
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw error
    }
}

/** 坏层不掩盖其他层；清单调用方显式提示读取不完整。 */
function readJsonObject(path: string | undefined, unreadable?: Set<string>): Record<string, unknown> | null {
    if (!path) return null
    try {
        return readConfigObject(path)
    } catch {
        unreadable?.add(path)
        daemonLogger.warn(`[mcp] 配置文件不可读或不是合法 JSON 对象：${path}`)
        return null
    }
}

/** 宽松取 record 字段：缺失/形状不对 → 空对象（不做深度校验，config 原样透传） */
function serverRecord(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    return value as Record<string, unknown>
}

/** 宽松取 string[] 字段：非数组/混入非字符串 → 剔除 */
function readStringList(value: unknown): string[] {
    if (!Array.isArray(value)) return []
    return value.filter((v): v is string => typeof v === 'string')
}

/** 读单层 settings 的批准态名单。 */
function readApprovalLayer(path: string | undefined, unreadable?: Set<string>): McpApprovalLayer {
    const parsed = readJsonObject(path, unreadable)
    return {
        enabled: parsed ? readStringList(parsed.enabledMcpjsonServers) : [],
        disabled: parsed ? readStringList(parsed.disabledMcpjsonServers) : [],
    }
}

function realpathOrSelf(path: string): string {
    try {
        return realpathSync(path)
    } catch {
        return path
    }
}

function collectGlobalSources(roots: McpScanRoots, unreadable?: Set<string>): McpConfigSources {
    const claudeJson = readJsonObject(roots.claudeJsonPath, unreadable)
    return {
        user: serverRecord(claudeJson?.mcpServers),
        local: {},
        project: {},
        approvalLayers: [
            readApprovalLayer(roots.managedSettingsPath, unreadable),
            readApprovalLayer(join(roots.claudeConfigDir, 'settings.json'), unreadable),
        ],
    }
}

/** CLI 按 cwd 落 local 定义；接受同一路径的原样和 realpath 两种键。 */
export function claudeProjectConfig(claudeJson: Record<string, unknown> | null, wsPath: string): Record<string, unknown> {
    const projects = serverRecord(claudeJson?.projects)
    return serverRecord(projects[wsPath] ?? projects[realpathOrSelf(wsPath)])
}

/** 编辑回滚只读取精确的归属层，不使用生效投影；坏文件须拒绝编辑，不能当成缺失。 */
export function readMcpWriteDefinition(roots: McpScanRoots, target: { name: string; scope: McpWriteScope; cwd?: string }): Record<string, unknown> | undefined {
    const doc = readConfigObject(roots.claudeJsonPath)
    if (!doc) return undefined
    const object = (value: unknown): Record<string, unknown> => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid configuration in the target scope')
        return value as Record<string, unknown>
    }
    let layer = doc
    if (target.scope === 'local') {
        if (!target.cwd) throw new Error('Missing workspace cwd')
        if (doc.projects === undefined) return undefined
        const projects = object(doc.projects)
        const key = Object.hasOwn(projects, target.cwd) ? target.cwd : realpathOrSelf(target.cwd)
        if (!Object.hasOwn(projects, key)) return undefined
        layer = object(projects[key])
    }
    if (layer.mcpServers === undefined) return undefined
    const servers = object(layer.mcpServers)
    return Object.hasOwn(servers, target.name) ? object(servers[target.name]) : undefined
}

function collectWorkspaceSources(roots: McpScanRoots, wsPath: string, unreadable?: Set<string>): McpConfigSources {
    const claudeJson = readJsonObject(roots.claudeJsonPath, unreadable)
    const localEntry = claudeProjectConfig(claudeJson, wsPath)
    return {
        user: serverRecord(claudeJson?.mcpServers),
        local: serverRecord(localEntry.mcpServers),
        project: serverRecord(readJsonObject(join(wsPath, '.mcp.json'), unreadable)?.mcpServers),
        approvalLayers: [
            readApprovalLayer(roots.managedSettingsPath, unreadable),
            readApprovalLayer(join(wsPath, '.claude', 'settings.local.json'), unreadable),
            readApprovalLayer(join(wsPath, '.claude', 'settings.json'), unreadable),
            readApprovalLayer(join(roots.claudeConfigDir, 'settings.json'), unreadable),
        ],
    }
}

export function listGlobalMcpServers(roots: McpScanRoots, unreadable?: Set<string>): McpServerInfo[] {
    return listMcpServers(collectGlobalSources(roots, unreadable))
}

/** 项目页以归属为准，user 定义只参与同名裁决而不单独成行。 */
export function listWorkspaceMcpServers(roots: McpScanRoots, wsPath: string, unreadable?: Set<string>): McpServerInfo[] {
    return listMcpServers(collectWorkspaceSources(roots, wsPath, unreadable)).filter(row => row.scope !== 'user')
}

export function scanConfiguredInventory(roots: McpScanRoots, view: McpProbeView, unreadable?: Set<string>): McpServerInfo[] {
    switch (view.kind) {
        case 'global': return listGlobalMcpServers(roots, unreadable)
        case 'workspace': return listWorkspaceMcpServers(roots, view.path, unreadable)
        case 'system': return listMcpServers({ user: {}, local: {}, project: {}, approvalLayers: [] })
    }
}

export function readSystemMcpMemory(roots: McpScanRoots) {
    const source = roots.systemSettingsFile
    const result = MemorySettingsSchema.safeParse(readJsonObject(typeof source === 'function' ? source() : source)?.memory)
    return result.success ? { ...result.data, disabledWorkspaces: undefined } : undefined
}

export function readPluginsForView(roots: McpScanRoots, view: McpProbeView) {
    return readPluginInventory({
        configDir: roots.claudeConfigDir,
        managedSettingsPath: roots.managedSettingsPath,
        workspace: view.kind === 'workspace' ? view.path : undefined,
        system: view.kind === 'system' ? { ...roots.systemPlugins, memory: readSystemMcpMemory(roots) } : undefined,
        pluginsDir: process.env.CLAUDE_CODE_PLUGIN_CACHE_DIR || undefined,
    })
}

export function scanPluginInventory(roots: McpScanRoots, view: McpProbeView) {
    const snapshot = readPluginsForView(roots, view)
    const { instances, ownedInstanceIds } = snapshot.inventory
    const owned = new Set(ownedInstanceIds)
    const counts = new Map<string, number>()
    const rows: McpServerInfo[] = []
    const incomplete: string[] = []
    for (const instance of instances) {
        const enabled = instance.enabledIntent.state === 'unknown' ? null : instance.enabledIntent.state === 'enabled'
        const visible = owned.has(instance.instanceId)
        if (visible && instance.gaps.some(gap => gap.area !== 'skills')) incomplete.push(instance.pluginId)
        for (const def of instance.mcpServers) {
            if (!def.runtimeName) continue
            // 继承的个人安装不在项目页成行，但仍可能与项目安装争用同一个运行时名。
            if (enabled !== false) counts.set(def.runtimeName, (counts.get(def.runtimeName) ?? 0) + 1)
            if (!visible) continue
            rows.push({
                name: def.runtimeName, scope: instance.scope, transport: def.transport,
                config: {}, approval: null, conflictScopes: [],
                plugin: { id: instance.pluginId, instanceId: instance.instanceId, definitionKey: def.definitionKey, displayName: instance.displayName, serverName: def.name, enabled },
            })
        }
    }
    const ambiguous = rows.filter(row => (counts.get(row.name) ?? 0) > 1).map(row => row.name)
    return { rows, ambiguous, incomplete: [...new Set(incomplete)], revision: snapshot.roundRevision(), snapshot }
}

export function scanInventoryWithWarnings(roots: McpScanRoots, view: McpProbeView): McpServerListResponse {
    const unreadable = new Set<string>()
    const configured = scanConfiguredInventory(roots, view, unreadable)
    const plugins = scanPluginInventory(roots, view)
    return {
        servers: [...configured.filter(row => row.scope !== 'system'), ...plugins.rows, ...configured.filter(row => row.scope === 'system')],
        ...(unreadable.size ? { unreadableFiles: [...unreadable] } : {}),
        ...(plugins.incomplete.length ? { incompletePlugins: plugins.incomplete } : {}),
    }
}
