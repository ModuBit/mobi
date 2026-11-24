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

/**
 * MCP OAuth probe 会话与方案 C CLI login 进程的生产实现（mcp-mgmt 票 08）。
 *
 * - **probe 会话**：SDK query 长驻形态——prompt 是一个「await 释放句柄」的异步
 *   生成器，不让出任何 user message，CLI 空转等待（零 LLM 消耗）。控制通道
 *   （initialize 握手 + control request）不依赖 user message：**2026-11-19 真机
 *   实锤**（SDK 0.3.328 / CLI 2.1.328）——`mcpAuthenticate` 在 spawn 后无需任何
 *   消息即可成功返回 authUrl；而 `system/init` 只在首条 user message 之后才发
 *   （永不让出形态下永远不来，早期「等 init 再发起」的设计因此在真机上 30s
 *   超时）。故就绪门 = `onProcessSpawned`（进程已起）而非 init，控制请求照常。
 *   CLI pid 经 undocumented `onProcessSpawned`（见 oauthControlApi.ts）上报，供
 *   pidfile 落盘（daemon 重启孤儿回收凭据）。
 * - **方案 C CLI login 进程**：`claude mcp login <name> --no-browser` 包装 spawn
 *   （不经 SDK；darwin 经 python pty 补终端语义，实锤见 spawnCliLoginProcess），
 *   stdout 扫首个 http(s) token 即授权 URL；paste-back 语义 = 写入回调 URL 后等
 *   Authenticated、补回车关闭 continue 提示，CLI 在该路径完成 token 持久化后退出。
 */
import { childEnvWithoutDebugger } from '@mobi/node-core/utils/spawnMobiCli'
import { isProcessAlive } from '@mobi/node-core/utils/process'
import type { McpOAuthProbeSession, McpCliLoginProcess } from './mcpDeps'
import { openHeadlessMcpQuery } from './headlessMcpQuery'
import { waitForMcpOperation } from './mcpOperation'

/** probe 会话 spawn 选项 */
export interface OAuthProbeSpawnOptions {
    /** 自流程登记起覆盖解析可执行文件与进程启动。 */
    signal: AbortSignal
    /** CLI pid 上报（pidfile 落盘出口） */
    onPid?: (pid: number) => void
}

export async function spawnOAuthProbeSession(cwd: string, opts: OAuthProbeSpawnOptions): Promise<McpOAuthProbeSession> {
    const { q, close, pid } = await openHeadlessMcpQuery(cwd, opts.signal, opts.onPid)
    const exited = Promise.withResolvers<void>()
    let closing = false
    return {
        pid,
        exited: exited.promise,
        authenticate: (serverName, redirectUri) => q.mcpAuthenticate(serverName, redirectUri),
        submitCallbackUrl: (serverName, callbackUrl) => q.mcpSubmitOAuthCallbackUrl(serverName, callbackUrl),
        clearAuth: serverName => q.mcpClearAuth(serverName),
        kill() {
            if (closing) return
            closing = true
            try { close() }
            finally {
                // SDK 持有子进程句柄并负责 SIGTERM / SIGKILL；控制请求先 reject 并不代表进程已退出。
                if (!isProcessAlive(pid)) exited.resolve()
                else {
                    const timer = setInterval(() => {
                        if (isProcessAlive(pid)) return
                        clearInterval(timer)
                        exited.resolve()
                    }, 50)
                    timer.unref?.()
                }
            }
        },
    }
}

/** CLI login 进程 spawn 选项 */
export interface CliLoginSpawnOptions {
    signal: AbortSignal
}

