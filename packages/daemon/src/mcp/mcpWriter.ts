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
 * MCP 写面 CLI 执行层（mcp-mgmt 票 04）：spawn `claude mcp` 子命令 + edit 编排。
 *
 * 写面一律包装 CLI 不直写 CC 文件（spec 决策 4）——CLI 的校验/原子写/OAuth 注册清理
 * 语义全部继承，不产生第二事实源。CC CLI 无真事务，edit = remove + re-add 由本层编排：
 * - 新配置校验先于 remove（fail-fast——删了才发现装不回去是最劣终态）
 * - remove 失败短路（状态未动，如实上报）
 * - re-add 失败如实交代「已删除」的部分状态（错误不静默，状态可见性由路由层写后重扫兜底）
 *
 * CLI 实测语义（2026-11-19，CLI 2.1.289）：成功消息走 stdout + exit 0；失败消息走
 * stderr + exit 1（保留名 / 非法名 / not-found / add-json 形状校验全走此通道）——
 * stderr 原文透传给调用方，用户在 web 端看到与终端一致的错误。
 *
 * TODO(mcp-mgmt 票 02)：写成功后拨测缓存依赖配置指纹变化自然失效，此处不显式清缓存；
 * 票 02 合入后确认指纹源覆盖 local scope 落盘（projects[cwd] 键在同一 claude.json 内，
 * 内容指纹天然覆盖）。
 */
import { getClaudeExecutablePath } from '@mobi/node-core/claudeSdk/claudeExecutable'
import { childEnvWithoutDebugger } from '@mobi/node-core/utils/spawnMobiCli'
import {
    McpServerFormConfigSchema,
    validateMcpServerName,
    type McpServerFormConfig,
    type McpWriteScope,
} from '@mobi/shared'
import { buildMcpFormAddArgs, buildMcpJsonAddArgs, buildMcpRemoveArgs } from './mcpCommands'
import { daemonLogger } from '../logger'

// ── 依赖注入 seam（fake 测试 / 生产 spawn 双实现） ──

/** 一次 CLI spawn 的结果（stdout/stderr 原文 + 退出码） */
export interface McpCliSpawnResult {
    exitCode: number
    stdout: string
    stderr: string
}

/**
 * CLI 执行器 seam：注入 fake 即零进程单测；生产实现走 Bun.spawn（同 probeClaudeVersion
 * 手势）。cwd 语义在此收口：local scope 传 workspace 主目录，user scope 传 undefined。
 */
export type McpCliRunner = (
    exe: string,
    args: string[],
    cwd: string | undefined,
) => Promise<McpCliSpawnResult>

/** 生产 runner：claude 是 bun-compile 二进制，必须剥离调试 env（BUN_INSPECT 占用即子进程 EADDRINUSE） */
export const defaultMcpCliRunner: McpCliRunner = async (exe, args, cwd) => {
    const proc = Bun.spawn([exe, ...args], {
        cwd,
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
        env: childEnvWithoutDebugger(),
    })
    const [stdout, stderr, exitCode] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
    ])
    return { exitCode: exitCode ?? -1, stdout, stderr }
}

/** 写面可注入依赖（缺省生产值 = 真 spawn + getClaudeExecutablePath 解析） */
export type McpWriteDeps = {
    cliRunner?: McpCliRunner
    /** 测试桩注入点；生产缺省 = 编译态提取路径 / dev 态 undefined（回退裸 claude 走 PATH） */
    claudeExecutablePath?: () => Promise<string | undefined>
}

// ── 编排产物（路由按 step 翻译 HTTP 状态码：validate → 400，add/remove → 502） ──

export type McpWriteStep = 'validate' | 'add' | 'remove'

export type McpWriteOutcome = { ok: true } | { ok: false; step: McpWriteStep; message: string }

/** add / edit 的写入内容（form 与 json 二选一；路由层 schema 已保证恰一侧在位） */
export interface McpServerWriteInput {
    name: string
    scope: McpWriteScope
    /** local scope 落盘 cwd（workspace 主目录）；user scope undefined */
    cwd?: string
    form?: McpServerFormConfig
    json?: Record<string, unknown>
}

