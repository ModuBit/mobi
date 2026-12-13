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

import { createHash, randomUUID } from 'node:crypto'
import { normalizeUserContent } from '@mobi/shared'
import type { SessionCreationFields } from '@mobi/shared/hostProtocol'
import type { Store } from '../store'
import type { SpawnSessionOptions } from '../executor/executorHost'
import { initializeSessionTitle } from './initialSessionTitle'

const TAG_PREFIX = 'web-create:'

export type WebCreationInput = SpawnSessionOptions & SessionCreationFields & {
    creationId: string
    directory: string
}

type LaunchResult = { type: 'success'; sessionId: string } | { type: 'error'; message: string }
type CreationResult = LaunchResult | { type: 'conflict'; message: string }
type Registration = { metadata: unknown; agentState: unknown; runtimeState?: unknown; workspaceId?: string }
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
    request: WebCreationInput
    result: Promise<CreationResult>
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

    constructor(private readonly store: Store, private readonly projectSession: (id: string) => Session) {}

    run(namespace: string, request: WebCreationInput, launch: (tag: string, control: LaunchControl) => Promise<LaunchResult>): Promise<CreationResult> {
        const prefix = `${TAG_PREFIX}${request.creationId.toLowerCase()}:`
        const key = JSON.stringify([namespace, prefix])
        const digest = createHash('sha256').update(JSON.stringify(request, (_key, value: unknown) => {
            if (!value || typeof value !== 'object' || Array.isArray(value)) return value
            return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
        })).digest('hex')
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
                        this.registrations.set(entry.tag, entry)
                        return entry.tag
                    },
                })
                // 报到超时与事务成功是独立事实，已提交不能被启动回执覆盖。
                return match() ?? (launched.type === 'error' ? launched : { type: 'error', message: 'Session creation was not committed' })
            } catch (error) {
                const committed = match()
                if (committed) return committed
                throw error
            } finally {
                this.inFlight.delete(key)
                this.registrations.delete(entry.tag)
            }
        })
        const entry: PendingCreation = { namespace, tag: makeTag(), digest, request, result }
        this.inFlight.set(key, entry)
        this.registrations.set(entry.tag, entry)
        return result
    }

    accept(namespace: string, tag: string, registration: Registration): Session | null {
        const pending = this.registrations.get(tag)
        if (!pending || pending.namespace !== namespace || pending.request.workspaceId !== registration.workspaceId
            || pending.eligible?.() === false) return null
        const { request } = pending
        const committed = this.store.commitSessionCreation(() => {
            const prefix = `${TAG_PREFIX}${request.creationId.toLowerCase()}:`
            const existing = this.store.findCommittedSessionCreation(namespace, prefix)
            if (existing) return existing.tag === tag ? existing.id : null
            const session = this.store.sessions.getOrCreateSession(
                tag, registration.metadata, registration.agentState, namespace, registration.runtimeState, registration.workspaceId,
            )
            if (request.firstMessage) {
                const blocks = normalizeUserContent(request.firstMessage.content)
                if (!blocks?.length) throw new Error('Invalid first user message')
                // 宿主接入后由现有 queued 消息补投消费；初始标题也在建会话的同一事务提交。
                const message = this.store.messages.addMessage(session.id, { role: 'user', content: blocks, meta: { sentFrom: 'webapp' } }, request.firstMessage.localId)
                initializeSessionTitle(this.store, message, blocks)
            }
            return session.id
        })
        if (!committed) return null
        pending.committed?.(committed)
        return this.projectSession(committed)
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
