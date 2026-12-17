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
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SecretHostRegistry } from '../../../src/temporarySecrets/SecretHostRegistry'
import { createLinuxProcessReader, type ProcessIdentity } from '../../../src/temporarySecrets/processIdentity'

const pid = 23
const bootA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const bootB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const bootIdPath = '/proc/sys/kernel/random/boot_id'

function captureLinux(bootId: string): (pid: number) => ProcessIdentity | null {
    const read = createLinuxProcessReader(path => {
        if (path === bootIdPath) return `${bootId}\n`
        if (path === `/proc/${pid}/stat`) return `${pid} (fixture ) host) S ${['1', ...Array<string>(17).fill('0'), '72'].join(' ')}\n`
        throw new Error('unexpected fixture path')
    })
    if (!read) throw new Error('valid boot ID fixture rejected')
    return queryPid => {
        const identity = read(queryPid)
        return identity && { pid: identity.pid, startFingerprint: identity.startFingerprint }
    }
}

test('Linux 登记仅在同一 boot 和同一进程指纹下恢复', () => {
    const folder = mkdtempSync(join(tmpdir(), 'mobi-registry-test-'))
    try {
        const captureA = captureLinux(bootA)
        const identityA = captureA(pid)!
        const identityB = captureLinux(bootB)(pid)!
        expect(new SecretHostRegistry(folder, captureA).register(pid)).toBeFunction()
        expect(new SecretHostRegistry(folder, captureLinux(bootA)).getLive(identityA)).toEqual(identityA)
        expect(new SecretHostRegistry(folder, captureLinux(bootB)).getLive(identityB)).toBeUndefined()
    } finally {
        rmSync(folder, { recursive: true, force: true })
    }
})

test('Linux 拒绝遗留的纯 tick 登记，macOS 保留原指纹兼容', () => {
    const folder = mkdtempSync(join(tmpdir(), 'mobi-registry-test-'))
    const legacyLinux = { pid, startFingerprint: '72' }
    const darwin = { pid, startFingerprint: '1740000000:22' }
    try {
        const path = join(folder, 'hosts.json')
        writeFileSync(path, JSON.stringify([legacyLinux]), { mode: 0o600 })
        expect(new SecretHostRegistry(folder, captureLinux(bootA)).getLive(captureLinux(bootA)(pid)!)).toBeUndefined()
        // 旧格式即使恰好能让活性读取返回相同文本，登记文件也不恢复它。
        expect(new SecretHostRegistry(folder, () => legacyLinux).getLive(legacyLinux)).toBeUndefined()
        writeFileSync(path, JSON.stringify([darwin]), { mode: 0o600 })
        expect(new SecretHostRegistry(folder, () => darwin).getLive(darwin)).toEqual(darwin)
    } finally {
        rmSync(folder, { recursive: true, force: true })
    }
})

test('Linux boot ID 缺失或无效时不启用身份读取', () => {
    expect(createLinuxProcessReader(() => { throw new Error('fixture unavailable') })).toBeNull()
    expect(createLinuxProcessReader(() => 'not-a-boot-id\n')).toBeNull()
})
