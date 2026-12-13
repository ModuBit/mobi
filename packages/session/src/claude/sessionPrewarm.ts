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

import { prewarm, type ClaimOptions, type SDKUserMessage, type SpareProcess } from '@anthropic-ai/claude-agent-sdk'
import { realpath } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import axios from 'axios'
import { isPermissionModeAllowedForFlavor, isObject } from '@mobi/shared'
import { SessionPrewarmCommandSchema, type SessionPrewarmEvent } from '@mobi/shared/hostProtocol'
import { resolveMobiDbPath } from '@mobi/node-core/dbPath'
import { logger } from '@mobi/node-core/logger'
import { PushableAsyncIterable } from '@mobi/node-core/utils/PushableAsyncIterable'
import type { AgentSessionLocator } from '../agent/agentCapabilities'
import type { ApiSessionClient } from '../api/apiSession'
import { buildSessionMcpServers, INLINE_HOOK_SETTINGS, MOBI_PREAUTHORIZED_TOOLS } from '../mcp/sessionTransports'
import { buildRemoteSdkOptions, sdkAdditionalDirectories, type RemoteSdkCallbacks } from './claudeRemote'
import { normalizeClaudeSessionModel } from './model'
import { resolveClaudeStartupConfig, runClaude, startClaudeSessionBridge, type StartOptions } from './runClaude'

const CLAIM_REASONS_IN_MESSAGE = new Set([
    'claim_failed', 'not_a_spare', 'env_key_not_claimable', 'cwd_not_found',
    'project_settings_not_claimable', 'permission_mode_not_claimable',
    'spare_exited', 'spare_closed', 'settings_not_applied', 'option_not_applied',
])

/** SDK 的结构码优先；没有结构时仅取已知错误前缀，绝不透传正文、配置值或路径。 */
export function classifyClaimFailure(error: unknown): string {
    if (isObject(error)) {
        // 固定 SDK 的 control_request_failed 类另带 errorCode，后者才是原生认领原因。
        for (const code of [error.errorCode, error.startupFailureReason, error.code, error.reason, error.errorClass]) {
            if (typeof code === 'string' && /^[a-z][a-z0-9_]{0,79}$/.test(code)) return code
        }
        const prefix = typeof error.message === 'string' ? /^([a-z_]+)(?=:|$)/.exec(error.message)?.[1] : undefined
        if (prefix && CLAIM_REASONS_IN_MESSAGE.has(prefix)) return prefix
    }
    return 'unknown'
}

/** 待命时先确认原生观察事件，不把 Claude 的执行绑到 Mobi 建会话；正式绑定后补记观察。 */
export function createPrewarmCallbacks() {
    type Observation = (next: RemoteSdkCallbacks) => Promise<unknown>
    const binding = Promise.withResolvers<void>()
    const pending: Observation[] = []
    let bound: RemoteSdkCallbacks | null = null
    let cancelled = false
    const deliver = (event: Observation, next: RemoteSdkCallbacks) => {
        void Promise.resolve().then(() => cancelled ? undefined : event(next))
            .catch(() => logger.debug('[PREWARM] 记录原生观察事件失败'))
    }
    const observe = (event: Observation) => {
        if (bound) deliver(event, bound)
        else if (!cancelled) pending.push(event)
    }
    // 工具审批和用户交互需要正式的 Mobi 会话承接，不能用占位结果批准。
    const interactiveCallbacks = async () => {
        await binding.promise
        return bound
    }
    const callbacks: RemoteSdkCallbacks = {
        sessionStart: async (...args) => {
            observe(next => next.sessionStart(...args))
            return { continue: true }
        },
        foregroundShellDuration: async (...args) => {
            observe(next => next.foregroundShellDuration(...args))
            return {}
        },
        userPromptSubmit: async (...args) => {
            observe(next => next.userPromptSubmit(...args))
            return { continue: true }
        },
        canUseTool: async (...args) => (await interactiveCallbacks())?.canUseTool(...args) ?? { behavior: 'deny', message: 'Session is not available' },
        onElicitation: async (...args) => (await interactiveCallbacks())?.onElicitation(...args) ?? { action: 'decline' },
    }
    return {
        callbacks,
        bind(next: RemoteSdkCallbacks) {
            if (cancelled) return
            bound = next
            for (const event of pending.splice(0)) deliver(event, next)
            binding.resolve()
        },
        cancel() {
            cancelled = true
            bound = null
            pending.length = 0
            binding.resolve()
        },
    }
}

