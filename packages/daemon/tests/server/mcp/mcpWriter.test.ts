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
 * MCP 写面 CLI 执行层单测（mcp-mgmt 票 04）：spawn 注入 fake，零真进程。
 *
 * 断言——
 * - 成功路径：argv/cwd/exe 正确传入 runner，结果 ok
 * - stderr 失败透传：exit≠0 时 stderr 文本进 message（CLI 实测：失败消息走 stderr
 *   + exit 1，成功消息走 stdout——透传让用户看到与终端一致的错误）
 * - cwd 语义：local scope 把 workspace cwd 传给 runner；user scope cwd=undefined
 * - edit 编排：remove → re-add 两步顺序执行；remove 失败短路（不 re-add）；
 *   re-add 失败如实上报「已删除」的部分状态；新配置非法时校验先于 remove（fail-fast，
 *   避免删了才发现装不回去）
 * - exe 解析：注入路径优先；undefined 回退裸 `claude`（PATH 兜底）
 */
import { describe, test, expect } from 'bun:test'
import type { McpServerFormConfig, McpWriteScope } from '@mobi/shared'
import {
    addMcpServer,
    editMcpServer,
    removeMcpServer,
    type McpCliRunner,
    type McpServerWriteInput,
    type McpWriteDeps,
} from '../../../src/mcp/mcpWriter'

/** 一次 spawn 调用的记录（断言 exe/argv/cwd 用） */
interface FakeCall {
    exe: string
    args: string[]
    cwd: string | undefined
}

/** 按脚本逐次返回的 fake runner（脚本耗尽后仍被调用即失败） */
function fakeRunner(
    script: Array<{ exitCode: number; stdout?: string; stderr?: string }>,
): { runner: McpCliRunner; calls: FakeCall[] } {
    const calls: FakeCall[] = []
    const runner: McpCliRunner = async (exe, args, cwd) => {
        calls.push({ exe, args, cwd })
        const next = script.shift()
        if (!next) throw new Error(`unexpected spawn #${calls.length}: ${args.join(' ')}`)
        return { exitCode: next.exitCode, stdout: next.stdout ?? '', stderr: next.stderr ?? '' }
    }
    return { runner, calls }
}

function depsWith(runner: McpCliRunner, exe: string | undefined = '/resolved/claude'): McpWriteDeps {
    return { cliRunner: runner, claudeExecutablePath: async () => exe }
}

const STDIO_FORM: McpServerFormConfig = {
    transport: 'stdio',
    command: 'npx',
    args: ['-y', 'm'],
    env: { K: '${V}' },
}

function stdioLocal(cwd = '/ws/dir'): McpServerWriteInput {
    return { name: 'my-srv', scope: 'local', cwd, form: STDIO_FORM }
}

