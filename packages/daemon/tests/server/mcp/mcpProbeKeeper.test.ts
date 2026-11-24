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

import { spawn } from 'node:child_process'
import { Writable } from 'node:stream'
import { expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { waitForMcpOperation } from '../../../src/mcp/mcpOperation'
import { MCP_PROBE_REAP_FAILED } from '../../../src/mcp/mcpProbeKeeper'

const keeperModule = resolve(import.meta.dirname, '../../../src/mcp/mcpProbeKeeper.ts')
const keeperCode = `const { runMcpProbeKeeper } = await import(${JSON.stringify(keeperModule)}); process.exit(await runMcpProbeKeeper(process.argv.slice(1)));`
const supportsProcessGroups = process.platform === 'darwin' || process.platform === 'linux'

function running(pid: number): boolean {
    const stat = Bun.spawnSync(['ps', '-p', String(pid), '-o', 'stat=']).stdout.toString().trim()
    return stat !== '' && !stat.startsWith('Z')
}

test.skipIf(!supportsProcessGroups)('输入断开后回收拒绝 TERM 的整组进程，并只删除创建的目录', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mobi-mcp-keeper-test-'))
    const cwd = join(root, 'scope')
    const report = join(root, 'pids')
    const fixture = 'trap "" TERM; sleep 60 & printf "%s %s" "$$" "$!" > "$1"; wait'
    const keeper = Bun.spawn([process.execPath, '-e', keeperCode, 'managed', cwd, '/bin/sh', '-c', fixture, 'fixture', report], {
        stdin: 'pipe', stdout: 'ignore', stderr: 'ignore',
    })
    let pids: number[] = []
    try {
        const until = performance.now() + 2_000
        while (performance.now() < until) {
            try {
                pids = readFileSync(report, 'utf8').trim().split(' ').map(Number).filter(pid => pid > 1)
                if (pids.length === 2) break
            } catch { /* 等待夹具写出进程标识 */ }
            await Bun.sleep(10)
        }
        expect(pids).toHaveLength(2)
        expect(pids.every(running)).toBe(true)
        expect(existsSync(cwd)).toBe(true)
        keeper.stdin.end()
        const code = await waitForMcpOperation(keeper.exited, AbortSignal.timeout(2_000))
        expect(code).not.toBe(MCP_PROBE_REAP_FAILED)
        expect(pids.some(running)).toBe(false)
        expect(existsSync(cwd)).toBe(false)
        expect(existsSync(report)).toBe(true)
    } finally {
        keeper.stdin.end()
        // 夹具失败也按本次写出的 PID 清理，不匹配进程名。
        for (const pid of pids.filter(running)) {
            try { process.kill(pid, 'SIGKILL') } catch { /* 可能刚退出 */ }
        }
        await waitForMcpOperation(keeper.exited, AbortSignal.timeout(2_000)).catch(() => keeper.kill())
        rmSync(root, { recursive: true, force: true })
    }
}, 7000)

test.skipIf(!supportsProcessGroups)('退出观察暂不可用时，在宽限期内等待信号探针确认组退出', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mobi-mcp-keeper-observe-'))
    const observerCode = `
        const children = require('node:child_process');
        children.execFileSync = () => { throw Object.assign(new Error('观察器暂不可用'), { code: 'EPERM' }); };
        const kill = process.kill.bind(process);
        let transient = true;
        process.kill = (pid, signal) => {
            if (pid < 0 && signal === 0 && transient) {
                transient = false;
                throw Object.assign(new Error('退出竞争'), { code: 'EPERM' });
            }
            return kill(pid, signal);
        };
        ${keeperCode}`
    const cwd = join(root, 'scope')
    const keeper = Bun.spawn([process.execPath, '-e', observerCode, 'managed', cwd, '/bin/sh', '-c', 'exit 0'], {
        stdin: 'pipe', stdout: 'ignore', stderr: 'pipe',
    })
    try {
        expect(await waitForMcpOperation(keeper.exited, AbortSignal.timeout(2_000))).toBe(0)
        expect(existsSync(cwd)).toBe(false)
    } finally {
        keeper.stdin.end()
        await waitForMcpOperation(keeper.exited, AbortSignal.timeout(2_000)).catch(() => keeper.kill())
        rmSync(root, { recursive: true, force: true })
    }
})

test.skipIf(!supportsProcessGroups)('项目拨测通过私有描述符交付配置，退出后不留目录或改动项目', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'mobi-mcp-handoff-'))
    const stage = join(workspace, 'scope')
    const file = join(stage, 'child.json')
    const runner = spawn(process.execPath, ['-e', keeperCode, 'workspace', workspace, 'handoff', stage,
        '/bin/test', '-s', file], { stdio: ['pipe', 'ignore', 'ignore', 'pipe'] })
    const outcome = Promise.withResolvers<number | null>()
    runner.once('exit', outcome.resolve)
    runner.once('error', outcome.reject)
    try {
        const channel = runner.stdio[3]
        if (!(channel instanceof Writable)) throw new Error('没有私有写端')
        channel.end(JSON.stringify([['child.json', '{"fixture":true}']]))
        expect(await waitForMcpOperation(outcome.promise, AbortSignal.timeout(2_000))).toBe(0)
        expect(existsSync(stage)).toBe(false)
        expect(existsSync(workspace)).toBe(true)
    } finally {
        runner.stdin?.destroy()
        await waitForMcpOperation(outcome.promise, AbortSignal.timeout(2_000)).catch(() => runner.kill())
        rmSync(workspace, { recursive: true, force: true })
    }
})
