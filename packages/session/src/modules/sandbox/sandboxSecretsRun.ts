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

import { configuration } from '@mobi/node-core/configuration'
import { registerSecretProducer } from '@mobi/node-core/utils/registerSecretProducer'
import { getMobiCliCommand, spawnMobiCli } from '@mobi/node-core/utils/spawnMobiCli'
import {
    SECRET_DELIVERY_FRAME_BYTES, SECRET_PIPE_COMMAND, SECRET_PRODUCER_COMMAND, SECRET_REQUEST_FRAME_BYTES, SecretNamesSchema,
} from '@mobi/shared/temporarySecrets'
import type { ShellPipeExchange } from './sandboxManager'

const BARE_LITERAL = /^[A-Za-z0-9_./:@%+=,-]$/u
const FAILED_RESPONSE = Buffer.from('{"status":"failed"}\n')

/** 只接受不需要 shell 求值的一条简单命令。拿不准就让原沙箱照常解释，但不接管道。 */
export function parseSandboxSecretsRun(command: string): string[] | undefined {
    const words: string[] = []
    let word = ''
    let started = false
    let quote: "'" | '"' | undefined
    const finishWord = () => {
        if (started) words.push(word)
        word = ''
        started = false
    }

    // 连引号内也拒绝控制字符和换行，不能把多行命令误认为显式单命令。
    for (let i = 0; i < command.length; i++) {
        const code = command.charCodeAt(i)
        if ((code < 32 && code !== 9) || code === 127) return
    }
    for (let i = 0; i < command.length; i++) {
        const c = command[i]!
        if (quote === "'") {
            if (c === quote) quote = undefined
            else word += c
        } else if (c === '\\') {
            const next = command[i + 1]
            if (next === undefined) return
            // 双引号中反斜线只转义这四类字符；其余情况反斜线本身保留。
            if (quote && !'"\\$`'.includes(next)) word += c
            else word += command[++i]
            started = true
        } else if (quote === '"') {
            if (c === quote) quote = undefined
            else if (c === '$' || c === '`' || c === '!') return
            else word += c
        } else if (c === "'" || c === '"') {
            quote = c
            started = true
        } else if (c === ' ' || c === '\t') {
            finishWord()
        } else if (BARE_LITERAL.test(c)) {
            // zsh 的 =命令（也可在赋值右侧）会做路径展开；字面 = 仍可用引号或转义。
            if (c === '=' && (!word || word.endsWith('='))) return
            word += c
            started = true
        } else {
            return
        }
    }
    if (quote) return
    finishWord()

    const [mobi, secrets, run, flag, file, separator, target] = words
    if (mobi === 'mobi' && secrets === 'secrets' && run === 'run' && flag === '--env-file'
        && file && file !== '--' && separator === '--' && target) {
        return words.slice(2)
    }
    return undefined
}

/** 沙箱入口接 shell 字符串：只序列化已解析的 argv，不拼接用户的命令文本或求值。 */
export function renderSandboxSecretsRunner(args: string[]): string {
    const runner = getMobiCliCommand([SECRET_PIPE_COMMAND, ...args])
    return `exec ${[runner.command, ...runner.args].map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(' ')}`
}

export const secretPipeExchange: ShellPipeExchange = {
    requestLimit: SECRET_REQUEST_FRAME_BYTES,
    failureMessage: '无法建立临时敏感信息取值管道',
    respond(request, signal) {
        let decoded: unknown
        try {
            decoded = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(request)) as unknown
        } catch {
            return
        }
        const parsed = SecretNamesSchema.safeParse(decoded)
        if (!parsed.success) return
        // 重建名单帧，不转发 runner 给出的原始字节（例如 JSON 的重复键）。
        return fetchSecretFrame(Buffer.from(JSON.stringify(parsed.data) + '\n'), signal)
    },
}

function fetchSecretFrame(request: Buffer, signal: AbortSignal): Promise<Buffer> {
    if (signal.aborted) return Promise.resolve(FAILED_RESPONSE)
    return new Promise(resolve => {
        const child = (() => {
            try {
                // 权限来自 daemon 对本机进程的核验。不要把工作区、会话环境或命令参数交给提取进程。
                return spawnMobiCli([SECRET_PRODUCER_COMMAND], {
                    cwd: '/',
                    env: { HOME: process.env.HOME, PATH: '/usr/bin:/bin', MOBI_HOME: configuration.mobiHomeDir },
                    stdio: ['pipe', 'pipe', 'ignore'],
                })
            } catch {
                return undefined
            }
        })()
        if (!child?.stdin || !child.stdout) {
            resolve(FAILED_RESPONSE)
            return
        }
        const { stdin, stdout } = child
        const chunks: Buffer[] = []
        let bytes = 0
        let complete = false
        let registered = false
        let settled = false
        const finish = (frame: Buffer) => {
            if (settled) return
            settled = true
            signal.removeEventListener('abort', stop)
            chunks.length = 0
            resolve(frame)
        }
        const stop = () => {
            if (settled) return
            try { child.kill('SIGKILL') } catch { /* 子进程可能已退出。 */ }
            stdin.destroy()
            stdout.destroy()
            finish(FAILED_RESPONSE)
        }
        child.once('error', stop)
        stdin.on('error', stop)
        stdout.on('error', stop)
        stdout.on('data', (chunk: Buffer) => {
            if (settled) return
            const end = chunk.indexOf(10)
            bytes += chunk.length
            if (complete || (end !== -1 && end !== chunk.length - 1)
                || bytes > SECRET_DELIVERY_FRAME_BYTES + (end === -1 ? 0 : 1)) {
                stop()
                return
            }
            chunks.push(chunk)
            complete = end !== -1
        })
        // 等 EOF，才能排除多发的字节。响应对宿主是不透明的，只写向该次 runner 的匿名 stdin。
        child.once('close', code => finish(code === 0 && registered && complete ? Buffer.concat(chunks, bytes) : FAILED_RESPONSE))
        signal.addEventListener('abort', stop, { once: true })
        if (signal.aborted || !child.pid) {
            stop()
            return
        }
        // 普通命令也可能是宿主的直接子进程。先登记这次固定 spawn 的身份；登记完成前不给它名单。
        void registerSecretProducer(child.pid, signal).then(accepted => {
            if (!accepted || signal.aborted) return stop()
            if (settled) return
            registered = true
            stdin.end(request)
        }).catch(stop)
    })
}
