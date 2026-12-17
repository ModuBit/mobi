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

import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SECRET_DELIVERY_FRAME_BYTES, SECRET_PIPE_COMMAND, SECRET_PRODUCER_COMMAND } from '@mobi/shared/temporarySecrets'
import { getMobiCliCommand, spawnMobiCli } from '@mobi/node-core/utils/spawnMobiCli'
import { registerSecretProducer } from '@mobi/node-core/utils/registerSecretProducer'
import { parseSandboxSecretsRun, renderSandboxSecretsRunner, secretPipeExchange } from '@/modules/sandbox/sandboxSecretsRun'
import { spawnWithTimeout } from '@/modules/sandbox/sandboxManager'

vi.mock('@mobi/node-core/utils/spawnMobiCli', () => ({
    getMobiCliCommand: vi.fn(),
    spawnMobiCli: vi.fn(),
}))
vi.mock('@mobi/node-core/utils/registerSecretProducer', () => ({ registerSecretProducer: vi.fn() }))

const request = '{"names":["test-ref"]}\n'
const value = 'dummy value\nonly for the runner'
const response = JSON.stringify({ status: 'ready', values: [['test-ref', value]] }) + '\n'
const runArgs = ['run', '--env-file', 'refs file', '--', './target']

function setupRunner(script: string) {
    vi.mocked(getMobiCliCommand).mockImplementation(args => ({ command: process.execPath, args: ['-e', script, '--', ...args] }))
}

function setupProducer(script: string) {
    vi.mocked(spawnMobiCli).mockImplementation((_args, options) => spawn(process.execPath, ['-e', script], options))
}

function run(args = runArgs, options: { signal?: AbortSignal } = {}) {
    return spawnWithTimeout(renderSandboxSecretsRunner(args), { cwd: process.cwd(), timeout: 5000, pipeExchange: secretPipeExchange, ...options })
}

beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(registerSecretProducer).mockResolvedValue(true)
})

describe('聊天命令只为显式、静态的 argv 开启取值管道', () => {
    it('正确解析拼接引号、空参数、字面元字符和反斜线', () => {
        expect(parseSandboxSecretsRun(`mobi\tsecrets run --env-file '我的目录/'refs\\ file -- ./target "" 'x|y' '$HOME' "\\\"x" 'a'\\''b' "a\\q"`)).toEqual([
            'run', '--env-file', '我的目录/refs file', '--', './target', '', 'x|y', '$HOME', '"x', "a'b", 'a\\q',
        ])
    })

    it.each([
        'env mobi secrets run --env-file refs -- ./target',
        './mobi secrets run --env-file refs -- ./target',
        'mobi --internal-secrets-pipe run --env-file refs -- ./target',
        'mobi secrets run --env-file=refs -- ./target',
        'mobi secrets run --env-file -- -- ./target',
        'mobi secrets run --env-file refs -- ""',
        'mobi secrets run --env-file refs -- ./target && true',
        'mobi secrets run --env-file refs -- ./target; true',
        'mobi secrets run --env-file refs -- ./target | true',
        'mobi secrets run --env-file refs -- ./target >file',
        'mobi secrets run --env-file refs -- ./target <(true)',
        'mobi secrets run --env-file refs -- ./target\ntrue',
        'mobi secrets run --env-file refs -- ./target \\\ntrue',
        'mobi secrets run --env-file refs -- ./target # comment',
        'mobi secrets run --env-file refs -- ./target ${HOME}',
        'mobi secrets run --env-file refs -- ./target "$HOME"',
        'mobi secrets run --env-file refs -- ./target "`true`"',
        'mobi secrets run --env-file refs -- ./target $(true)',
        'mobi secrets run --env-file refs -- ./target *.txt',
        'mobi secrets run --env-file refs -- ./target {a,b}',
        'mobi secrets run --env-file refs -- ./target ~',
        'mobi secrets run --env-file refs -- ./target =true',
        'mobi secrets run --env-file refs -- ./target ""=true',
        'mobi secrets run --env-file refs -- ./target ARG==true',
        "mobi secrets run --env-file refs -- ./target $'escape'",
        'mobi secrets run --env-file refs -- ./target "unclosed',
    ])('不特殊处理 %s', command => {
        expect(parseSandboxSecretsRun(command)).toBeUndefined()
    })
})

