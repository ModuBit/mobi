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
 * MCP 读面扫描器纯函数核心单测（mcp-mgmt 票 01）。
 *
 * 输入全部为已解析的配置源对象（fs 侧读取由路由集成测试覆盖），断言：
 * - 同名裁决 local > project > user + 冲突标记
 * - 批准态归并（2026-11-19 真机沙箱实锤语义：任一层 disabled 即 rejected，
 *   enabled 需「未被任何层禁 + 任一层启用」——CLI 实测 user-disabled 压 local-enabled
 *   与 local-disabled 压 user-enabled 双向成立）
 * - 传输类型识别与损坏条目隐藏
 * - ${VAR} 原样透传（不展开）
 * - 系统名单行（mobi-core / mobi-apps）合成
 */
import { describe, test, expect } from 'bun:test'
import type { McpServerInfo } from '@mobi/shared'
import {
    detectMcpTransport,
    listMcpServers,
    resolveApprovalState,
    resolveEffectiveServers,
} from '../../../src/mcp/mcpScanner'
import { MOBI_SYSTEM_MCP_SERVERS } from '@mobi/shared'
import type { McpApprovalLayer, McpConfigSources } from '../../../src/mcp/mcpScanner'

/** 便捷构造配置源（缺省全空） */
function sources(overrides: Partial<McpConfigSources> = {}): McpConfigSources {
    return {
        user: {},
        local: {},
        project: {},
        approvalLayers: [],
        ...overrides,
    }
}

/** 便捷构造批准层（无 layer 标识字段——层语义在调用实参位置可读） */
function layer(enabled: string[] = [], disabled: string[] = []): McpApprovalLayer {
    return { enabled, disabled }
}

function byName(servers: McpServerInfo[], name: string): McpServerInfo | undefined {
    return servers.find(s => s.name === name)
}

describe('resolveEffectiveServers（同名裁决）', () => {
    test('继承属性不算更高优先级的定义', () => {
        expect(resolveEffectiveServers(sources({ user: JSON.parse('{"constructor":{"command":"x"},"__proto__":{"command":"y"}}') }))).toEqual([
            { name: 'constructor', scope: 'user', config: { command: 'x' }, conflictScopes: [] },
            { name: '__proto__', scope: 'user', config: { command: 'y' }, conflictScopes: [] },
        ])
    })
    test('三档同名：local 胜，生效 config 取 local，冲突标记含 project+user（优先级序）', () => {
        const resolved = resolveEffectiveServers(sources({
            user: { shared: { command: 'user-cmd' } },
            project: { shared: { command: 'project-cmd' } },
            local: { shared: { command: 'local-cmd' } },
        }))
        expect(resolved).toHaveLength(1)
        expect(resolved[0]).toMatchObject({
            name: 'shared',
            scope: 'local',
            config: { command: 'local-cmd' },
            conflictScopes: ['project', 'user'],
        })
    })

    test('project + user 同名：project 胜，冲突标记只剩 user', () => {
        const resolved = resolveEffectiveServers(sources({
            user: { shared: { command: 'user-cmd' } },
            project: { shared: { command: 'project-cmd' } },
        }))
        expect(resolved[0]).toMatchObject({ scope: 'project', conflictScopes: ['user'] })
    })

    test('仅 user 定义：无冲突标记', () => {
        const resolved = resolveEffectiveServers(sources({ user: { solo: { command: 'x' } } }))
        expect(resolved[0]).toMatchObject({ scope: 'user', conflictScopes: [] })
    })

    test('不同名各自成行；空名条目跳过（损坏）', () => {
        const resolved = resolveEffectiveServers(sources({
            user: { a: { command: 'a' }, b: { command: 'b' } },
            local: { c: { command: 'c' }, '': { command: 'unnamed' } },
        }))
        expect(resolved.map(r => r.name).sort()).toEqual(['a', 'b', 'c'])
    })
})

describe('resolveApprovalState（批准态归并，真机沙箱实锤语义）', () => {
    test('无任何层提及 → pending', () => {
        expect(resolveApprovalState('x', [layer()])).toBe('pending')
    })

    test('任一层启用且无禁用 → approved', () => {
        expect(resolveApprovalState('x', [layer(['x'])])).toBe('approved')
        expect(resolveApprovalState('x', [layer(), layer([], []), layer(['x'])])).toBe('approved')
    })

    test('跨层双向：disabled 压 enabled（user 禁压 local 启 / local 禁压 user 启）', () => {
        expect(resolveApprovalState('x', [layer([], ['x']), layer(['x'])])).toBe('rejected')
        expect(resolveApprovalState('x', [layer(['x']), layer([], ['x'])])).toBe('rejected')
    })

    test('同层既启又禁 → rejected（禁用恒胜）', () => {
        expect(resolveApprovalState('x', [layer(['x'], ['x'])])).toBe('rejected')
    })

    test('managed 层同样参与归并（最高层语义同权）', () => {
        expect(resolveApprovalState('x', [layer(['x'])])).toBe('approved')
        expect(resolveApprovalState('x', [layer([], ['x']), layer(['x'])])).toBe('rejected')
    })
})

