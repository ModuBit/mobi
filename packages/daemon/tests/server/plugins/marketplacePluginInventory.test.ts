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
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { readMarketplacePluginInventory } from '../../../src/plugins'

const ID = 'published@fixture'
const SECRET = 'synthetic-secret-must-not-escape'
let temp: string
let configDir: string
let root: string
let workspace: string

function text(path: string, value: string) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, value)
}

function json(path: string, value: unknown) {
    text(path, JSON.stringify(value))
}

function registry(plugins: Record<string, unknown>) {
    json(join(configDir, 'plugins/installed_plugins.json'), { version: 2, plugins })
}

function install(scope = 'user', installPath = root, version = '1', projectPath?: string) {
    return { scope, installPath, version, projectPath }
}

function manifest(value: Record<string, unknown>, dir = root) {
    json(join(dir, '.claude-plugin/plugin.json'), value)
}

function skill(path: string, name: string, description = '用来验证 Skill 清单') {
    text(path, `---\nname: ${name}\ndescription: ${description}\n---\n${SECRET}`)
}

function market(path: string, source: unknown = './plugin', location = path) {
    json(join(configDir, 'plugins/known_marketplaces.json'), {
        fixture: { source: { source: 'directory', path }, installLocation: location, lastUpdated: 'irrelevant' },
    })
    json(join(path, '.claude-plugin/marketplace.json'), { name: 'fixture', plugins: [{ name: 'published', source }] })
}

beforeEach(() => {
    temp = mkdtempSync(join(tmpdir(), 'mobi-market-inventory-'))
    configDir = join(temp, 'home/.claude')
    root = join(configDir, 'plugins/cache/fixture/published/1')
    workspace = join(temp, 'project')
    mkdirSync(workspace)
})

afterEach(() => rmSync(temp, { recursive: true, force: true }))

