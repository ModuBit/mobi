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
 * MCP 拨测器单测（mcp-mgmt 票 02）。
 *
 * SDK query 注入 fake，只测纯函数与编排骨架（外部行为）：
 * - cwd 选择规则（global → mobi-probe-mcp 托管目录用完即删；workspace → 自身 cwd 不动）
 * - 缓存命中 / 指纹失效（claude.json / .mcp.json / CLI 版本任一变化 → 重拨）
 * - pending→resolved 流转与并发去重、refresh 强制重拨、拨测失败 error 相缓存
 * - 清单对齐（按 name 取清单 scope，清单外行与系统行丢弃）
 * 真 SDK probe（真 claude 子进程）不进单测——归真机三类失败态验证。
 */
import { describe, test, expect, afterEach } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { McpServerStatus } from '@anthropic-ai/claude-agent-sdk'
import type { McpServerInfo } from '@mobi/shared'
import {
    alignStatusRows,
    configFingerprint,
    createMcpStatusService,
    type McpProbeView,
} from '../../../src/mcp/mcpProber'

/** 拨测后台任务是异步收尾的：留一个宏任务让它跑完（不用假定时器，bun 真定时器足够） */
const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0))

/** 最小 fs fixture：user scope 一项（claude.json）+ project scope 一项（ws/.mcp.json） */
function makeFixture(): { root: string; claudeDir: string; claudeJsonPath: string; wsDir: string } {
    const root = mkdtempSync(join(tmpdir(), 'mobi-mcp-probe-fx-'))
    const claudeDir = join(root, 'claude')
    mkdirSync(claudeDir, { recursive: true })
    const claudeJsonPath = join(claudeDir, '.claude.json')
    writeFileSync(claudeJsonPath, JSON.stringify({ mcpServers: { 'user-srv': { command: 'echo' } } }))
    const wsDir = join(root, 'ws')
    mkdirSync(wsDir, { recursive: true })
    writeFileSync(join(wsDir, '.mcp.json'), JSON.stringify({ mcpServers: { 'proj-srv': { command: 'echo' } } }))
    return { root, claudeDir, claudeJsonPath, wsDir }
}

/** 标准 fake SDK 全表：含清单外行（ghost）与系统行（mobi-core），验证对齐丢弃 */
function probeRows(): McpServerStatus[] {
    return [
        { name: 'user-srv', status: 'connected', tools: [{ name: 'tool_a', description: 'A 工具' }, { name: 'tool_b' }] },
        { name: 'proj-srv', status: 'failed', error: 'spawn echo ENOENT' },
        { name: 'ghost', status: 'connected', tools: [{ name: 'ghost_tool' }] },
        { name: 'mobi-core', status: 'connected' },
    ]
}

describe('configFingerprint（三档文件内容指纹）', () => {
    test('内容相同 → 同指纹', () => {
        expect(configFingerprint(['a', 'b', null])).toBe(configFingerprint(['a', 'b', null]))
    })

    test('任一文件内容变化 / 缺失态变化 → 指纹翻转', () => {
        const base = configFingerprint(['a', 'b', null])
        expect(configFingerprint(['a2', 'b', null])).not.toBe(base)
        expect(configFingerprint(['a', 'b', 'c'])).not.toBe(base)
        expect(configFingerprint(['b', 'a', null])).not.toBe(base)
    })
})