/** remove 目标（只需定位：名字 + 从哪层移除 + local 的落盘 cwd） */
export interface McpRemoveTarget {
    name: string
    scope: McpWriteScope
    cwd?: string
}

// ── 内部原子 ──

/** 可执行路径解析：编译态显式提取路径 / dev 态裸 claude 走 PATH（getClaudeExecutablePath 语义） */
async function resolveClaudeExe(deps: McpWriteDeps): Promise<string> {
    const resolved = deps.claudeExecutablePath
        ? await deps.claudeExecutablePath()
        : await getClaudeExecutablePath()
    return resolved ?? 'claude'
}

/**
 * 失败消息透传：stderr 原文（CLI 失败的主通道）→ stdout 兜底 → 退出码描述兜底，
 * 保证 message 永不为空（空错误文案等于吞错）。
 */
function cliFailureMessage(result: McpCliSpawnResult): string {
    const stderr = result.stderr.trim()
    if (stderr) return stderr
    const stdout = result.stdout.trim()
    if (stdout) return stdout
    return `claude mcp exited with code ${result.exitCode}`
}

/** spawn 一次 CLI 子命令，非零退出 → 失败 outcome（step 标注哪一步） */
async function runCli(
    deps: McpWriteDeps,
    args: string[],
    cwd: string | undefined,
    step: McpWriteStep,
): Promise<McpWriteOutcome> {
    const runner = deps.cliRunner ?? defaultMcpCliRunner
    const exe = await resolveClaudeExe(deps)
    let result: McpCliSpawnResult
    try {
        result = await runner(exe, args, cwd)
    } catch (error) {
        return { ok: false, step, message: error instanceof Error ? error.message : String(error) }
    }
    if (result.exitCode !== 0) {
        return { ok: false, step, message: cliFailureMessage(result) }
    }
    return { ok: true }
}

/** scope 值域守卫（写面只有 user / local；路由 schema 已拦一层，此处防路由外直调） */
function validateScope(scope: McpWriteScope): string | null {
    if (scope === 'user' || scope === 'local') return null
    return `Invalid scope "${String(scope)}": only "user" and "local" are writable.`
}

/**
 * form 深校验（shared schema 单源）：McpServerFormConfigSchema 驱动——stdio 必有
 * command / http·sse 必有 url 与 web 表单（票 05）同一份规则，不再手写第二份。
 * zod error 翻译成面向用户的文案（对齐 CLI 术语：transport + 缺失字段名；此前两条
 * 手写文案原样保留，schema 独有的拦截如传输类型越界落通用兜底文案）。
 */
function validateFormConfig(form: McpServerFormConfig): string | null {
    const parsed = McpServerFormConfigSchema.safeParse(form)
    if (parsed.success) return null
    const issue = parsed.error.issues[0]
    if (issue?.path[0] === 'command') return 'stdio server requires a command.'
    if (issue?.path[0] === 'url' && (form.transport === 'http' || form.transport === 'sse')) {
        return `${form.transport} server requires a url.`
    }
    return `Invalid form config: ${parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')}`
}

/**
 * 写入内容校验（名字 charset/保留名 + scope 值域 + form/json 恰一侧在位 + form 深校验）。
 * form 深校验走 shared schema 单源（见 validateFormConfig）——edit 的 fail-fast 依赖
 * 这里：schema 层拦不到路由外直调，且校验必须先于 remove。
 */
function validateWriteInput(input: McpServerWriteInput): string | null {
    const nameError = validateMcpServerName(input.name)
    if (nameError) return nameError
    const scopeError = validateScope(input.scope)
    if (scopeError) return scopeError
    if (input.scope === 'local' && !input.cwd) {
        return 'local scope requires a workspace cwd to write into.'
    }
    const hasForm = input.form !== undefined
    const hasJson = input.json !== undefined
    if (hasForm === hasJson) {
        return 'Exactly one of form config or json config is required.'
    }
    if (input.form) {
        const formError = validateFormConfig(input.form)
        if (formError) return formError
    }
    return null
}

