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

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useMobiApi, extractApiError, isNetworkError } from '@/core/data/api/client'
import { queryKeys } from '@/core/lib/queryKeys'
import type { SpawnRequest, SpawnResponse } from '@/core/data/api/types'
import type { EffortLevel } from '@mobi/shared'
import type { AgentType, SessionType } from '@/domain/session/types'

export interface SpawnInput extends SpawnRequest {
    agent?: AgentType
    effort?: EffortLevel
    sessionType?: SessionType
}

export type { SpawnResponse }

export function useSpawnSession(): {
    spawnSession: (input: SpawnInput) => Promise<SpawnResponse>
    isPending: boolean
    error: string | null
} {
    const { t } = useTranslation()
    const api = useMobiApi()
    const queryClient = useQueryClient()

    const mutation = useMutation({
        mutationFn: async (input: SpawnInput): Promise<SpawnResponse> => {
            try {
                const res = await api.sessions.spawn(input)

                // daemon spawnSession 失败时返回 { type:'error', message } 且 HTTP 仍 200，
                // axios 对 200 不抛错——必须读取 body.type 判定，否则真实失败原因被吞，
                // NewSessionPage 仅显示「创建会话失败」兜底文案而看不到具体错误。
                const data = res.data as SpawnResponse | undefined
                if (data && data.type === 'success' && data.sessionId) {
                    return { type: 'success', sessionId: data.sessionId }
                }
                if (data && data.type === 'error' && data.message) {
                    return { type: 'error', message: data.message }
                }
                // shape 异常（machine 离线 / RPC 返回非预期结构）
                return { type: 'error', message: t('newSession.createFailed') }
            } catch (e) {
                // core 层不能引 domain 的 describeActionError（依赖只许向下）——用同源
                // 原语组合：网络层失败给本地化提示，其余走业务 detail 提取
                const message = isNetworkError(e)
                    ? t('chat.error.title.network')
                    : extractApiError(e)
                return { type: 'error', message }
            }
        },
        onSuccess: (result) => {
            if (result.type === 'success') {
                void queryClient.invalidateQueries({ queryKey: queryKeys.sessions })
            }
        },
    })

    return {
        spawnSession: mutation.mutateAsync,
        isPending: mutation.isPending,
        error: mutation.error instanceof Error ? mutation.error.message : mutation.error ? String(mutation.error) : null,
    }
}
