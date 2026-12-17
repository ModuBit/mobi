#!/usr/bin/env bun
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

// 必须在所有其他模块 import 之前加载 profile，
// 因为 Configuration 单例在模块加载时就会读取 process.env
import { loadProfile } from '@mobi/shared/profile'
import { installExitLogger, installExitHandlers, resolveMobiLogsDir } from '@mobi/shared/exitLogger'
import { ensureLoopbackBypassesProxy } from '@mobi/node-core/utils/proxyEnv'
import { SESSION_PREWARM_COMMAND, type SessionPrewarmEvent } from '@mobi/shared/hostProtocol'
import { SECRET_PIPE_COMMAND, SECRET_PRODUCER_COMMAND } from '@mobi/shared/temporarySecrets'

// 源码入口和编译入口均须早于 profile/日志初始化截住 stdout；只给待命协议原始写端。
const separatorIndex = process.argv.indexOf('--', 2)
const prewarmMode = process.argv.slice(2, separatorIndex < 0 ? undefined : separatorIndex).includes(SESSION_PREWARM_COMMAND)
const writePrewarmEvent = prewarmMode ? process.stdout.write.bind(process.stdout) : undefined
if (prewarmMode) {
    const { installStdioEpipeGuard } = await import('@mobi/node-core/utils/stdioEpipeGuard')
    installStdioEpipeGuard()
    process.stdout.write = process.stderr.write.bind(process.stderr)
    // Bun 的全局 console 可绕开 node:stream 的 write，诊断级别也显式转 stderr。
    console.log = console.info = console.debug = console.error.bind(console)
}

// 内部拨测守护不读取 profile、不安装会话或服务退出钩子，stdout 留给 SDK 协议。
if (process.argv[2] === '--internal-mcp-probe-keeper') {
    const { runMcpProbeKeeper } = await import('@mobi/daemon/mcp/mcpProbeKeeper')
    process.exit(await runMcpProbeKeeper(process.argv.slice(3)))
}

// 加载 profile 并从 process.argv 中移除 --profile 参数
// （loadProfile 会 splice 传入的数组，这里直接传 argv 切片以同步移除）
const argvSlice = process.argv.slice(2)
loadProfile(argvSlice)
// 同步修改 process.argv，确保下游 getCliArgs() 不再看到 --profile
process.argv = [process.argv[0], process.argv[1], ...argvSlice]

// 敏感值短命入口不安装通用退出记录器或打印异常。producer 的 stdout 仅交给匿名管道。
if (argvSlice[0] === SECRET_PRODUCER_COMMAND) {
    if (argvSlice.length !== 1 || process.stdin.isTTY || process.stdout.isTTY) process.exit(1)
    const { runSecretProducer } = await import('./commands/secretsEntry')
    process.exit(await runSecretProducer())
}
if (argvSlice[0] === 'secrets' || argvSlice[0] === SECRET_PIPE_COMMAND) {
    const { runSecretsEntry } = await import('./commands/secretsEntry')
    await runSecretsEntry(argvSlice.slice(1), argvSlice[0] === SECRET_PIPE_COMMAND)
    process.exit(process.exitCode ?? 0)
}

// loopback 自访（健康门 / API 调用）永不走代理：shell 常驻 http_proxy 且无 no_proxy
// 时，loopback fetch 会被本地代理劫持回 502（restart 误报 health check failed）。
// Bun fetch / axios 惰性读取 env，此处归一化一次全进程生效；supervisor / daemon
// 均由 CLI spawn，env 随之继承
ensureLoopbackBypassesProxy()

// 注册编译期内嵌 Claude loader；须在 profile 注入之后，且待命必须等它就绪才可 spawn。
async function registerClaudeBinaryLoader() {
    const { registerEmbeddedClaudeBinaryLoader } = await import('@mobi/node-core/claudeSdk/claudeExecutable')
    const { loadEmbeddedClaudeBinary } = await import('@/runtime/embeddedClaudeBinary.bun')
    registerEmbeddedClaudeBinaryLoader(loadEmbeddedClaudeBinary)
}

if (argvSlice[0] === SESSION_PREWARM_COMMAND && writePrewarmEvent) {
    const { createInterface } = await import('node:readline')
    const input = createInterface({ input: process.stdin, terminal: false, crlfDelay: Infinity })
    const firstLine = Promise.withResolvers<string | null>()
    const disconnected = Promise.withResolvers<void>()
    input.once('line', firstLine.resolve)
    input.once('close', () => { firstLine.resolve(null); disconnected.resolve() })
    process.stdin.on('error', () => input.close())
    try {
        const { migrateLegacyCliSettings } = await import('@mobi/node-core/persistence')
        const { ensureRuntimeAssets } = await import('@/runtime/assets')
        await migrateLegacyCliSettings()
        await registerClaudeBinaryLoader()
        await ensureRuntimeAssets()
        const { runSessionPrewarm } = await import('@mobi/session/claude/sessionPrewarm')
        await runSessionPrewarm({
            firstLine: firstLine.promise,
            disconnected: disconnected.promise,
            // 现有 stdio 守卫吞掉 daemon 离开后可能发生的 EPIPE，不影响已移交的会话。
            publish: (event: SessionPrewarmEvent) => { writePrewarmEvent(`${JSON.stringify(event)}\n`) },
            releaseInput: () => input.close(),
        })
        process.exit(0)
    } catch {
        // 私有待命入口不打印完整启动异常，避免从依赖错误正文泄露配置或凭据。
        console.error('[PREWARM] Host startup failed')
        process.exit(1)
    }
}

// 退出日志：CLI 主进程挂载 crash/信号/exit 捕获。
// exitOnSignal:true —— cli 无自定义退出 handler，必须由 exitLogger 在信号后 exit，
// 否则 Ctrl+C/SIGTERM 仅记录不退出，进程卡死。
// 无启动检测兜底——CLI 命令通常短生命周期，无长驻 pid 标记可查。
const cliExitLogger = installExitLogger('cli', { logsDir: resolveMobiLogsDir() })
installExitHandlers('cli', cliExitLogger, undefined, { exitOnSignal: true })

// 动态 import，确保 profile 环境变量已注入后再加载依赖模块
import('./commands/runCli').then(({ runCli }) => {
    void runCli()
}).catch((err) => {
    console.error('Failed to start CLI:', err)
    process.exit(1)
})

// 普通命令维持注册与加载并行。
void registerClaudeBinaryLoader()
