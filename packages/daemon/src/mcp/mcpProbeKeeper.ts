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

import { execFileSync, spawn } from 'node:child_process'
import { closeSync, mkdirSync, readSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

export const MCP_PROBE_KEEPER_COMMAND = '--internal-mcp-probe-keeper'
export const MCP_PROBE_REAP_FAILED = 125
export const MCP_PROBE_HANDOFF = 'handoff'
export const MCP_PROBE_HANDOFF_LIMIT = 1024 * 1024

/** 描述符 3 只接收本机 daemon 选出的配置，不进入 argv、环境变量或日志。 */
export function stageProbeFiles(root: string, raw: string): void {
    if (Buffer.byteLength(raw) > MCP_PROBE_HANDOFF_LIMIT) throw new Error('Invalid probe handoff size')
    const files: unknown = JSON.parse(raw)
    if (!Array.isArray(files) || files.length > 512) throw new Error('Invalid probe handoff')
    for (const entry of files) {
        if (!Array.isArray(entry) || entry.length !== 2) throw new Error('Invalid probe file')
        const [relative, contents]: unknown[] = entry
        if (typeof relative !== 'string' || typeof contents !== 'string' || !relative.split('/').every(
            part => part !== '.' && part !== '..' && /^[a-zA-Z0-9_.-]+$/.test(part),
        )) throw new Error('Invalid probe file')
        const path = join(root, relative)
        mkdirSync(dirname(path), { mode: 0o700, recursive: true })
        writeFileSync(path, contents, { mode: 0o600, flag: 'wx' })
    }
}
const EOF_GRACE_MS = 350
const TERM_GRACE_MS = 350
const KILL_GRACE_MS = 750

function groupHasLiveMembers(pid: number): boolean | undefined {
    try {
        const rows = execFileSync('/bin/ps', ['-ax', '-o', 'pgid=', '-o', 'stat='], { encoding: 'utf8', timeout: 200, maxBuffer: 2 ** 20 })
        return rows.split('\n').some(line => {
            const [group, state] = line.trim().split(/\s+/)
            return Number(group) === pid && !!state && !state.startsWith('Z')
        })
    } catch {
        // ps 可能被宿主沙箱拦截；未知不等于空，仍让后续 kill(0) 取得确证。
        return undefined
    }
}

function signalGroup(pid: number, signal: NodeJS.Signals | 0): boolean {
    try {
        process.kill(-pid, signal)
        return true
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'ESRCH') return false
        // Darwin 可能在组内一部分成员正退出时返回 EPERM。
        // 信号发送失败不算已退出；观察器也只有明确看到空组才算完成。
        if (code === 'EPERM') return signal !== 0 || groupHasLiveMembers(pid) !== false
        throw error
    }
}

async function waitForEmptyGroup(pid: number, ms: number): Promise<boolean> {
    const deadline = performance.now() + ms
    while (signalGroup(pid, 0)) {
        if (performance.now() >= deadline) return false
        await delay(20)
    }
    return true
}

/**
 * 独立于 daemon 生存。daemon 持有 stdin 的写端；正常关闭与 SIGKILL 都会让读端到达 EOF。
 * Claude Code 单独创建进程组，keeper 在组外回收，不按进程名或父链快照杀进程。
 */
export async function runMcpProbeKeeper(argv: string[]): Promise<number> {
    const [directory, cwd, first] = argv
    const handoff = first === MCP_PROBE_HANDOFF
    const root = handoff ? argv[3] : undefined
    const command = handoff ? argv[4] : first
    const args = argv.slice(handoff ? 5 : 3)
    if ((directory !== 'managed' && directory !== 'workspace') || !cwd || !command || (handoff && !root)) return 1
    if (!['darwin', 'linux'].includes(process.platform)) return 1
    const owned = new Set<string>()
    let groupPid: number | undefined
    const stop = Promise.withResolvers<void>()
    const input = process.stdin
    input.once('end', stop.resolve)
    input.once('error', stop.resolve)
    process.on('SIGTERM', stop.resolve)
    process.on('SIGINT', stop.resolve)
    try {
        // 由收到 EOF 的进程亲自创建和删除，避免 daemon 在创建与移交之间硬退出。
        const create = (path: string) => {
            if (owned.has(path)) return
            mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
            mkdirSync(path, { mode: 0o700 })
            owned.add(path)
        }
        if (root) {
            const buffer = Buffer.alloc(MCP_PROBE_HANDOFF_LIMIT + 1)
            let size = 0
            try {
                while (size < buffer.length) {
                    const n = readSync(3, buffer, size, buffer.length - size, null)
                    if (!n) break
                    size += n
                }
            } finally { closeSync(3) }
            if (size > MCP_PROBE_HANDOFF_LIMIT) return 1
            create(root)
            stageProbeFiles(root, buffer.toString('utf8', 0, size))
        }
        if (directory === 'managed') create(cwd)
        const child = spawn(command, args, { cwd, detached: true, stdio: ['pipe', 'inherit', 'inherit'] })
        groupPid = child.pid
        child.stdin.on('error', stop.resolve)
        input.pipe(child.stdin)
        const exited = Promise.withResolvers<number>()
        child.once('exit', code => exited.resolve(code === MCP_PROBE_REAP_FAILED ? 1 : code ?? 1))
        child.once('error', () => exited.resolve(1))
        await Promise.race([stop.promise, exited.promise])
        input.unpipe(child.stdin)
        child.stdin.end()
        const pid = child.pid
        if (pid && !await waitForEmptyGroup(pid, EOF_GRACE_MS)) {
            signalGroup(pid, 'SIGTERM')
            if (!await waitForEmptyGroup(pid, TERM_GRACE_MS)) {
                signalGroup(pid, 'SIGKILL')
                if (!await waitForEmptyGroup(pid, KILL_GRACE_MS) && groupHasLiveMembers(pid) !== false) {
                    process.stderr.write(`[mcp] 拨测进程组 ${pid} 在强制终止后仍未清空\n`)
                    return MCP_PROBE_REAP_FAILED
                }
            }
        }
        return await exited.promise
    } catch (error) {
        if (groupPid) process.stderr.write(`[mcp] 拨测进程组 ${groupPid} 回收异常：${String(error)}\n`)
        return groupPid ? MCP_PROBE_REAP_FAILED : 1
    } finally {
        input.pause()
        input.removeListener('end', stop.resolve)
        input.removeListener('error', stop.resolve)
        process.removeListener('SIGTERM', stop.resolve)
        process.removeListener('SIGINT', stop.resolve)
        for (const path of owned) {
            try { rmSync(path, { recursive: true, force: true }) }
            catch { process.stderr.write('[mcp] 无法删除已托管的拨测目录\n') }
        }
    }
}
