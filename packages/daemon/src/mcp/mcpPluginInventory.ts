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

import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

type JsonObject = Record<string, unknown>
type InstallScope = 'user' | 'project' | 'local'

interface PluginInstall {
    scope: InstallScope
    path: string
}

interface PluginMcpDefinition {
    name: string
    scope: InstallScope
    config: JsonObject
    plugin: { id: string; serverName: string; enabled: boolean }
}

interface PluginInventoryInput {
    configDir: string
    workspace?: string
    /** settings 优先级从高到低；只看 enabledPlugins 中显式布尔值。 */
    settings: readonly (string | undefined)[]
    unreadable: Set<string>
}

const MAX_JSON_BYTES = 1 << 20

function object(value: unknown): JsonObject | undefined {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : undefined
}

function realPath(path: string): string {
    try { return realpathSync(path) } catch { return resolve(path) }
}

/** 读已注册插件的本地声明；不解析环境变量、不下载 bundle，也不运行 CLI 或插件。 */
export function readInstalledPluginMcp({ configDir, workspace, settings, unreadable }: PluginInventoryInput) {
    const incomplete = new Set<string>()
    function readJson(path: string, required = false): JsonObject | undefined {
        try {
            const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK)
            try {
                const stat = fstatSync(fd)
                if (!stat.isFile() || stat.size > MAX_JSON_BYTES) throw new Error('not a bounded JSON file')
                const bytes = Buffer.allocUnsafe(stat.size + 1)
                let length = 0
                while (length < bytes.length) {
                    const count = readSync(fd, bytes, length, bytes.length - length, null)
                    if (!count) break
                    length += count
                }
                if (length !== stat.size) throw new Error('JSON file changed during read')
                const doc = object(JSON.parse(bytes.toString('utf-8', 0, length)))
                if (!doc) throw new Error('not a JSON object')
                return doc
            } finally { closeSync(fd) }
        } catch (error) {
            if (required || (error as NodeJS.ErrnoException).code !== 'ENOENT') unreadable.add(path)
            return undefined
        }
    }

    function pluginFile(root: string, file: string, required: boolean): JsonObject | undefined {
        const path = resolve(root, file)
        const rel = relative(root, realPath(path))
        if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return undefined
        return readJson(realPath(path), required)
    }

    const registryPath = join(configDir, 'plugins', 'installed_plugins.json')
    const registry = readJson(registryPath)
    const installed = object(registry?.plugins)
    const definitions: PluginMcpDefinition[] = []
    if (!installed) {
        if (registry) unreadable.add(registryPath)
        return { definitions, incomplete }
    }
    const switches = new Map<string, boolean>()
    for (const path of settings) {
        if (!path) continue
        const entries = object(readJson(path)?.enabledPlugins)
        for (const [id, value] of Object.entries(entries ?? {})) {
            if (typeof value === 'boolean' && !switches.has(id)) switches.set(id, value)
        }
    }

    const cwd = workspace ? realPath(workspace) : undefined
    for (const [id, installs] of Object.entries(installed).sort(([a], [b]) => a.localeCompare(b))) {
        const selected = selectInstall(installs, cwd)
        if (!selected) continue
        const { path: root, scope } = selected
        const visible = workspace ? scope !== 'user' : scope === 'user'
        const enabled = switches.get(id) === true
        const noteIncomplete = () => { if (visible) incomplete.add(id) }
        const manifestPath = '.claude-plugin/plugin.json'
        const manifest = pluginFile(root, manifestPath, false)
        const pluginName = manifest?.name ?? id.split('@')[0]
        if (typeof pluginName !== 'string' || !pluginName || pluginName.includes(':')) {
            noteIncomplete()
            continue
        }
        const configs = new Map<string, unknown>()
        function merge(doc: JsonObject) {
            for (const [name, config] of Object.entries(object(doc.mcpServers) ?? doc)) configs.set(name, config)
        }
        const base = pluginFile(root, '.mcp.json', false)
        if (base) merge(base)
        const extra = manifest?.mcpServers
        for (const entry of Array.isArray(extra) ? extra : extra === undefined ? [] : [extra]) {
            const inline = object(entry)
            if (inline) {
                for (const [name, config] of Object.entries(inline)) configs.set(name, config)
                continue
            }
            // URL、MCPB/DXT、绝对路径以及目录外引用不在本地 JSON 清单的读取范围内。
            if (typeof entry === 'string' && entry.startsWith('./') && /\.json$/i.test(entry)) {
                const doc = pluginFile(root, entry, true)
                if (doc) {
                    merge(doc)
                    continue
                }
            }
            noteIncomplete()
        }
        for (const [serverName, raw] of configs) {
            const config = object(raw)
            if (!serverName || !config) continue
            definitions.push({ name: `plugin:${pluginName}:${serverName}`, scope, config, plugin: { id, serverName, enabled } })
        }
    }
    return { definitions, incomplete }
}

/** 工作区自身安装胜过用户安装；别的工作区的记录即使 enabled 也不属于该 cwd。 */
function selectInstall(value: unknown, cwd?: string): PluginInstall | undefined {
    const applicable = new Map<InstallScope, string>()
    for (const raw of Array.isArray(value) ? value : [value]) {
        const record = object(raw)
        if (!record) continue
        const { scope, installPath: path } = record
        if (typeof path !== 'string' || !isAbsolute(path)) continue
        if (scope === 'user' || ((scope === 'project' || scope === 'local') && cwd &&
            typeof record.projectPath === 'string' && realPath(record.projectPath) === cwd)) {
            if (!applicable.has(scope)) applicable.set(scope, path)
        }
    }
    for (const scope of ['local', 'project', 'user'] as const) {
        const path = applicable.get(scope)
        if (path) return { scope, path: realPath(path) }
    }
    return undefined
}
