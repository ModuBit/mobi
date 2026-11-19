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
import type { McpServerInfo, McpStatusRow } from '@mobi/shared'
import { useMobiApi } from '@/core/data/api/client'
import { queryKeys } from '@/core/lib/queryKeys'

/** 冷启动/重拨进行中（phase=pending）的轮询间隔（票 02：daemon 无自动轮询，结果由前端轮询取回） */
const MCP_STATUS_POLL_MS = 3000

/** 空 statuses 稳定引用：pending/error 相共享同一实例，呈现层 useMemo 不空转 */
const NO_STATUS: McpStatusRow[] = []

/**
 * MCP 配置清单（mcp-mgmt 票 01）：workspaceId='global' 为个人视角（user scope +
 * 尾部恒量追加的系统名单），否则为该项目视角（project + local + user 合并、同名按
 * local > project > user 取生效定义）。失败静默为空列表：tab 切走的工作区被删时不弹错
 * （useSkills 同语义）。
 */
export function useMcpServers(workspaceId: string): { servers: McpServerInfo[]; isLoading: boolean } {
    const api = useMobiApi()
    const query = useQuery({
        queryKey: queryKeys.mcpServers(workspaceId),
        queryFn: async () => {
            const res = await api.mcp.servers(workspaceId)
            return res.data.servers
        },
    })
    return { servers: query.data ?? [], isLoading: query.isPending }
}

/**
 * MCP 拨测状态（mcp-mgmt 票 02，phase 三相协议）：pending → 轮询取结果；resolved →
 * servers 即结果（呈现层按 name+scope 投影，见 mcpView.statusIndex）；error → 清空
 * 并停轮（错误详情属重拨入口的职责，行上徽标留空即「无状态」诚实语义）。
 * 重发 GET（refresh=1 语义经缓存失效达成）即手动刷新触发重拨。
 */
export function useMcpStatus(workspaceId: string): { statuses: McpStatusRow[]; isLoading: boolean } {
    const api = useMobiApi()
    const query = useQuery({
        queryKey: queryKeys.mcpStatus(workspaceId),
        queryFn: async () => {
            const res = await api.mcp.status(workspaceId)
            return res.data
        },
        refetchInterval: pollQuery => {
            const phase = pollQuery.state.data?.phase
            if (!phase || pollQuery.state.error) return false
            return phase === 'pending' ? MCP_STATUS_POLL_MS : false
        },
    })
    return {
        statuses: query.data?.phase === 'resolved' ? query.data.servers : NO_STATUS,
        isLoading: query.isPending,
    }
}

/**
 * 手动刷新（「重新检测」钮）：失效当前视角的清单与拨测缓存——拨测 GET 重发即触发
 * daemon 按配置指纹判断重拨（票 02 缓存语义）。写面（票 04/05）落盘后指纹自然变化，
 * 届时 mutation 失效同走 mcpRoot 前缀。
 */
export function useMcpRefresh(workspaceId: string): () => void {
    const queryClient = useQueryClient()
    return () => {
        void queryClient.invalidateQueries({ queryKey: queryKeys.mcpServers(workspaceId) })
        void queryClient.invalidateQueries({ queryKey: queryKeys.mcpStatus(workspaceId) })
    }
}