describe('聊天取值管道', () => {
    it('固定 producer 只收到名字，runner 保留 argv、双流、退出码，握手不进入输出', async () => {
        setupRunner(`
            process.stdout.write(${JSON.stringify(request.slice(0, 8))});
            process.stderr.write('runner warning\\n');
            setTimeout(() => process.stdout.write(${JSON.stringify(request.slice(8))}), 10);
            let response = '';
            process.stdin.on('data', chunk => { response += chunk });
            process.stdin.on('end', () => {
                if (response !== ${JSON.stringify(response)}) { process.exitCode = 99; return; }
                process.stdout.write(JSON.stringify(process.argv.slice(1)) + ' 分片✓\\n');
                process.exitCode = 7;
            });
        `)
        setupProducer(`
            let request = '';
            process.stdin.on('data', chunk => { request += chunk });
            process.stdin.on('end', () => {
                if (request !== ${JSON.stringify(request)}) { process.exitCode = 98; return; }
                process.stderr.write(${JSON.stringify(value)});
                process.stdout.write(${JSON.stringify(response.slice(0, -1))});
                setTimeout(() => process.stdout.write('\\n'), 10);
            });
        `)
        const args = [...runArgs, "a'b", '$HOME', '`true`', 'x; y', '']
        const result = await run(args)
        expect(result).toEqual({
            stdout: `${JSON.stringify([SECRET_PIPE_COMMAND, ...args])} 分片✓\n`, stderr: 'runner warning\n',
            code: 7, signal: null, timedOut: false,
        })
        expect(spawnMobiCli).toHaveBeenCalledExactlyOnceWith([SECRET_PRODUCER_COMMAND], expect.objectContaining({
            cwd: '/', stdio: ['pipe', 'pipe', 'ignore'], env: expect.objectContaining({ MOBI_HOME: expect.any(String) }),
        }))
    })

    it('拒绝非严格名单帧，不启动 producer，也不回显帧或其余 stdout', async () => {
        setupRunner(`process.stdout.write('{"names":["test-ref"],"path":"do not log"}\\ntrailing'); process.stdin.resume();`)
        const result = await run()
        expect(spawnMobiCli).not.toHaveBeenCalled()
        expect(result.code).not.toBe(0)
        expect(result.stdout).toBe('')
        expect(result.stderr).not.toContain('do not log')
    })

    it('保留 runner 读取引用文件时的失败诊断，不调用 producer', async () => {
        setupRunner(`process.stderr.write('invalid refs\\n'); process.exitCode = 2;`)
        expect(await run()).toEqual({ stdout: '', stderr: 'invalid refs\n', code: 2, signal: null, timedOut: false })
        expect(spawnMobiCli).not.toHaveBeenCalled()
    })

    it.each(['partial', 'extra', 'oversized', 'exit'])('producer %s 只收到固定失败回执', async kind => {
        const output = kind === 'partial' ? response.slice(0, -1) : kind === 'extra' ? response + response : response
        setupRunner(`
            process.stdout.write(${JSON.stringify(request)});
            let response = '';
            process.stdin.on('data', chunk => { response += chunk });
            process.stdin.on('end', () => {
                if (response === '{"status":"failed"}\\n') process.stderr.write('safe failure\\n');
                process.exitCode = 2;
            });
        `)
        setupProducer(`
            process.stdin.resume();
            process.stdin.on('end', () => {
                process.stdout.write(${kind === 'oversized' ? `'x'.repeat(${SECRET_DELIVERY_FRAME_BYTES + 1}) + '\\n'` : JSON.stringify(output)});
                process.exitCode = ${kind === 'exit' ? 1 : 0};
            });
        `)
        expect(await run()).toEqual({ stdout: '', stderr: 'safe failure\n', code: 2, signal: null, timedOut: false })
    })

    it('登记失败时终止 producer，不传引用名，并向 runner 返回固定失败帧', async () => {
        vi.mocked(registerSecretProducer).mockResolvedValue(false)
        setupRunner(`
            process.stdout.write(${JSON.stringify(request)});
            let response = '';
            process.stdin.on('data', chunk => { response += chunk });
            process.stdin.on('end', () => {
                if (response === '{"status":"failed"}\\n') process.stderr.write('safe failure\\n');
                process.exitCode = 2;
            });
        `)
        let producerPid: number | undefined
        let producerInput: ReturnType<typeof vi.spyOn> | undefined
        vi.mocked(spawnMobiCli).mockImplementation((_args, options) => {
            const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], options)
            producerPid = child.pid
            producerInput = vi.spyOn(child.stdin!, 'end')
            return child
        })
        expect(await run()).toEqual({ stdout: '', stderr: 'safe failure\n', code: 2, signal: null, timedOut: false })
        expect(registerSecretProducer).toHaveBeenCalledExactlyOnceWith(producerPid, expect.any(AbortSignal))
        expect(producerInput).not.toHaveBeenCalled()
    })

    it('取消取值时终止 producer，不交付未完成的帧', async () => {
        const controller = new AbortController()
        let producerClosed: Promise<unknown> | undefined
        setupRunner(`process.stdout.write(${JSON.stringify(request)}); process.stdin.resume();`)
        vi.mocked(spawnMobiCli).mockImplementation((_args, options) => {
            const child = spawn(process.execPath, ['-e', `process.stdout.write('partial'); setInterval(() => {}, 1000);`], options)
            producerClosed = new Promise(resolve => child.on('close', resolve))
            return child
        })
        const execution = run(runArgs, { signal: controller.signal })
        await vi.waitFor(() => expect(producerClosed).toBeDefined())
        controller.abort()
        expect(await execution).toMatchObject({ stdout: '', stderr: '', timedOut: true })
        await producerClosed
    })

    it.skipIf(process.platform === 'win32')('取消后即使 runner 已关闭，仍终止忽略 TERM 且不继承输出管道的后代', async () => {
        const directory = mkdtempSync(join(tmpdir(), 'mobi-group-'))
        const path = join(directory, 'live.sock')
        const server = createServer()
        let socket: Socket | undefined
        let ready = false
        let closed = false
        server.on('connection', connected => {
            socket = connected
            connected.once('data', () => { ready = true })
            connected.once('close', () => { closed = true })
        })
        const controller = new AbortController()
        let execution: ReturnType<typeof run> | undefined
        try {
            await new Promise<void>((resolve, reject) => server.once('error', reject).listen(path, resolve))
            const descendant = `
                process.on('SIGTERM', () => {});
                require('node:net').createConnection(${JSON.stringify(path)})
                    .on('connect', function () { this.write('ready') })
                    .on('close', () => process.exit());
            `
            setupRunner(`
                process.stdout.write(${JSON.stringify(request)});
                process.stdin.resume();
                process.stdin.on('end', () => {
                    require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(descendant)}], { stdio: 'ignore' }).unref();
                    setInterval(() => {}, 1000);
                });
            `)
            setupProducer(`process.stdin.resume(); process.stdin.on('end', () => process.stdout.write(${JSON.stringify(response)}));`)
            execution = run(runArgs, { signal: controller.signal })
            await vi.waitFor(() => expect(ready).toBe(true), { timeout: 2000 })
            controller.abort()
            expect(await execution).toMatchObject({ stdout: '', stderr: '', timedOut: true })
            await vi.waitFor(() => expect(closed).toBe(true), { timeout: 4000 })
        } finally {
            controller.abort()
            socket?.destroy()
            await execution
            await new Promise<void>(resolve => server.close(() => resolve()))
            rmSync(directory, { recursive: true, force: true })
        }
    }, 9000)
})
