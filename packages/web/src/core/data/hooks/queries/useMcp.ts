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

import { useCallback } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { McpServerCreateRequest, McpServerEditRequest, McpServerInfo, McpServerListResponse, McpServerRemoveRequest, McpServerWriteResponse, McpStatusRow } from '@mobi/shared'
import { useMobiApi } from '@/core/data/api/client'
import { queryKeys } from '@/core/lib/queryKeys'

/** 仅在 daemon 还在观测当前轮次时取回结果。 */
export const MCP_STATUS_POLL_MS = 3000

/** 无行可展示时保持稳定引用。 */
const NO_STATUS: McpStatusRow[] = []

/** 清单缓存保留整份响应，避免把跳过坏配置的部分结果当成完整结果。 */
export function useMcpServers(workspaceId: string): Pick<McpServerListResponse, 'servers' | 'unreadableFiles' | 'incompletePlugins'> & {
    isLoading: boolean
    failed: boolean
} {
    const api = useMobiApi()
    const query = useQuery({
        queryKey: queryKeys.mcpServers(workspaceId),
        queryFn: async () => (await api.mcp.servers(workspaceId)).data,
    })
    return {
        servers: query.data?.servers ?? [],
        unreadableFiles: query.data?.unreadableFiles,
        incompletePlugins: query.data?.incompletePlugins,
        isLoading: query.isPending,
        failed: query.isError,
    }
}

/** 仅在当前轮次 pending 时轮询；禁用的视角不读取同键旧状态。 */
export function useMcpStatus(workspaceId: string, opts?: { enabled?: boolean; inventoryRevision?: number }) {
    const api = useMobiApi()
    const query = useQuery({
        queryKey: queryKeys.mcpStatus(workspaceId, opts?.inventoryRevision),
        queryFn: async () => {
            const res = await api.mcp.status(workspaceId)
            return res.data
        },
        enabled: opts?.enabled ?? true,
        // 回访、切视角和回到前台都让 daemon 判定能否复用；浏览器不计算保鲜期。
        staleTime: 0,
        refetchInterval: pollQuery => {
            const data = pollQuery.state.data
            if (!data || pollQuery.state.error) return false
            return data.phase === 'pending' ? MCP_STATUS_POLL_MS : false
        },
    })
    const snapshot = opts?.enabled === false || query.isError ? undefined : query.data
    const phase = opts?.enabled === false ? undefined : query.isError ? 'error' : (snapshot?.phase ?? 'pending')
    return {
        statuses: snapshot?.servers ?? NO_STATUS,
        phase,
        ...(snapshot?.phase === 'pending' && { previousServers: snapshot.previousServers }),
    }
}

/** 刷新负责请求新观测；同一个状态查询负责写快照，避免迟到的刷新回包覆盖轮询结果。 */
export function useMcpRefresh(workspaceId: string) {
    const api = useMobiApi()
    const queryClient = useQueryClient()
    const reloadLists = (viewId: string) => Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.mcpServers(viewId), exact: true }),
        queryClient.invalidateQueries({ queryKey: queryKeys.plugins(viewId), exact: true }),
    ])
    const refresh = useMutation({
        mutationFn: async (viewId: string) => { await api.mcp.status(viewId, { refresh: true }) },
        onSettled: async (_, error, viewId) => {
            const query = { queryKey: queryKeys.mcpStatus(viewId) }
            // 先取消较旧的请求，再让新清单与当前视角的观测各自更新。
            if (!error) await queryClient.cancelQueries(query)
            await Promise.all([reloadLists(viewId), !error && queryClient.invalidateQueries(query)])
        },
    })
    return {
        run: () => refresh.mutate(workspaceId),
        reloadList: () => { void reloadLists(workspaceId) },
        busy: refresh.variables === workspaceId && refresh.isPending,
        failed: refresh.variables === workspaceId && refresh.isError,
    }
}

// ── 写面 mutation（mcp-mgmt 票 05：create / edit / remove，包装票 04 路由） ──

/**
 * 写面结果落缓存：成功响应自带写后重扫清单（票 04 协议），直写 acted 视角的清单缓存
 * （免一次往返）；其余视角（user 定义会合并进各 workspace 视角）与拨测族走
 * mcpRoot 前缀失效——拨测缓存靠配置指纹变化自然重拨（票 02 语义）。
 */
function applyWriteResult(
    queryClient: ReturnType<typeof useQueryClient>,
    viewId: string,
    data: McpServerWriteResponse,
) {
    const servers = data.servers
    if (servers) queryClient.setQueryData<McpServerListResponse>(queryKeys.mcpServers(viewId), previous => ({
        ...previous,
        servers,
    }))
    // 写面响应的即时清单不携带读取诊断，仍需取回读面结果。
    void queryClient.invalidateQueries({ queryKey: queryKeys.mcpServers(viewId), exact: true })
    void queryClient.invalidateQueries({
        queryKey: queryKeys.mcpRoot,
        predicate: query => !queryKeys.isMcpServersKey(query.queryKey, viewId),
    })
}

