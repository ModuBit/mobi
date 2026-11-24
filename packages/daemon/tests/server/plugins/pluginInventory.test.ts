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

import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { crc32, deflateRawSync } from 'node:zlib'
import { readPluginInventory } from '../../../src/plugins'

let temp: string
let configDir: string
let workspace: string
let pluginsDir: string

function write(path: string, data: string | Buffer) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, data)
}

function json(path: string, value: unknown) { write(path, JSON.stringify(value)) }

function fixture(root: string, name: string, extra: Record<string, unknown> = {}) {
    json(join(root, '.claude-plugin/plugin.json'), { name, version: '1.2.3', ...extra })
    json(join(root, '.mcp.json'), { mcpServers: { observe: { command: 'noop', args: ['isolated-secret'] } } })
    write(join(root, 'skills/subskill/SKILL.md'), '---\nname: declared-skill\n---\nfixture')
}

beforeEach(() => {
    temp = mkdtempSync(join(tmpdir(), 'mobi-plugin-inventory-'))
    configDir = join(temp, 'home/.claude')
    workspace = join(temp, 'project-a')
    pluginsDir = join(temp, 'native-root')
})
afterEach(() => rmSync(temp, { recursive: true, force: true }))

describe('统一插件清单', () => {
    test('按原生 manifest 名识别 skills-dir，只把当前视角拥有的安装放到归属清单', () => {
        fixture(join(configDir, 'skills/renamed-directory'), 'personal-dir', { displayName: 'Personal display' })
        const projectRoot = join(workspace, '.claude/skills/project-directory')
        const userConfig = { testToken: { type: 'string', sensitive: true, default: 'declaration-only' } }
        fixture(projectRoot, 'repo-dir', { defaultEnabled: false, userConfig })
        fixture(join(temp, 'project-b/.claude/skills/project-directory'), 'other-dir')
        fixture(join(configDir, 'skills/.hidden'), 'hidden')
        fixture(join(configDir, 'skills/synced'), 'sync-root')
        fixture(join(configDir, 'skills/sync-owned'), 'sync-owned')
        json(join(configDir, 'skills/manifest.json'), { skills: [{ name: 'sync-owned' }] })
        write(join(configDir, 'skills/ordinary/SKILL.md'), '---\nname: ordinary\n---\nfixture')
        mkdirSync(join(configDir, 'skills/ordinary/.claude-plugin'))
        const market = join(pluginsDir, 'cache/fixture/published/1')
        fixture(market, 'market-ns')
        json(join(pluginsDir, 'installed_plugins.json'), { version: 2, plugins: {
            'published@fixture': [{ scope: 'user', installPath: market, version: '1' }],
        } })
        json(join(workspace, '.claude/settings.local.json'), { enabledPlugins: { 'personal-dir@skills-dir': false } })
        const user = readPluginInventory({ configDir, pluginsDir })
        const scoped = readPluginInventory({ configDir, pluginsDir, workspace })
        const personal = user.inventory.instances.find(i => i.source === 'skills-dir')!
        const project = scoped.inventory.instances.find(i => i.scope === 'project')!
        expect(user.inventory.instances).toHaveLength(2)
        expect(scoped.inventory.instances).toHaveLength(3)
        expect(user.inventory.ownedInstanceIds).toEqual(user.inventory.instances.map(i => i.instanceId))
        expect(scoped.inventory.ownedInstanceIds).toEqual([project.instanceId])
        expect(personal).toMatchObject({ scope: 'user', pluginId: 'personal-dir@skills-dir', displayName: 'Personal display',
            manifestName: 'personal-dir', version: '1.2.3', enabledIntent: { state: 'enabled', layer: 'default' },
            skills: [{ name: 'declared-skill', invocationName: '/personal-dir:declared-skill' }],
            mcpServers: [{ name: 'observe', runtimeName: 'plugin:personal-dir:observe' }], gaps: [] })
        expect(scoped.inventory.instances.find(i => i.instanceId === personal.instanceId)?.enabledIntent)
            .toEqual({ state: 'disabled', layer: 'local' })
        expect(project).toMatchObject({ pluginId: 'repo-dir@skills-dir', enabledIntent: { state: 'disabled', layer: 'default' }, gaps: [] })
        expect(scoped.getMcpConfig(project.instanceId, 'observe')).toEqual({ command: 'noop', args: ['isolated-secret'] })
        expect(user.getMcpConfig(project.instanceId, 'observe')).toBeUndefined()
        expect(scoped.getPluginRoot(project.instanceId)).toBe(realpathSync(projectRoot))
        expect(user.getPluginRoot(project.instanceId)).toBeUndefined()
        expect(scoped.getPluginUserConfig(project.instanceId)).toEqual(userConfig)
        const declaration = scoped.getPluginUserConfig(project.instanceId)!
        delete declaration.testToken
        expect(scoped.getPluginUserConfig(project.instanceId)).toEqual(userConfig)
        expect(user.getPluginUserConfig(project.instanceId)).toBeUndefined()
        expect(JSON.stringify(scoped)).not.toMatch(/isolated-secret|declaration-only|project-directory/)
    })

    test('同名目录保留实例；不跟随软链，不读取坏 sync 声明下的个人目录', () => {
        fixture(join(configDir, 'skills/user-copy'), 'shared')
        fixture(join(workspace, '.claude/skills/project-copy'), 'shared')
        fixture(join(temp, 'outside'), 'not-readable')
        symlinkSync(join(temp, 'outside'), join(configDir, 'skills/escape'))
        write(join(workspace, '.claude/skills/bad/.claude-plugin/plugin.json'), '{broken')
        const read = () => readPluginInventory({ configDir, workspace })
        const initial = read()
        expect(initial.inventory.instances.map(i => i.pluginId)).toEqual(['shared@skills-dir', 'shared@skills-dir'])
        expect(new Set(initial.inventory.instances.map(i => i.instanceId)).size).toBe(2)
        expect(initial.inventory.diagnostics).toContainEqual({ source: 'user-skills-dir', reason: 'unsafe-path' })
        expect(initial.inventory.diagnostics).toContainEqual({ source: 'project-skills-dir', reason: 'invalid' })
        json(join(configDir, 'skills/manifest.json'), { skills: false })
        expect(read().inventory.instances.map(i => i.scope)).toEqual(['project'])
        expect(read().inventory.diagnostics).toContainEqual({ source: 'user-skills-dir', reason: 'invalid' })
        expect(read().roundRevision()).not.toBe(initial.roundRevision())
    })

    test('目录插件定义与其配置变化使轮次失效；CLI 自写元数据不换轮', () => {
        const dir = join(configDir, 'skills/directory')
        fixture(dir, 'named')
        const read = () => readPluginInventory({ configDir })
        const previous = read()
        json(join(configDir, 'settings.json'), { firstStartTime: 1, pluginUsage: { 'named@skills-dir': 2 } })
        expect(read().roundRevision()).toBe(previous.roundRevision())
        json(join(configDir, 'settings.json'), { pluginConfigs: { 'named@skills-dir': { token: 'rotated' } } })
        const settingsRevision = read().roundRevision()
        expect(settingsRevision).not.toBe(previous.roundRevision())
        json(join(dir, '.mcp.json'), { observe: { command: 'changed' } })
        expect(read().roundRevision()).not.toBe(settingsRevision)
        expect(read().inventory.instances[0]?.instanceId).toBe(previous.inventory.instances[0]?.instanceId)
    })

    test('系统仅盘点注册插件，按实际记忆设置裁决默认环境，不借用工作区', () => {
        const systemRoot = join(temp, 'bundled')
        fixture(join(systemRoot, 'mobi'), 'mobi')
        fixture(join(systemRoot, 'mobi-forked-tap'), 'mobi-forked-tap')
        fixture(join(systemRoot, 'memory-hindsight'), 'memory-hindsight')
        fixture(join(systemRoot, 'not-registered'), 'not-registered')
        fixture(join(configDir, 'skills/real-personal'), 'real-personal')
        fixture(join(workspace, '.claude/skills/real-project'), 'real-project')
        const off = readPluginInventory({ configDir, system: { pluginsDir: systemRoot } })
        const memory = { engine: 'hindsight' as const, endpoint: 'https://sensitive.invalid', apiToken: 'secret-memory', disabledWorkspaces: [workspace] }
        const read = (apiToken: string) => readPluginInventory({ configDir, workspace, system: { pluginsDir: systemRoot, memory: { ...memory, apiToken } } })
        const on = read(memory.apiToken)
        const findMemory = (snapshot: ReturnType<typeof readPluginInventory>) => snapshot.inventory.instances.find(i => i.manifestName === 'memory-hindsight')!
        expect(on.inventory.instances.map(i => i.manifestName).sort()).toEqual(['memory-hindsight', 'mobi', 'mobi-forked-tap'])
        expect(on.inventory.ownedInstanceIds).toEqual(on.inventory.instances.map(i => i.instanceId))
        expect(on.inventory.instances.every(i => i.scope === 'system' && i.source === 'bundled')).toBe(true)
        expect(findMemory(off).enabledIntent).toEqual({ state: 'disabled', layer: 'system' })
        expect(findMemory(on).enabledIntent).toEqual({ state: 'enabled', layer: 'system' })
        expect(findMemory(on).instanceId).toBe(findMemory(off).instanceId)
        expect(on.getMcpConfig(findMemory(on).instanceId, 'observe')).toEqual({ command: 'noop', args: ['isolated-secret'] })
        expect(read('rotated').roundRevision()).not.toBe(on.roundRevision())
        expect(JSON.stringify(on)).not.toMatch(/secret-memory|sensitive\.invalid|isolated-secret/)
    })

    test('支持注入系统注册描述；目录根缺失仍保留注册实例', () => {
        const root = join(temp, 'custom-system')
        fixture(root, 'bundled-fixture')
        const { inventory } = readPluginInventory({ configDir, system: { plugins: [
            { name: 'registered', directory: root, enabled: false },
            { name: 'missing', directory: join(temp, 'missing') },
        ] } })
        expect(inventory.instances).toEqual(expect.arrayContaining([
            expect.objectContaining({ manifestName: 'bundled-fixture', enabledIntent: { state: 'disabled', layer: 'system' } }),
            expect.objectContaining({ displayName: 'missing', manifestName: null, gaps: [{ area: 'root', reason: 'missing' }] }),
        ]))
    })
})

