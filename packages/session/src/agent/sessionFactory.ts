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

import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'

import { ApiClient } from '@mobi/node-core/api/api'
import { ApiSessionClient } from '../api/apiSession'
import type { AgentState, Metadata, Workspace, Session } from '@mobi/node-core/api/types'
import type { RuntimeState, SessionAttachConfig, SessionConfigFieldKey } from '@mobi/shared'
import { SESSION_CREATION_TAG_ENV, SESSION_EXISTING_ID_ENV, type SessionHostMetadata } from '@mobi/shared/hostProtocol'
import { notifyRunnerSessionStarted } from './sessionWebhook'
import { configuration } from '@mobi/node-core/configuration'
import { logger } from '@mobi/node-core/logger'
import { runtimePath } from '@mobi/node-core/projectPath'
import { readWorktreeEnv, readGitBranch } from '@mobi/node-core/utils/worktreeEnv'
import { resolveWorkspaceAdditionalDirectories } from '@mobi/node-core/utils/workspaceDirectories'
import packageJson from '../../package.json'

export type SessionStartedBy = 'daemon' | 'terminal'

export type SessionRegistration = ReturnType<ApiClient['getOrCreateSession']>

export type SessionBootstrapOptions = {
    flavor: string
    startedBy?: SessionStartedBy
    workingDirectory?: string
    tag?: string
    agentState?: AgentState | null
    /** 新会话首次对 Web 可见时的配置；复用会话时存储层保留已有运行态。 */
    initialConfig?: Pick<RuntimeState, SessionConfigFieldKey>
    claudeArgs?: string[]   // 用于解析 --resume，从而复用已有 daemon session
    /** 归属工作区（Web spawn 透传；缺省 = 游离） */
    workspaceId?: string
    /** 热认领时已附加的工作区目录；[] 也须在首次注册时冻结，游离会话不传。 */
    claimedAdditionalDirectories?: string[]
    /** 移交未拿到回执时，宿主可按持久化归属确认后重取同一注册结果。 */
    registerSession?: (register: () => SessionRegistration) => SessionRegistration
    /** 编辑预启动可以先检查只读会话快照；拒绝时不报到、不接入，也不写宿主状态。 */
    validatePrewarmSession?: (session: Session, cwd: string) => Promise<void>
}

export type SessionBootstrapResult = {
    api: ApiClient
    apiSession: ApiSessionClient
    sessionInfo: Session
    /** 仅严格恢复提供：真实 socket 附着时的配置，不是 HTTP 注册回执。 */
    attachedConfig?: SessionAttachConfig
    metadata: Metadata
    startedBy: SessionStartedBy
    workingDirectory: string
    /** 创建时冻结 / resume 回放的额外工作目录（已过滤不存在路径） */
    additionalDirectories: string[]
}

export function buildSessionMetadata(options: {
    flavor: string
    startedBy: SessionStartedBy
    workingDirectory: string
    now?: number
}): SessionHostMetadata {
    const mobiLibDir = runtimePath()
    const worktreeInfo = readWorktreeEnv()
    const gitBranch = readGitBranch(options.workingDirectory)
    const now = options.now ?? Date.now()

    return {
        path: options.workingDirectory,
        host: os.hostname(),
        version: packageJson.version,
        os: os.platform(),
        homeDir: os.homedir(),
        mobiHomeDir: configuration.mobiHomeDir,
        mobiLibDir,
        mobiToolsDir: resolve(mobiLibDir, 'tools', 'unpacked'),
        startedFromDaemon: options.startedBy === 'daemon',
        hostPid: process.pid,
        startedBy: options.startedBy,
        lifecycleState: 'running',
        lifecycleStateSince: now,
        flavor: options.flavor,
        worktree: worktreeInfo ?? undefined,
        gitBranch: gitBranch ?? undefined,
    }
}

async function reportSessionStarted(sessionId: string, metadata: Metadata): Promise<void> {
    try {
        logger.debug(`[START] Reporting session ${sessionId} to daemon`)
        const result = await notifyRunnerSessionStarted(sessionId, metadata)
        if (result?.error) {
            logger.debug(`[START] Failed to report to daemon (may not be running):`, result.error)
        } else {
            logger.debug(`[START] Reported session ${sessionId} to daemon`)
        }
    } catch (error) {
        logger.debug('[START] Failed to report to daemon (may not be running):', error)
    }
}

/**
 * 从 claudeArgs 中解析 --resume 的 session ID
 * 例：['--resume', 'abc-123'] → 'abc-123'
 * 例：['--resume'] → null（无参数，恢复上次会话，没有显式 ID）
 * 例：undefined / 无 --resume → null
 */
function extractResumeSessionId(claudeArgs?: string[]): string | null {
    if (!claudeArgs) return null
    const idx = claudeArgs.findIndex(arg => arg === '--resume' || arg === '-r')
    if (idx === -1) return null
    const next = claudeArgs[idx + 1]
    // 下一个参数存在且不是 flag（不以 - 开头），视为 session ID
    if (next && !next.startsWith('-')) {
        return next
    }
    return null
}

/** 冷启动优先回放 metadata 的冻结列表（含 []）；旧入口仍可按当前工作区派生并冻结。 */
function resolveAdditionalDirectories(input: {
    workspace: Workspace | null
    sessionMetadata: unknown
    workingDirectory: string
}): { dirs: string[]; freeze: boolean } {
    const { workspace, sessionMetadata, workingDirectory } = input
    const frozen = readFrozenAdditionalDirectories(sessionMetadata)
    if (frozen) {
        return { dirs: frozen, freeze: false }
    }
    if (workspace) {
        const dirs = resolveWorkspaceAdditionalDirectories(workspace.folders, workingDirectory,
            path => logger.warn(`[START] 工作区文件夹不存在，跳过 add-dir: ${path}`))
        return { dirs, freeze: true }
    }
    return { dirs: [], freeze: false }
}

