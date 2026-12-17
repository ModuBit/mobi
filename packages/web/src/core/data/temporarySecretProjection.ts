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

import { useSyncExternalStore } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import { answerTemporarySecretRequest } from '@/core/data/api/temporarySecretRequests'
import type { TemporarySecretRequest, WithLocalSecretExpiry } from '@/core/data/api/types'
import { captureAuthGeneration, isAuthGenerationCurrent, subscribeAuthGeneration, type AuthGeneration } from '@/core/data/stores/authGeneration'
import { queryKeys } from '@/core/lib/queryKeys'

type Change = { list: 'entries' } | { list: 'requests'; settledId?: string }

export function useTemporarySecretGeneration(): AuthGeneration {
    return useSyncExternalStore(subscribeAuthGeneration, captureAuthGeneration)
}

function isCurrent(generation: AuthGeneration, signal?: AbortSignal): boolean {
    return !signal?.aborted && isAuthGenerationCurrent(generation)
}

async function reconcile(client: QueryClient, generation: AuthGeneration, change: Change) {
    if (!isAuthGenerationCurrent(generation)) return
    const queryKey = change.list === 'entries' ? queryKeys.temporarySecrets(generation) : queryKeys.temporarySecretRequests(generation)
    const filter = { queryKey, exact: true }
    // 变更前发起的读取不能覆盖这次结算；取消后再次确认还在原登录期。
    await client.cancelQueries(filter)
    if (!isAuthGenerationCurrent(generation)) return
    if (change.list === 'requests' && change.settledId) {
        // 申请 ID 不复用：明确办结可立即收起卡片。值的引用名可复用，清单只接受重拉的快照。
        client.setQueryData<WithLocalSecretExpiry<TemporarySecretRequest>[]>(queryKey, old => old?.filter(request => request.id !== change.settledId))
    }
    await client.invalidateQueries(filter)
}

async function runCurrent<T>(
    client: QueryClient, generation: AuthGeneration, signal: AbortSignal | undefined,
    submit: () => Promise<T>, changed: (result: T) => Change | undefined,
): Promise<T | undefined> {
    if (!isCurrent(generation, signal)) return undefined
    const result = await submit()
    if (!isCurrent(generation, signal)) return undefined
    const change = changed(result)
    if (change) void reconcile(client, generation, change)
    return result
}

/** 写入回执证明那一次操作落定，不代表同名值现在仍然存在或未被替换。 */
export function runTemporarySecretSettingsWrite<T>(
    client: QueryClient, generation: AuthGeneration, signal: AbortSignal, submit: () => Promise<T>,
) {
    return runCurrent(client, generation, signal, submit, () => ({ list: 'entries' }))
}

export function decideTemporarySecretRequest(
    client: QueryClient, generation: AuthGeneration, ...[id, answer, signal]: Parameters<typeof answerTemporarySecretRequest>
) {
    return runCurrent(client, generation, signal, () => answerTemporarySecretRequest(id, answer, signal), result => {
        if (result === 'gone' || result === 'settled') return { list: 'requests', settledId: id }
        return result === 'uncertain' ? { list: 'requests' } : undefined
    })
}

export function refreshTemporarySecretRequests(client: QueryClient) {
    return reconcile(client, captureAuthGeneration(), { list: 'requests' })
}
