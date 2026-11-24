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

import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { ResolvedSettings } from '@anthropic-ai/claude-agent-sdk'
import type { McpServerScope } from '@mobi/shared'
import type { McpProbeView, McpScanRoots } from './mcpScanner'

type Document = Record<string, unknown>
type Candidate = { name: string; scope: McpServerScope; pluginId?: string }
const MAX_POLICY_BYTES = 16 * 1024 * 1024

function object(value: unknown): Document | undefined {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Document : undefined
}

/** 不可读与缺省必须分开，且不能卡在 FIFO 或同步读入无界数据。 */
function document(path: string | undefined): Document {
    if (!path) return {}
    let fd: number
    try {
        fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
        throw error
    }
    try {
        const before = fstatSync(fd, { bigint: true })
        if (!before.isFile() || before.size > MAX_POLICY_BYTES) throw new Error('MCP settings unavailable')
        const buffer = Buffer.alloc(Number(before.size) + 1)
        let read = 0
        while (read < buffer.length) {
            const n = readSync(fd, buffer, read, buffer.length - read, null)
            if (!n) break
            read += n
        }
        const after = fstatSync(fd, { bigint: true })
        if (read !== Number(before.size) || after.ctimeNs !== before.ctimeNs) throw new Error('MCP settings changed')
        const value = object(JSON.parse(buffer.toString('utf8', 0, read)))
        if (!value) throw new Error('MCP settings invalid')
        return value
    } finally {
        closeSync(fd)
    }
}

function exists(path: string): boolean {
    try {
        lstatSync(path)
        return true
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
        throw error
    }
}

function workspacePaths(path: string): Set<string> {
    const paths = new Set<string>()
    for (const root of [resolve(path), realpathSync(path)]) {
        for (let current = root; !paths.has(current); current = dirname(current)) paths.add(current)
    }
    return paths
}

function list(layer: Document, key: string): string[] {
    const value = layer[key]
    if (value === undefined) return []
    if (!Array.isArray(value) || !value.every(item => typeof item === 'string')) throw new Error('MCP policy unsupported')
    return value
}

/** 只解释能在 daemon 中精确证明的规则；无法解释的命令、URL 或策略源留给人工核实。 */
function policyNames(layer: Document, key: string): Set<string> | undefined {
    const raw = layer[key]
    if (raw === undefined) return undefined
    if (!Array.isArray(raw)) throw new Error('MCP policy unsupported')
    return new Set(raw.map(entry => {
        const rule = object(entry)
        const name = rule?.serverName
        if (!rule || Object.keys(rule).length !== 1 || typeof name !== 'string') throw new Error('MCP policy unsupported')
        return name
    }))
}

export interface McpProbePolicy {
    allows(candidate: Candidate): boolean
    /** 只供拨测装配使用，绝不投影给 Web。 */
    pluginConfigs: Document
}

/** 这是启动授权，不是 SDK 结果过滤。合并有歧义时宁可不检测，也不放宽已有策略。 */
export function readMcpProbePolicy(roots: McpScanRoots, view: McpProbeView, machine?: ResolvedSettings): McpProbePolicy {
    try {
        const managed = document(roots.managedSettingsPath)
        if (machine && machine.machinePolicy?.didNotLoad !== false) return { allows: () => false, pluginConfigs: {} }
        const managedLayers: Document[] = [managed, ...(machine?.sources.filter(source => source.source === 'managed').map(source => source.settings) ?? [])]
        if (roots.managedSettingsPath && ['managed-mcp.json', 'managed-settings.d'].some(file => exists(join(dirname(roots.managedSettingsPath!), file)))) {
            return { allows: () => false, pluginConfigs: {} }
        }
        if (managedLayers.some(layer => layer.policyHelper !== undefined || layer.allowManagedMcpServersOnly === true ||
            layer.managedMcpServers !== undefined || layer.strictPluginOnlyCustomization ||
            Object.keys(object(layer.env) ?? {}).some(key => /^(CLAUDE|NODE_OPTIONS|(?:DY)?LD_)/i.test(key)))) {
            return { allows: () => false, pluginConfigs: {} }
        }
        const user = view.kind === 'system' ? {} : document(join(roots.claudeConfigDir, 'settings.json'))
        const project = view.kind === 'workspace' ? document(join(view.path, '.claude', 'settings.json')) : {}
        const local = view.kind === 'workspace' ? document(join(view.path, '.claude', 'settings.local.json')) : {}
        const projects = view.kind === 'workspace' ? object(document(roots.claudeJsonPath).projects) : undefined
        // 精确 cwd 和其别名均尊重；任何已记录拒绝都不能被父目录的允许覆盖。
        const trustEntries = view.kind === 'workspace' ? [...workspacePaths(view.path)].map(path => object(projects?.[path])) : []
        const workspaceTrusted = view.kind !== 'workspace' || (
            trustEntries.some(entry => entry?.hasTrustDialogAccepted === true) &&
            trustEntries.every(entry => entry?.hasTrustDialogAccepted !== false)
        )
        const projectEntries = view.kind === 'workspace' ? [view.path, realpathSync(view.path)].map(path => object(projects?.[path]) ?? {}) : []
        const settings = [user, project, local, ...managedLayers]
        const layers = [...settings, ...projectEntries]
        const denied = new Set(layers.flatMap(layer => [...list(layer, 'disabledMcpjsonServers'), ...list(layer, 'disabledMcpServers'), ...(policyNames(layer, 'deniedMcpServers') ?? [])]))
        const approved = new Set(layers.flatMap(layer => list(layer, 'enabledMcpjsonServers')))
        const allowLists = layers.flatMap(layer => {
            const names = policyNames(layer, 'allowedMcpServers')
            return names ? [names] : []
        })
        const ordinaryProjectApproved = layers.some(layer => layer.enableAllProjectMcpServers === true)
        const definitionsControlled = settings.some(layer => [
            'strictKnownMarketplaces', 'blockedMarketplaces', 'strictPluginOnlyCustomization',
        ].some(key => layer[key] !== undefined && layer[key] !== false))
        const pluginConfigs = Object.assign(Object.create(null) as Document, ...settings.map(layer => object(layer.pluginConfigs) ?? {}))
        return {
            pluginConfigs,
            allows(candidate) {
                if (!workspaceTrusted || denied.has(candidate.name) || !allowLists.every(names => names.has(candidate.name))) return false
                if (candidate.pluginId && definitionsControlled) return false
                if (candidate.scope === 'project' || (candidate.pluginId && candidate.scope === 'local')) {
                    return approved.has(candidate.name) || (!candidate.pluginId && ordinaryProjectApproved)
                }
                return true
            },
        }
    } catch {
        return { allows: () => false, pluginConfigs: {} }
    }
}