describe('插件拨测结果归属', () => {
    const name = 'plugin:fixture:service'
    const target: McpServerInfo = {
        name, scope: 'user', transport: 'http', config: {}, approval: null, conflictScopes: [],
        plugin: { id: 'fixture@market', instanceId: 'fixture-install', definitionKey: 'service', displayName: 'Fixture', serverName: 'service', enabled: true },
    }

    test('旧 SDK 缺来源的 dynamic 行不能证明插件归属', () => {
        expect(alignStatusRows([{ name, scope: 'dynamic', status: 'connected', tools: [] }], [target])).toEqual([])
    })

    test('插件的底层错误不随连接状态透出请求内容', () => {
        expect(alignStatusRows([{
            name, source: 'plugin', scope: 'dynamic', status: 'failed',
            error: 'Failed: https://fixture.invalid/mcp?secret=synthetic-fixture',
        }], [target])).toEqual([{ name, scope: 'user', pluginInstanceId: 'fixture-install', status: 'failed' }])
    })

    test('明确来自托管或其他归属的普通服务不回填同名行', () => {
        const ordinary: McpServerInfo = { ...target, name: 'plain', plugin: undefined }
        expect(alignStatusRows([
            { name: 'plain', source: 'enterprise', scope: 'user', status: 'connected', tools: [] },
            { name: 'plain', source: 'project', scope: 'project', status: 'connected', tools: [] },
            { name: 'plain', scope: 'claudeai', status: 'connected', tools: [] },
        ], [ordinary])).toEqual([])
    })

    test('多个安装实例命中同一运行时名时不猜测归属', () => {
        const second: McpServerInfo = { ...target, plugin: { ...target.plugin!, id: 'fixture@second-market', instanceId: 'second-install' } }
        expect(alignStatusRows([{ name, source: 'plugin', scope: 'dynamic', status: 'connected', tools: [] }], [target, second])).toEqual([])
    })
})

describe('createMcpStatusService — cwd 选择规则', () => {
    let fixture: ReturnType<typeof makeFixture>
    const seenCwds: string[] = []

    afterEach(() => {
        if (fixture) rmSync(fixture.root, { recursive: true, force: true })
        seenCwds.length = 0
    })

    function makeService() {
        fixture = makeFixture()
        return createMcpStatusService({
            roots: { claudeJsonPath: fixture.claudeJsonPath, claudeConfigDir: fixture.claudeDir },
            prober: async (cwd: string) => {
                seenCwds.push(cwd)
                return probeRows()
            },
            versionProber: async () => '9.9.9-test',
        })
    }

    test('workspace 视角 → 拨测 cwd = workspace 自身目录（用户目录用后不动）', async () => {
        const svc = makeService()
        const view: McpProbeView = { kind: 'workspace', path: fixture.wsDir }
        expect(await svc.getStatus(view)).toEqual({ phase: 'pending', servers: [] })
        await settle()
        expect(await svc.getStatus(view)).toMatchObject({ phase: 'resolved' })
        expect(seenCwds).toEqual([fixture.wsDir])
        expect(existsSync(fixture.wsDir)).toBe(true)
    })

    test('global 视角 → 拨测 cwd = $TMPDIR/mobi-probe-mcp-<pid> 托管目录，用完即删', async () => {
        const svc = makeService()
        expect(await svc.getStatus({ kind: 'global' })).toEqual({ phase: 'pending', servers: [] })
        await settle()
        const resolved = await svc.getStatus({ kind: 'global' })
        expect(resolved.phase).toBe('resolved')
        expect(seenCwds).toHaveLength(1)
        expect(seenCwds[0]!.startsWith(join(tmpdir(), 'mobi-probe-mcp-'))).toBe(true)
        // 采前重建 + 用完即删：resolved 落定后托管目录不存在
        expect(existsSync(seenCwds[0]!)).toBe(false)
    })
})