type CommitFact = 'owned' | 'other_host' | 'not_committed' | 'unreadable'

/** 回执可能比事务晚，甚至永不到达；只读同一个 SQLite 库核实归属，不另造状态。 */
async function readCommitFact(id: string): Promise<CommitFact> {
    try {
        const { Database } = await import('bun:sqlite')
        const db = new Database(resolveMobiDbPath(), { readonly: true })
        try {
            const row = db.query<{ hostPid: number | null }, [string]>(
                "SELECT json_extract(metadata, '$.hostPid') AS hostPid FROM sessions WHERE namespace = 'default' AND tag = ?"
            ).get(id)
            if (!row) return 'not_committed'
            if (row.hostPid === null) return 'unreadable'
            return row.hostPid === process.pid ? 'owned' : 'other_host'
        } finally {
            db.close()
        }
    } catch {
        return 'unreadable'
    }
}

interface PrewarmControl {
    firstLine: Promise<string | null>
    disconnected: Promise<void>
    publish: (event: SessionPrewarmEvent) => void
    releaseInput: () => void
}

async function prepareClaudeSpare(signal: AbortSignal) {
    const binding = createPrewarmCallbacks()
    const bridgeListener = await startClaudeSessionBridge()
    let client: ApiSessionClient | undefined
    let getLocator: (() => AgentSessionLocator | null) | undefined
    try {
        signal.throwIfAborted()
        const options = await buildRemoteSdkOptions({
            mcpServers: buildSessionMcpServers({
                getClient: () => {
                    if (!client) throw new Error('Session is not available')
                    return client
                },
                getAgentLocator: () => getLocator?.() ?? null,
            }),
            hookSettings: INLINE_HOOK_SETTINGS,
            allowedTools: [...MOBI_PREAUTHORIZED_TOOLS],
        }, {}, binding.callbacks)
        signal.throwIfAborted()
        const abortController = new AbortController()
        // SDK 接收 controller 本身；外部取消在 prewarm 尚未返回 SpareProcess 时同样有效。
        const abort = () => abortController.abort(signal.reason)
        signal.addEventListener('abort', abort, { once: true })
        try {
            const spare = await prewarm({ options: {
                ...options,
                abortController,
                // SDK 在启动失败时可能回显设置；正式会话再恢复既有 stderr 诊断。
                stderr: (data) => { if (client) options.stderr?.(data) },
            } })
            return {
                spare, binding, bridgeListener,
                bindMcpSession(next: ApiSessionClient, locator: () => AgentSessionLocator | null) {
                    client = next
                    getLocator = locator
                },
            }
        } finally {
            signal.removeEventListener('abort', abort)
        }
    } catch (error) {
        binding.cancel()
        await bridgeListener?.stop()
        throw error
    }
}

