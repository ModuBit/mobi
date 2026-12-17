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
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { isAbsolute, sep } from 'node:path'
import type { Readable } from 'node:stream'
import { BUN_DEBUGGER_ENV_KEYS, childEnvWithoutDebugger } from '@mobi/node-core/utils/spawnMobiCli'
import { TEMPORARY_SECRET_BATCH_BYTES, TemporarySecretNameSchema, TemporarySecretValueSchema } from '@mobi/shared/temporarySecrets'
import { createSecretRedactor } from './secretsRedaction'

const USAGE = '用法：mobi secrets run --env-file <引用文件> -- <命令> [参数…]'
const MAX_REFS_BYTES = 64 * 1024
const MAX_INJECTED_ENV_BYTES = 256 * 1024
const DEFAULT_ACQUIRE_TIMEOUT_MS = 5_000
const MAPPING = /^[\t ]*([A-Za-z_][A-Za-z0-9_]*)[\t ]*=[\t ]*mobi-secret:\/\/([^\t ]+)[\t ]*$/u

export type SecretsResolveInput = Readonly<{
    /** 去重后的引用名，不包含 URI 前缀、工作目录、命令、参数或调用方身份。 */
    names: readonly string[]
    signal: AbortSignal
}>

export type SecretsResolution =
    | { status: 'ready'; values: ReadonlyMap<string, string> }
    | { status: 'unavailable'; name: string }
    | { status: 'denied' }
    | { status: 'failed' }
    | { status: 'timed_out' }

/** 受信装配层提供的批量传输；权限/专用通道由闭包携带，不属于参数或子进程环境。 */
export type SecretsResolver = (input: SecretsResolveInput) => Promise<SecretsResolution>
export type SecretsAcquisition = SecretsResolution | { status: 'cancelled' }
export type SecretsAcquire = (input: SecretsResolveInput) => Promise<SecretsAcquisition>

type Output = (bytes: Uint8Array) => void | Promise<void>
type ErrorReason = 'usage' | 'invalid_refs' | 'unavailable' | 'denied' | 'acquire_failed' | 'timed_out' | 'spawn_failed' | 'output_failed'

export type SecretsRunResult =
    | { status: 'exited'; code: number; signal: null }
    | { status: 'exited'; code: null; signal: NodeJS.Signals }
    | { status: 'cancelled'; signal: NodeJS.Signals }
    | { status: 'error'; reason: ErrorReason; message: string; name?: string }

export type SecretsRunOptions = Readonly<{
    cwd: string
    /** 由装配层显式提供不含取值权限的环境快照；不自动继承 process.env。 */
    env: Readonly<NodeJS.ProcessEnv>
    acquire: SecretsAcquire
    acquireTimeoutMs?: number
    /** 装配层负责接入取消。若 abort reason 是受支持的进程信号，则原样转发。 */
    signal?: AbortSignal
    /** 若入口从 stdin 接收内部交付，须使用 ignore，不把内部管道交给目标。 */
    stdin?: 'inherit' | 'ignore'
    stdout: Output
    stderr: Output
}>

function failure(reason: ErrorReason, message: string, name?: string): SecretsRunResult {
    return { status: 'error', reason, message, ...(name === undefined ? {} : { name }) }
}

function validateBatch(names: readonly string[], result: SecretsAcquisition): SecretsAcquisition {
    switch (result.status) {
        case 'ready': {
            const received = result.values
            if (!(received instanceof Map) || received.size !== names.length) return { status: 'failed' }
            const values = new Map<string, string>()
            let size = 0
            for (const name of names) {
                const parsed = TemporarySecretValueSchema.safeParse(received.get(name))
                if (!parsed.success) return { status: 'failed' }
                size += Buffer.byteLength(parsed.data)
                if (size > TEMPORARY_SECRET_BATCH_BYTES) return { status: 'failed' }
                values.set(name, parsed.data)
            }
            return { status: 'ready', values }
        }
        case 'unavailable': {
            const name = result.name
            return names.includes(name) ? { status: 'unavailable', name } : { status: 'failed' }
        }
        case 'denied': return { status: 'denied' }
        case 'timed_out': return { status: 'timed_out' }
        case 'cancelled': return { status: 'cancelled' }
        default: return { status: 'failed' }
    }
}

