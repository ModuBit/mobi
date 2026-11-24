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
import { closeSync, constants, fstatSync, lstatSync, openSync, opendirSync, readSync, realpathSync, type Stats } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

const MAX_FILE_BYTES = 1 << 20
const MAX_SCAN_BYTES = 32 << 20
const MAX_SCAN_ENTRIES = 8192
const MAX_DEPTH = 64

export type PluginReadIssue = 'missing' | 'unreadable' | 'unsafe-path' | 'not-regular' | 'limit' | 'invalid'
export type PluginRead<T> = { ok: true; value: T } | { ok: false; reason: PluginReadIssue }
export type JsonObject = Record<string, unknown>

export function object(value: unknown): JsonObject | undefined {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : undefined
}

export function digest(value: string | Uint8Array): string {
    return createHash('sha256').update(value).digest('hex')
}

/** 文件解析已限制深度。键顺序、空白不应因 CLI 重写 JSON 而使同配置换轮。 */
export function canonical(value: unknown): string {
    return JSON.stringify(value, (_key, part: unknown) => {
        const obj = object(part)
        return obj ? Object.fromEntries(Object.keys(obj).sort().map(k => [k, obj[k]])) : part
    })
}

export function absolutePath(value: unknown): value is string {
    return typeof value === 'string' && value.length <= 4096 && isAbsolute(value) && !value.includes('\0') && !value.includes('\\')
        && !value.split(sep).includes('..')
}

/** 宿主显式给出的根允许别名（例如 macOS /var）；根以下的数据路径另行逐段检查。 */
export function hostPath(path: string): string {
    try { return realpathSync(path) } catch { return resolve(path) }
}

export function under(root: string, path: string): string | undefined {
    const rel = relative(root, path)
    return rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel) ? undefined : rel
}

function failure<T>(reason: PluginReadIssue): PluginRead<T> { return { ok: false, reason } }

function ioFailure<T>(error: unknown): PluginRead<T> {
    const code = (error as NodeJS.ErrnoException).code
    switch (code) {
        case 'ENOENT': return failure('missing')
        case 'ELOOP': return failure('unsafe-path')
        case 'ENOTDIR': return failure('not-regular')
        default: return failure('unreadable')
    }
}

function jsonDepthAllowed(value: unknown, depth = 0): boolean {
    if (value === null || typeof value !== 'object') return true
    if (depth >= MAX_DEPTH) return false
    return Object.values(value).every(part => jsonDepthAllowed(part, depth + 1))
}

function sameInode(a: Stats, b: Stats): boolean { return a.dev === b.dev && a.ino === b.ino }

function unchanged(a: Stats, b: Stats): boolean {
    return sameInode(a, b) && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs
}

export function parsePluginJson(bytes: Uint8Array): PluginRead<JsonObject> {
    try {
        const json: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
        const value = object(json)
        return value && jsonDepthAllowed(value) ? { ok: true, value } : failure('invalid')
    } catch {
        return failure('invalid')
    }
}

export class PluginFiles {
    private bytesLeft = MAX_SCAN_BYTES
    private entriesLeft = MAX_SCAN_ENTRIES
    private readonly directories = new Map<string, Stats>()

    private sameDirectory(path: string, stat: Stats): boolean {
        const previous = this.directories.get(path)
        return !previous || sameInode(previous, stat)
    }

    /** 只接受根内相对路径；保守地不跟随任何内容软链。 */
    private inspect(root: string, ref: string) {
        const parts = ref.split('/')
        if (ref.length > 4096 || isAbsolute(ref) || ref.includes('\\') || ref.includes('\0') || parts.includes('..')) {
            return failure<never>('unsafe-path')
        }
        const segments = parts.filter(part => part && part !== '.')
        if (segments.length > MAX_DEPTH) return failure<never>('limit')
        let path = root
        try {
            let stat = lstatSync(path)
            for (const part of segments) {
                if (stat.isSymbolicLink() || !this.sameDirectory(path, stat)) return failure<never>('unsafe-path')
                if (!stat.isDirectory()) return failure<never>('not-regular')
                path = join(path, part)
                stat = lstatSync(path)
            }
            if (stat.isSymbolicLink() || !this.sameDirectory(path, stat) || realpathSync(path) !== path) return failure<never>('unsafe-path')
            return { ok: true as const, value: { path, stat } }
        } catch (error) {
            return ioFailure<never>(error)
        }
    }

