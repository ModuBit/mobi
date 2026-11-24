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

import { crc32, inflateRawSync } from 'node:zlib'
import { digest, object, parsePluginJson, type JsonObject, type PluginFiles, type PluginRead } from './pluginFiles'

const MAX_ARCHIVE_BYTES = 16 << 20
const MAX_MANIFEST_BYTES = 1 << 20
const MAX_ARCHIVE_ENTRIES = 8192
const END_RECORD = 0x06054b50
const CENTRAL_HEADER = 0x02014b50
const LOCAL_HEADER = 0x04034b50
const DESCRIPTOR_SIGNATURE = 0x08074b50
const DESCRIPTOR_FLAG = 8
const SUPPORTED_FLAGS = 0b1110 | (1 << 11)

type BundleRead<T> = PluginRead<T> | { ok: false; reason: 'unsupported-bundle' }
const notSupported = { ok: false, reason: 'unsupported-bundle' } as const
const limit = { ok: false, reason: 'limit' } as const
const unsafe = { ok: false, reason: 'unsafe-path' } as const

function findEnd(data: Buffer): number {
    // EOCD 可含有限长度注释，要求其记录正好落在文件尾。
    for (let end = data.length - 22; end >= Math.max(0, data.length - 22 - 0xffff); end--) {
        if (data.readUInt32LE(end) === END_RECORD && end + 22 + data.readUInt16LE(end + 20) === data.length) return end
    }
    return -1
}

function isSafeName(name: string): boolean {
    if (!name || name.length > 4096 || name.startsWith('/') || /^[a-z]:/i.test(name) || name.includes('\\') || name.includes('\0')) return false
    return name.replace(/\/$/, '').split('/').every(part => part !== '' && part !== '.' && part !== '..')
}

type ZipEntry = { flags: number; method: number; crc: number; packed: number; size: number; local: number; name: Buffer }

function readLocalRange(zip: Buffer, startOfDirectory: number, entry: ZipEntry) {
    const { local, flags, method, crc, size, packed, name } = entry
    if (local + 30 > startOfDirectory || zip.readUInt32LE(local) !== LOCAL_HEADER) return undefined
    if (zip.readUInt16LE(local + 6) !== flags || zip.readUInt16LE(local + 8) !== method) return undefined
    const localNameLength = zip.readUInt16LE(local + 26)
    const dataStart = local + 30 + localNameLength + zip.readUInt16LE(local + 28)
    const dataEnd = dataStart + packed
    if (dataEnd > startOfDirectory || !zip.subarray(local + 30, local + 30 + localNameLength).equals(name)) return undefined
    const localValues = [zip.readUInt32LE(local + 14), zip.readUInt32LE(local + 18), zip.readUInt32LE(local + 22)]
    const expected = [crc, packed, size]
    const descriptor = Boolean(flags & DESCRIPTOR_FLAG)
    if (localValues.some((value, i) => value !== expected[i] && !(descriptor && value === 0))) return undefined
    let end = dataEnd
    if (descriptor) {
        if (end + 12 > startOfDirectory) return undefined
        if (zip.readUInt32LE(end) === DESCRIPTOR_SIGNATURE && end + 16 <= startOfDirectory) end += 4
        if (expected.some((value, i) => value !== zip.readUInt32LE(end + 4 * i))) return undefined
        end += 12
    }
    return { dataStart, dataEnd, end }
}