describe('createMcpStatusService — 缓存与拨测流转', () => {
    let fixture: ReturnType<typeof makeFixture>
    let probeCount: number
    let version: string
    let deferred: { resolve: (rows: McpServerStatus[]) => void } | null

    afterEach(() => {
        if (fixture) rmSync(fixture.root, { recursive: true, force: true })
        deferred = null
    })

    function makeService() {
        fixture = makeFixture()
        probeCount = 0
        version = '9.9.9-test'
        deferred = null
        return createMcpStatusService({
            roots: { claudeJsonPath: fixture.claudeJsonPath, claudeConfigDir: fixture.claudeDir },
            prober: (cwd: string) => {
                probeCount += 1
                void cwd
                if (deferred) {
                    return new Promise<McpServerStatus[]>((resolve, reject) => {
                        deferred!.resolve = resolve
                    })
                }
                return Promise.resolve(probeRows())
            },
            versionProber: async () => version,
        })
    }

    test('pending→resolved 流转：首查 pending，拨测落定后轮询得 resolved', async () => {
        const svc = makeService()
        deferred = { resolve: () => {} }

        const first = await svc.getStatus({ kind: 'global' })
        expect(first.phase).toBe('pending')
        deferred.resolve(probeRows())
        await settle()

        const second = await svc.getStatus({ kind: 'global' })
        expect(second.phase).toBe('resolved')
        expect(probeCount).toBe(1)
    })

    test('resolved 缓存命中：同键二次查询不再拨测', async () => {
        const svc = makeService()
        const view: McpProbeView = { kind: 'workspace', path: fixture.wsDir }
        await svc.getStatus(view)
        await settle()
        const hit = await svc.getStatus(view)
        expect(hit.phase).toBe('resolved')
        expect(probeCount).toBe(1)
    })

    test('并发 miss 去重：同键两请求共享一次拨测', async () => {
        const svc = makeService()
        deferred = { resolve: () => {} }
        const [a, b] = await Promise.all([svc.getStatus({ kind: 'global' }), svc.getStatus({ kind: 'global' })])
        expect(a.phase).toBe('pending')
        expect(b.phase).toBe('pending')
        deferred.resolve(probeRows())
        await settle()
        expect(probeCount).toBe(1)
    })

    test('同一进程等待目标首次出现并达到终态，无关 pending 不拖住本轮', async () => {
        fixture = makeFixture()
        let opened = 0
        let closed = 0
        const samples: (() => void)[] = []
        const svc = createMcpStatusService({
            roots: { claudeJsonPath: fixture.claudeJsonPath, claudeConfigDir: fixture.claudeDir },
            versionProber: async () => 'test',
            sampleIntervalMs: 0,
            openProbe: async () => {
                opened++
                const results: McpServerStatus[][] = [
                    [],
                    [{ name: 'user-srv', status: 'pending' }],
                    [{ name: 'user-srv', status: 'connected' }],
                    [{ name: 'user-srv', status: 'connected', tools: [] }, { name: 'unrelated', status: 'pending' }],
                ]
                return {
                    sample: () => new Promise(resolve => { samples.push(() => resolve(results.shift()!)) }),
                    close: () => { closed++ },
                }
            },
        })
        const view: McpProbeView = { kind: 'global' }
        expect((await svc.getStatus(view)).phase).toBe('pending')
        for (const i of [0, 1, 2, 3]) {
            await Bun.sleep(5)
            expect((await svc.getStatus(view)).phase).toBe('pending')
            samples[i]!()
        }
        await settle()
        expect(await svc.getStatus(view)).toMatchObject({ phase: 'resolved', servers: [{ name: 'user-srv', status: 'connected', tools: [] }] })
        expect([opened, closed]).toEqual([1, 1])
    })

    test('本轮仅发布仍不可用的诊断，重新检查不沿用上轮诊断', async () => {
        fixture = makeFixture()
        let opened = 0
        const finishRefresh = Promise.withResolvers<void>()
        const skipped = { name: 'missing_tool', reason: 'invalid-input-schema' } as const
        const svc = createMcpStatusService({
            roots: { claudeJsonPath: fixture.claudeJsonPath, claudeConfigDir: fixture.claudeDir },
            versionProber: async () => 'test',
            openProbe: async () => {
                const first = ++opened === 1
                return {
                    sample: async () => {
                        if (!first) await finishRefresh.promise
                        return [{ name: 'user-srv', status: 'connected', tools: first ? [{ name: 'available' }] : [{ name: 'missing_tool' }] }]
                    },
                    readSkippedTools: async () => new Map([['user-srv', first ? [skipped, { ...skipped, name: 'available' }] : [skipped]]]),
                    close: () => {},
                }
            },
        })
        const view: McpProbeView = { kind: 'global' }
        try {
            await svc.getStatus(view)
            await settle()
            expect(await svc.getStatus(view)).toMatchObject({ phase: 'resolved', servers: [{ status: 'connected', skippedTools: [skipped] }] })
            const refreshing = await svc.getStatus(view, { refresh: true })
            expect(refreshing.phase).toBe('pending')
            if (refreshing.phase !== 'pending') throw new Error('expected pending round')
            expect(refreshing.previousServers?.[0]?.tools).toEqual([{ name: 'available' }])
            expect(refreshing.previousServers?.[0]?.skippedTools).toBeUndefined()
            finishRefresh.resolve()
            await settle()
            // 日志曾记录 missing_tool，但新清单已经明确它可用。
            const resolved = await svc.getStatus(view)
            expect(resolved).toMatchObject({ phase: 'resolved', servers: [{ status: 'connected', tools: [{ name: 'missing_tool' }] }] })
            expect(resolved.servers?.[0]?.skippedTools).toBeUndefined()
        } finally {
            finishRefresh.resolve()
            await svc.stop()
        }
    })

    test('旧轮尚在回收时，同视角替代轮等待，关停也等待实际回收', async () => {
        fixture = makeFixture()
        const firstClosing = Promise.withResolvers<void>()
        const firstClosed = Promise.withResolvers<void>()
        const secondClosing = Promise.withResolvers<void>()
        const secondClosed = Promise.withResolvers<void>()
        const secondStarted = Promise.withResolvers<void>()
        let opened = 0
        const svc = createMcpStatusService({
            roots: { claudeJsonPath: fixture.claudeJsonPath, claudeConfigDir: fixture.claudeDir },
            versionProber: async () => 'test',
            openProbe: async () => {
                const first = ++opened === 1
                if (!first) secondStarted.resolve()
                return {
                    sample: () => new Promise(() => {}),
                    close: () => {
                        ;(first ? firstClosing : secondClosing).resolve()
                        return (first ? firstClosed : secondClosed).promise
                    },
                }
            },
        })
        const view: McpProbeView = { kind: 'global' }
        await svc.getStatus(view)
        svc.invalidate(view)
        await svc.getStatus(view)
        await firstClosing.promise
        expect(opened).toBe(1)
        firstClosed.resolve()
        await secondStarted.promise
        const stopped = Promise.resolve(svc.stop())
        await secondClosing.promise
        const marker = Symbol('still closing')
        expect(await Promise.race([stopped, Promise.resolve(marker)])).toBe(marker)
        await expect(svc.getStatus(view)).rejects.toThrow()
        secondClosed.resolve()
        await stopped
    })

    test('等待旧轮关闭超过预算，替代轮独立终态且不再启动', async () => {
        fixture = makeFixture()
        const closing = Promise.withResolvers<void>()
        const closed = Promise.withResolvers<void>()
        let opened = 0
        const svc = createMcpStatusService({
            roots: { claudeJsonPath: fixture.claudeJsonPath, claudeConfigDir: fixture.claudeDir },
            versionProber: async () => 'test',
            probeTimeoutMs: 50,
            openProbe: async () => {
                opened++
                return { sample: () => new Promise(() => {}), close: () => { closing.resolve(); return closed.promise } }
            },
        })
        const view: McpProbeView = { kind: 'global' }
        try {
            await svc.getStatus(view)
            svc.invalidate(view)
            await closing.promise
            expect((await svc.getStatus(view)).phase).toBe('pending')
            await Bun.sleep(100)
            expect(await svc.getStatus(view)).toMatchObject({ phase: 'error', error: '等待拨测启动超时' })
            closed.resolve()
            await settle()
            expect(opened).toBe(1)
        } finally {
            closed.resolve()
            await svc.stop()
        }
    })

    test('等待启动期间配置已被撤销，不开旧轮进程', async () => {
        fixture = makeFixture()
        const opening = Promise.withResolvers<void>()
        const resume = Promise.withResolvers<void>()
        const finished = Promise.withResolvers<void>()
        const started: string[] = []
        const svc = createMcpStatusService({
            roots: { claudeJsonPath: fixture.claudeJsonPath, claudeConfigDir: fixture.claudeDir },
            versionProber: async () => 'test',
            openProbe: async (_cwd, _signal, launch) => {
                opening.resolve()
                await resume.promise
                try {
                    launch.verifyBeforeSpawn()
                    started.push('started')
                    return { sample: async () => [], close: () => {} }
                } finally { finished.resolve() }
            },
        })
        try {
            await svc.getStatus({ kind: 'global' })
            await opening.promise
            writeFileSync(fixture.claudeJsonPath, JSON.stringify({ mcpServers: {} }))
            resume.resolve()
            await finished.promise
            expect(started).toEqual([])
        } finally {
            resume.resolve()
            await svc.stop()
        }
    })

    test('工厂在取消后才交付的进程必须关闭，且不能进行采样', async () => {
        fixture = makeFixture()
        let sampled = 0
        const sample = async () => { sampled++; return [] }
        const opened = Promise.withResolvers<{ sample: typeof sample; close(): void }>()
        let closed = 0
        const svc = createMcpStatusService({
            roots: { claudeJsonPath: fixture.claudeJsonPath, claudeConfigDir: fixture.claudeDir },
            versionProber: async () => 'test',
            openProbe: () => opened.promise,
        })
        await svc.getStatus({ kind: 'global' })
        const stopping = svc.stop()
        opened.resolve({ sample, close: () => { closed++ } })
        await stopping
        expect(closed).toBe(1)
        expect(sampled).toBe(0)
    })

    test('控制请求不返回 → 截止时标记未确定并释放进程', async () => {
        fixture = makeFixture()
        let closed = 0
        const svc = createMcpStatusService({
            roots: { claudeJsonPath: fixture.claudeJsonPath, claudeConfigDir: fixture.claudeDir },
            versionProber: async () => 'test',
            probeTimeoutMs: 20,
            openProbe: async () => ({ sample: () => new Promise(() => {}), close: () => { closed++ } }),
        })
        const view: McpProbeView = { kind: 'global' }
        await svc.getStatus(view)
        await Bun.sleep(60)
        expect(await svc.getStatus(view)).toMatchObject({ phase: 'resolved', servers: [{ name: 'user-srv', status: 'undetermined' }] })
        expect(closed).toBe(1)
    })

    test('凭据变更显式失效、普通强刷复用；新配置不会被旧结果覆盖', async () => {
        fixture = makeFixture()
        const probes: ((rows: McpServerStatus[]) => void)[] = []
        const svc = createMcpStatusService({
            roots: { claudeJsonPath: fixture.claudeJsonPath, claudeConfigDir: fixture.claudeDir },
            versionProber: async () => 'test',
            prober: () => new Promise(resolve => { probes.push(resolve) }),
        })
        const view: McpProbeView = { kind: 'global' }
        await svc.getStatus(view)
        await svc.getStatus(view, { refresh: true })
        expect(probes).toHaveLength(1)
        svc.invalidate(view)
        await svc.getStatus(view)
        await settle()
        expect(probes).toHaveLength(2)
        writeFileSync(fixture.claudeJsonPath, JSON.stringify({ mcpServers: { 'user-srv': { command: 'new-command' } } }))
        await svc.getStatus(view)
        await settle()
        expect(probes).toHaveLength(3)
        probes[2]!([{ name: 'user-srv', status: 'connected' }])
        await settle()
        probes[1]!([{ name: 'user-srv', status: 'failed' }])
        probes[0]!([{ name: 'user-srv', status: 'needs-auth' }])
        await settle()
        expect(await svc.getStatus(view)).toMatchObject({ phase: 'resolved', servers: [{ status: 'connected' }] })
        expect(probes).toHaveLength(3)
    })

    test('配置指纹失效：claude.json / .mcp.json 任一变化 → 重拨', async () => {
        const svc = makeService()
        const wsView: McpProbeView = { kind: 'workspace', path: fixture.wsDir }
        await svc.getStatus(wsView)
        await settle()
        expect(probeCount).toBe(1)

        // .mcp.json 内容变化 → 同视角重拨
        writeFileSync(join(fixture.wsDir, '.mcp.json'), JSON.stringify({ mcpServers: { 'proj-srv': { command: 'echo', args: ['x'] } } }))
        expect((await svc.getStatus(wsView)).phase).toBe('pending')
        await settle()
        expect(probeCount).toBe(2)

        // claude.json 变化 → global 视角重拨
        writeFileSync(fixture.claudeJsonPath, JSON.stringify({ mcpServers: { 'user-srv': { command: 'echo2' } } }))
        expect((await svc.getStatus({ kind: 'global' })).phase).toBe('pending')
        await settle()
        expect(probeCount).toBe(3)
    })

    test('插件状态用运行时名称和来源关联；禁用不拨，改声明后废弃旧快照', async () => {
        fixture = makeFixture()
        const plugins = join(fixture.claudeDir, 'plugins')
        const installPath = join(plugins, 'cache', 'market', 'registry', '1.0.0')
        mkdirSync(join(installPath, '.claude-plugin'), { recursive: true })
        const write = (file: string, data: unknown) => writeFileSync(file, JSON.stringify(data))
        const settings = join(fixture.claudeDir, 'settings.json')
        const config = join(installPath, '.mcp.json')
        write(join(plugins, 'installed_plugins.json'), { version: 2, plugins: { 'registry@market': [{ scope: 'user', installPath }] } })
        write(join(installPath, '.claude-plugin', 'plugin.json'), { name: 'manifest' })
        write(settings, { enabledPlugins: { 'registry@market': true } })
        write(config, { only: { command: 'first' } })
        let count = 0
        const svc = createMcpStatusService({
            roots: { claudeJsonPath: fixture.claudeJsonPath, claudeConfigDir: fixture.claudeDir },
            versionProber: async () => 'test',
            prober: async () => {
                count++
                return [
                    { name: 'plugin:manifest:only', scope: 'user', source: 'user', status: 'failed' },
                    { name: 'plugin:manifest:only', scope: 'dynamic', source: 'plugin', status: 'connected', tools: [{ name: 'fixture_tool' }] },
                ]
            },
        })
        const view: McpProbeView = { kind: 'global' }
        await svc.getStatus(view)
        await settle()
        const result = await svc.getStatus(view)
        if (result.phase !== 'resolved') throw new Error('expected resolved')
        const plugin = result.servers.find(row => row.pluginInstanceId)
        expect(plugin).toMatchObject({
            name: 'plugin:manifest:only', scope: 'user', pluginInstanceId: expect.any(String), status: 'connected', tools: [{ name: 'fixture_tool' }],
        })
        write(config, { only: { command: 'second' } })
        expect((await svc.getStatus(view)).phase).toBe('pending')
        expect(count).toBe(2)
        await settle()
        // 原始定义的 ${user_config.*} 占位符未改，但实际连接参数已经换了。
        write(settings, { enabledPlugins: { 'registry@market': true }, pluginConfigs: { 'registry@market': { options: { token: 'synthetic' } } } })
        expect((await svc.getStatus(view)).phase).toBe('pending')
        expect(count).toBe(3)
        await settle()
        write(settings, { enabledPlugins: { 'registry@market': false } })
        write(fixture.claudeJsonPath, {})
        await svc.getStatus(view)
        expect(await svc.getStatus(view)).toMatchObject({ phase: 'resolved', servers: [{ pluginInstanceId: plugin?.pluginInstanceId, status: 'disabled' }] })
        expect(count).toBe(3)
        svc.stop()
    })

    test('CLI 写运行元数据不会取消正在建立的连接或使结果失效', async () => {
        const svc = makeService()
        const view: McpProbeView = { kind: 'global' }
        deferred = { resolve: () => {} }
        await svc.getStatus(view)
        const firstProbe = deferred.resolve
        writeFileSync(fixture.claudeJsonPath, JSON.stringify({ mcpServers: { 'user-srv': { command: 'echo' } }, firstStartTime: Date.now(), pluginUsage: { test: 1 } }))
        expect((await svc.getStatus(view)).phase).toBe('pending')
        expect(probeCount).toBe(1)
        firstProbe(probeRows())
        await settle()
        expect((await svc.getStatus(view)).phase).toBe('resolved')
    })

    test('上级目录的信任变更只使相关工作区旧轮失效', async () => {
        const svc = makeService()
        const global: McpProbeView = { kind: 'global' }
        const view: McpProbeView = { kind: 'workspace', path: fixture.wsDir }
        const userServers = { 'user-srv': { command: 'echo' } }
        const writeTrust = (accepted: boolean) => writeFileSync(fixture.claudeJsonPath, JSON.stringify({
            mcpServers: userServers,
            projects: { [fixture.root]: { hasTrustDialogAccepted: accepted } },
        }))
        writeTrust(true)
        await svc.getStatus(global)
        await svc.getStatus(view)
        await settle()
        expect(probeCount).toBe(2)
        writeTrust(false)
        expect((await svc.getStatus(global)).phase).toBe('resolved')
        expect((await svc.getStatus(view)).phase).toBe('pending')
        await settle()
        expect(probeCount).toBe(3)
        await svc.stop()
    })

    test('外部重写本地凭据文件使旧轮失效，不需要重新检测', async () => {
        const svc = makeService()
        const view: McpProbeView = { kind: 'global' }
        const credentials = join(fixture.claudeDir, '.credentials.json')
        writeFileSync(credentials, '{"mcpOAuth":{"test":{"accessToken":"fixture-1"}}}')
        await svc.getStatus(view)
        await settle()
        expect((await svc.getStatus(view)).phase).toBe('resolved')
        writeFileSync(credentials, '{"mcpOAuth":{"test":{"accessToken":"fixture-2"}}}')
        expect((await svc.getStatus(view)).phase).toBe('pending')
        await settle()
        expect(probeCount).toBe(2)
        await svc.stop()
    })

    test('CLI 版本失效：版本探针变化 → 重拨', async () => {
        const svc = makeService()
        await svc.getStatus({ kind: 'global' })
        await settle()
        expect(probeCount).toBe(1)

        version = '10.0.0'
        expect((await svc.getStatus({ kind: 'global' })).phase).toBe('pending')
        await settle()
        expect(probeCount).toBe(2)
    })

    test('refresh=强制重拨：缓存命中也重拨，落定后 probedAt 前移', async () => {
        const svc = makeService()
        const view: McpProbeView = { kind: 'workspace', path: fixture.wsDir }
        await svc.getStatus(view)
        await settle()
        const first = await svc.getStatus(view)
        if (first.phase !== 'resolved') throw new Error('expected resolved')
        const probedAt = first.probedAt

        const refreshed = await svc.getStatus(view, { refresh: true })
        expect(refreshed.phase).toBe('pending')
        await settle()
        expect(probeCount).toBe(2)
        const second = await svc.getStatus(view)
        expect(second.phase).toBe('resolved')
        if (second.phase !== 'resolved') throw new Error('expected resolved')
        expect(second.probedAt).toBeGreaterThanOrEqual(probedAt)
    })

    test('异常终态同样保鲜 60 秒；手动可提前重试，过期后首次回访重试', async () => {
        makeService()
        let now = 0
        const boom = createMcpStatusService({
            roots: { claudeJsonPath: fixture.claudeJsonPath, claudeConfigDir: fixture.claudeDir },
            cacheNowMs: () => now,
            prober: () => {
                probeCount += 1
                return Promise.reject(new Error('probe timeout'))
            },
            versionProber: async () => version,
        })
        const view = { kind: 'global' } as const
        try {
            expect((await boom.getStatus(view)).phase).toBe('pending')
            await settle()
            const failed = { phase: 'error', error: 'probe timeout' } as const
            expect(await boom.getStatus(view)).toEqual(failed)
            expect(probeCount).toBe(1)
            now = 500
            expect(await boom.getStatus(view, { refresh: true })).toEqual({ phase: 'pending', servers: [] })
            await settle()
            now = 60_499
            expect(await boom.getStatus(view)).toEqual(failed)
            expect(probeCount).toBe(2)
            now = 60_500
            expect(await boom.getStatus(view)).toEqual({ phase: 'pending', servers: [] })
            expect(probeCount).toBe(3)
        } finally {
            await boom.stop()
        }
    })

    test('版本探针失败 → 异常上抛（路由层 502 透传），不启动拨测', async () => {
        const svc = createMcpStatusService({
            roots: { claudeJsonPath: fixture.claudeJsonPath, claudeConfigDir: fixture.claudeDir },
            prober: async () => probeRows(),
            versionProber: async () => {
                throw new Error('claude --version exited 1')
            },
        })
        await expect(svc.getStatus({ kind: 'global' })).rejects.toThrow('claude --version exited 1')
    })
})

