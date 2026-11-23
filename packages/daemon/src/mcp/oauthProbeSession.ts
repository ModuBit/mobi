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
import { query } from '@anthropic-ai/claude-agent-sdk'
import type { Options, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { getClaudeExecutablePath } from '@mobi/node-core/claudeSdk/claudeExecutable'
import { childEnvWithoutDebugger } from '@mobi/node-core/utils/spawnMobiCli'
import type { QueryOptionsWithProcessHook } from '@mobi/node-core/claudeSdk/types'
// seam 形状单一声明源在 mcpDeps（票 08）：实现层单向 import，不反向依赖编排层（mcpOAuth.ts）
import type { McpOAuthProbeSession, McpCliLoginProcess } from './mcpDeps'

/** probe 会话 spawn 选项 */
export interface OAuthProbeSpawnOptions {
    /** CLI 进程启动等待上限（毫秒）：spawn 事件未在时限内到达则杀会话并 reject（startFlow 转失败响应） */
    initTimeoutMs: number
    /** CLI pid 上报（pidfile 落盘出口） */
    onPid?: (pid: number) => void
}

/**
 * 生产 probe 会话：SDK query 长驻（细节见文件头）。init 未在时限内到达或会话
 * 提前终止 → 杀会话并 reject，调用方（流服务）负责产物清理。
 */
export async function spawnOAuthProbeSession(cwd: string, opts: OAuthProbeSpawnOptions): Promise<McpOAuthProbeSession> {
    // 编译态二进制内没有 node_modules，SDK 自动解析 native CLI 必失败——显式传提取路径
    // （mcpProber 同款；dev 态返回 undefined 交 SDK 自动解析）
    const claudeExecutable = await getClaudeExecutablePath()

    // 长驻输入流：生成器 await 释放句柄、不让出 user message；kill / 流闭时放行收尾
    let releaseInput: () => void = () => {}
    const inputClosed = new Promise<void>(resolve => { releaseInput = resolve })
    let releaseSpawn: () => void = () => {}
    const spawnSeen = new Promise<void>(resolve => { releaseSpawn = resolve })

    let pid: number | null = null
    // onProcessSpawned 是 undocumented（Options 为 type alias 无法 augmentation），
    // 交叉类型构造后断言传入——防漂移说明见 oauthControlApi.ts
    const options: QueryOptionsWithProcessHook = {
        cwd,
        pathToClaudeCodeExecutable: claudeExecutable,
        env: childEnvWithoutDebugger(),
        onProcessSpawned: spawnedPid => {
            pid = spawnedPid
            opts.onPid?.(spawnedPid)
            releaseSpawn()
        },
    }

    // 永不让出的 prompt：await inputClosed 后自然结束、不 yield 任何 user message——
    // CLI 长驻空转、控制请求（mcpAuthenticate 等）不依赖 user message、零 LLM 消耗
    // eslint-disable-next-line require-yield
    async function* keepOpenInput(): AsyncGenerator<SDKUserMessage> {
        await inputClosed
    }

    const q = query({ prompt: keepOpenInput(), options: options as Options })

    // 背景排水：消费输出流（防背压堵管道）并感知流闭；流闭 / 杀会话 = 正常终局。
    // 不做就绪判定——init 在永不让出形态下不来（见文件头真机实锤），就绪门在 spawn
    void (async () => {
        try {
            for await (const _message of q) {
                // 逐帧消费即可，无需按类型处理
            }
        } catch {
            // 会话被杀 / CLI 退出——正常终局
        }
        releaseInput()
    })()

    // CLI 进程就绪等待上限：spawn 失败 / 二进制不可用时不无限悬挂（错误转发起失败响应）
    await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
            // 超时即杀（泄漏修复 2026-11-23）：q 与随后（哪怕超时才）spawn 的 headless
            // CLI 不能留在无人持有的状态——spawnSession 抛错后 startFlow 的 catch 里
            // session 还是 null 无从 kill；close 后输入流断，迟到的 CLI 亦收 EOF 自退
            q.close()
            reject(new Error(`OAuth probe 启动超时（${opts.initTimeoutMs}ms）：CLI 未就绪`))
        }, opts.initTimeoutMs)
        timer.unref?.()
        spawnSeen.then(
            () => { clearTimeout(timer); resolve() },
            () => { clearTimeout(timer); reject(new Error('OAuth probe 会话在启动前终止')) },
        )
    })

    return {
        get pid() { return pid },
        authenticate: (serverName, redirectUri) => q.mcpAuthenticate(serverName, redirectUri),
        submitCallbackUrl: (serverName, callbackUrl) => q.mcpSubmitOAuthCallbackUrl(serverName, callbackUrl),
        clearAuth: serverName => q.mcpClearAuth(serverName),
        kill() {
            releaseInput()
            q.close()
        },
    }
}

/** CLI login 进程 spawn 选项 */
export interface CliLoginSpawnOptions {
    /** 读授权 URL 等待上限（毫秒）：超时杀进程并 reject */
    loginUrlTimeoutMs: number
}

/** pasteback 后等 Authenticated 文案的上限（毫秒）：交换+落盘提示通常秒级 */
const MCP_CLI_LOGIN_AUTH_WAIT_MS = 15_000
/** pasteback 回车补发间隔（毫秒）：continue 提示可能不止一段，空行回车无害 */
const MCP_CLI_LOGIN_ENTER_INTERVAL_MS = 3_000
/** paste-back 整体等待上限（毫秒）：网络慢的 IdP 换取也该在分钟级内完成 */
const MCP_CLI_LOGIN_PASTE_TIMEOUT_MS = 60_000