/** 构造标准 ZIP 的单文件夹具，不解包、依赖外部工具或碰真实配置。 */
function archive(entries: Array<{ name: string; content: string; compressed?: boolean; declaredSize?: number; mode?: number; corruptCrc?: boolean }>) {
    const locals: Buffer[] = []
    const directory: Buffer[] = []
    let offset = 0
    for (const entry of entries) {
        const name = Buffer.from(entry.name)
        const plain = Buffer.from(entry.content)
        const data = entry.compressed ? deflateRawSync(plain) : plain
        const crc = entry.corruptCrc ? 0 : crc32(plain)
        const size = entry.declaredSize ?? plain.length
        const method = entry.compressed ? 8 : 0
        const local = Buffer.alloc(30)
        local.writeUInt32LE(0x04034b50)
        local.writeUInt16LE(20, 4)
        local.writeUInt16LE(method, 8)
        local.writeUInt32LE(crc, 14)
        local.writeUInt32LE(data.length, 18)
        local.writeUInt32LE(size, 22)
        local.writeUInt16LE(name.length, 26)
        locals.push(local, name, data)
        const central = Buffer.alloc(46)
        central.writeUInt32LE(0x02014b50)
        central.writeUInt16LE(0x0314, 4)
        central.writeUInt16LE(20, 6)
        central.writeUInt16LE(method, 10)
        central.writeUInt32LE(crc, 16)
        central.writeUInt32LE(data.length, 20)
        central.writeUInt32LE(size, 24)
        central.writeUInt16LE(name.length, 28)
        central.writeUInt32LE((entry.mode ?? 0o100644) * 0x10000, 38)
        central.writeUInt32LE(offset, 42)
        directory.push(central, name)
        offset += local.length + name.length + data.length
    }
    const eocd = Buffer.alloc(22)
    eocd.writeUInt32LE(0x06054b50)
    eocd.writeUInt16LE(entries.length, 8)
    eocd.writeUInt16LE(entries.length, 10)
    eocd.writeUInt32LE(Buffer.concat(directory).length, 12)
    eocd.writeUInt32LE(offset, 16)
    return Buffer.concat([...locals, ...directory, eocd])
}

