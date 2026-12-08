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

import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { PluginCompatibilityResponse } from '@mobi/shared'
import { getClaudeExecutablePath } from '@mobi/node-core/claudeSdk/claudeExecutable'
import { childEnvWithoutDebugger } from '@mobi/node-core/utils/spawnMobiCli'
import type { MarketplacePluginInstance } from './index'
import { hostPath, object, PluginFiles } from './pluginFiles'

const execFileAsync = promisify(execFile)
const MAX_CONCURRENT_LISTS = 4
const MAX_LIST_BYTES = 2 * 1024 * 1024
const LIST_TIMEOUT_MS = 5_000

/** 只读 CLI 清单，不启动 SDK 会话；扫描根与 HTTP 清单保持一致。 */
type ListContext = { claudeConfigDir: string; claudeJsonPath: string; workspacePath?: string }
export type ListInstalledPlugins = (context: ListContext) => Promise<string | null>

function resolveSdkNativeCli(): string | undefined {
    try {
        const load = createRequire(import.meta.url)
        const sdk = createRequire(load.resolve('@anthropic-ai/claude-agent-sdk'))
        const platform = `${process.platform}-${process.arch}`
        const suffixes = process.platform === 'linux' ? [platform, `${platform}-musl`] : [platform]
        const binary = process.platform === 'win32' ? 'claude.exe' : 'claude'
        const paths = suffixes.flatMap(suffix => {
            try { return [sdk.resolve(`@anthropic-ai/claude-agent-sdk-${suffix}/${binary}`)] }
            catch { return [] }
        })
        // 源码模式不回退到 PATH 的独立安装；多个 Linux 变体时也不猜 SDK 会选哪一个。
        return paths.length === 1 ? paths[0] : undefined
    } catch {
        return undefined
    }
}

const listCliPlugins: ListInstalledPlugins = async ({ claudeConfigDir, claudeJsonPath, workspacePath }) => {
    const exe = (await getClaudeExecutablePath()) ?? resolveSdkNativeCli()
    if (!exe) return null
    const env = childEnvWithoutDebugger({
        ...process.env,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: '1',
        DISABLE_AUTOUPDATER: '1',
    })
    // 默认 ~/.claude.json 在家目录，显式设置 CLAUDE_CONFIG_DIR 才挪到配置目录内部。
    if (claudeJsonPath === join(claudeConfigDir, '.claude.json')) env.CLAUDE_CONFIG_DIR = claudeConfigDir
    const { stdout } = await execFileAsync(exe, ['plugin', 'list', '--json'], {
        cwd: workspacePath ?? homedir(), env, timeout: LIST_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: MAX_LIST_BYTES,
    })
    return stdout
}

function versionRejection(raw: string, instance: MarketplacePluginInstance, root: string, workspacePath?: string): PluginCompatibilityResponse['incompatibility'] {
    const list: unknown = JSON.parse(raw)
    if (!Array.isArray(list)) return null
    const rows = list.map(object).filter(row => row?.id === instance.pluginId)
    // 2.1.337 按插件 ID 把同一加载错误附到多个安装行；行上有 scope/path 并不代表错误有。
    const row = rows.length === 1 ? rows[0] : undefined
    if (!row || row.scope !== instance.scope || row.version !== instance.version || row.installPath !== root) return null
    if (workspacePath && row.projectPath !== workspacePath && row.projectPath !== hostPath(workspacePath)) return null

    const name = instance.pluginId.split('@')[0]
    const hasEngineError = Array.isArray(row.errorDetails) && row.errorDetails.some(detail => {
        const value = object(detail)
        return value?.type === 'engine-range-unsatisfied' && value.plugin === name
    })
    if (!hasEngineError || !Array.isArray(row.errors)) return null

    const manifest = new PluginFiles().json(root, '.claude-plugin/plugin.json')
    const declared = manifest.ok ? object(manifest.value.engines)?.['claude-code'] : undefined
    const prefix = `Plugin "${name}" not loaded: needs Claude Code `
    for (const message of row.errors) {
        if (typeof message !== 'string' || !message.startsWith(prefix)) continue
        // 结构化错误确认类别；原生文本仅补版本字段，不透传其它诊断、路径或控制字符。
        const match = /^([0-9A-Za-z.<>~=^*|+ -]{1,128}), this is (\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]{1,48})?)\. Run `claude update`\.?$/.exec(message.slice(prefix.length))
        if (match && match[1] === declared) return { requiredRange: match[1]!, currentVersion: match[2]! }
    }
    return null
}

export function createPluginCompatibilityReader(list: ListInstalledPlugins = listCliPlugins) {
    const pending = new Map<string, Promise<string | null>>()
    function listOnce(context: ListContext): Promise<string | null> {
        const key = JSON.stringify(context)
        const existing = pending.get(key)
        if (existing) return existing
        if (pending.size >= MAX_CONCURRENT_LISTS) return Promise.resolve(null)
        const request = Promise.resolve().then(() => list(context)).catch(() => null).finally(() => pending.delete(key))
        pending.set(key, request)
        return request
    }

    return async (instance: MarketplacePluginInstance, root: string, context: ListContext): Promise<PluginCompatibilityResponse> => {
        // 目录来源允许绕过 engine 范围，只提示 CLI 真正拒绝加载的缓存安装。
        if (instance.definitionSource !== 'installed-cache' || !instance.version) return { incompatibility: null }
        try {
            const raw = await listOnce(context)
            return { incompatibility: raw ? versionRejection(raw, instance, root, context.workspacePath) : null }
        } catch {
            return { incompatibility: null }
        }
    }
}