/** argv 组装（校验通过后调用；form/json 按 input 的在位侧分派） */
function buildAddArgs(input: McpServerWriteInput): string[] {
    if (input.form) return buildMcpFormAddArgs(input.name, input.scope, input.form)
    return buildMcpJsonAddArgs(input.name, input.scope, input.json!)
}

// ── 三个写操作 ──

/** 新增：校验 → add（表单走 `mcp add`，复杂配置走 `mcp add-json`） */
export async function addMcpServer(deps: McpWriteDeps, input: McpServerWriteInput): Promise<McpWriteOutcome> {
    const validationError = validateWriteInput(input)
    if (validationError) return { ok: false, step: 'validate', message: validationError }

    const outcome = await runCli(deps, buildAddArgs(input), input.cwd, 'add')
    if (outcome.ok) {
        daemonLogger.info(`[mcp] server added: ${input.name} (${input.scope} scope${input.cwd ? `, cwd=${input.cwd}` : ''})`)
    } else {
        daemonLogger.warn(`[mcp] add failed: ${input.name}: ${outcome.message}`)
    }
    return outcome
}

/** 删除：remove（显式 scope 确定性移除目标层） */
export async function removeMcpServer(deps: McpWriteDeps, target: McpRemoveTarget): Promise<McpWriteOutcome> {
    if (validateMcpServerName(target.name)) {
        // remove 的名字来自清单回显而非用户自由输入；非法名直接按 CLI not-found 语义报错（不 spawn）
        return {
            ok: false,
            step: 'validate',
            message: `No MCP server named "${target.name}" in ${target.scope} scope`,
        }
    }
    const scopeError = validateScope(target.scope)
    if (scopeError) return { ok: false, step: 'validate', message: scopeError }

    const outcome = await runCli(deps, buildMcpRemoveArgs(target.name, target.scope), target.cwd, 'remove')
    if (outcome.ok) {
        daemonLogger.info(`[mcp] server removed: ${target.name} (${target.scope} scope)`)
    } else {
        daemonLogger.warn(`[mcp] remove failed: ${target.name}: ${outcome.message}`)
    }
    return outcome
}

/**
 * 编辑 = remove + re-add（CC 官方编辑语义：清除该 server 已保存的 OAuth 授权）。
 * 事务语义（CLI 无真事务，daemon 保证错误不静默）：
 * 1. 新配置校验先于 remove——fail-fast，绝不在「装不回去」的配置上动刀；
 * 2. remove 失败 → 短路如实上报（目标层不存在 / 权限等，状态未动）；
 * 3. re-add 失败 → message 明示「已删除待重装」的部分状态（调用方写后重扫，状态可见）。
 */
export async function editMcpServer(deps: McpWriteDeps, input: McpServerWriteInput): Promise<McpWriteOutcome> {
    // 第 0 步：新配置先过校验（一个 spawn 都不发）
    const validationError = validateWriteInput(input)
    if (validationError) return { ok: false, step: 'validate', message: validationError }

    // 第 1 步：remove（失败短路——状态未动）
    const removed = await runCli(deps, buildMcpRemoveArgs(input.name, input.scope), input.cwd, 'remove')
    if (!removed.ok) return removed

    // 第 2 步：re-add（失败如实交代部分状态：server 已删除待重装）
    const reAdded = await runCli(deps, buildAddArgs(input), input.cwd, 'add')
    if (!reAdded.ok) {
        daemonLogger.warn(`[mcp] edit left server removed: ${input.name}: ${reAdded.message}`)
        return {
            ok: false,
            step: 'add',
            message: `Server "${input.name}" was removed but re-adding the new config failed: ${reAdded.message}`,
        }
    }
    daemonLogger.info(`[mcp] server edited: ${input.name} (${input.scope} scope)`)
    return { ok: true }
}
