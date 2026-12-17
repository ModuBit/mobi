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

import { useQuery } from '@tanstack/react-query'
import type { TemporarySecretRequest } from '@/core/data/api/types'
import { listTemporarySecretRequests } from '@/core/data/api/temporarySecretRequests'
import { useUnexpiredTemporarySecrets } from '@/core/data/hooks/useUnexpiredTemporarySecrets'
import { useTemporarySecretGeneration } from '@/core/data/temporarySecretProjection'
import { queryKeys } from '@/core/lib/queryKeys'

/** 应用通知和输入区共用仅含公开字段的权威投影，不依赖聊天历史或会话详情。 */
export function useTemporarySecretRequests(): readonly TemporarySecretRequest[] {
    const generation = useTemporarySecretGeneration()
    const { data } = useQuery({
        queryKey: queryKeys.temporarySecretRequests(generation),
        enabled: generation !== null,
        queryFn: ({ signal }) => listTemporarySecretRequests(signal),
        staleTime: 0,
        gcTime: 0,
    })
    return useUnexpiredTemporarySecrets(data)
}
