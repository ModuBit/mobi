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

import { z } from 'zod'
import { TEMPORARY_SECRET_WAITING_RPC, TemporarySecretActionSchema } from '@mobi/shared/temporarySecrets'
import type { Store } from '../store'
import type { RpcRegistry } from '../socket/rpcRegistry'
import type { SessionSocketOwners } from '../socket/sessionSocketOwners'
import type { CliSocketWithData, SocketServer } from '../socket/socketTypes'
import type { TemporarySecrets } from './index'
import type { SecretCaller, TemporarySecretRequests } from './requests'

const uuid = z.uuid()
const waitingResponse = z.object({ waiting: z.boolean() })
const interrupted = { status: 'interrupted' } as const

type RequestState = { scope: string; secrets: TemporarySecrets; requests: TemporarySecretRequests; canDeliver: () => boolean }
type TransportDeps = { io: SocketServer; rpcRegistry: RpcRegistry; owners: SessionSocketOwners; store: Store }

function hostGeneration(socket: { handshake: { auth: Record<string, unknown> } }): string | undefined {
    return uuid.safeParse(socket.handshake.auth.temporarySecretHost).data
}

/** 会话通道只走申请元数据；进程代际标识不授权明文读取。 */
export function bindSecretRequests(socket: CliSocketWithData, sessionId: string, transport: TransportDeps, state: RequestState): void {
    const host = hostGeneration(socket)
    const namespace = socket.data.namespace
    const { owners, store } = transport
    if (!host || !namespace) return
    state.requests.interruptSession(sessionId, host, false)
    const caller: SecretCaller = { scope: state.scope, sessionId, host }
    const interrupt = (input: unknown) => {
        if (typeof input === 'object' && input !== null && 'sid' in input && input.sid === sessionId
            && owners.get(sessionId) === socket.id) state.requests.interruptSession(sessionId, host)
    }
    socket.on('sdk-process-started', interrupt)
    socket.on('session-end', interrupt)
    socket.on('temporary-secret', (input, ack) => {
        if (typeof ack !== 'function') return
        if (!state.canDeliver() || owners.get(sessionId) !== socket.id) return ack(interrupted)
        const session = store.sessions.getSessionRouting(sessionId)
        if (!session || session.namespace !== namespace || session.status === 'archived') return ack(interrupted)
        const parsed = TemporarySecretActionSchema.safeParse(input)
        if (!parsed.success) return ack(interrupted)
        const request = parsed.data
        switch (request.action) {
            case 'list': return ack({ status: 'listed', entries: state.secrets.list(state.scope) })
            case 'begin': return ack(state.requests.begin(caller, request.id, request.name, request.purpose))
            case 'check': return ack(state.requests.check(caller, request.id))
            case 'cancel': return ack(state.requests.cancel(caller, request.id))
        }
    })
}

/** 锁定当前附着连接，而不是把请求发给恰好注册了同名 RPC 的任意宿主。 */
export async function confirmOriginalSecretCall(transport: TransportDeps, caller: SecretCaller, id: string): Promise<'waiting' | 'unreachable' | 'gone'> {
    const { io, rpcRegistry, owners, store } = transport
    const session = store.sessions.getSessionRouting(caller.sessionId)
    if (!session || session.status === 'archived') return 'gone'
    const socketId = owners.get(caller.sessionId)
    const socket = socketId && io.of('/cli').sockets.get(socketId)
    if (!socket || !socket.connected) return 'unreachable'
    if (socket.data.namespace !== session.namespace || hostGeneration(socket) !== caller.host) return 'gone'
    const method = `${caller.sessionId}:${TEMPORARY_SECRET_WAITING_RPC}`
    if (rpcRegistry.getSocketIdForMethod(method) !== socketId) return 'unreachable'
    try {
        const reply: unknown = await socket.timeout(1_500).emitWithAck('rpc-request', { method, params: { id } })
        if (!socket.connected || owners.get(caller.sessionId) !== socketId) return 'unreachable'
        const parsed = waitingResponse.safeParse(reply)
        if (!parsed.success) return 'unreachable'
        return parsed.data.waiting ? 'waiting' : 'gone'
    } catch {
        return 'unreachable'
    }
}
