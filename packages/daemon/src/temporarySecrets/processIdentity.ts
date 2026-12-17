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

import { dlopen, ptr } from 'bun:ffi'
import { readFileSync, readlinkSync } from 'node:fs'
import type { Socket } from 'node:net'

export type ProcessIdentity = Readonly<{ pid: number; startFingerprint: string }>

type ProcessInfo = ProcessIdentity & { parentPid: number }
type NativeIdentity = {
    readPeerPid: (fd: number, daemonUid: number) => number | null
    readProcess: (pid: number) => ProcessInfo | null
}

const maxProcessDepth = 32
const maxInt32 = 0x7fff_ffff
const getsockopt = { args: ['i32', 'i32', 'i32', 'ptr', 'ptr'], returns: 'i32' } as const

function validPid(pid: unknown): pid is number {
    return typeof pid === 'number' && Number.isInteger(pid) && pid > 0 && pid <= maxInt32
}

function darwinIdentity(): NativeIdentity {
    const { symbols } = dlopen('/usr/lib/libSystem.B.dylib', {
        getsockopt,
        getpeereid: { args: ['i32', 'ptr', 'ptr'], returns: 'i32' },
        proc_pidinfo: { args: ['i32', 'i32', 'u64', 'ptr', 'i32'], returns: 'i32' },
    })
    const SOL_LOCAL = 0
    const LOCAL_PEERPID = 2
    const PROC_PIDTBSDINFO = 3
    const SZOMB = 5
    return {
        readPeerPid(fd, daemonUid) {
            const uid = new Uint32Array(1)
            const gid = new Uint32Array(1)
            if (symbols.getpeereid(fd, ptr(uid), ptr(gid)) !== 0 || uid[0] !== daemonUid) return null
            const pid = new Int32Array(1)
            const length = new Uint32Array([pid.byteLength])
            const status = symbols.getsockopt(fd, SOL_LOCAL, LOCAL_PEERPID, ptr(pid), ptr(length))
            return status === 0 && length[0] === pid.byteLength && validPid(pid[0]) ? pid[0] : null
        },
        readProcess(pid) {
            // <sys/proc_info.h> 的 proc_bsdinfo。在两种 Darwin 架构上布局相同；
            // 与 ps 的秒级格式不同，同一次内核查询提供父 PID 和微秒级出生时间。
            const info = new Uint32Array(34)
            if (symbols.proc_pidinfo(pid, PROC_PIDTBSDINFO, 0n, ptr(info), info.byteLength) !== info.byteLength) return null
            const [, status, , actualPid, parentPid] = info
            if (actualPid !== pid || !status || status >= SZOMB || parentPid === undefined) return null
            const [seconds, micros] = new BigUint64Array(info.buffer, 120, 2)
            if (!seconds || micros === undefined || micros >= 1_000_000n) return null
            return { pid, parentPid, startFingerprint: `${seconds}:${micros}` }
        },
    }
}

const linuxBootIdPart = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/u
const linuxBootIdPattern = new RegExp(`^${linuxBootIdPart.source}$`, 'u')
// Darwin 保留原有的秒:微秒格式；Linux 遗留的纯 tick 不再是可恢复身份。
export const storedProcessFingerprintPattern = new RegExp(`^(?:\\d+:\\d+|linux:${linuxBootIdPart.source}:\\d+)$`, 'u')

/** starttime 是开机后的 tick，只能与同一次启动的 boot ID 一起识别进程。 */
export function createLinuxProcessReader(read: (path: string) => string): NativeIdentity['readProcess'] | null {
    let bootId: string
    try { bootId = read('/proc/sys/kernel/random/boot_id').trim() } catch { return null }
    if (!linuxBootIdPattern.test(bootId)) return null
    return pid => parseLinuxProcessStat(pid, read(`/proc/${pid}/stat`), bootId)
}

function parseLinuxProcessStat(pid: number, stat: string, bootId: string): ProcessInfo | null {
    // /proc/<pid>/stat 的 comm 字段可以包含空格、换行和括号；只有最后一个右括号是字段边界。
    const endOfComm = stat.lastIndexOf(') ')
    if (!stat.startsWith(`${pid} (`) || endOfComm < `${pid} (`.length) return null
    const fields = stat.slice(endOfComm + 2).trimEnd().split(' ')
    const [state, parent] = fields
    const startTicks = fields[19] // man proc_pid_stat: 第 22 字段；这里从第 3 字段开始。
    if (!state || !/^[RSDTtIWP]$/.test(state) || !parent || !/^\d+$/.test(parent) || !startTicks || !/^\d+$/.test(startTicks)) return null
    const parentPid = Number(parent)
    if (parentPid !== 0 && !validPid(parentPid)) return null
    return { pid, parentPid, startFingerprint: `linux:${bootId}:${startTicks}` }
}

