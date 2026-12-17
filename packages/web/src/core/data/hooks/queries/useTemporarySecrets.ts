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
import type { TemporarySecretEntry, WithLocalSecretExpiry } from '@/core/data/api/types'
import { listTemporarySecrets, removeTemporarySecret, saveTemporarySecret } from '@/core/data/api/temporarySecrets'
import { useUnexpiredTemporarySecrets } from '@/core/data/hooks/useUnexpiredTemporarySecrets'
import { queryKeys } from '@/core/lib/queryKeys'

const LIST_QUERY = { queryKey: queryKeys.temporarySecrets, exact: true }

export function useTemporarySecrets() {
    const client = useQueryClient()
    const query = useQuery({
        queryKey: queryKeys.temporarySecrets,
        queryFn: ({ signal }) => listTemporarySecrets(signal),
        retry: false,
        gcTime: 0,
        // 当前接口没有变更事件；只在设置页可见时轮询，覆盖其它设备操作和 daemon 重启。
        refetchInterval: 15_000,
    })
    const entries = useUnexpiredTemporarySecrets(query.isError ? undefined : query.data)

    const reconcile = (name: string, entry?: WithLocalSecretExpiry<TemporarySecretEntry>) => {
        // 取消写入前的在途读取，避免该旧快照覆盖已确认写入的元数据。
        void client.cancelQueries(LIST_QUERY)
        client.setQueryData<WithLocalSecretExpiry<TemporarySecretEntry>[]>(queryKeys.temporarySecrets, previous => {
            if (!previous) return previous
            if (!entry) return previous.filter(item => item.name !== name)
            return previous.some(item => item.name === name)
                ? previous.map(item => item.name === name ? entry : item)
                : [...previous, entry]
        })
    }

    // 明文只作直接调用的参数，不进入 Query mutation 的 variables 或重试队列。
    const save = async (intent: 'create' | 'replace', name: string, value: string, signal: AbortSignal) => {
        const result = await saveTemporarySecret(intent, name, value, signal)
        if (signal.aborted) return result
        if (result.ok) reconcile(name, result.entry)
        void client.invalidateQueries(LIST_QUERY)
        return result
    }
    const remove = async (name: string, signal: AbortSignal) => {
        const result = await removeTemporarySecret(name, signal)
        if (signal.aborted) return result
        if (result.ok) reconcile(name)
        void client.invalidateQueries(LIST_QUERY)
        return result
    }

    return { entries, pending: query.isPending, failed: query.isError, refresh: query.refetch, save, remove }
}
