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

/** MCP 写面只包装 CLI，不直写 CC 文件；编辑是有补偿的 remove + add，不是跨进程事务。 */
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { prepareClaudeSpawn } from '@mobi/node-core/claudeSdk/claudeSpawn'
import { childEnvWithoutDebugger } from '@mobi/node-core/utils/spawnMobiCli'
import {
    McpServerFormConfigSchema,
    validateMcpServerName,
    type McpEditRecovery,
    type McpServerFormConfig,
    type McpWriteScope,
} from '@mobi/shared'
import { buildMcpFormAddArgs, buildMcpJsonAddArgs, buildMcpRemoveArgs } from './mcpCommands'
import { defaultMcpScanRoots, readMcpWriteDefinition, type McpScanRoots } from './mcpScanner'
import { daemonLogger } from '../logger'

// ── 依赖注入 seam（fake 测试 / 生产 spawn 双实现） ──

/** 一次 CLI spawn 的结果（stdout/stderr 原文 + 退出码） */
export interface McpCliSpawnResult {
    exitCode: number
    stdout: string
    stderr: string
}

/**
 * CLI 执行器 seam：注入 fake 即零进程单测；生产实现走 Bun.spawn（同版本探针手势）。
 * cwd 语义：local scope 传 workspace 主目录；隔离校验用临时 cwd 和配置目录。
 */
export type McpCliRunner = (
    exe: string,
    args: string[],
    cwd: string | undefined,
    isolatedConfigDir?: string,
) => Promise<McpCliSpawnResult>

