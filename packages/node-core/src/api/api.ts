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

import axios from 'axios'
import type { AgentState, CreateSessionResponse, Workspace, Metadata, Session } from './types'
import { AgentStateSchema, CreateSessionResponseSchema, MetadataSchema } from './types'
import { configuration } from '@mobi/node-core/configuration'
import { getAuthToken } from './auth'
import { apiValidationError } from '@mobi/node-core/utils/errorUtils'
import { logger } from '@mobi/node-core/logger'
import { RegisterExistingSessionRequestSchema, type RegisterExistingSessionRequest } from '@mobi/shared/hostProtocol'

type SessionRegistrationInput = RegisterExistingSessionRequest | {
    existingSessionId?: never
    tag: string
    metadata: Metadata
    state: AgentState | null
    mode?: 'local' | 'remote'
    runtimeState?: unknown
    workspaceId?: string
}

/** metadata 和 agentState 独立校验，存量脏字段不阻断会话读取。 */
function projectSession(raw: CreateSessionResponse['session']): Session {
    const metadata = MetadataSchema.safeParse(raw.metadata)
    const agentState = AgentStateSchema.safeParse(raw.agentState)
    return {
        id: raw.id,
        namespace: raw.namespace,
        seq: raw.seq,
        createdAt: raw.createdAt,
        updatedAt: raw.updatedAt,
        active: raw.active,
        activeAt: raw.activeAt,
        metadata: metadata.success ? metadata.data : null,
        metadataVersion: raw.metadataVersion,
        agentState: agentState.success ? agentState.data : null,
        agentStateVersion: raw.agentStateVersion,
        running: raw.running,
        runningAt: raw.runningAt,
        runtimeState: raw.runtimeState,
        permissionMode: raw.permissionMode,
        tag: raw.tag,
        workspaceId: raw.workspaceId,
    }
}

export class ApiClient {
    static async create(): Promise<ApiClient> {
        return new ApiClient(getAuthToken())
    }

    private constructor(private readonly _token: string) { }

    /** Bearer token（sessionSyncClient/machineSyncClient 工厂拆到各子客户端后，调用方构造子客户端用） */
    get token(): string {
        return this._token
    }

    async getSessionByClaudeSessionId(nativeSessionId: string): Promise<Session | null> {
        try {
            const response = await axios.get<{ session: CreateSessionResponse['session'] }>(
                `${configuration.apiUrl}/cli/sessions/by-claude-session/${encodeURIComponent(nativeSessionId)}`,
                {
                    headers: {
                        Authorization: `Bearer ${this.token}`
                    },
                    timeout: 10_000
                }
            )

            const parsed = CreateSessionResponseSchema.safeParse(response.data)
            if (!parsed.success) {
                logger.debug('[ApiClient] getSessionByClaudeSessionId 响应格式异常，降级为新建')
                return null
            }

            return projectSession(parsed.data.session)
        } catch (error: unknown) {
            // 404 → session 不存在，正常情况
            if (axios.isAxiosError(error) && error.response?.status === 404) {
                return null
            }
            // 其他错误（网络等）→ 降级为新建
            logger.debug('[ApiClient] getSessionByClaudeSessionId 失败，降级为新建:', error)
            return null
        }
    }

    /** 按原行 ID 查询；失败直接交给调用方，不降级为找不到或新建。 */
    async getSessionById(sessionId: string): Promise<Session> {
        const response = await axios.get<unknown>(
            `${configuration.apiUrl}/cli/sessions/${encodeURIComponent(sessionId)}`,
            {
                headers: { Authorization: `Bearer ${this.token}` },
                timeout: 10_000,
            },
        )
        const parsed = CreateSessionResponseSchema.safeParse(response.data)
        if (!parsed.success || parsed.data.session.id !== sessionId) {
            throw apiValidationError('Invalid or mismatched /cli/sessions/:id response', response)
        }
        return projectSession(parsed.data.session)
    }

    async getOrCreateSession(opts: SessionRegistrationInput): Promise<Session & { workspace: Workspace | null }> {
        const response = await axios.post<CreateSessionResponse>(
            `${configuration.apiUrl}/cli/sessions`,
            // 严格注册不发 tag；旧版 daemon 不认识 existingSessionId 时必须拒绝，而不是新建。
            opts.existingSessionId !== undefined ? RegisterExistingSessionRequestSchema.parse(opts) : {
                tag: opts.tag,
                metadata: opts.metadata,
                agentState: opts.state,
                mode: opts.mode,
                runtimeState: opts.runtimeState,
                workspaceId: opts.workspaceId
            },
            {
                headers: {
                    Authorization: `Bearer ${this.token}`,
                    'Content-Type': 'application/json'
                },
                timeout: 60_000
            }
        )

        const parsed = CreateSessionResponseSchema.safeParse(response.data)
        if (!parsed.success) {
            throw apiValidationError('Invalid /cli/sessions response', response)
        }

        const raw = parsed.data.session
        if (opts.existingSessionId !== undefined && raw.id !== opts.existingSessionId) {
            throw apiValidationError('Mismatched existing session ID in /cli/sessions response', response)
        }

        return {
            ...projectSession(raw),
            // 归属工作区（带 workspaceId 创建时返回；resume / 游离为 null）
            workspace: parsed.data.workspace ?? null
        }
    }

}
