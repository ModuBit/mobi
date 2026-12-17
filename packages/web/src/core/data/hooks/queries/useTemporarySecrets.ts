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

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { listTemporarySecrets, removeTemporarySecret, saveTemporarySecret } from '@/core/data/api/temporarySecrets'
import { useUnexpiredTemporarySecrets } from '@/core/data/hooks/useUnexpiredTemporarySecrets'
import { runTemporarySecretSettingsWrite, useTemporarySecretGeneration } from '@/core/data/temporarySecretProjection'
import { queryKeys } from '@/core/lib/queryKeys'

export function useTemporarySecrets() {
    const client = useQueryClient()
    const generation = useTemporarySecretGeneration()
    const query = useQuery({
        queryKey: queryKeys.temporarySecrets(generation),
        enabled: generation !== null,
        queryFn: ({ signal }) => listTemporarySecrets(signal),
        retry: false,
        gcTime: 0,
        // 当前接口没有变更事件；只在设置页可见时轮询，覆盖其它设备操作和 daemon 重启。
        refetchInterval: 15_000,
    })
    const entries = useUnexpiredTemporarySecrets(query.isError ? undefined : query.data)

    // 明文只作直接调用的参数，不进入 Query mutation 的 variables 或重试队列。
    const save = (intent: 'create' | 'replace', name: string, value: string, signal: AbortSignal) =>
        runTemporarySecretSettingsWrite(client, generation, signal, () => saveTemporarySecret(intent, name, value, signal))
    const remove = (name: string, signal: AbortSignal) =>
        runTemporarySecretSettingsWrite(client, generation, signal, () => removeTemporarySecret(name, signal))

    return { generation, entries, pending: query.isPending, failed: query.isError, refresh: query.refetch, save, remove }
}
