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

import { MCP_SCOPE_GLOBAL, type PluginListInstance } from '@mobi/shared'
import { skipToken, useQuery } from '@tanstack/react-query'
import { useMobiApi } from '@/core/data/api/client'
import { queryKeys } from '@/core/lib/queryKeys'

export function usePlugins(workspaceId: string) {
    const api = useMobiApi()
    return useQuery({
        queryKey: queryKeys.plugins(workspaceId),
        queryFn: async ({ signal }) => (await api.plugins.list(workspaceId, signal)).data,
    })
}

export function usePluginCompatibility(workspaceId: string, { instanceId, source }: Pick<PluginListInstance, 'instanceId' | 'source'>) {
    const api = useMobiApi()
    return useQuery({
        queryKey: queryKeys.pluginCompatibility(workspaceId, instanceId),
        queryFn: source !== 'marketplace' ? skipToken
            : async ({ signal }) => (await api.plugins.compatibility(instanceId, workspaceId === MCP_SCOPE_GLOBAL ? undefined : workspaceId, signal)).data,
        staleTime: 0,
        retry: false,
    })
}

export function usePluginSkillDetail(workspaceId: string, target: { instanceId: string; definitionKey: string } | null, enabled: boolean) {
    const api = useMobiApi()
    return useQuery({
        queryKey: queryKeys.pluginSkillDetail(workspaceId, target?.instanceId, target?.definitionKey),
        enabled,
        queryFn: target ? async ({ signal }) => (await api.plugins.skillDetail(workspaceId, target.instanceId, target.definitionKey, signal)).data : skipToken,
        staleTime: 0,
        retry: false,
    })
}