/** metadata 中是否已冻结 additionalDirectories（按键存在判定；返回 null = 未冻结） */
function readFrozenAdditionalDirectories(sessionMetadata: unknown): string[] | null {
    const frozen = (sessionMetadata as { additionalDirectories?: unknown } | null)?.additionalDirectories
    return Array.isArray(frozen) ? frozen : null
}

export async function bootstrapSession(options: SessionBootstrapOptions): Promise<SessionBootstrapResult> {
    const workingDirectory = options.workingDirectory ?? process.cwd()
    const startedBy = options.startedBy ?? 'terminal'
    const agentState = options.agentState === undefined ? {} : options.agentState
    const { claimedAdditionalDirectories } = options

    // 热认领由控制管道显式交付 tag，不采信待命宿主继承的冷启动环境。
    const existingSessionId = startedBy === 'daemon' && options.tag === undefined ? process.env[SESSION_EXISTING_ID_ENV] : undefined
    const creationTag = startedBy === 'daemon' ? options.tag ?? process.env[SESSION_CREATION_TAG_ENV] : undefined
    delete process.env[SESSION_EXISTING_ID_ENV]
    delete process.env[SESSION_CREATION_TAG_ENV]

    // 与 daemon 通信的 API 客户端
    const api = await ApiClient.create()
    if (existingSessionId !== undefined && options.validatePrewarmSession) {
        const target = await api.getSessionById(existingSessionId)
        await options.validatePrewarmSession(target, workingDirectory)
    }

    let sessionTag = creationTag ?? options.tag

    // 只有旧注册路径才按原生 ID 尝试复用 tag；严格恢复的目标由 daemon 直接指定。
    const resumeClaudeSessionId = existingSessionId === undefined && !creationTag ? extractResumeSessionId(options.claudeArgs) : null
    if (resumeClaudeSessionId) {
        logger.debug(`[START] --resume 检测到 nativeSessionId: ${resumeClaudeSessionId}，尝试复用 daemon session`)
        try {
            const existingSession = await api.getSessionByClaudeSessionId(resumeClaudeSessionId)
            if (existingSession?.tag) {
                if (existingSession.active) {
                    // 该 Claude 会话仍有一个 mobi 进程在跑（如另一终端还挂着）：
                    // 复用 tag 会让两个进程并到同一条 daemon session，消息流交错、
                    // runtimeState 互相覆盖。对齐 Web 端「active 的 session 不可再
                    // 接入」语义——降级为新建 session；Claude 层照旧 resume
                    // （与用户裸跑两个 claude -c 同水平，mobi 不拦）
                    logger.debug(`[START] 已有 daemon session (id=${existingSession.id}) 仍在运行，不复用 tag，新建 session`)
                } else {
                    // 用已有 session 的 tag 调用 getOrCreateSession，daemon 会返回同一条记录
                    sessionTag = existingSession.tag
                    logger.debug(`[START] 找到已有 daemon session (id=${existingSession.id})，复用 tag: ${sessionTag}`)
                }
            } else {
                logger.debug(`[START] 未找到对应 daemon session，新建`)
            }
        } catch (error) {
            logger.debug(`[START] 查找 daemon session 失败，降级为新建:`, error)
        }
    }

    const hostMetadata = buildSessionMetadata({
        flavor: options.flavor,
        startedBy,
        workingDirectory
    })
    // 认领已经打开这些目录。随首次注册一次提交，不能等会话可见后才冻结。
    const metadata: Metadata = claimedAdditionalDirectories === undefined ? hostMetadata : {
        ...hostMetadata,
        additionalDirectories: claimedAdditionalDirectories,
    }

    const register = () => existingSessionId !== undefined
        ? api.getOrCreateSession({ existingSessionId, metadata: hostMetadata })
        : api.getOrCreateSession({
            tag: sessionTag ?? randomUUID(),
            metadata,
            state: agentState,
            // local 模式已退场（tui-fork 票 06）：新会话恒为 daemon/Web 驱动的 remote
            mode: 'remote',
            // 创建回执早于运行心跳：首条会话记录必须带配置，Web 不必先显示默认值再等心跳补齐。
            runtimeState: options.initialConfig,
            workspaceId: options.workspaceId
        })

    const sessionInfo = await (options.registerSession ? options.registerSession(register) : register())

    const { apiSession, attachedConfig } = existingSessionId !== undefined
        ? await ApiSessionClient.createAttached(api.token, sessionInfo)
        : { apiSession: ApiSessionClient.create(api.token, sessionInfo), attachedConfig: undefined }

    // 热认领不能用响应中的工作区快照重算，否则已启动 Query 和后续 Query 会打开不同目录。
    const { dirs: additionalDirectories, freeze } = claimedAdditionalDirectories !== undefined
        ? { dirs: claimedAdditionalDirectories, freeze: false }
        : resolveAdditionalDirectories({
            workspace: sessionInfo.workspace,
            sessionMetadata: sessionInfo.metadata,
            workingDirectory
        })

    // 只有冷路径新派生的目录需要注册后写入；冻结回放不重写（包括 []）。
    if (freeze) {
        apiSession.updateMetadata((current) => ({
            ...current,
            additionalDirectories
        }))
    }

    // 通知 daemon session 已启动
    await reportSessionStarted(sessionInfo.id, metadata)

    return {
        api,
        apiSession,
        sessionInfo,
        attachedConfig,
        metadata,
        startedBy,
        workingDirectory,
        additionalDirectories
    }
}
