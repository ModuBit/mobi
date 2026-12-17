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

import { expect, test } from 'bun:test'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createConnection, createServer, Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { captureProcessIdentity, isInProcessTree, readPeerPid } from '../../../src/temporarySecrets/processIdentity'

const supported = process.platform === 'darwin' || process.platform === 'linux'
const connectProgram = `import { createConnection } from 'node:net'; createConnection(process.argv[1]);`

function requireIdentity(pid: number) {
    const identity = captureProcessIdentity(pid)
    if (!identity) throw new Error(`未取得测试进程身份：${pid}`)
    return identity
}

test.skipIf(!supported)('从真实 Unix socket 读取连接进程 PID，并匹配登记宿主及其子进程', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'mobi-peer-'))
    const path = join(directory, 'peer.sock')
    let accepted: Socket | undefined
    const server = createServer(socket => { accepted = socket })
    let host: ReturnType<typeof Bun.spawn> | undefined
    try {
        server.listen(path)
        await once(server, 'listening')
        const connected = once(server, 'connection')
        host = Bun.spawn([process.execPath, '-e', `
            const child = Bun.spawn([process.execPath, '-e', process.argv[1], process.argv[2]],
                { stdio: ['ignore', 'ignore', 'inherit'] });
            process.on('SIGTERM', () => child.kill());
            await child.exited;
        `, connectProgram, path], { stdio: ['ignore', 'ignore', 'inherit'] })
        const identity = requireIdentity(host.pid)
        const peer = readPeerPid((await connected)[0] as Socket)
        expect(peer).not.toBeNull()
        expect(peer).not.toBe(process.pid)
        expect(peer).not.toBe(host.pid)
        if (peer === null) throw new Error('未取得 Unix socket 对端 PID')
        expect(isInProcessTree(host.pid, identity)).toBe(true)
        expect(isInProcessTree(peer, identity)).toBe(true)
        expect(isInProcessTree(process.pid, identity)).toBe(false)
        expect(isInProcessTree(peer, { ...identity, startFingerprint: 'stale' })).toBe(false)
    } finally {
        accepted?.destroy()
        server.close()
        if (host) {
            host.kill()
            await host.exited
        }
        rmSync(directory, { recursive: true, force: true })
    }
})

test.skipIf(!supported)('普通 TCP 对端不能作为本地进程凭据', async () => {
    const server = createServer()
    let client: Socket | undefined
    let accepted: Socket | undefined
    try {
        server.listen(0, '127.0.0.1')
        await once(server, 'listening')
        const address = server.address()
        if (!address || typeof address === 'string') throw new Error('未取得测试 TCP 端口')
        const connected = once(server, 'connection')
        client = createConnection(address.port, '127.0.0.1')
        accepted = (await connected)[0] as Socket
        expect(readPeerPid(accepted)).toBeNull()
    } finally {
        client?.destroy()
        accepted?.destroy()
        server.close()
    }
})

test('缺少可用描述符时拒绝', () => {
    const socket = new Socket()
    try {
        expect(readPeerPid(socket)).toBeNull()
    } finally {
        socket.destroy()
    }
    expect(readPeerPid(socket)).toBeNull()
})

test.skipIf(!supported)('进程退出后不能用旧登记或无效 PID 匹配', async () => {
    const child = Bun.spawn([process.execPath, '-e', 'setInterval(() => {}, 10000)'])
    let identity
    try {
        identity = requireIdentity(child.pid)
        expect(captureProcessIdentity(child.pid)).toEqual(identity)
    } finally {
        child.kill()
        await child.exited
    }
    expect(captureProcessIdentity(child.pid)).toBeNull()
    expect(isInProcessTree(child.pid, identity)).toBe(false)
    for (const invalid of [0, -1, 1.5, Infinity, 2 ** 31]) {
        expect(captureProcessIdentity(invalid)).toBeNull()
        expect(isInProcessTree(invalid, identity)).toBe(false)
    }
})
