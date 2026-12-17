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

import { randomUUID } from 'node:crypto'
import { chmodSync, lstatSync, mkdirSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'
import { dirname } from 'node:path'
import { SECRET_REQUEST_FRAME_BYTES, SecretAcquireSchema, SecretGrantSchema, SecretProducerRegistrationSchema, TEMPORARY_SECRET_BATCH_BYTES } from '@mobi/shared/temporarySecrets'
import { SecretFrames, temporarySecretSocketPath } from '@mobi/node-core/utils/secretFrames'
import type { TemporarySecrets } from './index'
import { captureProcessIdentity, readPeerPid, type ProcessIdentity } from './processIdentity'

const permitLifetimeMs = 2_000
const maxConnections = 32
const denied = { status: 'denied' } as const
const failed = { status: 'failed' } as const
const frame = (data: unknown) => `${JSON.stringify(data)}\n`

type Authority = {
    authorize(peer: ProcessIdentity, entry: 'run' | 'producer', consume: boolean): string | undefined
    registerProducer(peer: ProcessIdentity, childPid: number): boolean
}

/** 独立本机通道。只接引用批次，不接 argv、目录、namespace、PID 或外部转发。 */
export async function startSecretDelivery(dataDir: string, secrets: TemporarySecrets, authorize: Authority): Promise<() => Promise<void>> {
    const path = temporarySecretSocketPath(dataDir, process.pid)
    const folder = dirname(path)
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    const stat = lstatSync(folder)
    if (!stat.isDirectory() || stat.uid !== process.geteuid?.() || (stat.mode & 0o077) !== 0) throw new Error('Secret delivery directory is not private')
    const connections = new Set<Socket>()
    const server = createServer(socket => {
        if (connections.size >= maxConnections) { socket.destroy(); return }
        connections.add(socket)
        socket.on('error', () => {})
        socket.once('close', () => connections.delete(socket))
        const timeout = setTimeout(() => socket.destroy(), 4_000).unref()
        socket.once('close', () => clearTimeout(timeout))
        const pid = readPeerPid(socket)
        const peer = pid === null ? null : captureProcessIdentity(pid)
        if (!peer) { socket.end(frame(denied)); return }
        void deliver(socket, peer, secrets, authorize).catch(() => { socket.destroy() })
    })
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(path, () => {
            server.off('error', reject)
            resolve()
        })
    })
    server.on('error', () => { for (const socket of connections) socket.destroy() })
    const stop = () => new Promise<void>(resolve => {
        for (const socket of connections) socket.destroy()
        server.close(() => resolve())
    })
    try { chmodSync(path, 0o600) } catch {
        await stop()
        throw new Error('Secret delivery socket permissions unavailable')
    }
    return stop
}

async function deliver(socket: Socket, peer: ProcessIdentity, secrets: TemporarySecrets, authorize: Authority): Promise<void> {
    const input = new SecretFrames(socket)
    const initial = await input.read(SECRET_REQUEST_FRAME_BYTES)
    const registration = SecretProducerRegistrationSchema.safeParse(initial)
    if (registration.success) {
        socket.end(frame({ registered: authorize.registerProducer(peer, registration.data.pid) }))
        return
    }
    const request = SecretAcquireSchema.safeParse(initial)
    if (!request.success) { socket.end(frame(failed)); return }
    const { names, entry } = request.data
    const scope = authorize.authorize(peer, entry, false)
    if (!scope) { socket.end(frame(denied)); return }
    // 一次性短许可只存在于本连接。确认请求方仍属原进程树后，才原子检查当前值与过期时间。
    const grant = randomUUID()
    const deadline = performance.now() + permitLifetimeMs
    socket.write(frame({ grant }))
    const reply = SecretGrantSchema.safeParse(await input.read(SECRET_REQUEST_FRAME_BYTES))
    if (!reply.success || reply.data.grant !== grant || performance.now() >= deadline || authorize.authorize(peer, entry, true) !== scope
        || performance.now() >= deadline || socket.destroyed) {
        socket.end(frame(denied))
        return
    }
    const resolved = secrets.resolveBatch(scope, names)
    if (resolved.status !== 'ready') { socket.end(frame(resolved)); return }
    let total = 0
    for (const value of resolved.values.values()) {
        total += Buffer.byteLength(value)
        if (total > TEMPORARY_SECRET_BATCH_BYTES) { socket.end(frame(failed)); return }
    }
    socket.end(frame({ status: 'ready', values: [...resolved.values] }))
}