describe('市场插件只读清单', () => {
    test('只按安装事实建实例；市场安装缺启用键时未启用，仍可读定义', () => {
        registry({ [ID]: [install()] })
        manifest({ name: 'runtime-ns' })
        manifest({ name: 'unregistered' }, join(configDir, 'plugins/cache/fixture/ghost/1'))
        skill(join(root, 'skills/directory-name/SKILL.md'), 'actual-name')
        json(join(root, '.mcp.json'), { mcpServers: { observed: { command: 'noop' } } })
        json(join(configDir, 'settings.json'), { enabledPlugins: { 'ghost@fixture': true } })

        const before = readMarketplacePluginInventory({ configDir }).inventory
        expect(before.instances).toHaveLength(1)
        const entry = before.instances[0]!
        expect(before.ownedInstanceIds).toEqual([entry.instanceId])
        expect(entry).toMatchObject({ pluginId: ID, source: 'marketplace', scope: 'user', manifestName: 'runtime-ns',
            enabledIntent: { state: 'disabled', layer: 'default' }, skills: [{ name: 'actual-name', invocationName: '/runtime-ns:actual-name' }],
            mcpServers: [{ name: 'observed', runtimeName: 'plugin:runtime-ns:observed' }], gaps: [] })

        json(join(configDir, 'settings.json'), { enabledPlugins: { [ID]: false, 'ghost@fixture': true } })
        expect(readMarketplacePluginInventory({ configDir }).inventory.instances[0]).toMatchObject({ ...entry,
            enabledIntent: { state: 'disabled', layer: 'user' } })
    })

    test('高优先级设置损坏时不把市场插件误判为默认停用', () => {
        registry({ [ID]: [install()] })
        manifest({ name: 'runtime-ns' })
        const managedSettingsPath = join(temp, 'managed-settings.json')
        text(managedSettingsPath, '{')
        json(join(configDir, 'settings.json'), { enabledPlugins: {} })
        const { instances, diagnostics } = readMarketplacePluginInventory({ configDir, managedSettingsPath }).inventory
        expect(instances[0]?.enabledIntent).toEqual({ state: 'unknown' })
        expect(diagnostics).toContainEqual({ source: 'managed', reason: 'invalid' })
    })

    test('同 ID 保留 user、当前 project/local；适用范围不改归属，不纳入其他 cwd', () => {
        const other = join(temp, 'other')
        const workspaceAlias = join(temp, 'project-alias')
        mkdirSync(other)
        symlinkSync(workspace, workspaceAlias)
        const records = [install('project', root, '1', workspace), install(), install('local', root, '1', workspaceAlias),
            install('local', root, '1', other)]
        registry({ [ID]: records, 'loose@fixture': [install('project')] })
        manifest({ name: 'runtime-ns' })
        json(join(configDir, 'settings.json'), { enabledPlugins: { [ID]: true } })
        json(join(workspace, '.claude/settings.json'), { enabledPlugins: { [ID]: true, 'declared@fixture': true } })
        json(join(workspace, '.claude/settings.local.json'), { enabledPlugins: { [ID]: false } })
        const managedSettingsPath = join(temp, 'managed-settings.json')
        json(managedSettingsPath, { enabledPlugins: { [ID]: true } })
        const personal = readMarketplacePluginInventory({ configDir }).inventory
        const inWorkspace = readMarketplacePluginInventory({ configDir, workspace: workspaceAlias }).inventory
        const user = personal.instances[0]!
        expect(inWorkspace.instances.find(i => i.scope === 'user')).toMatchObject({ instanceId: user.instanceId,
            enabledIntent: { state: 'disabled', layer: 'local' } })
        expect(inWorkspace.instances.map(i => i.scope).sort()).toEqual(['local', 'project', 'user'])
        expect(new Set(inWorkspace.instances.map(i => i.instanceId)).size).toBe(3)
        expect([...inWorkspace.ownedInstanceIds].sort()).toEqual(inWorkspace.instances.filter(i => i.scope !== 'user').map(i => i.instanceId).sort())
        expect(readMarketplacePluginInventory({ configDir, workspace, managedSettingsPath }).inventory.instances
            .every(i => i.enabledIntent.state === 'enabled' && i.enabledIntent.layer === 'managed')).toBe(true)
        expect(readMarketplacePluginInventory({ configDir, workspace: other }).inventory.instances.map(i => i.scope).sort()).toEqual(['local', 'user'])
        registry({ [ID]: [...records].reverse() })
        expect(readMarketplacePluginInventory({ configDir, workspace }).inventory.instances.map(i => i.instanceId))
            .toEqual(inWorkspace.instances.map(i => i.instanceId))
    })

    test('同归属的冲突登记保留独立 ID，不由数组顺序选胜者', () => {
        const next = join(dirname(root), '2')
        manifest({ name: 'one' })
        manifest({ name: 'two' }, next)
        const a = install()
        const b = install('user', next, '2')
        registry({ [ID]: [a, b, a] })
        const { instances, diagnostics } = readMarketplacePluginInventory({ configDir }).inventory
        expect(instances).toHaveLength(2)
        expect(new Set(instances.map(i => i.instanceId)).size).toBe(2)
        expect(diagnostics).toContainEqual({ source: 'install-registry', reason: 'ambiguous-install' })
        registry({ [ID]: [b, a] })
        expect(readMarketplacePluginInventory({ configDir }).inventory.instances).toEqual(instances)
    })

    test('登记目录市场按匹配条目直读，不拿旧记录或目录名猜定义；另支持显式缓存根', () => {
        const marketDir = join(temp, 'registered-market')
        registry({ [ID]: [install()] })
        manifest({ name: 'obsolete-cache' })
        market(marketDir)
        manifest({ name: 'live-market' }, join(marketDir, 'plugin'))
        const direct = readMarketplacePluginInventory({ configDir }).inventory.instances[0]!
        expect(direct).toMatchObject({ definitionSource: 'directory-marketplace', manifestName: 'live-market' })
        writeFileSync(join(marketDir, '.claude-plugin/marketplace.json'), '{"name":"fixture","plugins":[{"name":"another","source":"./plugin"}]}')
        expect(readMarketplacePluginInventory({ configDir }).inventory.instances[0]).toMatchObject({ manifestName: null,
            gaps: [{ area: 'root', reason: 'unresolved' }] })

        rmSync(join(configDir, 'plugins/known_marketplaces.json'))
        const cache = join(temp, 'explicit-cache')
        const customRoot = join(cache, 'fixture/published/2')
        registry({ [ID]: [install('user', customRoot, '2')] })
        manifest({ name: 'custom-cache' }, customRoot)
        expect(readMarketplacePluginInventory({ configDir }).inventory.instances[0]?.gaps[0]).toEqual({ area: 'root', reason: 'unsafe-path' })
        expect(readMarketplacePluginInventory({ configDir, cacheDir: cache }).inventory.instances[0]).toMatchObject({
            instanceId: direct.instanceId, definitionSource: 'installed-cache', manifestName: 'custom-cache' })
    })

    test('自定义原生插件根同时定位登记和缓存；不把保留身份或未知 scope 视为市场项', () => {
        const pluginsDir = join(temp, 'native-plugin-root')
        const customRoot = join(pluginsDir, 'cache/fixture/published/1')
        registry({ 'default-root-only@fixture': [install()] })
        json(join(pluginsDir, 'installed_plugins.json'), { version: 2, plugins: {
            [ID]: [install('user', customRoot)], 'weird@skills-dir': [install()], 'bad@fixture': [install('future-scope')],
        } })
        manifest({ name: 'custom-native-root' }, customRoot)
        const result = readMarketplacePluginInventory({ configDir, pluginsDir }).inventory
        expect(result.instances).toEqual([expect.objectContaining({ manifestName: 'custom-native-root' })])
        expect(result.diagnostics).toEqual(expect.arrayContaining([
            { source: 'install-registry', reason: 'unsupported-source' }, { source: 'install-registry', reason: 'invalid' },
        ]))
    })

    test('登记的旧缓存路径失效时只认已登记 ID 与版本对应的明确缓存根', () => {
        const pluginsDir = join(temp, 'native-plugin-root')
        const old = join(configDir, 'plugins/cache/fixture/published/1')
        const current = join(pluginsDir, 'cache/fixture/published/1')
        json(join(pluginsDir, 'installed_plugins.json'), { version: 2, plugins: { [ID]: [install('user', old)] } })
        manifest({ name: 'different-version' }, dirname(current) + '/2')
        expect(readMarketplacePluginInventory({ configDir, pluginsDir }).inventory.instances[0]?.manifestName).toBeNull()
        manifest({ name: 'recorded-version' }, current)
        expect(readMarketplacePluginInventory({ configDir, pluginsDir }).inventory.instances[0]).toMatchObject({
            manifestName: 'recorded-version', definitionSource: 'installed-cache', gaps: [],
        })
    })

    test('市场 ID 中的点是组件的一部分，不用于构造运行时命名空间', () => {
        const dotted = join(configDir, 'plugins/cache/fixture.dev/published.demo/1')
        registry({ 'published.demo@fixture.dev': [install('user', dotted)] })
        manifest({ name: 'manifest-ns' }, dotted)
        json(join(dotted, '.mcp.json'), { server: { command: 'noop' } })
        const result = readMarketplacePluginInventory({ configDir }).inventory
        expect(result.instances[0]).toMatchObject({ pluginId: 'published.demo@fixture.dev', manifestName: 'manifest-ns',
            mcpServers: [{ runtimeName: 'plugin:manifest-ns:server' }], gaps: [] })
    })

    test('大小写不同而折叠后冲突的市场 ID 分别保留但不给出唯一候选', () => {
        registry({ [ID]: [install()], 'Published@Fixture': [install()] })
        manifest({ name: 'shared-namespace' })
        const result = readMarketplacePluginInventory({ configDir }).inventory
        expect(new Set(result.instances.map(i => i.instanceId)).size).toBe(2)
        expect(result.diagnostics).toContainEqual({ source: 'install-registry', reason: 'case-collision' })
    })

    test('不同原生插件登记根的同 ID 安装不共享实例身份', () => {
        registry({ [ID]: [install()] })
        const pluginsDir = join(temp, 'another-config-root')
        json(join(pluginsDir, 'installed_plugins.json'), { version: 2, plugins: { [ID]: [install()] } })
        const a = readMarketplacePluginInventory({ configDir }).inventory.instances[0]!
        const b = readMarketplacePluginInventory({ configDir, pluginsDir }).inventory.instances[0]!
        expect(a.instanceId).not.toBe(b.instanceId)
    })

    test('同一设置层大小写冲突不能给出确定的启用意图', () => {
        registry({ [ID]: [install()] })
        manifest({ name: 'ns' })
        json(join(configDir, 'settings.json'), { enabledPlugins: { [ID]: true, 'Published@Fixture': false } })
        const result = readMarketplacePluginInventory({ configDir }).inventory
        expect(result.instances[0]?.enabledIntent).toEqual({ state: 'unknown' })
        expect(result.diagnostics).toContainEqual({ source: 'user', reason: 'case-collision' })
    })

    test('默认、附加与显式根 Skill；根 MCP 与混合声明覆盖，序列化不夹带进程配置', () => {
        registry({ [ID]: [install()] })
        manifest({ name: 'ns', skills: ['./extra/widget', './', './skills/standard'],
            mcpServers: ['./mcp-more.json', { dup: { type: 'http', url: `https://example.invalid/${SECRET}`, headers: { Test: SECRET } } }] })
        skill(join(root, 'skills/standard/SKILL.md'), 'standard')
        skill(join(root, 'extra/widget/SKILL.md'), 'extra-name')
        skill(join(root, 'SKILL.md'), 'root-name')
        json(join(root, '.mcp.json'), { dup: { command: 'root-declaration' }, inherited: { command: 'noop', args: [SECRET] } })
        json(join(root, 'mcp-more.json'), { mcpServers: { dup: { command: 'file-declaration' }, extra: { type: 'sse', url: 'https://example.invalid/events' } } })
        const snapshot = readMarketplacePluginInventory({ configDir })
        const entry = snapshot.inventory.instances[0]!
        expect(entry.gaps).toEqual([])
        expect(entry.skills.map(s => s.name).sort()).toEqual(['extra-name', 'root-name', 'standard'])
        expect(entry.skills).toContainEqual(expect.objectContaining({ name: 'extra-name', invocationName: '/ns:extra-name', description: '用来验证 Skill 清单' }))
        expect(entry.mcpServers).toEqual([
            { definitionKey: 'dup', name: 'dup', runtimeName: 'plugin:ns:dup', transport: 'http' },
            { definitionKey: 'extra', name: 'extra', runtimeName: 'plugin:ns:extra', transport: 'sse' },
            { definitionKey: 'inherited', name: 'inherited', runtimeName: 'plugin:ns:inherited', transport: 'stdio' },
        ])
        expect(snapshot.getMcpConfig(entry.instanceId, 'dup')).toMatchObject({ url: `https://example.invalid/${SECRET}`, headers: { Test: SECRET } })
        expect(snapshot.getMcpConfig('other-instance', 'dup')).toBeUndefined()
        for (const value of [SECRET, 'example.invalid', 'headers', 'args', 'extra/widget', temp]) {
            expect(JSON.stringify(snapshot)).not.toContain(value)
        }
    })

    test('坏覆盖不吞掉此前可读定义，并留下不完整标记', () => {
        registry({ [ID]: [install()] })
        manifest({ name: 'ns', mcpServers: ['./invalid-override.json', { other: { command: 'noop' } }] })
        json(join(root, '.mcp.json'), { prior: { command: 'prior-command' } })
        json(join(root, 'invalid-override.json'), { prior: { command: 42 } })
        const snapshot = readMarketplacePluginInventory({ configDir })
        const entry = snapshot.inventory.instances[0]!
        expect(entry.mcpServers.map(server => server.name)).toEqual(['other', 'prior'])
        expect(entry.gaps).toContainEqual({ area: 'mcp', reason: 'invalid' })
        expect(snapshot.getMcpConfig(entry.instanceId, 'prior')).toEqual({ command: 'prior-command' })
    })

    test('新建只含 CLI 运行元数据的设置文件不改变轮次修订', () => {
        registry({ [ID]: [install()] })
        manifest({ name: 'ns' })
        const first = readMarketplacePluginInventory({ configDir }).roundRevision()
        json(join(configDir, 'settings.json'), { firstStartTime: 1, pluginUsage: { [ID]: 4 } })
        expect(readMarketplacePluginInventory({ configDir }).roundRevision()).toBe(first)
    })

    test('坏 manifest 与坏子项不吞正常数据；不为未知 namespace 造调用名', () => {
        registry({ [ID]: [install()] })
        text(join(root, '.claude-plugin/plugin.json'), `{bad ${SECRET}`)
        skill(join(root, 'skills/kept/SKILL.md'), 'kept')
        text(join(root, 'skills/bad/SKILL.md'), '---\nname: [\n---')
        json(join(root, '.mcp.json'), { bad: { invalid: true }, kept: { command: 'noop' } })
        const snapshot = readMarketplacePluginInventory({ configDir })
        const entry = snapshot.inventory.instances[0]!
        expect(entry.manifestName).toBeNull()
        expect(entry.skills).toEqual([expect.objectContaining({ name: 'kept', invocationName: null })])
        expect(entry.mcpServers).toEqual([expect.objectContaining({ name: 'kept', runtimeName: null })])
        expect(entry.gaps).toEqual(expect.arrayContaining([{ area: 'manifest', reason: 'invalid' },
            { area: 'skills', reason: 'invalid' }, { area: 'mcp', reason: 'invalid' }]))
        expect(JSON.stringify(snapshot)).not.toContain(SECRET)
    })

    test('越界、软链、FIFO、字节超限与未读归档都是缺口；不会读旁路文件', () => {
        registry({ [ID]: [install()] })
        manifest({ name: 'ns', skills: ['./skills/link', './../outside'], mcpServers: [
            './link.json', './sub/link.json', './../outside.json', './pipe.json', './big.json',
            './local.dxt', 'https://example.invalid/remote.mcpb', { kept: { command: 'noop' } },
        ] })
        const privateFile = join(temp, 'private.json')
        json(privateFile, { leak: { command: SECRET } })
        symlinkSync(privateFile, join(root, 'link.json'))
        symlinkSync(temp, join(root, 'sub'))
        mkdirSync(join(root, 'skills'))
        symlinkSync(temp, join(root, 'skills/link'))
        execFileSync('mkfifo', [join(root, 'pipe.json')])
        text(join(root, 'big.json'), ' '.repeat((1 << 20) + 1))
        text(join(root, 'local.dxt'), 'archive not opened')
        const result = readMarketplacePluginInventory({ configDir }).inventory.instances[0]!
        expect(result.mcpServers.map(m => m.name)).toEqual(['kept'])
        expect(result.gaps).toEqual(expect.arrayContaining([
            { area: 'skills', reason: 'unsafe-path' }, { area: 'mcp', reason: 'unsafe-path' },
            { area: 'mcp', reason: 'not-regular' }, { area: 'mcp', reason: 'limit' },
            { area: 'mcp', reason: 'unsupported-bundle' }, { area: 'mcp', reason: 'remote-reference' },
        ]))
    })

    test('市场登记必须指向一致的本地路径，并且拒绝插件源软链和缓存软链', () => {
        const source = join(temp, 'source')
        const marketDir = join(temp, 'market')
        manifest({ name: 'must-not-read' }, source)
        market(marketDir, './plugin', source)
        registry({ [ID]: [install()] })
        expect(readMarketplacePluginInventory({ configDir }).inventory.instances[0]?.gaps)
            .toEqual([{ area: 'root', reason: 'unresolved' }])
        market(marketDir)
        symlinkSync(source, join(marketDir, 'plugin'))
        expect(readMarketplacePluginInventory({ configDir }).inventory.instances[0]?.gaps)
            .toEqual([{ area: 'root', reason: 'unsafe-path' }])
        rmSync(join(configDir, 'plugins/known_marketplaces.json'))
        mkdirSync(dirname(root), { recursive: true })
        symlinkSync(source, root)
        expect(readMarketplacePluginInventory({ configDir }).inventory.instances[0]?.gaps)
            .toEqual([{ area: 'root', reason: 'unsafe-path' }])
    })

    test('轮次修订跟随定义内容、版本和适用设置，不跟 CLI 元数据或无关工作区', () => {
        const setting = join(configDir, 'settings.json')
        const mcp = join(root, '.mcp.json')
        const file = join(root, 'skills/sample/SKILL.md')
        const read = () => readMarketplacePluginInventory({ configDir, workspace })
        registry({ [ID]: [install()] })
        manifest({ name: 'ns' })
        skill(file, 'sample')
        json(setting, { enabledPlugins: { [ID]: true }, pluginConfigs: { [ID]: { options: { token: SECRET } } } })
        json(mcp, { one: { command: 'noop', args: [SECRET] } })
        const first = read()
        const firstRevision = first.roundRevision()
        registry({ [ID]: [{ ...install(), lastUpdated: 'new' }], 'other@fixture': [install('project', root, '2', join(temp, 'elsewhere'))] })
        json(setting, { firstStartTime: 1, pluginUsage: { [ID]: 4 }, enabledPlugins: { [ID]: true, 'not-installed@fixture': true },
            pluginConfigs: { [ID]: { options: { token: SECRET } } } })
        json(mcp, { one: { args: [SECRET], command: 'noop' } })
        expect(read().roundRevision()).toBe(firstRevision)
        json(mcp, { one: { command: 'noop', args: [`${SECRET}-changed`] } })
        const configRevision = read().roundRevision()
        expect(configRevision).not.toBe(firstRevision)
        text(file, '---\nname: sample\n---\nNew instructions')
        expect(read().roundRevision()).not.toBe(configRevision)
        const skillRevision = read().roundRevision()
        json(setting, { enabledPlugins: { [ID]: false }, pluginConfigs: { [ID]: { options: { token: SECRET } } } })
        expect(read().roundRevision()).not.toBe(skillRevision)
        const enabledRevision = read().roundRevision()
        json(setting, { enabledPlugins: { [ID]: false }, pluginConfigs: { [ID]: { options: { token: 'rotated' } } } })
        expect(read().roundRevision()).not.toBe(enabledRevision)
        const credentialRevision = read().roundRevision()
        registry({ [ID]: [install('user', root, '2')] })
        const updated = read()
        expect(updated.roundRevision()).not.toBe(credentialRevision)
        expect(updated.inventory.instances[0]?.instanceId).toBe(first.inventory.instances[0]?.instanceId)
        expect(JSON.stringify(updated)).not.toContain(updated.roundRevision())
    })
})