/** macOS 的 PTY 主端可能在子进程退出后仍不报 EOF，终态必须主动 waitpid。 */
const CLI_LOGIN_PTY = `
import errno, os, pty, select, signal, sys
child = None

def terminate(sig, frame):
    if child:
        try: os.kill(child, signal.SIGKILL)
        except ProcessLookupError: pass
        try: os.waitpid(child, 0)
        except ChildProcessError: pass
    sys.exit(128 + sig)

signal.signal(signal.SIGTERM, terminate)
mask = signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGTERM})
child, master = pty.fork()
signal.pthread_sigmask(signal.SIG_SETMASK, mask)
if child == 0:
    os.execvp(sys.argv[1], sys.argv[1:])

os.set_blocking(master, False)
pending = b''

def forward_output():
    try: data = os.read(master, 4096)
    except OSError as error:
        if error.errno not in (errno.EAGAIN, errno.EIO): raise
        return False
    if data: sys.stdout.buffer.write(data); sys.stdout.buffer.flush()
    return bool(data)

while True:
    readers, writers, _ = select.select([master] + ([] if pending else [0]), [master] if pending else [], [], 0.05)
    if master in readers: forward_output()
    if 0 in readers:
        pending = os.read(0, 4096)
        if not pending: terminate(signal.SIGTERM, None)
    if master in writers:
        try: pending = pending[os.write(master, pending):]
        except OSError as error:
            if error.errno not in (errno.EAGAIN, errno.EIO): raise
            if error.errno == errno.EIO: pending = b''
    pid, status = os.waitpid(child, os.WNOHANG)
    if pid:
        child = None
        while forward_output(): pass
        code = os.waitstatus_to_exitcode(status)
        sys.exit(code if code >= 0 else 128 - code)
`

/** pasteback 后等 Authenticated 文案的上限（毫秒）：交换+落盘提示通常秒级 */
const MCP_CLI_LOGIN_AUTH_WAIT_MS = 15_000
/** pasteback 回车补发间隔（毫秒）：continue 提示可能不止一段，空行回车无害 */
const MCP_CLI_LOGIN_ENTER_INTERVAL_MS = 3_000

/**
 * 生产方案 C 进程：`claude mcp login <name> --no-browser`（cwd 由调用方按视角规则
 * 显式传入）。授权 URL 取 stdout 首个 http(s) token——CLI 打印带
 * 说明文字，不锚定具体行格式；进程退出仍未见 URL → reject（stderr 尾巴进错误文案）。
 *
 * **真机实锤三则**（2026-11-19/20，驱动实现形态）：
 * ① CLI 对 stdin 做 TTY 检查，pipe stdin 直接拒绝（「stdin isn't a terminal」）——
 *    darwin 经 `/usr/bin/python3` 包一层 PTY 再跑（`script -q` 仍要求自身 stdin 是 tty）；
 * ② PTY 输出带 ANSI 色码与 OSC 8 超链接包装，URL 匹配必须停在 ESC/BEL 边界——
 *    否则尾部 `[39m]8;;` 混进 URL 污染 state 参数；
 * ③ paste-back 换取成功后 CLI 停在「continue」提示等回车——**该提示被回车关闭时
 *    CLI 才完成 token 持久化并退出**（EOF/EOT 路径跳过落盘：keychain 里只留空
 *    accessToken 的 client state，拨测永远 needs-auth）。故 pasteback 顺序 =
 *    写 URL → 等 Authenticated → 补回车 → 等退出（exit 0 = 成功）。
 */