describe('addMcpServer', () => {
    test('成功：exe/argv/cwd 传入 runner（local scope cwd = workspace 目录）', async () => {
        const { runner, calls } = fakeRunner([{ exitCode: 0, stdout: 'Added stdio MCP server' }])
        const outcome = await addMcpServer(depsWith(runner), stdioLocal())
        expect(outcome).toEqual({ ok: true })
        expect(calls).toHaveLength(1)
        expect(calls[0].exe).toBe('/resolved/claude')
        expect(calls[0].cwd).toBe('/ws/dir')
        expect(calls[0].args[0]).toBe('mcp')
        expect(calls[0].args[1]).toBe('add')
        expect(calls[0].args).toContain('my-srv')
    })

    test('user scope：cwd 传 undefined（落盘与执行目录无关），-s user', async () => {
        const { runner, calls } = fakeRunner([{ exitCode: 0 }])
        await addMcpServer(depsWith(runner), { name: 'my-srv', scope: 'user', form: STDIO_FORM })
        expect(calls[0].cwd).toBeUndefined()
        const s = calls[0].args.indexOf('-s')
        expect(calls[0].args[s + 1]).toBe('user')
    })

    test('json 路径（add-json）：ws / oauth 对象走 JSON 通道', async () => {
        const { runner, calls } = fakeRunner([{ exitCode: 0 }])
        const json = { type: 'ws', url: 'wss://example.com/ws' }
        const outcome = await addMcpServer(depsWith(runner), { name: 'sock', scope: 'user', json })
        expect(outcome).toEqual({ ok: true })
        expect(calls[0].args[1]).toBe('add-json')
        expect(calls[0].args[3]).toBe(JSON.stringify(json))
    })

    test('exe 解析回退：claudeExecutablePath 返回 undefined → 裸 claude（PATH 兜底）', async () => {
        const { runner, calls } = fakeRunner([{ exitCode: 0 }])
        // 显式 undefined（绕开 depsWith 的缺省参数）→ 生产路径走 getClaudeExecutablePath 语义
        await addMcpServer({ cliRunner: runner, claudeExecutablePath: async () => undefined }, stdioLocal())
        expect(calls[0].exe).toBe('claude')
    })

    test('保留名拦截：step=validate + CLI 同源文案，零 spawn', async () => {
        const { runner, calls } = fakeRunner([])
        const outcome = await addMcpServer(depsWith(runner), {
            name: 'workspace', scope: 'user', form: STDIO_FORM,
        })
        expect(outcome).toEqual({
            ok: false,
            step: 'validate',
            message: 'Cannot add MCP server "workspace": this name is reserved.',
        })
        expect(calls).toHaveLength(0)
    })

    test('非法名拦截：step=validate + CLI 同源文案，零 spawn', async () => {
        const { runner, calls } = fakeRunner([])
        const outcome = await addMcpServer(depsWith(runner), {
            name: 'bad.name', scope: 'user', form: STDIO_FORM,
        })
        expect(outcome.ok).toBe(false)
        if (!outcome.ok) {
            expect(outcome.step).toBe('validate')
            expect(outcome.message).toContain('letters, numbers, hyphens, and underscores')
        }
        expect(calls).toHaveLength(0)
    })

    test('form 深校验（shared schema 单源）：http 缺 url → validate 拦截 + 面向用户文案，零 spawn', async () => {
        const { runner, calls } = fakeRunner([])
        const outcome = await addMcpServer(depsWith(runner), {
            name: 'srv-b', scope: 'user', form: { transport: 'http', url: '' },
        })
        expect(outcome.ok).toBe(false)
        if (!outcome.ok) {
            expect(outcome.step).toBe('validate')
            expect(outcome.message).toBe('http server requires a url.')
        }
        expect(calls).toHaveLength(0)
    })

    test('CLI stderr 失败透传：exit≠0 → step=add，message 含 stderr 原文', async () => {
        const { runner } = fakeRunner([{ exitCode: 1, stderr: 'No MCP server named "x" in local scope' }])
        const outcome = await addMcpServer(depsWith(runner), stdioLocal())
        expect(outcome).toEqual({
            ok: false,
            step: 'add',
            message: 'No MCP server named "x" in local scope',
        })
    })

    test('CLI 失败但 stderr 为空：message 回退 stdout（永不为空）', async () => {
        const { runner } = fakeRunner([{ exitCode: 2, stdout: 'something odd' }])
        const outcome = await addMcpServer(depsWith(runner), stdioLocal())
        expect(outcome.ok).toBe(false)
        if (!outcome.ok) expect(outcome.message).toBe('something odd')
    })

    test('runner 抛异常（spawn 失败）：step=add，message 含异常文本', async () => {
        const runner: McpCliRunner = async () => {
            throw new Error('Executable not found')
        }
        const outcome = await addMcpServer(depsWith(runner), stdioLocal())
        expect(outcome).toEqual({ ok: false, step: 'add', message: 'Executable not found' })
    })
})

describe('removeMcpServer', () => {
    test('成功：remove argv + scope 透传 + cwd 语义', async () => {
        const { runner, calls } = fakeRunner([{ exitCode: 0 }])
        const outcome = await removeMcpServer(depsWith(runner), { name: 'gone', scope: 'local', cwd: '/ws/dir' })
        expect(outcome).toEqual({ ok: true })
        expect(calls[0].args).toEqual(['mcp', 'remove', 'gone', '-s', 'local'])
        expect(calls[0].cwd).toBe('/ws/dir')
    })

    test('CLI 失败透传：step=remove + stderr 原文（含 not-found 的如实失败）', async () => {
        const { runner } = fakeRunner([{ exitCode: 1, stderr: 'No MCP server named "gone" in local scope' }])
        const outcome = await removeMcpServer(depsWith(runner), { name: 'gone', scope: 'user' })
        expect(outcome).toEqual({
            ok: false,
            step: 'remove',
            message: 'No MCP server named "gone" in local scope',
        })
    })
})