/** 只接受普通单盘 ZIP；中央目录和局部头互验，且只解压根 manifest，不提取归档。 */
function readManifest(zip: Buffer): BundleRead<JsonObject> {
    const eocd = findEnd(zip)
    if (eocd < 0 || zip.readUInt16LE(eocd + 4) !== 0 || zip.readUInt16LE(eocd + 6) !== 0) return notSupported
    const count = zip.readUInt16LE(eocd + 10)
    if (count > MAX_ARCHIVE_ENTRIES) return limit
    if (count !== zip.readUInt16LE(eocd + 8)) return notSupported
    const centralSize = zip.readUInt32LE(eocd + 12)
    const centralStart = zip.readUInt32LE(eocd + 16)
    if (centralStart + centralSize !== eocd) return notSupported
    const decoder = new TextDecoder('utf-8', { fatal: true })
    const names = new Set<string>()
    const ranges: Array<{ start: number; end: number }> = []
    let manifest: { entry: ZipEntry; data: Buffer } | undefined
    let offset = centralStart
    for (let i = 0; i < count; i++) {
        if (offset + 46 > eocd || zip.readUInt32LE(offset) !== CENTRAL_HEADER) return notSupported
        const nameLength = zip.readUInt16LE(offset + 28)
        const next = offset + 46 + nameLength + zip.readUInt16LE(offset + 30) + zip.readUInt16LE(offset + 32)
        if (next > eocd || zip.readUInt16LE(offset + 34) !== 0) return notSupported
        const attributes = zip.readUInt32LE(offset + 38)
        const mode = attributes >>> 16 & 0o170000
        const entry: ZipEntry = {
            flags: zip.readUInt16LE(offset + 8), method: zip.readUInt16LE(offset + 10), crc: zip.readUInt32LE(offset + 16),
            packed: zip.readUInt32LE(offset + 20), size: zip.readUInt32LE(offset + 24), local: zip.readUInt32LE(offset + 42),
            name: zip.subarray(offset + 46, offset + 46 + nameLength),
        }
        offset = next
        let name: string
        try { name = decoder.decode(entry.name) } catch { return notSupported }
        if (!isSafeName(name)) return unsafe
        const directory = name.endsWith('/')
        if ((mode !== 0 && mode !== (directory ? 0o040000 : 0o100000)) || (!directory && attributes & 0x10)) return unsafe
        const key = name.replace(/\/$/, '').normalize('NFC').toLowerCase()
        if (names.has(key)) return notSupported
        names.add(key)
        if ((entry.flags & ~SUPPORTED_FLAGS) !== 0 || (entry.method !== 0 && entry.method !== 8)) return notSupported
        const range = readLocalRange(zip, centralStart, entry)
        if (!range) return notSupported
        ranges.push({ start: entry.local, end: range.end })
        if (name === 'manifest.json') manifest = { entry, data: zip.subarray(range.dataStart, range.dataEnd) }
    }
    if (!manifest || offset !== eocd) return notSupported
    ranges.sort((a, b) => a.start - b.start)
    if (ranges.some((range, i) => i > 0 && ranges[i - 1]!.end > range.start)) return notSupported
    const { entry, data } = manifest
    if (entry.size > MAX_MANIFEST_BYTES || entry.packed > MAX_MANIFEST_BYTES) return limit
    try {
        const plain = entry.method === 0 ? data : inflateRawSync(data, { maxOutputLength: Math.max(1, entry.size) })
        if (plain.length !== entry.size || crc32(plain) !== entry.crc) return notSupported
        const parsed = parsePluginJson(plain)
        return parsed.ok ? parsed : notSupported
    } catch {
        return notSupported
    }
}

function nonEmptyString(value: unknown): value is string {
    return typeof value === 'string' && value.trim() !== ''
}

function validStdioFields(config: JsonObject): boolean {
    const { command, args, env } = config
    const envObject = object(env)
    return (command === undefined || nonEmptyString(command)) &&
        (args === undefined || (Array.isArray(args) && args.every(arg => typeof arg === 'string'))) &&
        (env === undefined || (!!envObject && Object.values(envObject).every(value => typeof value === 'string')))
}

/** 只识别本轮支持的 manifest 版本及 stdio 声明；不解析变量、平台映射或包内载荷。 */
export function readLocalPluginBundle(files: PluginFiles, root: string, path: string): BundleRead<{ name: string; config: JsonObject; revision: string }> {
    const data = files.bytes(root, path, MAX_ARCHIVE_BYTES)
    if (!data.ok) return data
    const manifest = readManifest(data.value)
    if (!manifest.ok) return manifest
    const { manifest_version: modern, dxt_version: legacy, name, version, description, author, server: rawServer } = manifest.value
    if (!(typeof modern === 'string' ? /^0\.[123]$/.test(modern) : modern === undefined && legacy === '0.1') ||
        (legacy !== undefined && typeof legacy !== 'string') || !nonEmptyString(name) || !nonEmptyString(version) ||
        typeof description !== 'string' || !nonEmptyString(object(author)?.name)) return notSupported
    const server = object(rawServer)
    if (!server || (server.type !== 'node' && server.type !== 'python' && server.type !== 'binary') ||
        !nonEmptyString(server.entry_point)) return notSupported
    if (!isSafeName(server.entry_point) || server.entry_point.endsWith('/')) return unsafe
    const config = object(server.mcp_config)
    if (!config || !nonEmptyString(config.command) || config.type !== undefined || config.url !== undefined || !validStdioFields(config)) return notSupported
    if (config.platform_overrides !== undefined) {
        const overrides = object(config.platform_overrides)
        if (!overrides || !Object.values(overrides).every(raw => {
            const override = object(raw)
            return !!override && validStdioFields(override)
        })) return notSupported
    }
    return { ok: true, value: { name, config, revision: digest(data.value) } }
}