/**
 * 写面失败臂（2026-11-23 simplify E2/A1 配套）：失败响应只带 error 不带清单（daemon
 * 失败瘦身），旧缓存保持原值——失效 mcpRoot 让呈现层重拉新鲜态，错误展示归弹窗。
 */
function onWriteFailure(queryClient: ReturnType<typeof useQueryClient>) {
    return () => {
        void queryClient.invalidateQueries({ queryKey: queryKeys.mcpRoot })
    }
}

/** 新增（表单走 add / JSON 走 add-json，模式由请求体判别） */
export function useMcpCreate() {
    const api = useMobiApi()
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: async (vars: { request: McpServerCreateRequest; viewId: string }) => {
            const res = await api.mcp.create(vars.request)
            return res.data
        },
        onSuccess: (data, vars) => applyWriteResult(queryClient, vars.viewId, data),
        onError: onWriteFailure(queryClient),
    })
}

/** 编辑（= remove + re-add 编排；请求体与新增同形但不带 name——名字取 URL 路径段） */
export function useMcpEdit() {
    const api = useMobiApi()
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: async (vars: { name: string; request: McpServerEditRequest; viewId: string }) => {
            const res = await api.mcp.edit(vars.name, vars.request)
            return res.data
        },
        onSuccess: (data, vars) => applyWriteResult(queryClient, vars.viewId, data),
        onError: onWriteFailure(queryClient),
    })
}

/** 删除（scope 定位从哪层移除，随 vars 的 request 携带——由 mcpWriteTarget 投影；远程 server 的 logout 提示归删除弹窗文案） */
export function useMcpRemove() {
    const api = useMobiApi()
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: async (vars: { name: string; request: McpServerRemoveRequest; viewId: string }) => {
            const res = await api.mcp.remove(vars.name, vars.request)
            return res.data
        },
        onSuccess: (data, vars) => applyWriteResult(queryClient, vars.viewId, data),
        onError: onWriteFailure(queryClient),
    })
}

// ── OAuth 授权面 mutation（mcp-mgmt 票 08：方案 D 发起 + 方案 C 兜底 + 清除授权） ──

/** server.scope → 发起视角（user scope 全局可见恒走 global probe；project/local 落所在 workspace） */
export function mcpAuthorizeWorkspaceId(server: Pick<McpServerInfo, 'scope'>, viewId: string): string | undefined {
    return server.scope === 'user' ? undefined : viewId
}

/** D 发起只获取本次流程与授权链接，不能以拨测快照代替流程结果。 */
export function useMcpAuthorize() {
    const api = useMobiApi()
    return useMutation({
        mutationFn: async (vars: { name: string; workspaceId?: string; signal: AbortSignal }) => {
            const res = await api.mcp.authenticate(vars.name, vars.workspaceId, vars.signal)
            return res.data
        },
    })
}

export function useMcpOAuthFlow() {
    const api = useMobiApi()
    const getStatus = useCallback(async (flowId: string, signal: AbortSignal) =>
        (await api.mcp.oauthFlowStatus(flowId, signal)).data.status, [api])
    const cancel = useCallback(async (flowId: string) => { await api.mcp.cancelOAuthFlow(flowId) }, [api])
    return { getStatus, cancel }
}

/**
 * 清除授权（mcpClearAuth logout 语义）：daemon 侧成功后已触发状态重拨，前端失效
 * 发起时刻视角的拨测缓存取回翻转后的状态（viewId 随 vars——授权会话 module 锚定
 * 打开时刻视角，构造期绑定会让浮动 tab 串视角）。
 */
export function useMcpClearAuth() {
    const api = useMobiApi()
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: async (vars: { name: string; viewId: string }) => {
            await api.mcp.clearAuth(vars.name)
            return vars
        },
        onSuccess: vars => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.mcpStatus(vars.viewId) })
        },
    })
}

/** 方案 C 发起：`claude mcp login --no-browser` → 授权 URL（web 弹窗展示） */
export function useMcpLoginStart() {
    const api = useMobiApi()
    return useMutation({
        mutationFn: async (vars: { name: string; workspaceId?: string; signal: AbortSignal }) => {
            const res = await api.mcp.loginStart(vars.name, vars.workspaceId, vars.signal)
            return res.data
        },
    })
}

/** 方案 C 回填：粘贴的回调 URL 交 daemon 写 CLI stdin（paste-back），成功即失效
 *  发起时刻视角的拨测缓存（viewId 随 vars，同 useMcpClearAuth） */
export function useMcpLoginPasteback() {
    const api = useMobiApi()
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: async (vars: { name: string; flowId: string; callbackUrl: string; workspaceId?: string; viewId: string; signal: AbortSignal }) => {
            await api.mcp.loginPasteback(vars.name, { flowId: vars.flowId, callbackUrl: vars.callbackUrl, workspaceId: vars.workspaceId }, vars.signal)
            return vars
        },
        onSuccess: vars => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.mcpStatus(vars.viewId) })
        },
    })
}
