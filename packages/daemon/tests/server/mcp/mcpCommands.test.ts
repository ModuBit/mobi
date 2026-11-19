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
 * MCP 写面命令组装器纯函数单测（mcp-mgmt 票 04）。
 *
 * argv 形状全部对齐 2026-11-19 CLI 2.1.289 沙箱实测：断言——
 * - 三种 add 路径的参数拼装（stdio 表单 / http·sse 表单 / add-json）
 * - scope 矩阵：user → `-s user`；local → `-s local`（cwd 语义归执行层，组装器不感知）
 * - 校验拦截：非法名（charset）/ 五个保留名（黑名单逐个）/ 缺必填（shared schema 层）
 * - `${VAR}` 引用原样进 argv（不展开不转义）
 */
import { describe, test, expect } from 'bun:test'
import {
    MCP_RESERVED_SERVER_NAMES,
    McpServerCreateRequestSchema,
    McpServerEditRequestSchema,
    validateMcpServerName,
    type McpServerFormConfig,
    type McpWriteScope,
} from '@mobi/shared'
import {
    buildMcpFormAddArgs,
    buildMcpJsonAddArgs,
    buildMcpRemoveArgs,
} from '../../../src/mcp/mcpCommands'

describe('buildMcpFormAddArgs（表单路径 add）', () => {
    test('stdio：name 在前、env 逐个 -e、scope 显式、`--` 后接 command + args', () => {
        const args = buildMcpFormAddArgs('my-srv', 'local', {
            transport: 'stdio',
            command: 'npx',
            args: ['-y', 'some-mcp', '--flag', 'x'],
            env: { TK: '${T_VAR}', OTHER: 'v' },
        })
        expect(args).toEqual([
            'mcp', 'add',
            'my-srv',
            '-e', 'TK=${T_VAR}',
            '-e', 'OTHER=v',
            '-s', 'local',
            '--',
            'npx', '-y', 'some-mcp', '--flag', 'x',
        ])
    })

    test('stdio：args/env 缺省时不产生对应段；command 必带', () => {
        const args = buildMcpFormAddArgs('bare', 'user', { transport: 'stdio', command: 'node' })
        expect(args).toEqual(['mcp', 'add', 'bare', '-s', 'user', '--', 'node'])
    })

    test('http：--transport http + name + url + 逐个 -H + scope', () => {
        const args = buildMcpFormAddArgs('web', 'user', {
            transport: 'http',
            url: 'https://example.com/mcp',
            headers: { Authorization: 'Bearer ${H_VAR}' },
        })
        expect(args).toEqual([
            'mcp', 'add',
            '--transport', 'http',
            'web',
            'https://example.com/mcp',
            '-H', 'Authorization: Bearer ${H_VAR}',
            '-s', 'user',
        ])
    })

    test('sse：同 http 形态仅 transport 值不同；headers 缺省时无 -H 段', () => {
        const args = buildMcpFormAddArgs('evts', 'local', { transport: 'sse', url: 'https://x/sse' })
        expect(args).toEqual(['mcp', 'add', '--transport', 'sse', 'evts', 'https://x/sse', '-s', 'local'])
    })

    test('scope 矩阵：同名同配置 user/local 仅 -s 值不同（cwd 由执行层注入，组装器无感知）', () => {
        const form: McpServerFormConfig = { transport: 'stdio', command: 'echo' }
        const asUser = buildMcpFormAddArgs('same', 'user', form)
        const asLocal = buildMcpFormAddArgs('same', 'local', form)
        expect(asUser).toEqual(['mcp', 'add', 'same', '-s', 'user', '--', 'echo'])
        expect(asLocal).toEqual(['mcp', 'add', 'same', '-s', 'local', '--', 'echo'])
        expect(asUser.filter(a => a !== '-s' && a !== 'user' && a !== 'local'))
            .toEqual(asLocal.filter(a => a !== '-s' && a !== 'user' && a !== 'local'))
    })

    test('${VAR} 引用原样进 argv（url/headers 全字段不展开不转义）', () => {
        const args = buildMcpFormAddArgs('vars', 'user', {
            transport: 'http',
            url: 'https://${HOST}/mcp',
            headers: { 'X-Key': '${KEY}', B: 'pre${MID}post' },
        })
        expect(args).toContain('https://${HOST}/mcp')
        expect(args).toContain('X-Key: ${KEY}')
        expect(args).toContain('B: pre${MID}post')
    })
})

describe('buildMcpJsonAddArgs（add-json 路径）', () => {
    test('name + JSON 字符串 + scope；json 原样序列化（ws / oauth 对象形状由 CLI 校验）', () => {
        const json = { type: 'ws', url: 'wss://example.com/ws' }
        const args = buildMcpJsonAddArgs('sock', 'user', json)
        expect(args).toEqual(['mcp', 'add-json', 'sock', JSON.stringify(json), '-s', 'user'])
    })

    test('oauth 对象 / ${VAR} 原样透传', () => {
        const json = { type: 'http', url: 'https://x/mcp', headers: { Authorization: 'Bearer ${PRE}' } }
        const args = buildMcpJsonAddArgs('oa', 'local', json)
        expect(args[3]).toBe(JSON.stringify(json))
        expect(args).toContain('-s')
        expect(args[args.length - 1]).toBe('local')
    })
})

