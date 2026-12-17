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

import { TEMPORARY_SECRET_WAIT_MS, type TemporarySecretRequestAck } from '@mobi/shared/temporarySecrets'
import type { TemporarySecrets } from './index'
const terminalRetentionMs = 60_000
const maxPendingPerHost = 32
const maxReceiptsPerHost = 1024

export type SecretCaller = Readonly<{ scope: string; sessionId: string; host: string }>
export type SecretRequestView = Readonly<{ id: string; sessionId: string; name: string; purpose: string; deadline: number }>
export type SecretRequestResult = TemporarySecretRequestAck
type Terminal = Exclude<SecretRequestResult, { status: 'pending' }>
export type SecretAnswer = { action: 'deny' } | { action: 'submit'; value: string }
type Confirmation = 'waiting' | 'unreachable' | 'gone'
type Record = {
    caller: SecretCaller
    view: SecretRequestView
    terminal?: Terminal
    timer?: ReturnType<typeof setTimeout>
}

const interrupted: Terminal = { status: 'interrupted' }
const sameCaller = (a: SecretCaller, b: SecretCaller) => a.scope === b.scope && a.sessionId === b.sessionId && a.host === b.host

/** 仅保留待处理元数据和短期回执。原文只交给值模块，从不进入调用记录或变更信号。 */
export class TemporarySecretRequests {
    private readonly records = new Map<string, Record>()

    constructor(
        private readonly secrets: TemporarySecrets,
        private readonly confirm: (caller: SecretCaller, id: string) => Promise<Confirmation>,
        private readonly changed: (view: SecretRequestView, pending: boolean) => void,
        private readonly now: () => number = Date.now,
    ) {}

    begin(caller: SecretCaller, id: string, name: string, purpose: string): SecretRequestResult {
        if (this.records.has(id)) return this.check(caller, id)
        let pendingCount = 0
        const receipts: Record[] = []
        for (const item of this.records.values()) {
            if (!sameCaller(caller, item.caller)) continue
            if (this.pending(item)) pendingCount++
            else receipts.push(item)
        }
        const entry = this.secrets.getEntry(caller.scope, name)
        if (!entry && pendingCount >= maxPendingPerHost) return interrupted
        for (const old of receipts.slice(0, Math.max(0, receipts.length - maxReceiptsPerHost + 1))) {
            clearTimeout(old.timer)
            this.records.delete(old.view.id)
        }
        const view = { id, sessionId: caller.sessionId, name, purpose, deadline: this.now() + TEMPORARY_SECRET_WAIT_MS }
        const record: Record = { caller, view }
        this.records.set(id, record)
        if (entry) {
            const ready = { status: 'ready', entry } as const
            this.finish(record, ready, false)
            return ready
        }
        this.armDeadline(record)
        this.changed(view, true)
        return { status: 'pending', deadline: view.deadline }
    }

    check(caller: SecretCaller, id: string): SecretRequestResult {
        const record = this.records.get(id)
        if (!record || !sameCaller(caller, record.caller)) return interrupted
        if (this.pending(record)) {
            // 这里是原宿主主动查自己的调用。掉线时其余同名申请不依赖成功收到 RPC；
            // 活调用在原截止前回来即可拿到引用，已结束的记录不会进这一分支。
            const entry = this.secrets.getEntry(caller.scope, record.view.name)
            if (entry) this.finish(record, { status: 'ready', entry })
        }
        return record.terminal ?? { status: 'pending', deadline: record.view.deadline }
    }

    cancel(caller: SecretCaller, id: string): SecretRequestResult {
        const record = this.records.get(id)
        if (!record || !sameCaller(caller, record.caller)) return interrupted
        if (this.pending(record)) this.finish(record, interrupted)
        return record.terminal ?? interrupted
    }

    interruptSession(sessionId: string, host?: string, match = true): void {
        for (const record of this.records.values()) {
            if (record.caller.sessionId === sessionId && (host === undefined || (record.caller.host === host) === match) && this.pending(record)) {
                this.finish(record, interrupted)
            }
        }
    }