/** 生产 runner：claude 是 bun-compile 二进制，必须剥离调试 env（BUN_INSPECT 占用即子进程 EADDRINUSE） */
export const defaultMcpCliRunner: McpCliRunner = async (exe, args, cwd, isolatedConfigDir) => {
    const proc = Bun.spawn([exe, ...args], {
        cwd,
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
        env: { ...childEnvWithoutDebugger(), ...(isolatedConfigDir ? { CLAUDE_CONFIG_DIR: isolatedConfigDir } : {}) },
        timeout: 15_000,
        killSignal: 'SIGKILL',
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
    scanRoots?: () => McpScanRoots
}

export type McpWriteStep = 'validate' | 'prepare' | 'conflict' | 'add' | 'remove'

type WriteFailure = { ok: false; step: McpWriteStep; message: string; editRecovery?: McpEditRecovery }
// 只有编辑能成功回写等价定义；CLI 的删除/重加仍可能影响独立的 OAuth 凭据。
export type McpWriteOutcome = { ok: true; definitionUnchanged?: true } | WriteFailure

/** add / edit 的写入内容（form 与 json 二选一；路由层 schema 已保证恰一侧在位） */
export interface McpServerWriteInput {
    name: string
    scope: McpWriteScope
    /** local scope 落盘 cwd（workspace 主目录）；user scope undefined */
    cwd?: string
    form?: McpServerFormConfig
    json?: Record<string, unknown>
}

export interface McpServerEditInput extends McpServerWriteInput {
    expectedConfig?: Record<string, unknown>
}

/** remove 目标（只需定位：名字 + 从哪层移除 + local 的落盘 cwd） */
export interface McpRemoveTarget {
    name: string
    scope: McpWriteScope
    cwd?: string
}

// ── 内部原子 ──

/** 可执行路径解析：注入桩优先；缺省 = spawn 前奏单源（编译态提取路径 / dev 态裸 claude 走 PATH） */
async function resolveClaudeExe(deps: McpWriteDeps): Promise<string> {
    if (deps.claudeExecutablePath) {
        return (await deps.claudeExecutablePath()) ?? 'claude'
    }
    return (await prepareClaudeSpawn()).executablePath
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
    options?: { exe: string; isolatedConfigDir?: string },
): Promise<McpWriteOutcome> {
    const runner = deps.cliRunner ?? defaultMcpCliRunner
    let result: McpCliSpawnResult
    try {
        const exe = options?.exe ?? await resolveClaudeExe(deps)
        result = await runner(exe, args, cwd, options?.isolatedConfigDir)
    } catch (error) {
        return { ok: false, step: step === 'validate' ? 'prepare' : step, message: error instanceof Error ? error.message : String(error) }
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

// user/local 都由 CLI 更新同一份 claude.json；锁到文件而非 server 名，避免两个读改写互相覆盖。
// 只约束本 daemon；终端里的 CLI 不参加此锁。
let writeTail = Promise.resolve()
function serializeWrite<T>(operation: () => Promise<T>): Promise<T> {
    const result = writeTail.then(operation)
    writeTail = result.then(() => {}, () => {})
    return result
}

/** 新增：校验 → add（表单走 `mcp add`，复杂配置走 `mcp add-json`） */
export async function addMcpServer(deps: McpWriteDeps, input: McpServerWriteInput): Promise<McpWriteOutcome> {
    const validationError = validateWriteInput(input)
    if (validationError) return { ok: false, step: 'validate', message: validationError }

    const args = buildAddArgs(input)
    const outcome = await serializeWrite(() => runCli(deps, args, input.cwd, 'add'))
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

    if (target.scope === 'local' && !target.cwd) {
        return { ok: false, step: 'validate', message: 'local scope requires a workspace cwd to write into.' }
    }
    const outcome = await serializeWrite(() => runCli(deps, buildMcpRemoveArgs(target.name, target.scope), target.cwd, 'remove'))
    if (outcome.ok) {
        daemonLogger.info(`[mcp] server removed: ${target.name} (${target.scope} scope)`)
    } else {
        daemonLogger.warn(`[mcp] remove failed: ${target.name}: ${outcome.message}`)
    }
    return outcome
}

/** 在独立配置和中性 cwd 用同一 CLI 做真实落盘校验，不加载 MCP 连接。 */
async function preflightAdd(
    deps: McpWriteDeps,
    exe: string,
    target: McpRemoveTarget,
    args: string[],
    step: 'validate' | 'prepare',
): Promise<WriteFailure | { ok: true; definition: Record<string, unknown> }> {
    const directory = mkdtempSync(join(tmpdir(), 'mobi-mcp-edit-'))
    try {
        const result = await runCli(deps, args, directory, step, { exe, isolatedConfigDir: directory })
        if (!result.ok) return result
        const definition = readMcpWriteDefinition({
            claudeJsonPath: join(directory, '.claude.json'),
            claudeConfigDir: directory,
        }, { ...target, cwd: directory })
        if (!definition) return { ok: false, step: 'prepare', message: 'CLI did not write an MCP definition during validation.' }
        return { ok: true, definition }
    } finally {
        try {
            rmSync(directory, { recursive: true, force: true })
        } catch {
            daemonLogger.warn(`[mcp] could not clean up edit validation directory: ${directory}`)
        }
    }
}

/** CLI add-json 会为 stdio 补 args:[]；只有这个已验证的缺省值与旧定义等价。 */
function matchesOriginal(actual: Record<string, unknown> | undefined, original: Record<string, unknown>): boolean {
    if (isDeepStrictEqual(actual, original)) return true
    return (original.type === undefined || original.type === 'stdio')
        && typeof original.command === 'string' && !Object.hasOwn(original, 'args')
        && isDeepStrictEqual(actual, { ...original, args: [] })
}

function beforeRemoveConflict(target: McpRemoveTarget): WriteFailure {
    return {
        ok: false, step: 'conflict', editRecovery: 'conflict',
        message: `The ${target.scope} definition for "${target.name}" changed or disappeared. Refresh the list and reopen the current definition before editing. No configuration was removed by this edit.`,
    }
}

const AUTH_RECOVERY_NOTE = 'OAuth credentials may have been cleared by removal and are not restored with the configuration. Reauthorize if needed.'

/** 只在精确 scope 已确认空缺时尝试回放。CLI 拒绝重复新增，不用 remove 强行恢复。 */
async function recoverEdit(
    readCurrent: () => Record<string, unknown> | undefined,
    original: Record<string, unknown>,
    restore: () => Promise<McpWriteOutcome>,
    failure: WriteFailure,
): Promise<WriteFailure> {
    const withRecovery = (editRecovery: McpEditRecovery, detail: string): WriteFailure => ({
        ...failure, editRecovery, message: `${failure.message} ${detail} ${AUTH_RECOVERY_NOTE}`,
    })
    try {
        let current = readCurrent()
        let restoration: McpWriteOutcome | undefined
        if (!current) {
            restoration = await restore()
            current = readCurrent()
        }
        if (!current) {
            const reason = restoration && !restoration.ok ? ` (${restoration.message})` : ''
            return withRecovery('missing', `The definition is missing and automatic restoration did not succeed${reason}. To recover, add the original JSON in the same scope.`)
        }
        if (matchesOriginal(current, original)) {
            return withRecovery('restored', 'The original MCP definition is present.')
        }
        return withRecovery('conflict', 'A different definition is now present. It was not overwritten by recovery. Refresh and inspect it before retrying.')
    } catch {
        return withRecovery('unknown', 'The final configuration could not be verified. Inspect the target scope before retrying; do not remove or replace an existing definition to recover.')
    }
}

/** 编辑 = 预检候选和旧定义的可回放性 → 双重回读 → remove + add → 必要时恢复。 */
export async function editMcpServer(deps: McpWriteDeps, input: McpServerEditInput): Promise<McpWriteOutcome> {
    const validationError = validateWriteInput(input)
    if (validationError) return { ok: false, step: 'validate', message: validationError }
    return serializeWrite(async () => {
        try {
            const roots = (deps.scanRoots ?? defaultMcpScanRoots)()
            // CLI 以物理 cwd 为 local 键（符号链接别名可能另存了一项）；读写必须选同一物理目录。
            const cwd = input.scope === 'local' && input.cwd ? realpathSync(input.cwd) : undefined
            const readCurrent = () => readMcpWriteDefinition(roots, { ...input, cwd })
            const original = readCurrent()
            if (!original || (input.expectedConfig && !matchesOriginal(original, input.expectedConfig))) {
                return beforeRemoveConflict(input)
            }

            // 可执行版本在整个编辑中固定；预检不在用户配置上尝试写入。
            const exe = await resolveClaudeExe(deps)
            const addArgs = buildAddArgs(input)
            const restoreArgs = buildMcpJsonAddArgs(input.name, input.scope, original)
            const candidate = await preflightAdd(deps, exe, input, addArgs, 'validate')
            if (!candidate.ok) return candidate
            const rollback = await preflightAdd(deps, exe, input, restoreArgs, 'prepare')
            if (!rollback.ok || !matchesOriginal(rollback.definition, original)) {
                const detail = rollback.ok ? '' : `: ${rollback.message}`
                return { ok: false, step: 'prepare', message: `CLI could not faithfully restore the original MCP definition${detail}. No configuration was removed.` }
            }
            if (!isDeepStrictEqual(readCurrent(), original)) return beforeRemoveConflict(input)

            const restore = () => runCli(deps, restoreArgs, cwd, 'add', { exe })
            const removed = await runCli(deps, buildMcpRemoveArgs(input.name, input.scope), cwd, 'remove', { exe })
            if (!removed.ok) return recoverEdit(readCurrent, original, restore, removed)

            try {
                if (readCurrent()) {
                    return recoverEdit(readCurrent, original, restore, {
                        ok: false, step: 'remove', message: 'A definition was found after removal; the edit was stopped.',
                    })
                }
                const added = await runCli(deps, addArgs, cwd, 'add', { exe })
                if (!added.ok) return recoverEdit(readCurrent, original, restore, added)
                if (isDeepStrictEqual(readCurrent(), candidate.definition)) {
                    daemonLogger.info(`[mcp] server edited: ${input.name} (${input.scope} scope)`)
                    return matchesOriginal(candidate.definition, original)
                        ? { ok: true, definitionUnchanged: true }
                        : { ok: true }
                }
                return recoverEdit(readCurrent, original, restore, {
                    ok: false, step: 'add', message: 'The new MCP definition was not found as written.',
                })
            } catch {
                return recoverEdit(readCurrent, original, restore, {
                    ok: false, step: 'add', message: 'Could not read the target MCP definition after removal.',
                })
            }
        } catch (error) {
            return {
                ok: false, step: 'prepare',
                message: `Could not prepare MCP edit: ${error instanceof Error ? error.message : String(error)}. No configuration was removed.`,
            }
        }
    })
}