describe('detectMcpTransport（传输类型识别）', () => {
    test('显式 type：stdio / http / sse / ws 原样识别', () => {
        expect(detectMcpTransport({ type: 'stdio', command: 'x' })).toBe('stdio')
        expect(detectMcpTransport({ type: 'http', url: 'https://x' })).toBe('http')
        expect(detectMcpTransport({ type: 'sse', url: 'https://x' })).toBe('sse')
        expect(detectMcpTransport({ type: 'ws', url: 'wss://x' })).toBe('ws')
    })

    test('type 缺省：有 command → stdio（CC 缺省语义）；仅 url → http（老格式兜底）', () => {
        expect(detectMcpTransport({ command: 'npx', args: ['-y', 'x'] })).toBe('stdio')
        expect(detectMcpTransport({ url: 'https://x' })).toBe('http')
    })

    test('无法识别（无 command/url/type）→ null（损坏条目，扫描层隐藏）', () => {
        expect(detectMcpTransport({})).toBeNull()
        expect(detectMcpTransport({ type: 'bogus', note: 'no endpoint' })).toBeNull()
    })
})

describe('listMcpServers（完整清单合成）', () => {
    test('行字段完整：scope / transport / config 原样 / 批准态仅 project 行 / 冲突标记', () => {
        const servers = listMcpServers(sources({
            user: { web: { type: 'http', url: 'https://example.com/mcp' } },
            local: { localOnly: { command: 'echo' }, proj: { command: 'from-local' } },
            project: { proj: { command: 'from-project' } },
            approvalLayers: [layer([], []), layer(['proj'])],
        }))

        const web = byName(servers, 'web')!
        expect(web).toMatchObject({
            scope: 'user',
            transport: 'http',
            config: { type: 'http', url: 'https://example.com/mcp' },
            approval: null,
            conflictScopes: [],
        })

        // 生效层 local（同名遮蔽 project）→ 批准态不适用（null）；project 定义进冲突标记
        const proj = byName(servers, 'proj')!
        expect(proj).toMatchObject({
            scope: 'local',
            transport: 'stdio',
            config: { command: 'from-local' },
            approval: null,
            conflictScopes: ['project'],
        })

        // project 生效行：批准态来自 settings 层归并
        const localOnly = byName(servers, 'localOnly')!
        expect(localOnly.approval).toBeNull()

        const projApproved = servers.find(s => s.name === 'proj' && s.scope === 'project')
        expect(projApproved).toBeUndefined() // project 定义被 local 遮蔽，单行呈现
    })

    test('${VAR} 环境变量引用原样透传（不展开，对齐 CLI 防泄露语义）', () => {
        const servers = listMcpServers(sources({
            user: { gh: { command: 'npx', args: ['-y', 'gh-mcp'], env: { TOKEN: '${GITHUB_TOKEN}', BASE: 'https://${HOST}/x' } } },
        }))
        expect(byName(servers, 'gh')!.config).toEqual({
            command: 'npx',
            args: ['-y', 'gh-mcp'],
            env: { TOKEN: '${GITHUB_TOKEN}', BASE: 'https://${HOST}/x' },
        })
    })

    test('损坏条目隐藏（无 command/url/type）；行按名排序', () => {
        const servers = listMcpServers(sources({
            user: { zeta: { command: 'z' }, corrupt: { note: 'no endpoint' }, alpha: { command: 'a' } },
        }))
        expect(byName(servers, 'corrupt')).toBeUndefined()
        const scanned = servers.filter(s => s.scope !== 'system')
        expect(scanned.map(s => s.name)).toEqual(['alpha', 'zeta'])
    })

    test('系统名单恒在（两视角通用）：scope=system / transport=sdk / 只读标记 / 一句话职责', () => {
        const servers = listMcpServers(sources())
        const systemRows = servers.filter(s => s.scope === 'system')
        expect(systemRows.map(s => s.name)).toEqual(MOBI_SYSTEM_MCP_SERVERS.map(s => s.name))
        for (const row of systemRows) {
            expect(row.scope).toBe('system')
            expect(row.transport).toBe('sdk')
            expect(row.approval).toBeNull()
            expect(row.conflictScopes).toEqual([])
            expect(row.description).toBeTruthy()
        }
    })

    test('扫描行不带 description（系统行专属）；关键键齐全', () => {
        const servers = listMcpServers(sources({ user: { a: { command: 'a' } } }))
        const row = byName(servers, 'a')!
        expect('description' in row).toBe(false)
        expect(Object.keys(row).sort()).toEqual(
            ['approval', 'config', 'conflictScopes', 'name', 'scope', 'transport'],
        )
    })
})