/**
 * 生产方案 C 进程：`claude mcp login <name> --no-browser`（cwd 由调用方按视角规则
 * 传，user scope = undefined）。授权 URL 取 stdout 首个 http(s) token——CLI 打印带
 * 说明文字，不锚定具体行格式；进程退出仍未见 URL → reject（stderr 尾巴进错误文案）。
 *
 * **真机实锤三则**（2026-11-19/20，驱动实现形态）：
 * ① CLI 对 stdin 做 TTY 检查，pipe stdin 直接拒绝（「stdin isn't a terminal」）——
 *    darwin 经 `/usr/bin/python3 -c 'import pty; pty.spawn(...)'` 包一层 PTY 再跑
 *    （pty.spawn 对父进程 stdin 无要求；`script -q` 亦要求自身 stdin 是 tty，不可用）；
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
    const argv = ['/usr/bin/python3', '-c', 'import sys; import pty; pty.spawn(sys.argv[1:])', exe, ...args]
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
    let settled = false
    let resolveUrl: (url: string) => void = () => {}
    let rejectUrl: (error: Error) => void = () => {}
    const loginUrl = new Promise<string>((resolve, reject) => { resolveUrl = resolve; rejectUrl = reject })
    let releaseAuthSeen: () => void = () => {}
    const authSeen = new Promise<void>(resolve => { releaseAuthSeen = resolve })
    const settleUrl = (fn: typeof resolveUrl | typeof rejectUrl, value: string | Error) => {
        if (settled) return
        settled = true
        clearTimeout(timeoutTimer)
        ;(fn as (v: string | Error) => void)(value)
    }
    const timeoutTimer = setTimeout(
        () => settleUrl(rejectUrl, new Error(`读取授权 URL 超时（${opts.loginUrlTimeoutMs}ms）`)),
        opts.loginUrlTimeoutMs,
    )
    timeoutTimer.unref?.()
    void proc.exited.then(exitCode => {
        settleUrl(rejectUrl, new Error(`claude mcp login 提前退出（exit=${exitCode}）${stderrTail.trim() ? `：${stderrTail.trim()}` : ''}`))
    })
    void (async () => {
        try {
            let buffer = ''
            for await (const chunk of proc.stdout) {
                buffer += new TextDecoder().decode(chunk)
                // URL 匹配停在 ESC/BEL 边界（实锤②）：PTY 输出的 ANSI/OSC 包装若混入
                // 会污染 query 参数（state 等）；尾部标点照旧修剪。
                // eslint-disable-next-line no-control-regex -- ESC/BEL 即边界本身，属有意匹配
                const match = buffer.match(/https?:\/\/[^\s\x1b\u0007]+/)
                if (match) settleUrl(resolveUrl, match[0].replace(/[.,;:)\]}"'》）]+$/, ''))
                // Authenticated 观测（实锤③）：ANSI 剥离后匹配成功文案
                // eslint-disable-next-line no-control-regex -- 同上，剥离转义序列
                if (/Authenticated/.test(buffer.replace(/\x1b\[[0-9;:?]*[A-Za-z]/g, ''))) releaseAuthSeen()
            }
            settleUrl(rejectUrl, new Error(`stdout 关闭且未见授权 URL${stderrTail.trim() ? `：${stderrTail.trim()}` : ''}`))
        } catch (error) {
            settleUrl(rejectUrl, error instanceof Error ? error : new Error(String(error)))
        }
    })()

    return {
        pid: proc.pid,
        readLoginUrl: () => loginUrl,
        async pasteback(callbackUrl) {
            // CLI paste-back 语义（实锤①③）：回调 URL 写 stdin → CLI 换取并打印
            // Authenticated → 停在「continue」提示；回车关闭提示，CLI 在该路径完成
            // token 持久化后退出（exit 0 = 成功；非零 = 失败）。提示可能不止一段——
            // 周期性补回车直到退出（readline 对空行回车无害），整体有界防悬挂
            proc.stdin.write(`${callbackUrl}\n`)
            proc.stdin.flush()
            // 等 Authenticated（有界：文案变化或更快退出时不阻塞流程）
            await Promise.race([authSeen, Bun.sleep(MCP_CLI_LOGIN_AUTH_WAIT_MS)])
            const enterTimer = setInterval(() => {
                try {
                    proc.stdin.write('\n')
                    proc.stdin.flush()
                } catch { /* 已退出 */ }
            }, MCP_CLI_LOGIN_ENTER_INTERVAL_MS)
            enterTimer.unref?.()
            const exitCode = await Promise.race([
                proc.exited.then(code => ({ code })),
                Bun.sleep(MCP_CLI_LOGIN_PASTE_TIMEOUT_MS).then(() => null),
            ])
            clearInterval(enterTimer)
            if (exitCode === null) {
                throw new Error(`claude mcp login paste-back 超时（${MCP_CLI_LOGIN_PASTE_TIMEOUT_MS}ms）无退出`)
            }
            if (exitCode.code !== 0) {
                throw new Error(`claude mcp login 失败（exit=${exitCode.code}）${stderrTail.trim() ? `：${stderrTail.trim()}` : ''}`)
            }
        },
        kill() {
            try { proc.kill() } catch { /* 已退出 */ }
        },
    }
}
