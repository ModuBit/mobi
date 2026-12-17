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

import { spawn, type ChildProcess } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { existsSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import {
    SandboxManager as BaseSandboxManager,
    type SandboxRuntimeConfig,
} from '@anthropic-ai/sandbox-runtime'
import { logger } from '@mobi/node-core/logger'
import { loadSandboxConfig, type SandboxConfig } from './sandboxConfig'

// ─── 状态（单例模式，仅支持单一 cwd） ───

type SandboxState =
    | { kind: 'pending' | 'disabled' | 'ready' }
    | { kind: 'unavailable'; reason: string }

let sandboxState: SandboxState = { kind: 'pending' }
let initPromise: Promise<void> | null = null
let bareGitScrubPaths: string[] = []

// ─── 敏感环境变量（子进程中移除） ───

const SECRET_ENV_PREFIXES = [
    'ANTHROPIC_API_KEY',
    'CLAUDE_CODE_OAUTH_TOKEN',
    'AWS_SECRET_ACCESS_KEY',
    'AWS_ACCESS_KEY_ID',
    'GITHUB_TOKEN',
    'GH_TOKEN',
]

// ─── 强制禁止写入的路径（参考 Claude Code sandbox-adapter.ts:231-255） ───

const MANDATORY_DENY_WRITE_PATTERNS = [
    '.bashrc', '.bash_profile', '.zshrc', '.zprofile', '.profile',
    '.gitconfig', '.ripgreprc',
]

const MANDATORY_DENY_WRITE_DIRS = [
    '.git/hooks', '.git/config',
    '.claude/commands', '.claude/agents', '.claude/skills',
    '.vscode', '.idea',
]

// ─── Bare git repo 攻击防护（参考 sandbox-adapter.ts:257-280） ───

const BARE_GIT_FILES = ['HEAD', 'objects', 'refs', 'hooks', 'config']

// ─── Shell 执行结果 ───

export interface ShellResult {
    stdout: string
    stderr: string
    code: number | null
    signal: string | null
    timedOut: boolean
    /** 专用取值管道的宿主诊断不能拼到已遮盖的目标输出中。 */
    diagnostic?: string
}

function sandboxUnavailable(reason: string): { kind: 'unavailable'; reason: string } {
    logger.warn(`[sandbox] ${reason}；已启用隔离的 Shell 命令将被拒绝`)
    return { kind: 'unavailable', reason }
}

// ─── 配置转换 ───

interface ConvertedConfig {
    runtimeConfig: SandboxRuntimeConfig
    scrubPaths: string[]
}

function convertToRuntimeConfig(cwd: string, config: SandboxConfig): ConvertedConfig {
    const denyWrite = [...config.filesystem.denyWrite]

    // 强制禁止写入的文件
    for (const pattern of MANDATORY_DENY_WRITE_PATTERNS) {
        const p = resolve(cwd, pattern)
        if (existsSync(p)) denyWrite.push(p)
    }

    // 强制禁止写入的目录
    for (const dir of MANDATORY_DENY_WRITE_DIRS) {
        const p = resolve(cwd, dir)
        if (existsSync(p)) denyWrite.push(p)
    }

    // Bare git repo 攻击防护：存在的加入 denyWrite，不存在的记录为待清理路径
    const scrubPaths: string[] = []
    for (const gitFile of BARE_GIT_FILES) {
        const p = resolve(cwd, gitFile)
        if (existsSync(p)) {
            denyWrite.push(p)
        } else {
            scrubPaths.push(p)
        }
    }

    return {
        runtimeConfig: {
            network: {
                allowedDomains: config.network.allowedDomains,
                deniedDomains: [],
            },
            filesystem: {
                allowWrite: config.filesystem.allowWrite,
                denyWrite,
                denyRead: config.filesystem.denyRead,
                allowRead: [],
            },
        },
        scrubPaths,
    }
}

// ─── 清理 bare git repo 植入文件 ───

function scrubBareGitRepoFiles(): void {
    for (const p of bareGitScrubPaths) {
        try {
            rmSync(p, { recursive: true })
        } catch (e: unknown) {
            const err = e as { code?: string; message?: string }
            if (err?.code !== 'ENOENT') {
                logger.debug(`[sandbox] 清理失败: ${p}: ${err?.message ?? e}`)
            }
        }
    }
}

// ─── 环境变量过滤（参考 Shell.ts:79-99） ───

function buildSubprocessEnv(): NodeJS.ProcessEnv {
    const env = { ...process.env }
    for (const key of Object.keys(env)) {
        for (const prefix of SECRET_ENV_PREFIXES) {
            if (key === prefix || key.startsWith(prefix + '_')) {
                delete env[key]
                break
            }
        }
    }
    return env
}

// ─── 初始化 ───

export async function initializeSandbox(cwd: string): Promise<void> {
    if (initPromise) return initPromise

    initPromise = (async () => {
        try {
            const config = loadSandboxConfig()
            if (config.enabled === false) {
                logger.debug('[sandbox] 沙箱已禁用（sandbox.json: enabled=false）')
                sandboxState = { kind: 'disabled' }
                return
            }
            if (!BaseSandboxManager.isSupportedPlatform()) {
                sandboxState = sandboxUnavailable('当前平台不支持沙箱')
                return
            }
            const { errors } = BaseSandboxManager.checkDependencies()
            if (errors.length > 0) {
                sandboxState = sandboxUnavailable(`沙箱依赖缺失：${errors.join(', ')}`)
                return
            }
            const { runtimeConfig, scrubPaths } = convertToRuntimeConfig(cwd, config)
            await BaseSandboxManager.initialize(runtimeConfig)
            bareGitScrubPaths = scrubPaths
            sandboxState = { kind: 'ready' }
            logger.debug('[sandbox] 沙箱初始化成功')
        } catch (e) {
            sandboxState = sandboxUnavailable(`沙箱初始化失败：${e instanceof Error ? e.message : String(e)}`)
        }
    })()

    return initPromise
}

// ─── 命令包裹 ───

/** 只有明确关闭隔离时才允许执行原命令；沙箱故障不能变成无隔离执行。 */
export async function wrapCommand(command: string): Promise<string> {
    if (initPromise) await initPromise
    if (sandboxState.kind === 'disabled') return command
    if (sandboxState.kind !== 'ready') {
        const reason = sandboxState.kind === 'unavailable' ? sandboxState.reason : '沙箱尚未初始化'
        throw new Error(`${reason}，命令未执行`)
    }

    try {
        const wrapped = await BaseSandboxManager.wrapWithSandbox(command)
        if (wrapped === command) throw new Error('运行时没有应用隔离')
        return wrapped
    } catch (e) {
        throw new Error(`沙箱包装失败，命令未执行：${e instanceof Error ? e.message : String(e)}`, { cause: e })
    }
}

// ─── 清理 ───

export function cleanupSandbox(): void {
    if (sandboxState.kind !== 'ready') return
    BaseSandboxManager.cleanupAfterCommand()
    scrubBareGitRepoFiles()
}

// ─── Shell 检测（缓存结果，进程生命周期内不变） ───

let cachedShell: string | null = null

function detectShell(): string {
    if (cachedShell) return cachedShell
    const userShell = process.env.SHELL
    if (userShell && (userShell.includes('bash') || userShell.includes('zsh'))) {
        if (existsSync(userShell)) {
            cachedShell = userShell
            return cachedShell
        }
    }
    for (const p of ['/bin/zsh', '/bin/bash', '/usr/bin/zsh', '/usr/bin/bash', '/bin/sh']) {
        if (existsSync(p)) {
            cachedShell = p
            return cachedShell
        }
    }
    cachedShell = '/bin/sh'
    return cachedShell
}

// ─── Spawn 执行器（参考 Shell.ts:259-393） ───

export interface ShellPipeExchange {
    requestLimit: number
    /** 只使用调用方给出的固定文案，不能把失败帧或异常写到工具输出。 */
    failureMessage: string
    /** 首行是握手而非工具输出；无效请求返回 undefined，不启用后续的 stdout 收集。 */
    respond(request: Buffer, signal: AbortSignal): Promise<Buffer> | undefined
}

function bindShellPipe(child: ChildProcess, exchange: ShellPipeExchange, signal: AbortSignal, captureStdout: (chunk: Buffer) => void) {
    const { stdin, stdout } = child
    let pending = Buffer.alloc(0)
    let accepted = false
    let failed = false
    const fail = () => {
        if (signal.aborted || failed) return
        failed = true
        pending = Buffer.alloc(0)
        if (stdin?.writable) stdin.end()
    }
    // 管道错误可能与响应的写入同时发生；不得把底层的异常或帧转成工具输出。
    stdin?.on('error', fail)
    stdout?.on('data', (chunk: Buffer) => {
        if (failed) return
        if (accepted) {
            captureStdout(chunk)
            return
        }
        const lineEnd = chunk.indexOf(10)
        const head = lineEnd === -1 ? chunk : chunk.subarray(0, lineEnd)
        if (pending.length + head.length > exchange.requestLimit) return fail()
        pending = Buffer.concat([pending, head])
        if (lineEnd === -1) return
        // runner 先发名单再等 stdin；响应不能进入 stdout 的解码或日志链。
        const response = signal.aborted ? undefined : exchange.respond(pending, signal)
        pending = Buffer.alloc(0)
        if (!response) return fail()
        accepted = true
        if (lineEnd + 1 < chunk.length) captureStdout(chunk.subarray(lineEnd + 1))
        void response.then(frame => {
            if (!signal.aborted && !failed) stdin?.end(frame)
        }).catch(fail)
    })
    // runner 可能因无效的引用文件直接以非零退出，届时保留 runner 自己的 stderr。
    return (code: number | null) => failed || (code === 0 && !accepted)
}

const SHELL_KILL_GRACE_MS = 3000

/** 私有组的寿命不等于启动它的 shell：后代可关闭所有输出管道后继续运行。 */
function watchDetachedShellGroup(pid: number) {
    let leaderReaped = false
    let released = false
    let checkTimer: ReturnType<typeof setInterval> | undefined
    let killTimer: ReturnType<typeof setTimeout> | undefined

    const release = () => {
        released = true
        clearInterval(checkTimer)
        clearTimeout(killTimer)
    }
    const leaderPidReused = () => {
        if (!leaderReaped) return false
        try {
            process.kill(pid, 0)
            return true
        } catch (error) {
            // exit 事件之后组长已经 wait/reap；同号进程重新出现时，不能再对该号发信号。
            return (error as NodeJS.ErrnoException).code !== 'ESRCH'
        }
    }
    const signalGroup = (signal: 0 | NodeJS.Signals): boolean => {
        if (released) return false
        if (!leaderPidReused()) {
            try {
                process.kill(-pid, signal)
                return true
            } catch { /* 原组已消失，或已无法确认可操作。 */ }
        }
        // 一旦观测到原组消失，绝不让后来重用同号的组重新进入收割路径。
        release()
        return false
    }
    return {
        leaderExited() {
            leaderReaped = true
            if (signalGroup(0)) checkTimer = setInterval(() => signalGroup(0), 100).unref()
        },
        terminate() {
            if (!signalGroup('SIGTERM')) return
            killTimer = setTimeout(() => {
                signalGroup('SIGKILL')
                release()
            }, SHELL_KILL_GRACE_MS)
        },
        finish() {
            // 已安排的组级 SIGKILL 独立于工具回执。若组仍存在，继续等待原宽限期。
            if (killTimer === undefined) release()
            else signalGroup(0)
        },
    }
}

export async function spawnWithTimeout(
    command: string,
    options: {
        cwd: string
        timeout: number
        signal?: AbortSignal
        pipeExchange?: ShellPipeExchange
    }
): Promise<ShellResult> {
    const { cwd, timeout, signal, pipeExchange } = options
    if (signal?.aborted) return { stdout: '', stderr: '', code: null, signal: null, timedOut: true }
    const shell = detectShell()
    const ownProcessGroup = process.platform !== 'win32' && (signal !== undefined || pipeExchange !== undefined)

    return new Promise<ShellResult>((resolve) => {
        const child = spawn(shell, ['-c', command], {
            cwd,
            env: buildSubprocessEnv(),
            stdio: [pipeExchange ? 'pipe' : 'ignore', 'pipe', 'pipe'],
            // 可取消的本机命令需要一起停止外层 shell、沙箱包装器和目标。
            detached: ownProcessGroup,
        })

        const stdoutDecoder = new StringDecoder('utf-8')
        const stderrDecoder = new StringDecoder('utf-8')
        const pipeAbort = pipeExchange ? new AbortController() : undefined
        const group = ownProcessGroup && child.pid ? watchDetachedShellGroup(child.pid) : undefined
        let stdout = ''
        let stderr = ''
        let timedOut = false
        let finished = false
        let exit: Pick<ShellResult, 'code' | 'signal'> = { code: null, signal: null }
        let killTimer: ReturnType<typeof setTimeout> | undefined
        let drainTimer: ReturnType<typeof setTimeout> | undefined

        const terminateChild = (name: NodeJS.Signals) => {
            try { child.kill(name) } catch { /* 进程可能已退出。 */ }
        }
        const onAbort = () => {
            if (timedOut) return
            timedOut = true
            pipeAbort?.abort()
            child.stdin?.destroy()
            if (group) group.terminate()
            else {
                terminateChild('SIGTERM')
                killTimer = setTimeout(() => terminateChild('SIGKILL'), SHELL_KILL_GRACE_MS)
            }
            // 停止等待不由继承了描述符的进程决定。宽限后只关闭本端管道，不扩大杀进程范围。
            drainTimer = setTimeout(() => {
                child.stdout?.destroy()
                child.stderr?.destroy()
                finish(exit.code, exit.signal)
            }, SHELL_KILL_GRACE_MS)
        }
        const timer = setTimeout(onAbort, timeout)
        signal?.addEventListener('abort', onAbort, { once: true })
        const cleanup = () => {
            clearTimeout(timer)
            clearTimeout(killTimer)
            clearTimeout(drainTimer)
            group?.finish()
            signal?.removeEventListener('abort', onAbort)
            pipeAbort?.abort()
        }

        const captureStdout = (chunk: Buffer) => { stdout += stdoutDecoder.write(chunk) }
        const pipeFailed = pipeExchange && pipeAbort ? bindShellPipe(child, pipeExchange, pipeAbort.signal, captureStdout) : undefined
        if (!pipeFailed) child.stdout?.on('data', captureStdout)
        child.stderr?.on('data', (chunk: Buffer) => {
            stderr += stderrDecoder.write(chunk)
        })
        child.once('exit', (code, signal) => {
            exit = { code, signal }
            pipeAbort?.abort()
            group?.leaderExited()
        })

        const finish = (code: number | null, signal: string | null, spawnError?: string) => {
            if (finished) return
            finished = true
            cleanup()
            stdout += stdoutDecoder.end()
            stderr += stderrDecoder.end()
            let diagnostic: string | undefined
            if (spawnError !== undefined) {
                if (pipeExchange) diagnostic = spawnError
                else stderr += (stderr ? '\n' : '') + spawnError
            } else if (!timedOut && pipeExchange && pipeFailed?.(code)) {
                diagnostic = pipeExchange.failureMessage
                if (code === 0) code = 1
            }
            resolve({ stdout, stderr, code, signal, timedOut, ...(diagnostic !== undefined && { diagnostic }) })
        }

        child.once('close', (code, signal) => finish(code, signal))
        child.on('error', err => finish(1, null, err.message))
        if (signal?.aborted) onAbort()
    })
}