/** 给任意受信批量传输套上截止时间、取消和整批校验。永不转发传输异常或非预期字段。 */
export function createSecretsAcquire(resolve: SecretsAcquire, { timeoutMs = DEFAULT_ACQUIRE_TIMEOUT_MS } = {}): SecretsAcquire {
    return async ({ names, signal }) => {
        if (signal.aborted) return { status: 'cancelled' }
        const batch = Object.freeze([...new Set(names)])
        if (!batch.length || batch.some(name => !TemporarySecretNameSchema.safeParse(name).success)
            || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) return { status: 'failed' }

        const controller = new AbortController()
        const deadline = performance.now() + timeoutMs
        return new Promise<SecretsAcquisition>(complete => {
            let settled = false
            const finish = (result: SecretsAcquisition) => {
                if (settled) return
                settled = true
                clearTimeout(timer)
                signal.removeEventListener('abort', cancel)
                if (result.status === 'timed_out' || result.status === 'cancelled') controller.abort()
                complete(result)
            }
            const cancel = () => finish({ status: 'cancelled' })
            const timer = setTimeout(() => finish({ status: 'timed_out' }), timeoutMs)
            signal.addEventListener('abort', cancel, { once: true })
            void (async () => {
                let result: SecretsAcquisition = { status: 'failed' }
                try {
                    const received = await resolve({ names: batch, signal: controller.signal })
                    if (settled) return
                    result = validateBatch(batch, received)
                } catch { /* 不保留可能含权限或原文的异常。 */ }
                finish(performance.now() >= deadline ? { status: 'timed_out' } : result)
            })()
        })
    }
}

function parseArgs(args: readonly string[]) {
    const [run, flag, file, separator, command, ...argv] = args
    if (run !== 'run' || flag !== '--env-file' || !file || file === '--' || separator !== '--' || !command
        || args.some(arg => arg.includes('\0'))) return undefined
    return { file, command, argv }
}

function envKey(key: string): string {
    return process.platform === 'win32' ? key.toUpperCase() : key
}

const DEBUGGER_KEYS = new Set(BUN_DEBUGGER_ENV_KEYS.map(envKey))

function hasControlCharacters(line: string): boolean {
    for (let i = 0; i < line.length; i++) {
        const code = line.charCodeAt(i)
        if ((code < 32 && code !== 9) || code === 127) return true
    }
    return false
}

function parseRefs(text: string): Map<string, string> | number {
    const refs = new Map<string, string>()
    const seen = new Set<string>()
    let lineNumber = 0
    for (const line of text.split(/\r?\n/u)) {
        lineNumber++
        if (hasControlCharacters(line)) return lineNumber
        if (/^[\t ]*(?:#.*)?$/u.test(line)) continue
        const match = MAPPING.exec(line)
        if (!match) return lineNumber
        const [, variable, name] = match
        if (!TemporarySecretNameSchema.safeParse(name).success) return lineNumber
        const key = envKey(variable)
        if (seen.has(key) || DEBUGGER_KEYS.has(key)) return lineNumber
        seen.add(key)
        refs.set(variable, name)
    }
    return refs
}

async function readRefFile(path: string): Promise<string> {
    // 先以非阻塞方式打开，再检查同一描述符；避免 FIFO 挂死，也不受路径替换影响。
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK)
    try {
        const stat = await file.stat()
        if (!stat.isFile() || stat.size > MAX_REFS_BYTES) throw new Error('Not a bounded reference file')
        const bytes = Buffer.alloc(MAX_REFS_BYTES + 1)
        let size = 0
        while (size < bytes.length) {
            const { bytesRead } = await file.read(bytes, size, bytes.length - size, null)
            if (!bytesRead) return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size))
            size += bytesRead
        }
        throw new Error('Reference file too large')
    } finally {
        await file.close()
    }
}

function cancellationSignal(signal?: AbortSignal): NodeJS.Signals {
    const reason: unknown = signal?.reason
    switch (reason) {
        case 'SIGINT': case 'SIGHUP': case 'SIGKILL': return reason
        default: return 'SIGTERM'
    }
}

async function pipeRedacted(stream: Readable, write: Output, redactor: ReturnType<ReturnType<typeof createSecretRedactor>>) {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
        const safe = redactor.write(chunk)
        if (safe.length) await write(safe)
    }
}

