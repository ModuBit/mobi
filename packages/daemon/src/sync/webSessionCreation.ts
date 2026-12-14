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

import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { isObject, normalizeUserContent } from '@mobi/shared'
import type { Workspace } from '@mobi/shared'
import type { WebSessionSpawnRequest } from '@mobi/shared/hostProtocol'
import { hashObject } from '@mobi/node-core/utils/deterministicJson'
import { PrimaryWorkspaceDirectoryUnavailableError, resolveWorkspaceAdditionalDirectories } from '@mobi/node-core/utils/workspaceDirectories'
import { daemonLogger } from '../logger'
import type { Store } from '../store'
import type { SpawnSessionOptions } from '../executor/executorHost'
import type { LocalExecutor } from '../executor/localExecutor'
import type { MessageService } from './messageService'
import { findAssignableWorkspace } from './workspaceCache'

const TAG_PREFIX = 'web-create:'

export type WebCreationInput = WebSessionSpawnRequest & { creationId: string }

type LaunchResult = { type: 'success'; sessionId: string } | { type: 'error'; message: string }
type WebSessionLaunch = Pick<LocalExecutor, 'takeSessionPrewarm'> & {
    getWorkspace(id: string): Workspace | undefined
    spawnSession(directory: string, options: SpawnSessionOptions): Promise<LaunchResult>
}
type WorkspaceNotFound = { type: 'workspace-not-found' }
type CreationResult = LaunchResult | WorkspaceNotFound | { type: 'invalid-first-message' } | { type: 'conflict'; message: string }
type Registration = { metadata: unknown; agentState: unknown; runtimeState?: unknown; workspaceId?: string }
type RegistrationResult<Session> = { type: 'registered'; session: Session } | WorkspaceNotFound
    | { type: 'not-pending' }
    | { type: 'registration-mismatch' }
    | { type: 'workspace-directory-unavailable'; message: string }
type LaunchControl = {
    /** 归属判断、SQLite 提交、进程脱池在同一同步段完成。 */
    guard(eligible: () => boolean, committed: (id: string) => void): void
    /** 先撤销热尝试注册权，再让新的冷宿主报到。 */
    nextAttempt(): string
}
type PendingCreation = {
    namespace: string
    tag: string
    digest: string
    prefix: string
    workspaceId?: string
    firstMessage?: WebCreationInput['firstMessage']
    result: Promise<CreationResult>
    registrationFailure?: Extract<LaunchResult, { type: 'error' }>
    eligible?: () => boolean
    committed?: (id: string) => void
}

/** 预留 tag 前缀；普通宿主不能绕开创建事务插入这种会话。 */
export function isWebCreationTag(tag: string): boolean {
    return tag.startsWith(TAG_PREFIX)
}

const conflict = (): CreationResult => ({ type: 'conflict', message: 'Creation ID already used with different input' })

/** 会话 tag 承载意图、不可变请求摘要和单次启动身份；待命池状态不落库。 */
export class WebSessionCreation<Session extends { id: string }> {
    private readonly inFlight = new Map<string, PendingCreation>()
    private readonly registrations = new Map<string, PendingCreation>()

    constructor(
        private readonly store: Store,
        private readonly projectSession: (id: string) => Session,
        private readonly messages: Pick<MessageService, 'persistUserMessage' | 'observeAcceptedUserMessage'>,
    ) {}

    create(namespace: string, request: WebCreationInput, executor: WebSessionLaunch): Promise<CreationResult> {
        return this.run(namespace, request, async (tag, control) => {
            const { creationId: _creationId, firstMessage: _firstMessage, directory, ...options } = request
            const workspace = options.workspaceId ? executor.getWorkspace(options.workspaceId) : undefined
            const primary = workspace?.folders.find(folder => folder.primary)
            // 非主目录保留冷启动的目录校验及附加目录规则。
            const usesPrimaryDirectory = !options.workspaceId || (primary && resolve(primary.path) === resolve(directory))
            const standby = usesPrimaryDirectory && await executor.takeSessionPrewarm(directory, { ...options, namespace })
            if (standby) {
                let committed: string | undefined
                control.guard(standby.isEligible, (id) => {
                    committed = id
                    standby.handoff(id)
                })
                const additionalDirectories = workspace?.folders.filter(folder => !folder.primary).map(folder => folder.path) ?? []
                try {
                    await standby.claim({
                        type: 'claim', id: tag, cwd: directory, additionalDirectories,
                        workspaceId: options.workspaceId, model: options.model, permissionMode: options.permissionMode,
                        effort: options.effort, fastMode: options.fastMode, outputStyle: options.outputStyle,
                    })
                } finally {
                    // 丢控制管道回执也不能收走已经移交的会话。
                    if (!committed) standby.release()
                }
                if (committed) return { type: 'success', sessionId: committed }
            }
            const coldTag = standby ? control.nextAttempt() : tag
            return executor.spawnSession(directory, {
                ...options,
                creation: { tag: coldTag, namespace, isCommitted: () => this.isCommitted(namespace, coldTag) },
            })
        })
    }

