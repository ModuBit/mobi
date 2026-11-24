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

import { basename, posix } from 'node:path'
import { splitSkillFrontmatter } from '../skills/skillScanner'
import { readLocalPluginBundle } from './pluginBundle'
import { digest, type JsonObject, object, type PluginFiles, type PluginRead, type PluginReadIssue } from './pluginFiles'

export interface PluginDefinitionGap {
    area: 'root' | 'manifest' | 'skills' | 'mcp'
    reason: PluginReadIssue | 'unresolved' | 'unsupported-reference' | 'unsupported-bundle' | 'remote-reference'
}

export interface PluginSkillDefinition {
    definitionKey: string
    name: string
    description?: string
    invocationName: string | null
}

export interface PluginMcpDefinition {
    definitionKey: string
    name: string
    runtimeName: string | null
    transport: 'stdio' | 'http' | 'sse' | 'ws'
}

function identifier(value: unknown): value is string {
    return typeof value === 'string' && value.length <= 128 && /^[A-Za-z0-9_-]+$/.test(value)
}

/** 插件命名空间可含点或 Unicode；分隔符、空白或不可见字符不能进入运行时名。 */
export function pluginName(value: unknown): string | undefined {
    if (typeof value === 'string' && value.length > 0 && value.length <= 128 && value !== '.' && value !== '..' && !/[@:\s/\\\p{Cc}\p{Cf}]/u.test(value)) return value
    return undefined
}

function label(value: unknown, max: number): string | undefined {
    if (typeof value !== 'string') return undefined
    const clean = value.trim()
    return clean && clean.length <= max && ![...clean].some(ch => ch.charCodeAt(0) < 32 || ch === '​') ? clean : undefined
}

function refs(value: unknown): unknown[] {
    return Array.isArray(value) ? value : value === undefined ? [] : [value]
}

function transportOf(config: JsonObject): PluginMcpDefinition['transport'] | undefined {
    const nonEmpty = (value: unknown) => typeof value === 'string' && value.trim() !== ''
    if (config.type === undefined || config.type === 'stdio') {
        if (nonEmpty(config.command) && (config.args === undefined ||
            (Array.isArray(config.args) && config.args.every(arg => typeof arg === 'string'))) && config.url === undefined) return 'stdio'
        return undefined
    }
    if ((config.type === 'http' || config.type === 'sse' || config.type === 'ws') && nonEmpty(config.url) && config.command === undefined) {
        return config.type
    }
    return undefined
}

function readSkills(files: PluginFiles, root: string, manifestName: string | null, extra: unknown, marketRoot: boolean,
    gap: (reason: PluginDefinitionGap['reason']) => void) {
    const skills = new Map<string, PluginSkillDefinition>()
    const revisions = new Map<string, string>()
    const seen = new Set<string>()
    function readSkill(path: string, required: boolean, fallbackName?: string) {
        if (seen.has(path)) return
        seen.add(path)
        const raw = files.text(root, path)
        if (!raw.ok) {
            if (required || raw.reason !== 'missing') gap(raw.reason)
            return
        }
        revisions.set(path, digest(raw.value))
        const parsed = splitSkillFrontmatter(raw.value)
        if (parsed.kind === 'unclosed' || parsed.kind === 'invalid') return gap('invalid')
        const front = parsed.kind === 'ok' ? parsed.front : {}
        const name = front.name === undefined ? fallbackName : label(front.name, 128)
        if (!name || /[:/<>]/.test(name) || name.toLowerCase().startsWith('anthropic-skills')) return gap('invalid')
        skills.set(path, {
            definitionKey: digest(path), name, invocationName: manifestName ? `/${manifestName}:${name}` : null,
            description: typeof front.description === 'string' ? front.description.trim().slice(0, 1536) || undefined : undefined,
        })
    }
    function scanChildren(dir: string, required: boolean) {
        const entries = files.list(root, dir)
        if (!entries.ok) {
            if (required || entries.reason !== 'missing') gap(entries.reason)
            return
        }
        for (const entry of entries.value) {
            if (entry.symlink) gap('unsafe-path')
            else if (entry.directory) readSkill(posix.join(dir, entry.name, 'SKILL.md'), false, label(entry.name, 128))
        }
    }
    const declarations = refs(extra)
    const rootRef = (ref: unknown) => ref === '.' || ref === './'
    // 本地市场条目本身指向市场根时，明确指定的子目录替换默认 skills/ 扫描。
    const replacesDefault = marketRoot && declarations.some(ref => typeof ref === 'string' && !rootRef(ref))
    if (!replacesDefault) scanChildren('skills', false)
    if (replacesDefault && declarations.some(rootRef)) gap('unsupported-reference')
    for (const ref of declarations) {
        if (typeof ref !== 'string' || (ref !== '.' && !ref.startsWith('./'))) {
            gap(typeof ref === 'string' && (ref.startsWith('/') || ref.split('/').includes('..')) ? 'unsafe-path' : 'unsupported-reference')
            continue
        }
        const dir = files.directory(root, ref)
        if (!dir.ok) { gap(dir.reason); continue }
        const path = posix.normalize(ref).replace(/\/$/, '')
        const skillPath = posix.join(path, 'SKILL.md')
        if (rootRef(ref)) {
            readSkill(skillPath, true)
        } else {
            // 补充项可以指向单个 Skill 目录，或装有多个 Skill 的目录。
            readSkill(skillPath, false, label(basename(path), 128))
            if (!revisions.has(skillPath)) scanChildren(path, true)
        }
    }
    return {
        skills: [...skills.values()],
        skillRevisions: Object.fromEntries(revisions),
        skillFiles: new Map([...skills].map(([path, skill]) => [skill.definitionKey, { path, revision: revisions.get(path) }])),
    }
}