function bundleManifest(name: string, legacy = false) {
    return JSON.stringify({ ...(legacy ? { dxt_version: '0.1' } : { manifest_version: '0.3' }),
        name, version: '0.1.0', description: 'isolated fixture', author: { name: 'fixture' },
        server: { type: 'node', entry_point: 'server.js', mcp_config: { command: 'node', args: ['${__dirname}/server.js'] } } })
}

describe('本地 MCP bundle 只读清单', () => {
    test('读取本地 MCPB 与 DXT 根 manifest，不展开变量；归档变动使轮次失效', () => {
        const dir = join(configDir, 'skills/bundle-fixture')
        fixture(dir, 'archive-plugin', { mcpServers: ['./outer.mcpb', './legacy.dxt'] })
        const mcpb = join(dir, 'outer.mcpb')
        write(mcpb, archive([{ name: 'manifest.json', content: bundleManifest('inner-bundle'), compressed: true }]))
        write(join(dir, 'legacy.dxt'), archive([{ name: 'manifest.json', content: bundleManifest('legacy-bundle', true) }]))
        const read = () => readPluginInventory({ configDir })
        const initial = read()
        const plugin = initial.inventory.instances[0]!
        expect(plugin.gaps).toEqual([])
        expect(plugin.mcpServers.map(server => server.runtimeName)).toEqual([
            'plugin:archive-plugin:inner-bundle', 'plugin:archive-plugin:legacy-bundle', 'plugin:archive-plugin:observe',
        ])
        expect(initial.getMcpConfig(plugin.instanceId, 'inner-bundle')).toEqual({ command: 'node', args: ['${__dirname}/server.js'] })
        expect(initial.isArchiveMcp(plugin.instanceId, 'inner-bundle')).toBe(true)
        expect(initial.isArchiveMcp(plugin.instanceId, 'legacy-bundle')).toBe(true)
        expect(initial.isArchiveMcp(plugin.instanceId, 'observe')).toBe(false)
        expect(JSON.stringify(initial)).not.toContain('server.js')
        write(mcpb, archive([{ name: 'manifest.json', content: bundleManifest('inner-bundle'), compressed: true },
            { name: 'server.js', content: 'changed payload' }]))
        expect(read().roundRevision()).not.toBe(initial.roundRevision())
    })

    test('按声明顺序合并，归档标记只跟随最终定义；项目 skills-dir 不装配归档', () => {
        const refs = ['./first.mcpb', { overridden: { command: 'after-bundle' } }, './last.dxt']
        const personal = join(configDir, 'skills/bundle-fixture')
        const project = join(workspace, '.claude/skills/bundle-fixture')
        for (const dir of [personal, project]) {
            fixture(dir, 'archive-plugin', { mcpServers: refs })
            write(join(dir, 'first.mcpb'), archive([{ name: 'manifest.json', content: bundleManifest('overridden') }]))
            write(join(dir, 'last.dxt'), archive([{ name: 'manifest.json', content: bundleManifest('observe', true) }]))
        }
        const snapshot = readPluginInventory({ configDir, workspace })
        const personalEntry = snapshot.inventory.instances.find(i => i.scope === 'user')!
        const projectEntry = snapshot.inventory.instances.find(i => i.scope === 'project')!
        expect(snapshot.getMcpConfig(personalEntry.instanceId, 'overridden')).toEqual({ command: 'after-bundle' })
        expect(snapshot.isArchiveMcp(personalEntry.instanceId, 'overridden')).toBe(false)
        expect(snapshot.isArchiveMcp(personalEntry.instanceId, 'observe')).toBe(true)
        expect(snapshot.getMcpConfig(projectEntry.instanceId, 'observe')).toHaveProperty('command', 'noop')
        expect(snapshot.isArchiveMcp(projectEntry.instanceId, 'observe')).toBe(false)
        expect(projectEntry.gaps).toEqual([{ area: 'mcp', reason: 'unsupported-bundle' }])
    })

    test('缺失、越界、非普通文件、坏归档及超限只留下缺口，不吞同插件可读定义', () => {
        const dir = join(configDir, 'skills/bundle-fixture')
        fixture(dir, 'archive-plugin', { mcpServers: ['./bad.zip.mcpb', './many.mcpb', './huge.dxt', './duplicate.mcpb',
            './bad-crc.mcpb', './size-lie.mcpb', './symlink.mcpb', './escape.dxt', './link.dxt', './pipe.dxt', './missing.dxt',
            'https://example.invalid/archive.mcpb'] })
        const valid = { name: 'manifest.json', content: bundleManifest('not-projected') }
        write(join(dir, 'bad.zip.mcpb'), 'not ZIP')
        write(join(dir, 'many.mcpb'), archive(Array.from({ length: 8193 }, (_, i) => ({ name: `data/${i}`, content: '' }))))
        write(join(dir, 'huge.dxt'), archive([{ ...valid, content: ' '.repeat((1 << 20) + 1), compressed: true }]))
        write(join(dir, 'duplicate.mcpb'), archive([valid, valid]))
        write(join(dir, 'bad-crc.mcpb'), archive([{ ...valid, corruptCrc: true }]))
        write(join(dir, 'size-lie.mcpb'), archive([{ ...valid, content: ' '.repeat(100_000), compressed: true, declaredSize: 16 }]))
        write(join(dir, 'symlink.mcpb'), archive([{ ...valid, mode: 0o120777 }]))
        write(join(dir, 'escape.dxt'), archive([valid, { name: '../outside', content: 'escape' }]))
        const outside = join(temp, 'outside.dxt')
        write(outside, archive([valid]))
        symlinkSync(outside, join(dir, 'link.dxt'))
        execFileSync('mkfifo', [join(dir, 'pipe.dxt')])
        const entry = readPluginInventory({ configDir }).inventory.instances[0]!
        expect(entry.mcpServers.map(mcp => mcp.name)).toEqual(['observe'])
        expect(entry.skills.map(skill => skill.name)).toEqual(['declared-skill'])
        expect(entry.gaps).toEqual(expect.arrayContaining(['unsupported-bundle', 'limit', 'unsafe-path', 'not-regular', 'missing', 'remote-reference']
            .map(reason => ({ area: 'mcp', reason }))))
    })
})
