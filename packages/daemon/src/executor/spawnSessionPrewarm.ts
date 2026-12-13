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

import { createInterface } from 'node:readline'
import type { ChildProcess } from 'node:child_process'
import { spawnMobiCli } from '@mobi/node-core/utils/spawnMobiCli'
import { SESSION_PREWARM_COMMAND, SessionPrewarmEventSchema, type SessionPrewarmCommand } from '@mobi/shared/hostProtocol'
import { daemonLogger } from '../logger'
import type { SessionPrewarmResource } from './sessionPrewarmPool'

const STARTUP_TIMEOUT_MS = 15_000
const CLAIM_TIMEOUT_MS = 15_000

export type PrewarmProcess = {
    readonly child: ChildProcess
    /** 等待已提交通知，或在通信中断时返回 null；后者不代表事务未提交。 */
    claim(command: SessionPrewarmCommand): Promise<string | null>
}

/** daemon 只接触宿主的控制管道，不读写 SDK 与 Claude Code 之间的流。 */
export function spawnSessionPrewarm(cwd: string, env: NodeJS.ProcessEnv): SessionPrewarmResource<PrewarmProcess> {
    const ready = Promise.withResolvers<void>()
    const exited = Promise.withResolvers<void>()
    const child = spawnMobiCli([SESSION_PREWARM_COMMAND], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true })
    let pending: { id: string; resolve: (id: string | null) => void; claimed: boolean } | undefined
    let wasReady = false
    let closing = false
    const startupTimeout = setTimeout(() => ready.reject(new Error('Standby host did not become ready')), STARTUP_TIMEOUT_MS)
    const close = () => {
        if (closing) return
        closing = true
        // EOF 由宿主判断是否已提交；不要用 kill 代替归属检查。
        child.stdin?.destroy()
        pending?.resolve(null)
    }
    const finish = () => {
        clearTimeout(startupTimeout)
        ready.reject(new Error('Standby host exited before becoming ready'))
        pending?.resolve(null)
        exited.resolve()
    }
    child.once('exit', finish)
    child.on('error', () => { if (!child.pid) finish() })
    child.stdin?.on('error', () => pending?.resolve(null))
    // stdout 的协议不允许日志。持续读取两条管道，防进程因写满管道阻塞。
    child.stderr?.resume()
    if (!child.stdout) ready.reject(new Error('Standby host missing control stream'))
    else {
        const reader = createInterface({ input: child.stdout, crlfDelay: Infinity })
        reader.on('line', (line) => {
            let data: unknown
            try { data = JSON.parse(line) } catch { return }
            const parsed = SessionPrewarmEventSchema.safeParse(data)
            if (!parsed.success) return
            const event = parsed.data
            if (event.type === 'ready') {
                if (!closing) {
                    wasReady = true
                    clearTimeout(startupTimeout)
                    ready.resolve()
                    daemonLogger.info(`[PREWARM] Standby ready (pid=${child.pid ?? 'unknown'})`)
                }
                return
            }
            if (event.type === 'claim_result' && !event.ok) {
                daemonLogger.warn(`[PREWARM] SDK claim rejected (creation=${event.id.split(':')[1] ?? 'unknown'}, reason=${event.reason})`)
            }
            if (event.id !== pending?.id) return
            if (event.type === 'claim_result') {
                if (event.ok) pending.claimed = true
                else pending.resolve(null)
            } else if (pending.claimed) {
                pending.resolve(event.sessionId)
                close()
            }
        })
        reader.on('error', () => { ready.reject(new Error('Standby control stream failed')); pending?.resolve(null) })
    }
    return {
        resource: {
            child,
            async claim(command) {
                if (!wasReady || closing || pending || !child.stdin?.writable) return null
                const result = Promise.withResolvers<string | null>()
                pending = { id: command.id, resolve: result.resolve, claimed: false }
                const timer = setTimeout(() => result.resolve(null), CLAIM_TIMEOUT_MS)
                child.stdin.write(`${JSON.stringify(command)}\n`, error => { if (error) result.resolve(null) })
                try { return await result.promise } finally { clearTimeout(timer); pending = undefined }
            },
        },
        ready: ready.promise,
        exited: exited.promise,
        close,
    }
}
