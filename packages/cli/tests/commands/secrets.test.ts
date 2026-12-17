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

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSecretsAcquire, runSecretsCommand, type SecretsAcquire, type SecretsResolver } from '@/commands/secrets'
import { createSecretRedactor } from '@/commands/secretsRedaction'

const canary = '假值\n.(sample)*💡'
const defaultRefs = 'SECRET=mobi-secret://example\n'

function ready(values: Record<string, string>) {
    return { status: 'ready', values: new Map(Object.entries(values)) } as const
}

describe('secrets run', () => {
    let cwd: string
    let stdout: Buffer[]
    let stderr: Buffer[]

    beforeEach(async () => {
        cwd = await mkdtemp(join(tmpdir(), 'mobi-secrets-cli-'))
        stdout = []
        stderr = []
        await writeFile(join(cwd, 'custom.refs'), defaultRefs)
    })

    afterEach(async () => {
        await rm(cwd, { recursive: true, force: true })
    })

    function options(acquire: SecretsAcquire = async () => ready({ example: canary })) {
        return {
            cwd, acquire, env: { KEEP: 'inherited', SECRET: 'stale', BUN_INSPECT: 'invalid' },
            stdout: (bytes: Uint8Array) => { stdout.push(Buffer.from(bytes)) },
            stderr: (bytes: Uint8Array) => { stderr.push(Buffer.from(bytes)) },
        }
    }

    function argv(script: string, ...args: string[]) {
        return ['run', '--env-file', 'custom.refs', '--', process.execPath, '-e', script, ...args]
    }

    it('从指定 cwd 读引用文件，单批去重，按原 argv 启动且只修改目标环境', async () => {
        const refs = ' # 映射文件\r\n SECRET = mobi-secret://example \r\n ALIAS=mobi-secret://example\r\nALT=mobi-secret://other\r\n'
        await writeFile(join(cwd, 'custom.refs'), refs)
        await writeFile(join(cwd, 'cwd-marker'), 'in requested cwd')
        const acquire = vi.fn<SecretsResolver>(async () => ready({ example: canary, other: 'alternate' }))
        const config = options(acquire)
        const parentSecret = process.env.SECRET
        const script = `
            const fs = require('node:fs');
            if (fs.readFileSync('cwd-marker', 'utf8') !== 'in requested cwd') process.exit(11);
            if (process.env.KEEP !== 'inherited' || process.env.BUN_INSPECT !== undefined) process.exit(12);
            if (process.env.SECRET === 'stale' || process.env.SECRET !== process.env.ALIAS || process.env.ALT !== 'alternate') process.exit(13);
            if (process.argv.at(-1) !== '$(touch unwanted); * --version') process.exit(14);
            process.stdout.write('before:' + process.env.SECRET + ' after');
            process.stderr.write('stderr:' + process.env.ALIAS);
            process.exitCode = 37;
        `
        expect(await runSecretsCommand(argv(script, '$(touch unwanted); * --version'), config)).toEqual({ status: 'exited', code: 37, signal: null })
        expect(acquire).toHaveBeenCalledExactlyOnceWith({ names: ['example', 'other'], signal: expect.any(AbortSignal) })
        expect(Buffer.concat(stdout).toString()).toBe('before:[REDACTED] after')
        expect(Buffer.concat(stderr).toString()).toBe('stderr:[REDACTED]')
        expect(process.env.SECRET).toBe(parentSecret)
        expect(config.env.SECRET).toBe('stale')
        expect(await readFile(join(cwd, 'custom.refs'), 'utf8')).toBe(refs)
        await expect(readFile(join(cwd, 'unwanted'))).rejects.toMatchObject({ code: 'ENOENT' })
    })

    it.each([
        ['常量', 'SECRET=do-not-print-file-content'],
        ['Shell 命令替换', 'SECRET=$(touch unwanted)'],
        ['多余语句', 'SECRET=mobi-secret://example; touch unwanted'],
        ['export', 'export SECRET=mobi-secret://example'],
        ['重复变量', 'SECRET=mobi-secret://example\nSECRET=mobi-secret://other'],
        ['非环境变量名', 'BAD-NAME=mobi-secret://example'],
        ['URL 组件', 'SECRET=mobi-secret://example?query'],
        ['不规范引用名', 'SECRET=mobi-secret://EXample'],
        ['空映射', '# comment\n'],
        ['NUL', 'SECRET=mobi-secret://example\0'],
    ])('拒绝%s，不读取值也不回显文件行', async (_label, contents) => {
        await writeFile(join(cwd, 'custom.refs'), contents)
        const acquire = vi.fn<SecretsResolver>(async () => ready({ example: canary }))
        const result = await runSecretsCommand(argv('process.stdout.write("ran")'), options(acquire))
        expect(result).toMatchObject({ status: 'error', reason: 'invalid_refs' })
        expect(JSON.stringify(result)).not.toContain(contents)
        expect(acquire).not.toHaveBeenCalled()
        expect(stdout).toHaveLength(0)
    })

    it('拒绝非 UTF-8、超限文件和非普通文件后不请求值', async () => {
        const acquire = vi.fn<SecretsResolver>()
        for (const content of [Buffer.of(0xff), Buffer.alloc(64 * 1024 + 1, 0x20)]) {
            await writeFile(join(cwd, 'custom.refs'), content)
            expect(await runSecretsCommand(argv(''), options(acquire))).toMatchObject({ status: 'error', reason: 'invalid_refs' })
        }
        const directoryArgs = ['run', '--env-file', '.', '--', process.execPath, '-e', '']
        expect(await runSecretsCommand(directoryArgs, options(acquire))).toMatchObject({ status: 'error', reason: 'invalid_refs' })
        expect(acquire).not.toHaveBeenCalled()
    })

    it.each([
        [],
        ['run', '--env-file', 'custom.refs', '--'],
        ['run', '--env-file', 'custom.refs', 'anything'],
        ['run', '--env-file', 'custom.refs', '--env-file', 'duplicate', '--', 'anything'],
    ])('拒绝缺少参数或分隔符的调用 %#', async (...args) => {
        const acquire = vi.fn<SecretsResolver>()
        expect(await runSecretsCommand(args, options(acquire))).toMatchObject({ status: 'error', reason: 'usage' })
        expect(acquire).not.toHaveBeenCalled()
    })

    it('缺值、越权、异常、部分或多余回执均不启动，不回退到旧环境值', async () => {
        await writeFile(join(cwd, 'custom.refs'), `${defaultRefs}ALT=mobi-secret://other\n`)
        const script = 'require("node:fs").writeFileSync("ran", "yes")'
        const scenarios: [SecretsResolver, string][] = [
            [async () => ({ status: 'unavailable', name: 'other' }), 'unavailable'],
            [async () => ({ status: 'unavailable', name: canary }), 'acquire_failed'],
            [async () => ({ status: 'denied' }), 'denied'],
            [async () => { throw new Error(canary) }, 'acquire_failed'],
            [async () => ready({ example: canary }), 'acquire_failed'],
            [async () => ready({ example: canary, other: 'ok', extra: 'unexpected' }), 'acquire_failed'],
            [async () => ready({ example: canary, other: 'bad\0value' }), 'acquire_failed'],
            [async () => ready({ example: canary, other: '\ud800' }), 'acquire_failed'],
        ]
        for (const [acquire, reason] of scenarios) {
            const result = await runSecretsCommand(argv(script), options(acquire))
            expect(result).toMatchObject({ status: 'error', reason })
            expect(JSON.stringify(result)).not.toContain('假值')
            if (reason === 'unavailable') expect(result).toMatchObject({ name: 'other' })
        }
        await expect(readFile(join(cwd, 'ran'))).rejects.toMatchObject({ code: 'ENOENT' })
    })

    it('取值超时会取消传输；即使取值稍后成功也不会启动目标', async () => {
        let transportSignal: AbortSignal | undefined
        let deliver: ((value: ReturnType<typeof ready>) => void) | undefined
        const acquire: SecretsResolver = ({ signal }) => new Promise(resolve => {
            transportSignal = signal
            deliver = resolve
        })
        const result = await runSecretsCommand(argv('process.stdout.write("ran")'), { ...options(acquire), acquireTimeoutMs: 20 })
        expect(result).toMatchObject({ status: 'error', reason: 'timed_out' })
        expect(transportSignal?.aborted).toBe(true)
        deliver?.(ready({ example: canary }))
        expect(stdout).toHaveLength(0)
    })

    it('可独立构造取值函数；调用方取消不穿透其原始 reason', async () => {
        const controller = new AbortController()
        let adapterSignal: AbortSignal | undefined
        const acquire = createSecretsAcquire(async ({ signal }) => {
            adapterSignal = signal
            controller.abort(canary)
            return ready({ example: canary })
        })
        expect(await acquire({ names: ['example'], signal: controller.signal })).toEqual({ status: 'cancelled' })
        expect(adapterSignal?.aborted).toBe(true)
        expect(adapterSignal?.reason).not.toBe(canary)
        const normalized = createSecretsAcquire(async () => ({ status: 'denied' }))
        expect(await runSecretsCommand(argv(''), options(normalized))).toMatchObject({ status: 'error', reason: 'denied' })
    })

    it('输出接收方失败时不返回其异常、不继续运行目标', async () => {
        const result = await runSecretsCommand(argv(`
            process.stdout.write(process.env.SECRET);
            setInterval(() => {}, 1000);
        `), {
            ...options(), stdout: async () => { throw new Error(canary) },
        })
        expect(result).toMatchObject({ status: 'error', reason: 'output_failed' })
        expect(JSON.stringify(result)).not.toContain('假值')
    })

    it('预先取消不调用取值，运行中取消向目标传递信号并返回目标实际退出状态', async () => {
        const acquire = vi.fn<SecretsResolver>(async () => ready({ example: canary }))
        const early = new AbortController()
        early.abort('SIGINT')
        expect(await runSecretsCommand(argv(''), { ...options(acquire), signal: early.signal })).toEqual({ status: 'cancelled', signal: 'SIGINT' })
        expect(acquire).not.toHaveBeenCalled()
        const active = new AbortController()
        const result = await runSecretsCommand(argv(`
            process.on('SIGINT', () => {
                process.stderr.write(process.env.SECRET + ' handled');
                process.exitCode = 29;
                clearInterval(timer);
            });
            const timer = setInterval(() => {}, 1000);
            process.stdout.write('ready');
        `), {
            ...options(acquire), signal: active.signal,
            stdout: () => { active.abort('SIGINT') },
        })
        expect(result).toEqual({ status: 'exited', code: 29, signal: null })
        expect(Buffer.concat(stderr).toString()).toBe('[REDACTED] handled')
    })

    it('只有正常退出才刷新输出流的未决尾部', async () => {
        const script = `process.stdout.write('ready:' + process.env.SECRET.slice(0, 1), () => {
            if (process.argv.at(-1) === 'signal') process.kill(process.pid, 'SIGTERM');
        })`
        expect(await runSecretsCommand(argv(script, 'normal'), options())).toMatchObject({ code: 0 })
        expect(Buffer.concat(stdout).toString()).toBe(`ready:${canary[0]}`)
        stdout.length = 0
        expect(await runSecretsCommand(argv(script, 'signal'), options())).toMatchObject({ signal: 'SIGTERM' })
        expect(Buffer.concat(stdout).toString()).toBe('ready:')
    })

    it('保留信号终止，不把携带原文的启动异常当作诊断', async () => {
        const killed = await runSecretsCommand(argv('process.kill(process.pid, "SIGTERM")'), options())
        expect(killed).toEqual({ status: 'exited', code: null, signal: 'SIGTERM' })
        const failure = await runSecretsCommand(['run', '--env-file', 'custom.refs', '--', join(cwd, canary)], options())
        expect(failure).toMatchObject({ status: 'error', reason: 'spawn_failed' })
        expect(JSON.stringify(failure)).not.toContain('假值')
    })

    it('运行中替换或移除不会改变已经注入的值或本次遮盖规则', async () => {
        let current: string | undefined = canary
        const acquire: SecretsResolver = async () => current === undefined
            ? { status: 'unavailable', name: 'example' }
            : ready({ example: current })
        const script = 'process.stdout.write("live:"); setTimeout(() => process.stdout.write(process.env.SECRET), 40)'
        const config = options(acquire)
        const running = runSecretsCommand(argv(script), {
            ...config,
            stdout: bytes => {
                config.stdout(bytes)
                current = 'rotated'
            },
        })
        expect(await running).toEqual({ status: 'exited', code: 0, signal: null })
        expect(Buffer.concat(stdout).toString()).toBe('live:[REDACTED]')
        expect(current).toBe('rotated')
        expect(await runSecretsCommand(argv('if (process.env.SECRET !== "rotated") process.exitCode = 1'), config)).toEqual({ status: 'exited', code: 0, signal: null })
        current = undefined
        expect(await runSecretsCommand(argv(script), config)).toMatchObject({ status: 'error', reason: 'unavailable', name: 'example' })
    })
})

