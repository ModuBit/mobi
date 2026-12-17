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

import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { captureProcessIdentity, isInProcessTree, storedProcessFingerprintPattern, type ProcessIdentity } from './processIdentity'

const storedHosts = z.array(z.strictObject({ pid: z.number().int().positive(), startFingerprint: z.string().regex(storedProcessFingerprintPattern) })).max(2048)

/**
 * 只持久化执行器亲自启动过的 PID 与内核启动指纹，供未重启的宿主重新使用新值。
 * 不写敏感值、申请、许可、会话行或从 socket/Webhook 自报的身份。
 */
export class SecretHostRegistry {
    private readonly hosts = new Map<number, ProcessIdentity>()
    private path: string | undefined

    constructor(folder: string, private readonly capture = captureProcessIdentity) {
        try {
            mkdirSync(folder, { recursive: true, mode: 0o700 })
            const dir = lstatSync(folder)
            if (!dir.isDirectory() || dir.uid !== process.geteuid?.() || (dir.mode & 0o077) !== 0) return
            this.path = join(folder, 'hosts.json')
            const file = lstatSync(this.path)
            if (!file.isFile() || file.uid !== dir.uid || (file.mode & 0o077) !== 0 || file.size > 262_144) return
            const input: unknown = JSON.parse(readFileSync(this.path, 'utf8'))
            const parsed = storedHosts.safeParse(input)
            if (parsed.success) for (const host of parsed.data) if (this.stillAlive(host)) this.hosts.set(host.pid, host)
        } catch { /* 没有可恢复的执行器身份时默认拒绝旧进程。 */ }
    }

    register(pid: number): (() => void) | undefined {
        const identity = this.capture(pid)
        if (!identity) return
        this.hosts.set(pid, identity)
        this.save()
        return () => {
            if (this.hosts.get(pid) !== identity) return
            this.hosts.delete(pid)
            this.save()
        }
    }

    getLive(peer: ProcessIdentity): ProcessIdentity | undefined {
        const host = this.hosts.get(peer.pid)
        return host?.startFingerprint === peer.startFingerprint && this.stillAlive(host) ? host : undefined
    }

    hasDescendant(peer: ProcessIdentity): boolean {
        if (!this.stillAlive(peer)) return false
        for (const host of this.hosts.values()) {
            if (isInProcessTree(peer.pid, host)) return true
        }
        return false
    }

    private stillAlive(identity: ProcessIdentity): boolean {
        return this.capture(identity.pid)?.startFingerprint === identity.startFingerprint
    }

    private save(): void {
        if (!this.path) return
        try {
            const entries = [...this.hosts.values()].filter(host => this.stillAlive(host))
            // 临时文件仅含 OS 身份指纹，从不包含明文或许可。
            const next = `${this.path}.${process.pid}.next`
            writeFileSync(next, JSON.stringify(entries), { mode: 0o600 })
            chmodSync(next, 0o600)
            renameSync(next, this.path)
        } catch { /* 不因不可恢复的旧宿主记录阻断会话本身。 */ }
    }
}