/** 一对宿主和 Claude 单次认领；正式移交后只通过原会话通道收发。 */
export async function runSessionPrewarm(control: PrewarmControl, prepare = prepareClaudeSpare): Promise<void> {
    const lifetime = new AbortController()
    const cancelled = Promise.withResolvers<null>()
    let prepared: Awaited<ReturnType<typeof prepareClaudeSpare>> | undefined
    let spare: SpareProcess | undefined
    let registeringTag: string | undefined
    let committed = false
    let disconnected = false
    const cancel = () => {
        lifetime.abort()
        cancelled.resolve(null)
        spare?.close()
        prepared?.binding.cancel()
    }
    void control.disconnected.then(async () => {
        disconnected = true
        if (committed) return
        if (!registeringTag) {
            cancel()
            return
        }
        const fact = await readCommitFact(registeringTag)
        if (!committed && (fact === 'not_committed' || fact === 'other_host')) cancel()
    })
    process.once('SIGINT', cancel)
    process.once('SIGTERM', cancel)
    const release = () => {
        process.removeListener('SIGINT', cancel)
        process.removeListener('SIGTERM', cancel)
        control.releaseInput()
    }
    try {
        prepared = await prepare(lifetime.signal)
        spare = prepared.spare
        lifetime.signal.throwIfAborted()
        control.publish({ type: 'ready' })
        const line = await Promise.race([control.firstLine, cancelled.promise, spare.exited.then(() => null)])
        if (line === null || lifetime.signal.aborted) return
        let json: unknown
        try { json = JSON.parse(line) } catch { return }
        const parsed = SessionPrewarmCommandSchema.safeParse(json)
        if (!parsed.success) return
        const { id, cwd, workspaceId, additionalDirectories, model, permissionMode, effort, fastMode, outputStyle } = parsed.data
        if (permissionMode && !isPermissionModeAllowedForFlavor(permissionMode, 'claude')) {
            control.publish({ type: 'claim_result', id, ok: false, reason: 'permission_mode_not_claimable' })
            return
        }
        const startOptions: StartOptions = {
            startedBy: 'daemon', workspaceId, model, permissionMode: permissionMode as StartOptions['permissionMode'], effort, fastMode, outputStyle,
        }
        const config = resolveClaudeStartupConfig(startOptions)
        const settings: NonNullable<ClaimOptions['settings']> = { effortLevel: config.effort }
        if (config.fastMode !== undefined) settings.fastMode = config.fastMode
        if (config.outputStyle) settings.outputStyle = config.outputStyle
        // 直到正式 launcher 接上这条流，宿主完全不向 SDK 投任何消息（包括空字符串）。
        const messages = new PushableAsyncIterable<SDKUserMessage>()
        let claimed
        try {
            if (!isAbsolute(cwd)) {
                control.publish({ type: 'claim_result', id, ok: false, reason: 'cwd_not_found' })
                return
            }
            const canonical = await realpath(cwd)
            lifetime.signal.throwIfAborted()
            const query = spare.claim({ prompt: messages, options: {
                cwd,
                additionalDirectories: sdkAdditionalDirectories(cwd, additionalDirectories),
                model: normalizeClaudeSessionModel(config.model ?? undefined) ?? undefined,
                permissionMode: config.permissionMode,
                settings,
            } })
            const result = await spare.claimed
            lifetime.signal.throwIfAborted()
            if (result.cwd !== canonical || !result.sessionId) {
                control.publish({ type: 'claim_result', id, ok: false, reason: 'claim_identity_mismatch' })
                return
            }
            process.chdir(cwd)
            claimed = { query, messages, nativeSessionId: result.sessionId, bindCallbacks: prepared.binding.bind }
        } catch (error) {
            if (!lifetime.signal.aborted) {
                // option_not_applied 可能已启动原生会话，但 Mobi 的首消息仍未进入输入流。
                control.publish({ type: 'claim_result', id, ok: false, reason: classifyClaimFailure(error) })
            }
            return
        }
        registeringTag = id
        control.publish({ type: 'claim_result', id, ok: true })
        await runClaude(startOptions, {
            workingDirectory: cwd,
            tag: id,
            claimed,
            bridgeListener: prepared.bridgeListener,
            bindMcpSession: prepared.bindMcpSession,
            registerSession: async (register) => {
                for (;;) {
                    lifetime.signal.throwIfAborted()
                    let registered
                    try {
                        registered = await Promise.race([register(), cancelled.promise])
                    } catch (error) {
                        const fact = await readCommitFact(id)
                        const status = axios.isAxiosError(error) ? error.response?.status : undefined
                        if (fact === 'other_host' || (fact === 'not_committed' && (disconnected || (status !== undefined && status >= 400 && status < 500)))) {
                            throw new Error('Prewarm session was not committed by this host', { cause: error })
                        }
                        // 已提交但回执丢失、或无法读库：保留 Query，仅重取相同 tag 的注册回执。
                        await delay(1000, undefined, { signal: lifetime.signal })
                        continue
                    }
                    lifetime.signal.throwIfAborted()
                    if (!registered || registered.metadata?.hostPid !== process.pid) throw new Error('Prewarm session belongs to a different host')
                    return registered
                }
            },
            onSessionRegistered: (sessionId) => {
                committed = true
                try {
                    control.publish({ type: 'committed', id, sessionId })
                } catch {
                    // 事务已提交，管道上报失败不能让启动链失败并关掉已移交的 Query。
                    logger.debug('[PREWARM] 无法在待命管道上报已提交会话')
                }
                release()
            },
        })
    } catch (error) {
        if (!lifetime.signal.aborted) {
            // 预热启动错误可能包含完整 SDK stderr；私有通道日志同样不打印原文。
            logger.warn(`[PREWARM] ${committed ? 'session' : 'standby'} ended: ${classifyClaimFailure(error)}`)
        }
    } finally {
        cancel()
        release()
        // CLI 退出前等 SDK 确认原生进程退出，避免主动 close 之后尚未回收就终止宿主。
        await Promise.all([spare?.exited, prepared?.bridgeListener?.stop()])
    }
}
