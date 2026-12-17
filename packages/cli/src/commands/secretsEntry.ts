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

import { createConnection } from 'node:net'
import type { Writable } from 'node:stream'
import {
    SECRET_DELIVERY_FRAME_BYTES,
    SECRET_REQUEST_FRAME_BYTES,
    SecretDeliverySchema,
    SecretGrantSchema,
    SecretNamesSchema,
    type SecretDelivery,
} from '@mobi/shared/temporarySecrets'
import { configuration } from '@mobi/node-core/configuration'
import { readDaemonState } from '@mobi/node-core/persistence'
import { SecretFrames, temporarySecretSocketPath } from '@mobi/node-core/utils/secretFrames'
import { runSecretsCommand, type SecretsAcquire, type SecretsResolution } from './secrets'

const failed = { status: 'failed' } as const
const denied = { status: 'denied' } as const

function deliveryToResolution(delivery: SecretDelivery): SecretsResolution {
    if (delivery.status !== 'ready') return delivery
    const values = new Map(delivery.values)
    return values.size === delivery.values.length ? { status: 'ready', values } : failed
}

function write(stream: Writable, data: string | Uint8Array): Promise<void> {
    return new Promise((resolve, reject) => stream.write(data, error => error ? reject(new Error('Secret IPC write failed')) : resolve()))
}

/** 无 token 或 sid，daemon 据已连接套接字取得真实进程身份。票仅在该连接消费一次。 */
const resolveLocally = (entry: 'run' | 'producer'): SecretsAcquire => async ({ names, signal }) => {
    const batch = SecretNamesSchema.safeParse({ names })
    if (!batch.success) return failed
    const state = await readDaemonState()
    if (!state || !Number.isSafeInteger(state.pid) || state.pid <= 1) return failed
    if (signal.aborted) return { status: 'cancelled' }
    const socket = createConnection({ path: temporarySecretSocketPath(configuration.mobiHomeDir, state.pid) })
    socket.on('error', () => {})
    const frames = new SecretFrames(socket)
    const abort = () => { socket.destroy() }
    signal.addEventListener('abort', abort, { once: true })
    try {
        await write(socket, `${JSON.stringify({ ...batch.data, entry })}\n`)
        const response = await frames.read(SECRET_REQUEST_FRAME_BYTES)
        const terminal = SecretDeliverySchema.safeParse(response)
        if (terminal.success) return terminal.data.status === 'denied' ? denied : failed
        const grant = SecretGrantSchema.safeParse(response)
        if (!grant.success) return failed
        await write(socket, `${JSON.stringify(grant.data)}\n`)
        const delivery = SecretDeliverySchema.safeParse(await frames.read(SECRET_DELIVERY_FRAME_BYTES))
        return delivery.success ? deliveryToResolution(delivery.data) : failed
    } catch {
        return signal.aborted ? { status: 'cancelled' } : failed
    } finally {
        signal.removeEventListener('abort', abort)
        socket.destroy()
    }
}

/** 仅受信 `!` 入口创建这个生产者；stdin 收引用，不接收命令、文件路径或目标地址。 */
export async function runSecretProducer(): Promise<number> {
    let reply: SecretDelivery = failed
    try {
        const signal = AbortSignal.timeout(5_000)
        signal.addEventListener('abort', () => process.stdin.destroy(), { once: true })
        const batch = SecretNamesSchema.safeParse(await new SecretFrames(process.stdin).read(SECRET_REQUEST_FRAME_BYTES))
        if (batch.success) {
            const result = await resolveLocally('producer')({ names: batch.data.names, signal })
            if (result.status === 'ready') reply = { status: 'ready', values: [...result.values] }
            else if (result.status === 'denied' || result.status === 'unavailable') reply = result
        }
    } catch { /* 只向匿名管道写受控回执。 */ }
    try {
        await write(process.stdout, `${JSON.stringify(reply)}\n`)
        return 0
    } catch {
        return 1
    }
}

const acquireFromPipe: SecretsAcquire = async ({ names, signal }) => {
    const batch = SecretNamesSchema.safeParse({ names })
    if (!batch.success) return failed
    const abort = () => { process.stdin.destroy() }
    signal.addEventListener('abort', abort, { once: true })
    try {
        await write(process.stdout, `${JSON.stringify(batch.data)}\n`)
        const parsed = SecretDeliverySchema.safeParse(await new SecretFrames(process.stdin).read(SECRET_DELIVERY_FRAME_BYTES))
        return parsed.success ? deliveryToResolution(parsed.data) : failed
    } catch {
        return failed
    } finally {
        signal.removeEventListener('abort', abort)
        process.stdin.destroy()
    }
}

export async function runSecretsEntry(args: readonly string[], fromPipe: boolean): Promise<void> {
    const cancellation = new AbortController()
    const onInt = () => cancellation.abort('SIGINT')
    const onTerm = () => cancellation.abort('SIGTERM')
    const onHup = () => cancellation.abort('SIGHUP')
    process.on('SIGINT', onInt).on('SIGTERM', onTerm).on('SIGHUP', onHup)
    process.stdout.on('error', () => cancellation.abort('SIGTERM'))
    process.stderr.on('error', () => cancellation.abort('SIGTERM'))
    try {
        const result = await runSecretsCommand(args, {
            acquire: fromPipe ? acquireFromPipe : resolveLocally('run'),
            cwd: process.cwd(),
            env: { ...process.env, CLI_API_TOKEN: undefined },
            stdin: fromPipe ? 'ignore' : 'inherit',
            signal: cancellation.signal,
            stdout: chunk => write(process.stdout, chunk),
            stderr: chunk => write(process.stderr, chunk),
        })
        if (result.status === 'error') {
            await write(process.stderr, `${result.message}\n`)
            process.exitCode = 1
        } else if (result.status === 'exited' && result.code !== null) process.exitCode = result.code
        else if (result.signal) {
            process.off('SIGINT', onInt).off('SIGTERM', onTerm).off('SIGHUP', onHup)
            process.kill(process.pid, result.signal)
        }
    } catch {
        await write(process.stderr, '临时敏感信息命令无法执行\n').catch(() => {})
        process.exitCode = 1
    } finally {
        process.off('SIGINT', onInt).off('SIGTERM', onTerm).off('SIGHUP', onHup)
    }
}