describe('按流遮盖原文字节', () => {
    it('任意字节切分含 UTF-8、多行、重叠和重复；正常 EOF 保留不完整匹配', () => {
        const input = Buffer.concat([Buffer.of(0xff), Buffer.from(`left ${canary} right xxxabcde ${canary} 假`)])
        const expected = Buffer.concat([Buffer.of(0xff), Buffer.from('left [REDACTED] right xxx[REDACTED] [REDACTED] 假')])
        const redact = createSecretRedactor([canary, 'abc', 'bcde'])
        for (let split = 0; split <= input.length; split++) {
            const stream = redact()
            expect(Buffer.concat([stream.write(input.subarray(0, split)), stream.write(input.subarray(split)), stream.end()])).toEqual(expected)
        }
        const stream = redact()
        expect(Buffer.concat([...input].map(byte => stream.write(Buffer.of(byte))).concat(stream.end()))).toEqual(expected)
    })

    it('通常内容立即送出；遮盖标记不会重新拼出实际敏感值', () => {
        const stream = createSecretRedactor(['[REDACTED]', '前█后', 'a'.repeat(5000)])()
        expect(stream.write(Buffer.from('ready')).toString()).toBe('ready')
        const sanitized = Buffer.concat([stream.write(Buffer.from('前[REDACTED]后')), stream.end()]).toString()
        expect(sanitized).not.toContain('[REDACTED]')
        expect(sanitized).not.toContain('前█后')
        expect(sanitized).toMatch(/^前.后$/u)
    })
})