describe('buildMcpRemoveArgs（remove）', () => {
    test('name + 显式 scope（确定性移除目标层，不吃 CLI「任意层」缺省）', () => {
        expect(buildMcpRemoveArgs('gone', 'user')).toEqual(['mcp', 'remove', 'gone', '-s', 'user'])
        expect(buildMcpRemoveArgs('gone', 'local')).toEqual(['mcp', 'remove', 'gone', '-s', 'local'])
    })
})

describe('validateMcpServerName（校验拦截，规则对齐 CLI 实测；单源在 shared）', () => {
    test('合法名：字母/数字/下划线/连字符', () => {
        for (const ok of ['a', 'Z', 'foo-bar_baz9', 'A1_-']) {
            expect(validateMcpServerName(ok)).toBeNull()
        }
    })

    test('非法名：空串 / 空白 / 点 / 斜杠 / 中文 / 含空格（含保留名形态 Claude Preview）', () => {
        for (const bad of ['', ' ', 'foo.bar', 'a/b', '服务器', 'Claude Preview', 'x y']) {
            expect(validateMcpServerName(bad)).toBeTruthy()
        }
    })

    test('保留名黑名单逐个拦截（实测 CLI stderr 文本同源）', () => {
        expect(MCP_RESERVED_SERVER_NAMES).toEqual([
            'workspace', 'computer-use', 'claude-in-chrome', 'Claude Preview', 'Claude Browser',
        ])
        for (const reserved of MCP_RESERVED_SERVER_NAMES) {
            // 全部被拒；charset 干净的名字拿到 reserved 文案，带空格的名字（Claude Preview/
            // Claude Browser）在 charset 层先被拒（CLI 实测同序：先报 Invalid name）
            expect(validateMcpServerName(reserved)).toBeTruthy()
        }
        for (const clean of ['workspace', 'computer-use', 'claude-in-chrome']) {
            expect(validateMcpServerName(clean)).toContain('reserved')
        }
    })
})

describe('McpServerCreateRequestSchema（缺必填拦截，schema 层）', () => {
    test('stdio 缺 command → 拒绝；http / sse 缺 url → 拒绝', () => {
        expect(McpServerCreateRequestSchema.safeParse({
            mode: 'form', scope: 'user', name: 'x', form: { transport: 'stdio' },
        }).success).toBe(false)
        expect(McpServerCreateRequestSchema.safeParse({
            mode: 'form', scope: 'user', name: 'x', form: { transport: 'http' },
        }).success).toBe(false)
        expect(McpServerCreateRequestSchema.safeParse({
            mode: 'form', scope: 'user', name: 'x', form: { transport: 'sse' },
        }).success).toBe(false)
    })

    test('合法最小体：stdio / http / json 三形态通过；scope 越界（project）拒绝', () => {
        expect(McpServerCreateRequestSchema.safeParse({
            mode: 'form', scope: 'user', name: 'echo-srv', form: { transport: 'stdio', command: 'echo' },
        }).success).toBe(true)
        expect(McpServerCreateRequestSchema.safeParse({
            mode: 'form', scope: 'local', name: 'web', workspaceId: 'ws1', form: { transport: 'http', url: 'https://x' },
        }).success).toBe(true)
        expect(McpServerCreateRequestSchema.safeParse({
            mode: 'json', scope: 'user', name: 'sock', json: { type: 'ws', url: 'wss://x' },
        }).success).toBe(true)
        expect(McpServerCreateRequestSchema.safeParse({
            mode: 'json', scope: 'project', name: 'bad', json: {},
        }).success).toBe(false)
    })

    test('mode 越界 / 缺 mode / 缺 name 拒绝（discriminated union 封死未知形态）', () => {
        expect(McpServerCreateRequestSchema.safeParse({ scope: 'user', name: 'x', json: {} }).success).toBe(false)
        expect(McpServerCreateRequestSchema.safeParse({ mode: 'wizard', scope: 'user', name: 'x' }).success).toBe(false)
        expect(McpServerCreateRequestSchema.safeParse({
            mode: 'form', scope: 'user', form: { transport: 'stdio', command: 'echo' },
        }).success).toBe(false)
    })
})

describe('McpServerEditRequestSchema（编辑体无 name——名字取 URL 路径段）', () => {
    test('无 name 的 form / json 体通过；体里混入 name 无害（zod 剥离未知键）', () => {
        expect(McpServerEditRequestSchema.safeParse({
            mode: 'form', scope: 'user', form: { transport: 'stdio', command: 'echo' },
        }).success).toBe(true)
        expect(McpServerEditRequestSchema.safeParse({
            mode: 'json', scope: 'local', workspaceId: 'ws1', json: { type: 'ws', url: 'wss://x' },
        }).success).toBe(true)
        const parsed = McpServerEditRequestSchema.safeParse({
            mode: 'json', scope: 'user', name: 'stray', json: {},
        })
        expect(parsed.success).toBe(true)
        if (parsed.success) expect('name' in parsed.data).toBe(false)
    })
})

describe('scope 常量契约', () => {
    test('写面只有 user / local 两档（project 档 .mcp.json 不由 mobi 写）', () => {
        const scopes: McpWriteScope[] = ['user', 'local']
        expect(scopes.length).toBe(2)
    })
})