    run(namespace: string, request: WebCreationInput, launch: (tag: string, control: LaunchControl) => Promise<LaunchResult>): Promise<CreationResult> {
        let firstMessage: WebCreationInput['firstMessage']
        if (request.firstMessage) {
            const content = normalizeUserContent(request.firstMessage.content)
            if (!content?.length) return Promise.resolve({ type: 'invalid-first-message' })
            firstMessage = { localId: request.firstMessage.localId, content }
        }
        const prefix = `${TAG_PREFIX}${request.creationId.toLowerCase()}:`
        const key = JSON.stringify([namespace, prefix])
        // 持久摘要仍按原请求计算；归一结果只用于消息写入。
        const digest = hashObject(request)
        const match = (): CreationResult | null => {
            const committed = this.store.findCommittedSessionCreation(namespace, prefix)
            if (!committed) return null
            return committed.tag.startsWith(`${prefix}${digest}:`)
                ? { type: 'success', sessionId: committed.id }
                : conflict()
        }
        const committed = match()
        if (committed) return Promise.resolve(committed)
        const pending = this.inFlight.get(key)
        if (pending) return pending.digest === digest ? pending.result : Promise.resolve(conflict())
        // 工作区是创建新行的条件，不是找回同一次已提交创建的条件。
        if (request.workspaceId && !findAssignableWorkspace(this.store.workspaces, request.workspaceId, namespace)) {
            return Promise.resolve({ type: 'workspace-not-found' })
        }
        const makeTag = () => `${prefix}${digest}:${randomUUID()}`
        const result = Promise.resolve().then(async (): Promise<CreationResult> => {
            try {
                const launched = await launch(entry.tag, {
                    guard: (eligible, committed) => Object.assign(entry, { eligible, committed }),
                    nextAttempt: () => {
                        // 只有明确未提交时才可回退。查询失败继续抛出，不视为未提交。
                        if (match()) throw new Error('Cannot restart a committed session creation')
                        this.registrations.delete(entry.tag)
                        entry.tag = makeTag()
                        entry.eligible = undefined
                        entry.committed = undefined
                        entry.registrationFailure = undefined
                        this.registrations.set(entry.tag, entry)
                        return entry.tag
                    },
                })
                // 报到超时与事务成功是独立事实，已提交不能被启动回执覆盖。
                return match() ?? entry.registrationFailure
                    ?? (launched.type === 'error' ? launched : { type: 'error', message: 'Session creation was not committed' })
            } catch (error) {
                const result = match() ?? entry.registrationFailure
                if (result) return result
                throw error
            } finally {
                this.inFlight.delete(key)
                this.registrations.delete(entry.tag)
            }
        })
        const entry: PendingCreation = { namespace, tag: makeTag(), digest, prefix, workspaceId: request.workspaceId, firstMessage, result }
        this.inFlight.set(key, entry)
        this.registrations.set(entry.tag, entry)
        return result
    }

    register(namespace: string, tag: string, registration: Registration): RegistrationResult<Session> {
        if (this.isCommitted(namespace, tag)) {
            // 回执丢失或恢复：只合并既有会话的宿主元数据，不重写首消息或应用旧的工作区绑定。
            const session = this.store.sessions.getOrCreateSession(tag, registration.metadata, registration.agentState, namespace)
            return { type: 'registered', session: this.projectSession(session.id) }
        }
        const pending = this.registrations.get(tag)
        if (!pending || (pending.namespace === namespace && pending.eligible?.() === false)) return { type: 'not-pending' }
        const { workspaceId } = registration
        const workspace = workspaceId ? findAssignableWorkspace(this.store.workspaces, workspaceId, namespace) : undefined
        if (workspaceId && !workspace) return { type: 'workspace-not-found' }
        if (pending.namespace !== namespace || pending.workspaceId !== workspaceId) {
            return { type: 'registration-mismatch' }
        }
        // 工作区快照来自注册边界的同一权威库。同步预检与提交之间不让出执行权；
        // 目录已由热宿主认领时（含空列表），不得用当前工作区覆盖原认领结果。
        let metadata = registration.metadata
        if (workspace && pending.eligible) {
            if (!isObject(metadata) || !Array.isArray(metadata.additionalDirectories)) return { type: 'registration-mismatch' }
        } else if (workspace) {
            if (!isObject(metadata) || typeof metadata.path !== 'string') return { type: 'registration-mismatch' }
            try {
                const additionalDirectories = resolveWorkspaceAdditionalDirectories(workspace.folders, metadata.path,
                    path => daemonLogger.warn(`[START] 工作区文件夹不存在，跳过 add-dir: ${path}`))
                metadata = { ...metadata, additionalDirectories }
            } catch (error) {
                if (!(error instanceof PrimaryWorkspaceDirectoryUnavailableError)) throw error
                // 该次冷尝试已经明确失败，让 Web 拿到原因，并拒绝任何迟到报到。
                pending.registrationFailure = { type: 'error', message: error.message }
                this.registrations.delete(tag)
                return { type: 'workspace-directory-unavailable', message: error.message }
            }
        }
        const committed = this.store.writeSessionTransaction(() => {
            const existing = this.store.findCommittedSessionCreation(namespace, pending.prefix)
            if (existing) return existing.tag === tag ? { id: existing.id } : null
            const session = this.store.sessions.getOrCreateSession(
                tag, metadata, registration.agentState, namespace, registration.runtimeState, registration.workspaceId,
            )
            // 宿主附着后补投 queued 消息；写入和首句标题都属于创建事务。
            const first = pending.firstMessage && this.messages.persistUserMessage(session.id, pending.firstMessage)
            return { id: session.id, first }
        })
        if (!committed) return { type: 'not-pending' }
        pending.committed?.(committed.id)
        const session = this.projectSession(committed.id)
        if (committed.first) this.messages.observeAcceptedUserMessage(session.id, committed.first.blocks)
        return { type: 'registered', session }
    }

    /** 已有会话可走普通 resume；未提交且无在途意图的迟到宿主不可建行。 */
    isCommitted(namespace: string, tag: string): boolean {
        if (!isWebCreationTag(tag)) return false
        const parts = tag.split(':')
        if (parts.length !== 4 || !/^[0-9a-f-]{36}$/.test(parts[1] ?? '')) return false
        const committed = this.store.findCommittedSessionCreation(namespace, `${TAG_PREFIX}${parts[1]}:`)
        return committed?.tag === tag
    }
}
