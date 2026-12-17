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
import { isObject } from '@mobi/shared'
import {
    TEMPORARY_SECRET_WAIT_MS, TemporarySecretListAckSchema, TemporarySecretRequestAckSchema,
    type TemporarySecretAction, type TemporarySecretListAck, type TemporarySecretRequestAck,
} from '@mobi/shared/temporarySecrets'

const ACK_TIMEOUT_MS = 1_000
const POLL_INTERVAL_MS = 1_000

export type TemporarySecretOutcome =
    | Exclude<TemporarySecretRequestAck, { status: 'pending' | 'interrupted' }>
    | { status: 'interrupted'; reason?: 'cancelled' | 'connection' }

type Transport = {
    readonly connected: boolean
    emitWithAck(event: string, body: TemporarySecretAction, timeoutMs: number): Promise<unknown>
}

type ActiveCall = {
    deadline: number
    stopped: boolean
    stop(): void
    wake?: () => void
}

/** 原调用等的是异步回执，不占用一条长期连接请求；daemon 始终是办理与终态的权威。 */
export class SessionTemporarySecrets {
    private readonly active = new Map<string, ActiveCall>()
    private connectionEpoch = 0
    private closed = false

    constructor(private readonly transport: Transport) {}

    onConnected(): void {
        this.connectionEpoch++
        for (const call of this.active.values()) call.wake?.()
    }

    close(): void {
        this.closed = true
        for (const call of this.active.values()) call.stop()
    }

    confirmWaiting(params: unknown): { waiting: boolean } {
        const id = isObject(params) ? params.id : undefined
        const call = typeof id === 'string' ? this.active.get(id) : undefined
        return { waiting: !!call && !call.stopped && Date.now() < call.deadline }
    }

    async list(): Promise<TemporarySecretListAck | undefined> {
        if (this.closed) return undefined
        const ack = TemporarySecretListAckSchema.safeParse(await this.exchange({ action: 'list' }))
        return ack.success ? ack.data : undefined
    }

    async request(input: { name: string; purpose: string }, signal: AbortSignal): Promise<TemporarySecretOutcome> {
        if (signal.aborted || this.closed) return { status: 'interrupted', reason: 'cancelled' }
        if (!this.transport.connected) return { status: 'interrupted', reason: 'connection' }

        const id = randomUUID()
        const cancelled = Promise.withResolvers<TemporarySecretOutcome>()
        const call: ActiveCall = {
            deadline: Date.now() + TEMPORARY_SECRET_WAIT_MS,
            stopped: false,
            stop() {
                call.stopped = true
                call.wake?.()
                cancelled.resolve({ status: 'interrupted', reason: 'cancelled' })
            },
        }
        // Web 可能在 begin 回执之前来校验活性；从第一次发包前起就有可查的原调用。
        this.active.set(id, call)
        signal.addEventListener('abort', call.stop, { once: true })
        let result: TemporarySecretOutcome | undefined
        try {
            const outcome = await Promise.race([
                this.waitForOutcome({ action: 'begin', id, name: input.name, purpose: input.purpose }, call),
                cancelled.promise,
            ])
            result = call.stopped ? { status: 'interrupted', reason: 'cancelled' } : outcome
            return result
        } finally {
            this.active.delete(id)
            signal.removeEventListener('abort', call.stop)
            if (!result || (result.status === 'interrupted' && result.reason !== undefined)) {
                // 撤销不阻塞原调用；即使失联，失去本地活性证明的请求也不能再办理。
                void this.exchange({ action: 'cancel', id })
            }
        }
    }

    private async waitForOutcome(begin: Extract<TemporarySecretAction, { action: 'begin' }>, call: ActiveCall): Promise<TemporarySecretOutcome> {
        const check = { action: 'check', id: begin.id } as const
        let action: typeof begin | typeof check = begin
        let hasDeadline = false
        while (!call.stopped) {
            const epoch = this.connectionEpoch
            const remaining = call.deadline - Date.now()
            const finalCheck = remaining <= 0
            const parsed = TemporarySecretRequestAckSchema.safeParse(await this.exchange(action, finalCheck ? ACK_TIMEOUT_MS : Math.min(ACK_TIMEOUT_MS, remaining)))
            if (call.stopped) break
            const ack = parsed.success ? parsed.data : undefined
            if (ack && ack.status !== 'pending') return ack
            if (finalCheck) return { status: 'interrupted', reason: 'connection' }
            if (ack?.status === 'pending' && !hasDeadline) {
                // 首次拿到 daemon 的登记截止线即锁定；没有登记回执时用本地时限兜底。
                call.deadline = Math.min(ack.deadline, call.deadline + ACK_TIMEOUT_MS)
                hasDeadline = true
            }
            // begin 回执丢了，只能查原 ID；连接中途重建时也立即补查。其余按间隔退让。
            if (!(action.action === 'begin' && !ack) && epoch === this.connectionEpoch) {
                const delay = Math.min(POLL_INTERVAL_MS, call.deadline - Date.now())
                if (delay > 0) await this.pause(call, delay)
            }
            // 截止时保留一次短查询以读取 daemon 的 timed_out，而非把失联说成用户超时。
            action = check
        }
        return { status: 'interrupted', reason: 'cancelled' }
    }

    private pause(call: ActiveCall, delay: number): Promise<void> {
        return new Promise(resolve => {
            const wake = () => {
                clearTimeout(timer)
                call.wake = undefined
                resolve()
            }
            const timer = setTimeout(wake, delay)
            call.wake = wake
        })
    }

    private async exchange(action: TemporarySecretAction, timeoutMs = ACK_TIMEOUT_MS): Promise<unknown> {
        // Socket.IO 会缓冲离线 emit；断开时不主动入队，重连只补查原 ID。
        if (!this.transport.connected) return undefined
        try {
            return await this.transport.emitWithAck('temporary-secret', action, timeoutMs)
        } catch {
            return undefined
        }
    }
}