async function runTarget(plan: NonNullable<ReturnType<typeof parseArgs>>, options: SecretsRunOptions, refs: ReadonlyMap<string, string>, values: ReadonlyMap<string, string>): Promise<SecretsRunResult> {
    const env = childEnvWithoutDebugger(options.env)
    const merged = new Map(Object.entries(env)
        .filter(([key]) => !DEBUGGER_KEYS.has(envKey(key)))
        .map(([key, value]) => [envKey(key), [key, value] as const]))
    let size = 0
    for (const [variable, name] of refs) {
        const value = values.get(name)!
        size += variable.length + Buffer.byteLength(value) + 2 // '=' 与结尾 NUL
        // 环境上限独立计算：同一值可映射到多个变量，且包含变量名。
        if (size > MAX_INJECTED_ENV_BYTES) return failure('spawn_failed', '本次请求的敏感环境变量超过大小上限')
        merged.set(envKey(variable), [variable, value])
    }
    const redact = createSecretRedactor([...values.values()])
    const signal = options.signal
    if (signal?.aborted) return { status: 'cancelled', signal: cancellationSignal(signal) }
    const child = spawn(plan.command, plan.argv, {
        shell: false,
        cwd: options.cwd,
        env: Object.fromEntries(merged.values()),
        stdio: [options.stdin ?? 'inherit', 'pipe', 'pipe'],
    })

    let spawnFailed = false
    let outputFailed = false
    child.on('error', () => { spawnFailed = true })
    const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => {
        child.once('close', (code, exitSignal) => resolve({ code, signal: exitSignal }))
    })
    const sendSignal = (name: NodeJS.Signals) => {
        try { child.kill(name) } catch { spawnFailed = true }
    }
    const cancel = () => sendSignal(cancellationSignal(signal))
    signal?.addEventListener('abort', cancel, { once: true })
    if (signal?.aborted) cancel()
    const stopOnOutputError = () => {
        outputFailed = true
        sendSignal('SIGKILL')
        child.stdout.destroy()
        child.stderr.destroy()
    }
    const stdoutRedactor = redact()
    const stderrRedactor = redact()
    try {
        const [exit] = await Promise.all([
            closed,
            pipeRedacted(child.stdout, options.stdout, stdoutRedactor).catch(stopOnOutputError),
            pipeRedacted(child.stderr, options.stderr, stderrRedactor).catch(stopOnOutputError),
        ])
        // 管道 EOF 不代表目标正常结束。取消或信号终止时仍可能暂扣着原文前缀。
        if (!signal?.aborted && !spawnFailed && !outputFailed && exit.code !== null && exit.signal === null) {
            const flush = async (write: Output, redactor: typeof stdoutRedactor) => {
                const tail = redactor.end()
                if (tail.length) await write(tail)
            }
            const tails = await Promise.allSettled([flush(options.stdout, stdoutRedactor), flush(options.stderr, stderrRedactor)])
            outputFailed = tails.some(result => result.status === 'rejected')
        }
        if (spawnFailed) return failure('spawn_failed', '无法启动或控制目标命令')
        if (outputFailed) return failure('output_failed', '无法安全转发目标命令输出')
        if (exit.code !== null) return { status: 'exited', code: exit.code, signal: null }
        if (exit.signal !== null) return { status: 'exited', code: null, signal: exit.signal }
        return failure('spawn_failed', '目标命令未报告退出状态')
    } finally {
        signal?.removeEventListener('abort', cancel)
    }
}

/** 独立的命令入口：解析 → 单批取值 → 原环境启动。调用者保存原入口的审批/沙箱。 */
export async function runSecretsCommand(args: readonly string[], options: SecretsRunOptions): Promise<SecretsRunResult> {
    const plan = parseArgs(args)
    if (!plan || !isAbsolute(options.cwd)) return failure('usage', USAGE)
    const signal = options.signal ?? new AbortController().signal
    const cancelled = (): SecretsRunResult => ({ status: 'cancelled', signal: cancellationSignal(signal) })
    if (signal.aborted) return cancelled()

    let refs: ReturnType<typeof parseRefs>
    try {
        // 不做词法归一化：相对路径中的 symlink/.. 必须交给 OS 按实际 cwd 解析。
        refs = parseRefs(await readRefFile(isAbsolute(plan.file) ? plan.file : options.cwd + sep + plan.file))
    } catch {
        return signal.aborted ? cancelled() : failure('invalid_refs', '无法读取引用文件（需要不超过 64 KiB 的 UTF-8 普通文件）')
    }
    if (signal.aborted) return cancelled()
    if (typeof refs === 'number') return failure('invalid_refs', `引用文件第 ${refs} 行不是有效且唯一的环境变量映射`)
    if (!refs.size) return failure('invalid_refs', '引用文件必须包含至少一项映射')

    const acquire = createSecretsAcquire(options.acquire, { timeoutMs: options.acquireTimeoutMs })
    const acquired = await acquire({ names: [...refs.values()], signal })
    if (signal.aborted || acquired.status === 'cancelled') return cancelled()
    switch (acquired.status) {
        case 'unavailable': return failure('unavailable', `引用不可用：mobi-secret://${acquired.name}`, acquired.name)
        case 'denied': return failure('denied', '取值未获授权或原执行环境禁止访问取值通道')
        case 'timed_out': return failure('timed_out', '临时敏感信息取值超时')
        case 'failed': return failure('acquire_failed', '无法批量取得所需的临时敏感信息')
        case 'ready':
            try {
                return await runTarget(plan, options, refs, acquired.values)
            } catch {
                // spawn/IO 异常可包含 argv、环境或原文，不读取其消息、堆栈或 cause。
                return failure('spawn_failed', '无法安全启动目标命令')
            }
    }
}