    directory(root: string, ref = '.') {
        if (this.entriesLeft-- <= 0) return failure<string>('limit')
        const found = this.inspect(root, ref)
        if (!found.ok) return found
        if (!found.value.stat.isDirectory()) return failure<string>('not-regular')
        this.directories.set(found.value.path, found.value.stat)
        return { ok: true as const, value: found.value.path }
    }

    list(root: string, ref: string) {
        const folder = this.directory(root, ref)
        if (!folder.ok) return folder
        const entries: Array<{ name: string; directory: boolean; symlink: boolean }> = []
        try {
            const before = this.inspect(root, ref)
            if (!before.ok) return before
            const dir = opendirSync(folder.value)
            try {
                const opened = this.inspect(root, ref)
                if (!opened.ok) return opened
                if (!unchanged(before.value.stat, opened.value.stat)) return failure<typeof entries>('unreadable')
                for (let item = dir.readSync(); item; item = dir.readSync()) {
                    if (this.entriesLeft-- <= 0) return failure<typeof entries>('limit')
                    entries.push({ name: item.name, directory: item.isDirectory(), symlink: item.isSymbolicLink() })
                }
                const after = this.inspect(root, ref)
                if (!after.ok) return after
                if (!unchanged(before.value.stat, after.value.stat)) return failure<typeof entries>('unreadable')
            } finally { dir.closeSync() }
            return { ok: true as const, value: entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0) }
        } catch (error) {
            return ioFailure<typeof entries>(error)
        }
    }

    bytes(root: string, ref: string, maxBytes = MAX_FILE_BYTES): PluginRead<Buffer> {
        if (this.entriesLeft-- <= 0) return failure('limit')
        const found = this.inspect(root, ref)
        if (!found.ok) return found
        const { path, stat } = found.value
        if (!stat.isFile()) return failure('not-regular')
        if (stat.size > maxBytes || stat.size + 1 > this.bytesLeft) return failure('limit')
        try {
            // 打开后再次核对目录链和 inode；即使检查后文件被换成 FIFO 也不阻塞。
            const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
            try {
                const opened = fstatSync(fd)
                const current = this.inspect(root, ref)
                if (!current.ok) return current
                if (!opened.isFile() || !sameInode(opened, stat) || !sameInode(opened, current.value.stat)) return failure('unsafe-path')
                if (opened.size > maxBytes || opened.size + 1 > this.bytesLeft) return failure('limit')
                const buffer = Buffer.allocUnsafe(opened.size + 1)
                this.bytesLeft -= buffer.length
                let size = 0
                while (size < buffer.length) {
                    const read = readSync(fd, buffer, size, buffer.length - size, null)
                    if (read === 0) break
                    size += read
                }
                const end = fstatSync(fd)
                const linked = this.inspect(root, ref)
                if (!linked.ok) return linked
                if (!sameInode(end, linked.value.stat)) return failure('unsafe-path')
                if (size !== opened.size || !unchanged(opened, end) || !unchanged(end, linked.value.stat)) return failure('unreadable')
                return { ok: true, value: buffer.subarray(0, size) }
            } finally { closeSync(fd) }
        } catch (error) {
            return ioFailure(error)
        }
    }

    text(root: string, ref: string): PluginRead<string> {
        const bytes = this.bytes(root, ref)
        if (!bytes.ok) return bytes
        try { return { ok: true, value: new TextDecoder('utf-8', { fatal: true }).decode(bytes.value) } }
        catch { return failure('invalid') }
    }

    json(root: string, ref: string): PluginRead<JsonObject> {
        const bytes = this.bytes(root, ref)
        return bytes.ok ? parsePluginJson(bytes.value) : bytes
    }
}