describe('createMcpStatusService — 与票 01 清单按 name+scope 对齐', () => {
    let fixture: ReturnType<typeof makeFixture>

    afterEach(() => {
        if (fixture) rmSync(fixture.root, { recursive: true, force: true })
    })

    function makeService() {
        fixture = makeFixture()
        return createMcpStatusService({
            roots: { claudeJsonPath: fixture.claudeJsonPath, claudeConfigDir: fixture.claudeDir },
            prober: async () => probeRows(),
            versionProber: async () => '9.9.9-test',
        })
    }

    test('global 视角：只余清单内 user 行，scope 取清单裁决，工具投影保形', async () => {
        const svc = makeService()
        await svc.getStatus({ kind: 'global' })
        await settle()
        const result = await svc.getStatus({ kind: 'global' })
        if (result.phase !== 'resolved') throw new Error('expected resolved')

        // ghost（清单外）与 mobi-core（系统名单不在拨测面）被丢弃；global 清单无 project 行
        expect(result.servers).toEqual([
            { name: 'user-srv', scope: 'user', status: 'connected', tools: [{ name: 'tool_a', description: 'A 工具' }, { name: 'tool_b' }] },
        ])
    })

    test('workspace 视角：归属口径清单对齐（user-only 行随清单丢弃），行按名排序', async () => {
        const svc = makeService()
        const view: McpProbeView = { kind: 'workspace', path: fixture.wsDir }
        await svc.getStatus(view)
        await settle()
        const result = await svc.getStatus(view)
        if (result.phase !== 'resolved') throw new Error('expected resolved')

        // 归属口径（2026-11-23）：workspace 清单不含 user-only 行 → 拨测面同名行按清单对齐丢弃
        expect(result.servers).toEqual([
            { name: 'proj-srv', scope: 'project', status: 'failed', error: 'spawn echo ENOENT' },
        ])
        expect(typeof result.probedAt).toBe('number')
    })
})
