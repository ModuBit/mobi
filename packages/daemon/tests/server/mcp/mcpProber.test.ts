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
import {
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
        expect(await svc.getStatus(view)).toEqual({ phase: 'pending' })
        await settle()
        expect(await svc.getStatus(view)).toMatchObject({ phase: 'resolved' })
        expect(seenCwds).toEqual([fixture.wsDir])
        expect(existsSync(fixture.wsDir)).toBe(true)
    })

    test('global 视角 → 拨测 cwd = $TMPDIR/mobi-probe-mcp-<pid> 托管目录，用完即删', async () => {
        const svc = makeService()
        expect(await svc.getStatus({ kind: 'global' })).toEqual({ phase: 'pending' })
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

    test('拨测失败 → error 相缓存（轮询不再重拨），refresh 才重试', async () => {
        const svc = makeService()
        const boom = createMcpStatusService({
            roots: { claudeJsonPath: fixture.claudeJsonPath, claudeConfigDir: fixture.claudeDir },
            prober: () => {
                probeCount += 1
                return Promise.reject(new Error('probe timeout'))
            },
            versionProber: async () => version,
        })
        expect((await boom.getStatus({ kind: 'global' })).phase).toBe('pending')
        await settle()

        const failed = await boom.getStatus({ kind: 'global' })
        expect(failed).toEqual({ phase: 'error', error: 'probe timeout' })
        // error 相缓存：再轮询不重拨
        expect(await boom.getStatus({ kind: 'global' })).toEqual(failed)
        expect(probeCount).toBe(1)

        // refresh 清缓存重试
        expect((await boom.getStatus({ kind: 'global' }, { refresh: true })).phase).toBe('pending')
        await settle()
        expect(probeCount).toBe(2)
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

    test('workspace 视角：project 行对齐清单 scope 与失败原因，行按名排序', async () => {
        const svc = makeService()
        const view: McpProbeView = { kind: 'workspace', path: fixture.wsDir }
        await svc.getStatus(view)
        await settle()
        const result = await svc.getStatus(view)
        if (result.phase !== 'resolved') throw new Error('expected resolved')

        expect(result.servers).toEqual([
            { name: 'proj-srv', scope: 'project', status: 'failed', error: 'spawn echo ENOENT' },
            { name: 'user-srv', scope: 'user', status: 'connected', tools: [{ name: 'tool_a', description: 'A 工具' }, { name: 'tool_b' }] },
        ])
        expect(typeof result.probedAt).toBe('number')
    })
})
