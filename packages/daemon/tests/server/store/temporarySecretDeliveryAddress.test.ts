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
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { temporarySecretSocketPath } from '@mobi/node-core/utils/secretFrames'
import { startSecretDelivery } from '../../../src/temporarySecrets/delivery'
import { TemporarySecrets } from '../../../src/temporarySecrets'

function makeHomes() {
    const root = mkdtempSync('/tmp/mobi-secret-test-')
    const first = join(root, '深'.repeat(35), 'a')
    const second = join(root, '深'.repeat(35), 'b')
    for (const home of [first, second]) mkdirSync(home, { recursive: true, mode: 0o700 })
    return { root, first, second }
}

const authority = { authorize: () => undefined, registerProducer: () => false }
const legacyPathLimit = process.platform === 'linux' ? 107 : 103

test('普通 MOBI_HOME 保留原本机 socket 路径与权限闸门', () => {
    const { root } = makeHomes()
    const path = join(root, 'secret-ipc', '31.sock')
    try {
        expect(temporarySecretSocketPath(root, 31)).toBe(path)
        const boundaryHome = join(root, 'a'.repeat(legacyPathLimit - Buffer.byteLength(path) - 1))
        const boundaryPath = join(boundaryHome, 'secret-ipc', '31.sock')
        expect(Buffer.byteLength(boundaryPath)).toBe(legacyPathLimit)
        expect(temporarySecretSocketPath(boundaryHome, 31)).toBe(boundaryPath)
        mkdirSync(dirname(path), { mode: 0o700 })
        chmodSync(dirname(path), 0o755)
        expect(() => temporarySecretSocketPath(root, 31, 'listen')).toThrow('not private')
        expect(lstatSync(dirname(path)).mode & 0o777).toBe(0o755)
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
})

test('深 MOBI_HOME 以 UTF-8 字节判断，监听与连接使用同一有界私有地址', async () => {
    const { root, first, second } = makeHomes()
    const privateDirs = new Set<string>()
    let stop: (() => Promise<void>) | undefined
    try {
        const legacy = join(first, 'secret-ipc', `${process.pid}.sock`)
        expect(legacy.length).toBeLessThanOrEqual(103)
        expect(Buffer.byteLength(legacy)).toBeGreaterThan(legacyPathLimit)
        const path = temporarySecretSocketPath(first, process.pid, 'listen')
        expect(Buffer.byteLength(path)).toBeLessThanOrEqual(103)
        privateDirs.add(dirname(path))
        const otherPath = temporarySecretSocketPath(second, process.pid, 'listen')
        expect(dirname(otherPath)).not.toBe(dirname(path))
        privateDirs.add(dirname(otherPath))
        expect(temporarySecretSocketPath(first, process.pid + 1, 'listen')).not.toBe(path)
        expect(lstatSync(dirname(path)).mode & 0o777).toBe(0o700)

        const hosts = join(dirname(legacy), 'hosts.json')
        writeFileSync(hosts, '[]', { mode: 0o600 })
        stop = await startSecretDelivery(first, new TemporarySecrets(), authority)
        expect(temporarySecretSocketPath(first, process.pid)).toBe(path)
        expect(lstatSync(path).isSocket()).toBe(true)
        expect(lstatSync(path).mode & 0o777).toBe(0o600)
        await stop()
        stop = undefined
        expect(existsSync(path)).toBe(false)
        expect(readFileSync(hosts, 'utf8')).toBe('[]')
        expect(lstatSync(dirname(otherPath)).isDirectory()).toBe(true)
    } finally {
        await stop?.()
        for (const dir of privateDirs) rmSync(dir, { recursive: true, force: true })
        rmSync(root, { recursive: true, force: true })
    }
})

test('深 MOBI_HOME 的短地址必须私有，既有宽权限目录或链接不会被接管', async () => {
    const { root, first, second } = makeHomes()
    const diagnostic = `Unix socket path exceeds ${legacyPathLimit} bytes`
    let folder: string | undefined
    try {
        const oldDir = join(first, 'secret-ipc')
        mkdirSync(oldDir, { mode: 0o700 })
        chmodSync(oldDir, 0o755)
        expect(() => temporarySecretSocketPath(first, 31, 'listen')).toThrow('not private')
        chmodSync(oldDir, 0o700)
        const path = temporarySecretSocketPath(first, 31, 'listen')
        expect(Buffer.byteLength(path)).toBeLessThanOrEqual(103)
        folder = dirname(path)
        chmodSync(folder, 0o755)
        for (const usage of ['listen', 'connect'] as const) {
            expect(() => temporarySecretSocketPath(first, 31, usage)).toThrow(diagnostic)
        }
        await expect(startSecretDelivery(first, new TemporarySecrets(), authority)).rejects.toThrow(diagnostic)
        expect(lstatSync(folder).mode & 0o777).toBe(0o755)
        rmSync(folder, { recursive: true })
        symlinkSync(second, folder)
        expect(() => temporarySecretSocketPath(first, 31, 'listen')).toThrow(diagnostic)
        expect(lstatSync(folder).isSymbolicLink()).toBe(true)
    } finally {
        if (folder) rmSync(folder, { recursive: true, force: true })
        rmSync(root, { recursive: true, force: true })
    }
})