    list(scope: string, canAccess: (sessionId: string) => boolean): SecretRequestView[] {
        const accessBySession = new Map<string, boolean>()
        const pending: SecretRequestView[] = []
        for (const record of this.records.values()) {
            if (record.caller.scope !== scope || record.terminal) continue
            const { sessionId } = record.caller
            let allowed = accessBySession.get(sessionId)
            if (allowed === undefined) {
                allowed = canAccess(sessionId)
                accessBySession.set(sessionId, allowed)
            }
            if (allowed && this.pending(record)) pending.push(record.view)
        }
        return pending
    }

    async answer(scope: string, canAccess: (sessionId: string) => boolean, id: string, answer: SecretAnswer): Promise<'accepted' | 'closed' | 'retry'> {
        const record = this.records.get(id)
        if (!record || record.caller.scope !== scope || !canAccess(record.caller.sessionId) || !this.pending(record)) return 'closed'
        const confirmation = await this.confirmRecord(record)
        if (!canAccess(record.caller.sessionId) || !this.pending(record)) return 'closed'
        if (confirmation === 'unreachable') return 'retry'
        if (confirmation === 'gone') {
            this.finish(record, interrupted)
            return 'closed'
        }
        if (answer.action === 'deny') {
            this.finish(record, { status: 'denied' })
            return 'accepted'
        }
        // 原调用仍在等待时，设置或另一申请可能已经写入同名值；办结而不覆盖它。
        const existing = this.secrets.getEntry(scope, record.view.name)
        if (existing) {
            this.finish(record, { status: 'ready', entry: existing })
            return 'accepted'
        }
        const stored = this.storeValue(scope, 'create', record.view.name, answer.value, record)
        return stored.status === 'stored' ? 'accepted' : 'retry'
    }

    /** 设置不绑定原工具调用，但写入后仍由同一个入口推进同名等待。 */
    saveFromSettings(scope: string, intent: 'create' | 'replace', name: string, value: string) {
        return this.storeValue(scope, intent, name, value)
    }

    private storeValue(scope: string, intent: 'create' | 'replace', name: string, value: string, submitting?: Record) {
        const stored = this.secrets.write(scope, intent, name, value)
        if (stored.status !== 'stored') return stored
        if (submitting) this.finish(submitting, { status: 'ready', entry: stored.entry })
        // 其余调用的确认不参与本次回执；短断线的原调用也可在截止前主动补查。
        void this.advanceSameName(scope, name).catch(() => {})
        return stored
    }

    private async advanceSameName(scope: string, name: string): Promise<void> {
        const candidates = [...this.records.values()].filter(record =>
            record.caller.scope === scope && record.view.name === name && this.pending(record),
        )
        await Promise.all(candidates.map(async record => {
            const confirmation = await this.confirmRecord(record)
            if (!this.pending(record)) return
            if (confirmation === 'gone') this.finish(record, interrupted)
            if (confirmation === 'waiting') {
                const entry = this.secrets.getEntry(scope, name)
                if (entry) this.finish(record, { status: 'ready', entry })
            }
        }))
    }

    private async confirmRecord(record: Record): Promise<Confirmation> {
        return this.confirm(record.caller, record.view.id).catch(() => 'unreachable')
    }

    private pending(record: Record): boolean {
        if (record.terminal) return false
        if (record.view.deadline > this.now()) return true
        this.finish(record, { status: 'timed_out' })
        return false
    }

    private armDeadline(record: Record): void {
        record.timer = setTimeout(() => {
            if (this.pending(record)) this.armDeadline(record)
        }, Math.min(TEMPORARY_SECRET_WAIT_MS, record.view.deadline - this.now())).unref()
    }

    private finish(record: Record, terminal: Terminal, notify = true): void {
        clearTimeout(record.timer)
        record.terminal = terminal
        record.timer = setTimeout(() => this.records.delete(record.view.id), terminalRetentionMs).unref()
        if (notify) this.changed(record.view, false)
    }
}
