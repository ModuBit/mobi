// API 集成回归（无浏览器）：真实 daemon、SDK、聊天 ! 和本机沙箱，只有模型是回环桩。
// 仓库根目录：bun .claude/skills/run-tests/scripts/e2e-temporary-secrets.mjs [delivery]
// 默认验聊天沙箱与停止；delivery 单独验证本机批量交付与 daemon 重启。
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, realpath, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { temporarySecretSocketPath } from '../../../../packages/node-core/src/utils/secretFrames.ts'

if (process.platform !== 'darwin') throw new Error('此回归只验已核实的 macOS 沙箱；不代替 Linux 产品验收')
const mode = process.argv[2] ?? 'shell'
assert(['shell', 'delivery'].includes(mode), '仅支持 shell 或 delivery')
const root = await mkdtemp(join(await realpath(tmpdir()), 'mobi-secret-e2e-'))
const home = join(root, 'home')
// 批量交付与重启走超出 Darwin 地址上限的配置目录，由真实 daemon 和 CLI 共用短地址。
const data = mode === 'delivery' ? join(home, 'nested-data-'.repeat(10), 'data') : join(home, 'data')
const directory = join(home, 'work')
const cli = join(import.meta.dir, '../../../../packages/cli/src/index.ts')
const token = randomUUID()
const ref = 'e2e-sandbox-value'
const values = [`synthetic-${randomUUID()}\nsecond-fixture-line`, `synthetic-${randomUUID()}`]
const rotated = `synthetic-${randomUUID()}`
const digest = text => createHash('sha256').update(text).digest('hex')
const bootText = 'isolated-model-ready'
let modelSawPlaintext = false
let modelSawRedactedOutput = false
let modelSawStoppedShell = false
let modelSawFollowingShell = false
const model = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    const path = new URL(request.url).pathname
    if (path === '/v1/messages/count_tokens') return Response.json({ input_tokens: 48 })
    if (request.method !== 'POST' || path !== '/v1/messages') return new Response(null, { status: 404 })
    const body = await request.json()
    const encoded = JSON.stringify(body)
    modelSawPlaintext ||= [...values, rotated].some(value => encoded.includes(value.split('\n')[0]))
    modelSawRedactedOutput ||= encoded.includes('stdout:[REDACTED]') && encoded.includes('stderr:[REDACTED]')
    modelSawStoppedShell ||= /\.\/target\.sh (?:stop|plain-stop)<\/bash-input>/u.test(encoded)
    modelSawFollowingShell ||= encoded.includes('./target.sh after-stop</bash-input>')
    const usage = { input_tokens: 48, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
    const message = { id: `msg_${randomUUID().replaceAll('-', '')}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage }
    if (!body.stream) return Response.json({ ...message, content: [{ type: 'text', text: bootText }], stop_reason: 'end_turn' })
    const events = [
        { type: 'message_start', message }, { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: bootText } }, { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage }, { type: 'message_stop' },
    ]
    return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'Content-Type': 'text/event-stream' } })
} })

function allocatePort() {
    const listener = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response(null, { status: 404 }) })
    const port = listener.port
    listener.stop(true)
    return port
}

const port = allocatePort()
const hostPort = allocatePort()
assert.notEqual(port, hostPort)
const origin = `http://127.0.0.1:${port}`
const env = {
    HOME: home, CLAUDE_CONFIG_DIR: join(home, '.claude'), TMPDIR: root,
    PATH: `${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin`,
    MOBI_HOME: data, MOBI_HOST_PORT: String(hostPort), MOBI_PUBLIC_URL: origin,
    WEB_API_TOKEN: token, CLI_API_TOKEN: randomUUID(),
    ANTHROPIC_BASE_URL: model.url.origin, ANTHROPIC_API_KEY: 'local-fixture-only', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
}
let daemon
const shortSockets = new Set()
let cookie
let stage = '启动隔离 daemon'

async function until(description, probe, timeout = 12_000) {
    const deadline = performance.now() + timeout
    for (;;) {
        const result = await probe()
        if (result) return result
        if (performance.now() >= deadline) throw new Error(`${description}：等待超时`)
        await Bun.sleep(80)
    }
}

async function api(path, body, { method = body === undefined ? 'GET' : 'POST', status = 200 } = {}) {
    const response = await fetch(`${origin}/api${path}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(15_000),
        headers: { ...(cookie ? { cookie } : {}), 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', origin },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    assert.equal(response.status, status, `${method} ${path}`)
    if (path === '/auth') cookie = response.headers.get('set-cookie').split(';')[0]
    return response.status === 204 ? null : response.json()
}

async function startDaemon() {
    const cliArgs = ['run', cli, 'daemon', 'start-sync', '--host', '127.0.0.1', '--port', String(port)]
    daemon = Bun.spawn([process.execPath, ...cliArgs], { env, stdout: 'ignore', stderr: 'ignore' })
    await until('daemon 启动', async () => {
        assert.equal(daemon.exitCode, null, '隔离 daemon 提前退出')
        const state = await Bun.file(join(data, 'daemon.state.json')).json().catch(() => null)
        if (state?.pid !== daemon.pid) return false
        return (await fetch(`${origin}/health`, { signal: AbortSignal.timeout(500) }).catch(() => null))?.ok
    })
    if (mode === 'delivery') {
        const socket = temporarySecretSocketPath(data, daemon.pid)
        assert(socket.startsWith('/tmp/mobi-secret-'), '长配置目录应使用独立短地址')
        shortSockets.add(socket)
    }
    await api('/auth', { accessToken: token })
}

function sessionPath(id) { return `/sessions/${id}` }
async function spawnSession(workspaceId) {
    const { sessionId } = await api('/sessions/spawn', { directory, workspaceId, creationId: randomUUID(), permissionMode: 'default' })
    assert(sessionId, '没有创建真实会话')
    return sessionId
}

async function messages(id) {
    const { messages } = await api(`${sessionPath(id)}/messages`)
    return messages.map(row => typeof row.content === 'string' ? JSON.parse(row.content) : row.content)
}

function blocks(contents) {
    return contents.flatMap(entry => {
        const data = entry.content?.data ?? entry.content
        const content = data?.message?.content
        if (!Array.isArray(content)) return []
        return content.map(block => block.type === 'tool_result' && data.tool_use_result?.kind === 'mobi-local-shell'
            ? { ...block, streams: data.tool_use_result }
            : block)
    })
}

async function idle(id) {
    await until('会话回到空闲', async () => !(await api(sessionPath(id))).session.running)
}

function sendShell(id, refs, mode) {
    return sendCommand(id, `mobi secrets run --env-file ${refs} -- /bin/bash ./target.sh ${mode}`)
}

async function sendCommand(id, command) {
    await api(`${sessionPath(id)}/messages`, { content: `! ${command}` })
    return async () => until('聊天命令结果', async () => {
        const all = blocks(await messages(id))
        const use = all.findLast(item => item.type === 'tool_use' && item.input?.command === command)
        return use && all.find(item => item.type === 'tool_result' && item.tool_use_id === use.id)
    })
}

function processInfo(pid, fields) {
    return Bun.spawnSync(['/bin/ps', '-p', String(pid), '-o', fields], { stderr: 'ignore' }).stdout.toString().trim()
}

function targetAlive(pid) {
    const status = processInfo(pid, 'stat=')
    return status.length > 0 && !status.startsWith('Z')
}

const marker = mode => join(directory, `${mode}.marker`)
const saveValue = (name, value) => api('/temporary-secrets', { intent: 'create', name, value }, { status: 201 })
let restartHost

async function checkDelivery(sessionId) {
    stage = '可信会话收到完整批次'
    await saveValue('e2e-second-value', values[1])
    const batch = await (await sendShell(sessionId, 'batch.refs', 'batch'))()
    assert.equal(batch.is_error, false)
    assert(batch.streams?.stdout.includes('batch-ok'), '只有目标核对两项值后才输出成功标记')
    await idle(sessionId)
    console.log(stage + '：通过')

    stage = '强制停止本次隔离 daemon，保留已登记宿主'
    const pid = (await api(sessionPath(sessionId))).session.metadata.hostPid
    assert(Number.isSafeInteger(pid) && pid > 1)
    assert.equal(Number(processInfo(pid, 'ppid=')), daemon.pid, '只记录属于本次隔离 daemon 的宿主')
    const fingerprint = processInfo(pid, 'lstart=,command=')
    assert(fingerprint)
    restartHost = { pid, fingerprint }
    daemon.kill('SIGKILL')
    await daemon.exited
    await startDaemon()
    await until('同一宿主重新附着', async () => {
        const { session } = await api(sessionPath(sessionId))
        return session.active && session.metadata.hostPid === pid && processInfo(pid, 'lstart=,command=') === fingerprint
    }, 25_000)

    stage = 'daemon 重启清掉旧值，原宿主只能使用新填写的值'
    const { entries } = await api('/temporary-secrets')
    assert.deepEqual(entries, [])
    const old = await (await sendShell(sessionId, 'complete.refs', 'old'))()
    assert.equal(old.is_error, true)
    assert(old.streams?.stderr.includes(ref), '重启后旧引用应明确不可用')
    assert.equal(await Bun.file(marker('old')).exists(), false)
    await idle(sessionId)
    await saveValue(ref, rotated)
    const fresh = await (await sendShell(sessionId, 'complete.refs', 'fresh'))()
    assert.equal(fresh.is_error, false)
    assert(fresh.streams?.stdout.includes('fresh-ok'), '由目标校验注入的是新值，而不是旧值')
    assert.equal((await api(sessionPath(sessionId))).session.metadata.hostPid, pid)
    console.log(stage + '：通过')
    await idle(sessionId)
    await api(`${sessionPath(sessionId)}/dormant`, {})
}

async function checkShell(sessionId, workspaceId) {
    stage = '真实 ! 注入、沙箱保留和双流遮盖'
    const success = await (await sendShell(sessionId, 'complete.refs', 'ok'))()
    assert.equal(success.is_error, false)
    assert(success.streams?.stdout.includes('stdout:[REDACTED]') && success.streams?.stderr.includes('stderr:[REDACTED]'), '两个输出流均须独立遮盖')
    assert.equal(success.content, '', '正常完成的回执不把输出拼接进诊断')
    assert(await Bun.file(marker('ok')).exists())
    await until('遮盖后的结果进入模型上下文', () => modelSawRedactedOutput)
    assert.equal(modelSawPlaintext, false, '回环模型不应收到假值原文')
    await idle(sessionId)
    console.log(stage + '：通过')

    stage = '沙箱初始化拒绝时目标未启动'
    // 新宿主读取无效策略；只改本次隔离配置，不关闭沙箱。
    const configPath = join(data, 'sandbox.json')
    await writeFile(configPath, JSON.stringify({ enabled: true, filesystem: { denyWrite: 42 } }))
    try {
        const blockedSession = await spawnSession(workspaceId)
        const blocked = await (await sendShell(blockedSession, 'complete.refs', 'blocked'))()
        assert.equal(blocked.is_error, true)
        assert.match(blocked.content, /沙箱|sandbox/i)
        assert.equal(await Bun.file(marker('blocked')).exists(), false)
    } finally {
        await rm(configPath)
    }
    console.log(stage + '：通过')

    stage = '停止聊天命令后不残留目标进程'
    await checkStoppedCommand(sessionId, 'stop', await sendShell(sessionId, 'complete.refs', 'stop'))
    console.log(stage + '：通过')

    stage = '普通 ! 同样可停止，下一条命令可执行并进入原会话上下文'
    await checkStoppedCommand(sessionId, 'plain-stop', await sendCommand(sessionId, '/bin/bash ./target.sh plain-stop'))
    const following = await (await sendShell(sessionId, 'complete.refs', 'after-stop'))()
    assert.equal(following.is_error, false)
    await until('下一条命令进入模型上下文', () => modelSawFollowingShell)
    assert.equal(modelSawStoppedShell, false, '停止的命令只生成本地回执，不应转交模型')
    console.log(stage + '：通过')
}

async function checkStoppedCommand(sessionId, markerName, result) {
    const pid = await until('目标进程确已运行', async () => {
        const candidate = Number(await readFile(marker(markerName), 'utf8').catch(() => ''))
        return candidate > 1 && processInfo(candidate, 'command=') === '/bin/sleep 20' && candidate
    })
    try {
        await api(`${sessionPath(sessionId)}/abort`, { stopKind: 'turn' })
        await until(stage, () => !targetAlive(pid), 5000)
        const stopped = await result()
        assert.equal(stopped.is_error, true)
        const output = stopped.streams?.stderr ?? ''
        if (markerName === 'stop') assert(stopped.streams, '专用命令的回执不能退回拼接字符串')
        assert(stopped.content.includes('命令已停止') && !stopped.content.includes('超时'))
        assert(!output.includes('命令已停止'), '诊断不能附加到输出流')
        await idle(sessionId)
    } finally {
        // 失败也等无害目标自行退出，避免使用可能已被重用的标记 PID 清理。
        await until('测试目标自行退出', () => !targetAlive(pid), 22_000)
    }
}

try {
    await Promise.all([mkdir(data, { recursive: true }), mkdir(directory, { recursive: true })])
    await writeFile(join(directory, 'complete.refs'), `MOBI_FIXTURE=mobi-secret://${ref}\n`)
    await writeFile(join(directory, 'batch.refs'), `MOBI_FIXTURE=mobi-secret://${ref}\nMOBI_OTHER=mobi-secret://e2e-second-value\n`)
    await writeFile(join(directory, 'missing.refs'), `MOBI_FIXTURE=mobi-secret://${ref}\nMOBI_OTHER=mobi-secret://e2e-not-provided\n`)
    await writeFile(join(directory, 'target.sh'), `#!/bin/bash
set -eu
printf '%s\n' "$$" > "$1.marker"
if [[ "$1" == plain-stop ]]; then exec /bin/sleep 20; fi
digest() { printf '%s' "$1" | /usr/bin/shasum -a 256 | /usr/bin/cut -d ' ' -f 1; }
if [[ "$1" == fresh ]]; then
    [[ "$(digest "\${MOBI_FIXTURE:?}")" == '${digest(rotated)}' ]]
    printf 'fresh-ok\n'
    exit 0
fi
[[ "$(digest "\${MOBI_FIXTURE:?}")" == '${digest(values[0])}' ]]
if [[ "$1" == batch ]]; then
    [[ "$(digest "\${MOBI_OTHER:?}")" == '${digest(values[1])}' ]]
    printf 'batch-ok\n'
    exit 0
fi
if [[ "$1" == stop ]]; then exec /bin/sleep 20; fi
network_status=0
/usr/bin/curl --silent --fail --max-time 1 '${origin}/health' >/dev/null || network_status=$?
[[ "$network_status" == 7 ]]
printf 'stdout:%s\n' "$MOBI_FIXTURE"
printf 'stderr:%s\n' "$MOBI_FIXTURE" >&2
`)
    await startDaemon()
    const { workspace } = await api('/workspaces', { name: 'Local secret sandbox fixture', folders: [{ path: directory, primary: true }] })
    const sessionId = await spawnSession(workspace.id)
    await api(`${sessionPath(sessionId)}/messages`, { content: 'Start isolated local shell regression' })
    await until('回环模型回复', async () => JSON.stringify(await messages(sessionId)).includes(bootText), 25_000)
    await idle(sessionId)
    await saveValue(ref, values[0])

    stage = '引用缺项时目标未启动'
    const missing = await (await sendShell(sessionId, 'missing.refs', 'missing'))()
    assert.equal(missing.is_error, true)
    assert(missing.streams?.stderr.includes('e2e-not-provided'))
    assert.equal(await Bun.file(marker('missing')).exists(), false)
    await idle(sessionId)
    console.log(stage + '：通过')

    if (mode === 'delivery') await checkDelivery(sessionId)
    else await checkShell(sessionId, workspace.id)
    assert.equal(modelSawPlaintext, false, '回环模型不应收到假值原文')
} catch (error) {
    console.error(`失败阶段：${stage}`)
    throw error
} finally {
    try {
        if (daemon && daemon.exitCode === null) {
            daemon.kill('SIGTERM')
            const deadline = setTimeout(() => daemon.kill('SIGKILL'), 5000)
            await daemon.exited
            clearTimeout(deadline)
        }
        if (restartHost && targetAlive(restartHost.pid) && processInfo(restartHost.pid, 'lstart=,command=') === restartHost.fingerprint) {
            // 只有本脚本强制重启留下的原宿主才走兜底，按已记录的 PID 和启动身份核对。
            process.kill(restartHost.pid, 'SIGTERM')
            await until('隔离宿主退出', () => !targetAlive(restartHost.pid), 5000)
        }
    } finally {
        model.stop(true)
        try {
            // 用独有临时数据目录和本轮 PID 定位；只清本轮 socket 与已经空的目录。
            for (const socket of shortSockets) await rm(socket, { force: true })
            for (const folder of new Set([...shortSockets].map(dirname))) {
                await rmdir(folder).catch(error => { if (error.code !== 'ENOENT') throw error })
            }
        } finally {
            await rm(root, { recursive: true, force: true })
        }
    }
}