function linuxIdentity(): NativeIdentity | null {
    // SO_PEERCRED 按调用进程的 PID namespace 返回 PID；不能拿明显不对应的 procfs 去查。
    if (readlinkSync('/proc/self') !== String(process.pid)) return null
    const readProcess = createLinuxProcessReader(path => readFileSync(path, 'utf8'))
    if (!readProcess) return null
    const { symbols } = dlopen('libc.so.6', { getsockopt })
    const SOL_SOCKET = 1
    const SO_PEERCRED = 17
    return {
        readPeerPid(fd, daemonUid) {
            // <sys/socket.h> 的 struct ucred: pid_t、uid_t、gid_t，各 32 位，UID 无符号。
            const credentials = new Uint32Array(3)
            const length = new Uint32Array([credentials.byteLength])
            const status = symbols.getsockopt(fd, SOL_SOCKET, SO_PEERCRED, ptr(credentials), ptr(length))
            const [pid, uid] = credentials
            return status === 0 && length[0] === credentials.byteLength && uid === daemonUid && validPid(pid) ? pid : null
        },
        readProcess,
    }
}

function loadNativeIdentity(): NativeIdentity | null {
    try {
        if (process.platform === 'darwin') return darwinIdentity()
        if (process.platform === 'linux') return linuxIdentity()
        return null
    } catch {
        return null
    }
}

let native: NativeIdentity | null | undefined
function nativeIdentity(): NativeIdentity | null {
    if (native === undefined) native = loadNativeIdentity()
    return native
}

export function supportsSecretPeerIdentity(): boolean {
    return nativeIdentity() !== null && typeof process.geteuid === 'function'
}

/**
 * 只用于 daemon 刚 accept 的 Unix stream socket；取凭据与检查进程树不可跨异步间隙或缓存 PID。
 * 内核返回的是连接时的 PID/UID，不是当前持有该描述符的进程，也不是可固定进程生命周期的句柄。
 */
export function readPeerPid(socket: Socket): number | null {
    try {
        if (socket.destroyed) return null
        // Bun 1.4.2 的 node:net 没有公开 fd；仅在这里读取实测的 accepted handle，不做猜测或回退。
        const fd = (socket as Socket & { _handle?: { fd?: unknown } })._handle?.fd
        if (typeof fd !== 'number' || !Number.isInteger(fd) || fd < 0 || fd > maxInt32) return null
        const daemonUid = process.geteuid?.()
        if (daemonUid === undefined) return null
        return nativeIdentity()?.readPeerPid(fd, daemonUid) ?? null
    } catch {
        return null
    }
}

/** 只登记 daemon 自己 spawn 后得到的 PID；不接受客户端自报 PID。重载登记时仍须与内核实时身份匹配。 */
export function captureProcessIdentity(pid: number): ProcessIdentity | null {
    if (!validPid(pid)) return null
    try {
        const info = nativeIdentity()?.readProcess(pid)
        return info ? Object.freeze({ pid, startFingerprint: info.startFingerprint }) : null
    } catch {
        return null
    }
}

/** 只认可仍存活的登记进程本身或后代；最多检查 32 个进程，不用名字、命令行或调用方自报的祖先。 */
export function isInProcessTree(pid: number | null, expected: ProcessIdentity | null, directChildOnly = false): boolean {
    if (!validPid(pid) || !expected || !validPid(expected.pid)) return false
    const os = nativeIdentity()
    if (!os) return false
    const path: ProcessInfo[] = []
    const visited = new Set<number>()
    try {
        for (let current = pid; path.length < maxProcessDepth; ) {
            if (!validPid(current) || visited.has(current)) return false
            const info = os.readProcess(current)
            if (!info) return false
            path.push(info)
            if (current === expected.pid) {
                if (info.startFingerprint !== expected.startFingerprint || (directChildOnly && path.length !== 2)) return false
                // 回读整条链，拒绝遍历期间观察到的进程更替或重新托管，不把多次取样当成原子快照。
                return path.reverse().every(previous => {
                    const live = os.readProcess(previous.pid)
                    return live?.startFingerprint === previous.startFingerprint && live.parentPid === previous.parentPid
                })
            }
            visited.add(current)
            current = info.parentPid
        }
    } catch {
        return false
    }
    return false
}