function readMcp(files: PluginFiles, root: string, manifestName: string | null, extra: unknown, projectSkillsDir: boolean,
    gap: (reason: PluginDefinitionGap['reason']) => void) {
    const configs = new Map<string, { config: JsonObject; transport: PluginMcpDefinition['transport']; archive: boolean }>()
    const mcpRevisions: unknown[] = []
    function merge(config: JsonObject, archive = false) {
        mcpRevisions.push(config)
        for (const [name, raw] of Object.entries(config)) {
            const entry = object(raw)
            const transport = entry && transportOf(entry)
            if (!identifier(name) || !entry || !transport) { gap('invalid'); continue }
            configs.set(name, { config: entry, transport, archive })
        }
    }
    function mergeFile(path: string, required: boolean) {
        const read = files.json(root, path)
        if (!read.ok) {
            if (required || read.reason !== 'missing') gap(read.reason)
            return
        }
        if (Object.hasOwn(read.value, 'mcpServers')) {
            const wrapped = object(read.value.mcpServers)
            if (!wrapped) return gap('invalid')
            merge(wrapped)
        } else {
            merge(read.value)
        }
    }
    mergeFile('.mcp.json', false)
    for (const declared of refs(extra)) {
        const inline = object(declared)
        if (inline) { merge(inline); continue }
        if (typeof declared !== 'string') { gap('invalid'); continue }
        if (declared.startsWith('/') || declared.includes('\\') || declared.split('/').includes('..')) { gap('unsafe-path'); continue }
        if (/^[a-z][a-z0-9+.-]*:/i.test(declared)) { gap('remote-reference'); continue }
        if (declared.startsWith('./') && /\.(mcpb|dxt)$/.test(declared)) {
            // 2.1.328 原生尚不为项目 @skills-dir 装配 bundle，即使源包已经在磁盘上。
            if (projectSkillsDir) { gap('unsupported-bundle'); continue }
            const bundle = readLocalPluginBundle(files, root, declared)
            if (!bundle.ok) { gap(bundle.reason); continue }
            const { name, config, revision } = bundle.value
            if (!identifier(name)) { gap('invalid'); continue }
            mcpRevisions.push(revision)
            merge({ [name]: config }, true)
            continue
        }
        if (declared.startsWith('./') && /\.json$/i.test(declared)) mergeFile(declared, true)
        else gap('unsupported-reference')
    }
    const mcpServers: PluginMcpDefinition[] = []
    const mcpDefinitions = new Map<string, { config: JsonObject; archive: boolean }>()
    for (const name of [...configs.keys()].sort()) {
        const { config, transport, archive } = configs.get(name)!
        mcpServers.push({ definitionKey: name, name, runtimeName: manifestName ? `plugin:${manifestName}:${name}` : null, transport })
        mcpDefinitions.set(name, { config, archive })
    }
    return { mcpServers, mcpDefinitions, mcpRevisions }
}

/** 同一份声明产出白名单定义与独立的进程侧数据；不展开变量或执行任何内容。 */
export function readPluginDefinitions(files: PluginFiles, root: string, options: {
    marketRoot?: boolean
    projectSkillsDir?: boolean
    manifest?: PluginRead<JsonObject>
} = {}) {
    const gaps: PluginDefinitionGap[] = []
    function gap(area: PluginDefinitionGap['area'], reason: PluginDefinitionGap['reason']) {
        if (!gaps.some(g => g.area === area && g.reason === reason)) gaps.push({ area, reason })
    }
    const read = options.manifest ?? files.json(root, '.claude-plugin/plugin.json')
    const manifest = read.ok ? read.value : undefined
    const manifestName = pluginName(manifest?.name) ?? null
    if (!read.ok) gap('manifest', read.reason)
    else if (!manifestName) gap('manifest', 'invalid')
    const { skills, skillRevisions, skillFiles } = readSkills(files, root, manifestName, manifest?.skills, options.marketRoot === true, reason => gap('skills', reason))
    const { mcpServers, mcpDefinitions, mcpRevisions } = readMcp(files, root, manifestName, manifest?.mcpServers,
        options.projectSkillsDir === true, reason => gap('mcp', reason))
    const fields = { manifestName, displayName: label(manifest?.displayName, 128), version: label(manifest?.version, 128) ?? null,
        skills, mcpServers, gaps }
    return { fields, skillFiles, mcpDefinitions, userConfig: manifestName ? object(manifest?.userConfig) : undefined,
        content: { manifest, skillRevisions, mcpRevisions } }
}
