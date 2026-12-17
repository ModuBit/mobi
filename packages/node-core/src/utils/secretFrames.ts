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

import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, realpathSync, statSync } from 'node:fs'
import { createConnection, type Socket } from 'node:net'
import { dirname, join } from 'node:path'
import type { Readable } from 'node:stream'

// sockaddr_un.sun_path：Linux 108，Darwin 104；给 NUL 留一个字节。
const maxSocketPathBytes = process.platform === 'linux' ? 107 : 103
// 会话中继使用白名单环境，不能依赖 TMPDIR 等进程局部配置。
const socketRuntimeRoot = '/tmp'

function requirePrivateSocketDirectory(folder: string, uid: number | undefined, create: boolean): void {
    if (create) mkdirSync(folder, { recursive: true, mode: 0o700 })
    const stat = lstatSync(folder)
    if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o077) !== 0) throw new Error('Secret delivery directory is not private')
}

/** 仅用于寻址，不是许可。短路径保持原位置；长路径按 UID、数据目录和 daemon PID 共用同一短地址。 */
export function temporarySecretSocketPath(dataDir: string, pid: number, usage: 'listen' | 'connect' = 'connect'): string {
    if (!Number.isInteger(pid) || pid <= 0 || pid > 0x7fff_ffff) throw new Error('Invalid secret delivery daemon PID')
    const name = `${pid}.sock`
    const path = join(dataDir, 'secret-ipc', name)
    const uid = process.geteuid?.()
    if (usage === 'listen') {
        // 原目录仍保存宿主登记；缩短地址不能绕过原有权限闸门。
        try { requirePrivateSocketDirectory(dirname(path), uid, true) } catch {
            throw new Error('Secret delivery directory is not private or cannot be created')
        }
    }
    if (Buffer.byteLength(path) <= maxSocketPathBytes) return path

    try {
        const root = statSync(socketRuntimeRoot)
        // 系统目录须由 root 持有；若允许其他用户写入，则 sticky bit 必须保护已有条目。
        if (uid === undefined || !root.isDirectory() || root.uid !== 0 || ((root.mode & 0o022) !== 0 && (root.mode & 0o1000) === 0)) {
            throw new Error('Unsafe secret delivery runtime directory')
        }
        const instance = createHash('sha256').update(realpathSync(dataDir)).digest('hex').slice(0, 32)
        const folder = join(socketRuntimeRoot, `mobi-secret-${uid}-${instance}`)
        requirePrivateSocketDirectory(folder, uid, usage === 'listen')
        return join(folder, name)
    } catch {
        throw new Error(`Secret delivery Unix socket path exceeds ${maxSocketPathBytes} bytes; private short address unavailable`)
    }
}

/** 连接端不创建目录；不可用地址与同步连接异常均交给调用者按本机交付失败处理。 */
export function connectTemporarySecretSocket(dataDir: string, pid: number): Socket | undefined {
    try { return createConnection(temporarySecretSocketPath(dataDir, pid)) } catch { return undefined }
}

/** 每端严格按序读取有限的 JSON 行。坏帧只报固定错误，不携带内容或底层解析异常。 */
export class SecretFrames {
    private readonly chunks: AsyncIterator<Uint8Array>
    private nextBytes = Buffer.alloc(0)

    constructor(input: Readable) {
        this.chunks = input[Symbol.asyncIterator]() as AsyncIterator<Uint8Array>
    }

    async read(limit: number): Promise<unknown> {
        let bytes = this.nextBytes
        this.nextBytes = Buffer.alloc(0)
        try {
            for (;;) {
                const end = bytes.indexOf(10)
                if (end >= 0) {
                    if (end > limit) break
                    this.nextBytes = bytes.subarray(end + 1)
                    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, end))) as unknown
                }
                if (bytes.length > limit) break
                const chunk = await this.chunks.next()
                if (chunk.done) break
                bytes = Buffer.concat([bytes, chunk.value])
            }
        } catch { /* 解析或连接异常不携带原始文本。 */ }
        throw new Error('Invalid secret IPC frame')
    }
}