export async function spawnCliLoginProcess(
    exe: string,
    args: string[],
    cwd: string | undefined,
    opts: CliLoginSpawnOptions,
): Promise<McpCliLoginProcess> {
    // darwin 走 pty 包装（实锤①）；其余平台无等价包装——pipe 直跑必被 CLI 的 TTY
    // 检查拒绝（「stdin isn't a terminal」，Linux 部署为已知必败路径），快速失败给
    // 明确文案，不 spawn 必败进程
    if (process.platform !== 'darwin') {
        throw new Error('方案 C 手动授权当前仅 macOS 支持（claude mcp login 要求终端 stdin，非 darwin 平台的 pty 包装待补）')
    }
    opts.signal.throwIfAborted()
    const argv = ['/usr/bin/python3', '-c', CLI_LOGIN_PTY, exe, ...args]
    const proc = Bun.spawn(argv, {
        cwd,
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'pipe',
        env: childEnvWithoutDebugger(),
    })

    // stderr 尾巴收集（有界）：pasteback 失败 / 提前退出时的错误文案来源
    let stderrTail = ''
    void (async () => {
        try {
            for await (const chunk of proc.stderr) stderrTail = (stderrTail + new TextDecoder().decode(chunk)).slice(-400)
        } catch { /* 进程退出后的流错误忽略 */ }
    })()

    // 授权 URL 一次性读取：stdout 扫首个 http(s) token；退出 / 超时 / 流闭都收口。
    // Authenticated 观测：CLI 换取成功后停在「continue」提示——**2026-11-20 真机实锤**：
    // 该提示被回车关闭时 CLI 才完成 token 持久化并退出（EOF/EOT 路径跳过落盘），故
    // pasteback 须先等 Authenticated 再补回车。reader 因此在 URL 命中后继续消费流。
    const loginUrl = Promise.withResolvers<string>()
    const authSeen = Promise.withResolvers<void>()
    let authenticated = false
    void loginUrl.promise.catch(() => {})
    const readOutput = (async () => {
        try {
            let buffer = ''
            const decoder = new TextDecoder()
            for await (const chunk of proc.stdout) {
                buffer += decoder.decode(chunk, { stream: true })
                // 等到空白或终端转义，避免把跨 chunk 的授权 URL 截断。
                // eslint-disable-next-line no-control-regex -- ESC/BEL 即边界本身，属有意匹配
                const match = buffer.match(/https?:\/\/[^\s\x1b\u0007]+(?=[\s\x1b\u0007])/)
                if (match) loginUrl.resolve(match[0].replace(/[.,;:)\]}"'》）]+$/, ''))
                // eslint-disable-next-line no-control-regex -- 同上，剥离转义序列
                if (/\bAuthenticated\b/.test(buffer.replace(/\x1b\[[0-9;:?]*[A-Za-z]/g, ''))) {
                    authenticated = true
                    authSeen.resolve()
                }
                buffer = buffer.slice(-32_768)
            }
        } catch { /* 退出码仍为终态事实源 */ }
    })()
    const exitError = (code: number) => new Error(`claude mcp login 失败（exit=${code}）${stderrTail.trim() ? `：${stderrTail.trim()}` : ''}`)
    const exit = Promise.all([proc.exited, readOutput]).then(([code]) => {
        loginUrl.reject(code !== 0 ? exitError(code) : new Error('claude mcp login 退出但未提供授权链接'))
        return code
    })

    return {
        pid: proc.pid,
        exited: proc.exited.then(() => {}),
        readLoginUrl: () => loginUrl.promise,
        async pasteback(callbackUrl, signal) {
            signal.throwIfAborted()
            proc.stdin.write(`${callbackUrl}\n`)
            proc.stdin.flush()
            const enter = () => {
                if (signal.aborted) return
                try { proc.stdin.write('\n'); proc.stdin.flush() }
                catch { /* 已退出 */ }
            }
            let retryTimer: ReturnType<typeof setInterval> | undefined
            const ready = Promise.withResolvers<void>()
            const waitTimer = setTimeout(ready.resolve, MCP_CLI_LOGIN_AUTH_WAIT_MS)
            waitTimer.unref?.()
            try {
                const earlyExit = await waitForMcpOperation(Promise.race([authSeen.promise, ready.promise, exit]), signal)
                if (earlyExit === undefined) {
                    enter()
                    retryTimer = setInterval(enter, MCP_CLI_LOGIN_ENTER_INTERVAL_MS)
                    retryTimer.unref?.()
                }
                const code = earlyExit ?? await waitForMcpOperation(exit, signal)
                if (code !== 0) throw exitError(code)
                if (!authenticated) throw new Error('claude mcp login 退出但未确认授权成功')
            } finally {
                clearTimeout(waitTimer)
                clearInterval(retryTimer)
            }
        },
        kill() {
            try { proc.kill('SIGTERM') } catch { /* 已退出 */ }
        },
    }
}
