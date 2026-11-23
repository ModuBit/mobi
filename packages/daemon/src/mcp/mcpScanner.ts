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
    type McpApprovalState,
    type McpServerInfo,
    type McpServerScope,
    type McpTransport,
} from '@mobi/shared'
import { resolveClaudeConfigDir, resolveManagedSettingsPath } from '@mobi/node-core/claudeSdk/claudeConfigDir'
import { daemonLogger } from '../logger'

/** 扫描根（生产缺省值见 defaultMcpScanRoots；测试注入 fixture） */
export interface McpScanRoots {
    /** claude.json 路径（user scope 顶层 mcpServers + projects[cwd] local scope） */
    claudeJsonPath: string
    /** claude 配置目录（user 层 settings.json） */
    claudeConfigDir: string
    /** managed settings 路径（批准态读取层之一；可能不存在） */
    managedSettingsPath?: string
}

/**
 * 管理域视角（清单 / 拨测 / OAuth 三面共用）：global = user 级全局视角；workspace =
 * 该 cwd 三层合并视角。类型归 scanner（读面单源），prober 域 re-export 兼容。
 */
export type McpProbeView = { kind: 'global' } | { kind: 'workspace'; path: string }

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
        const scope = EFFECTIVE_PRIORITY.find(s => name in byScope[s])
        if (!scope) continue
        resolved.push({
            name,
            scope,
            config: serverRecord(byScope[scope][name]),
            conflictScopes: EFFECTIVE_PRIORITY.filter(s => s !== scope && name in byScope[s]),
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

/**
 * 读 JSON 对象文件：缺失 → null（缺文件 = 空，不报错）；存在但不可读/坏 JSON/非对象
 * → null 并 warn——清单「空列表」与「配置损坏不可区分」是吞错（其余两面写面透传
 * stderr、状态面有 error 相，读面不能静默假确定）。
 */
function readJsonObject(path: string): Record<string, unknown> | null {
    let raw: string
    try {
        raw = readFileSync(path, 'utf-8')
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            daemonLogger.warn(`[mcp] 配置文件不可读（按空层处理）：${path}: ${error instanceof Error ? error.message : String(error)}`)
        }
        return null
    }
    try {
        const parsed = JSON.parse(raw) as unknown
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not a JSON object')
        return parsed as Record<string, unknown>
    } catch (error) {
        daemonLogger.warn(`[mcp] 配置文件不是合法 JSON 对象（按空层处理）：${path}: ${error instanceof Error ? error.message : String(error)}`)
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

/** 读单层 settings 的批准态名单（文件缺失/坏 JSON → 空名单层） */
function readApprovalLayer(path: string): McpApprovalLayer {
    const parsed = readJsonObject(path)
    return {
        enabled: parsed ? readStringList(parsed.enabledMcpjsonServers) : [],
        disabled: parsed ? readStringList(parsed.disabledMcpjsonServers) : [],
    }
}

/** realpath 解析（目录不存在/系统不支持 → 原样返回） */
function realpathOrSelf(path: string): string {
    try {
        return realpathSync(path)
    } catch {
        return path
    }
}

/** global 视角配置源：只有 user scope + 全局批准层（project/local 无 workspace 语境不参与） */
function collectGlobalSources(roots: McpScanRoots): McpConfigSources {
    const claudeJson = readJsonObject(roots.claudeJsonPath)
    return {
        user: serverRecord(claudeJson?.mcpServers),
        local: {},
        project: {},
        approvalLayers: [
            readApprovalLayer(roots.managedSettingsPath ?? ''),
            readApprovalLayer(join(roots.claudeConfigDir, 'settings.json')),
        ],
    }
}

/** workspace 视角配置源：user + local（projects[wsPath]）+ project（.mcp.json）+ 全部批准层 */
function collectWorkspaceSources(roots: McpScanRoots, wsPath: string): McpConfigSources {
    const claudeJson = readJsonObject(roots.claudeJsonPath)
    // projects 键 = CLI 进程 cwd 原样（CLI 侧经 realpath 落键：macOS 下 /tmp 会成
    // /private/tmp）——workspace 路径与键可能差一个 realpath，两形态都试
    const projects = serverRecord(claudeJson?.projects)
    const localEntry = serverRecord(projects[wsPath] ?? projects[realpathOrSelf(wsPath)])
    return {
        user: serverRecord(claudeJson?.mcpServers),
        local: serverRecord(localEntry.mcpServers),
        project: serverRecord(readJsonObject(join(wsPath, '.mcp.json'))?.mcpServers),
        approvalLayers: [
            readApprovalLayer(roots.managedSettingsPath ?? ''),
            readApprovalLayer(join(wsPath, '.claude', 'settings.local.json')),
            readApprovalLayer(join(wsPath, '.claude', 'settings.json')),
            readApprovalLayer(join(roots.claudeConfigDir, 'settings.json')),
        ],
    }
}

/** global 视角清单（个人 tab 数据源；user scope + 系统名单） */
export function listGlobalMcpServers(roots: McpScanRoots): McpServerInfo[] {
    return listMcpServers(collectGlobalSources(roots))
}

/** workspace 视角清单（项目 tab 数据源）：归属口径只装 project + local + 系统名单。
 *  user-only 行不投影（个人定义归个人 tab，与 skill 管理页同口径；2026-11-23 修正
 *  生效口径偏离 spec IA）；同名遮蔽不丢——project/local 生效行的 conflictScopes 仍标 user。 */
export function listWorkspaceMcpServers(roots: McpScanRoots, wsPath: string): McpServerInfo[] {
    return listMcpServers(collectWorkspaceSources(roots, wsPath)).filter(row => row.scope !== 'user')
}

/**
 * 视角 → 清单扫描配对单源（清单响应 / 写后重扫 / 拨测结果对齐三处共用）：
 * 「哪个视角配哪个扫描函数」随视角走，新增视角形态只改此处。
 */
export function scanInventory(roots: McpScanRoots, view: McpProbeView): McpServerInfo[] {
    return view.kind === 'global' ? listGlobalMcpServers(roots) : listWorkspaceMcpServers(roots, view.path)
}