describe('editMcpServer（remove + re-add 编排）', () => {
    test('成功：先 remove 后 add，两步同 exe 同 cwd、同名', async () => {
        const { runner, calls } = fakeRunner([
            { exitCode: 0, stdout: 'Removed MCP server' },
            { exitCode: 0, stdout: 'Added stdio MCP server' },
        ])
        const outcome = await editMcpServer(depsWith(runner), stdioLocal())
        expect(outcome).toEqual({ ok: true })
        expect(calls).toHaveLength(2)
        expect(calls[0].args).toEqual(['mcp', 'remove', 'my-srv', '-s', 'local'])
        expect(calls[1].args[0]).toBe('mcp')
        expect(calls[1].args[1]).toBe('add')
        expect(calls[1].args).toContain('my-srv')
        expect(calls[0].cwd).toBe('/ws/dir')
        expect(calls[1].cwd).toBe('/ws/dir')
    })

    test('remove 失败短路：step=remove + stderr 原文，不执行 re-add', async () => {
        const { runner, calls } = fakeRunner([{ exitCode: 1, stderr: 'No MCP server named "my-srv" in local scope' }])
        const outcome = await editMcpServer(depsWith(runner), stdioLocal())
        expect(outcome).toEqual({
            ok: false,
            step: 'remove',
            message: 'No MCP server named "my-srv" in local scope',
        })
        expect(calls).toHaveLength(1)
    })

    test('re-add 失败：step=add，message 如实交代 remove 已生效的部分状态', async () => {
        const { runner } = fakeRunner([
            { exitCode: 0, stdout: 'Removed MCP server' },
            { exitCode: 1, stderr: 'Invalid configuration: : Invalid input' },
        ])
        const outcome = await editMcpServer(depsWith(runner), stdioLocal())
        expect(outcome.ok).toBe(false)
        if (!outcome.ok) {
            expect(outcome.step).toBe('add')
            expect(outcome.message).toContain('removed')
            expect(outcome.message).toContain('Invalid configuration: : Invalid input')
        }
    })

    test('新配置非法（stdio 缺 command）：校验先于 remove（fail-fast，零 spawn——删了装不回去最劣）', async () => {
        const { runner, calls } = fakeRunner([])
        const outcome = await editMcpServer(depsWith(runner), {
            name: 'srv-a', scope: 'user', form: { transport: 'stdio', command: '' },
        })
        expect(outcome.ok).toBe(false)
        if (!outcome.ok) {
            expect(outcome.step).toBe('validate')
            expect(outcome.message).toContain('command')
        }
        expect(calls).toHaveLength(0)
    })

    test('form 传输类型越界（ws 形态直调 writer）：shared schema 单源拦截（此前手写深校验会放行），零 spawn', async () => {
        const { runner, calls } = fakeRunner([])
        const outcome = await editMcpServer(depsWith(runner), {
            name: 'srv-c', scope: 'user', form: { transport: 'ws' } as unknown as McpServerFormConfig,
        })
        expect(outcome.ok).toBe(false)
        if (!outcome.ok) {
            expect(outcome.step).toBe('validate')
            expect(outcome.message).toContain('Invalid form config')
        }
        expect(calls).toHaveLength(0)
    })

    test('scope 值域防御：未知 scope 拒绝组装（validate 层兜底，防路由外直调）', async () => {
        const { runner, calls } = fakeRunner([])
        const outcome = await addMcpServer(depsWith(runner), {
            name: 'x', scope: 'project' as unknown as McpWriteScope, form: STDIO_FORM,
        })
        expect(outcome.ok).toBe(false)
        if (!outcome.ok) expect(outcome.step).toBe('validate')
        expect(calls).toHaveLength(0)
    })
})
