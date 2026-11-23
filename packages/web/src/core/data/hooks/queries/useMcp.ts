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

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { McpServerCreateRequest, McpServerEditRequest, McpServerInfo, McpServerRemoveRequest, McpServerWriteResponse, McpStatusRow } from '@mobi/shared'
import { useMobiApi } from '@/core/data/api/client'
import { queryKeys } from '@/core/lib/queryKeys'

/** 冷启动/重拨进行中（phase=pending）的轮询间隔（票 02：daemon 无自动轮询，结果由前端轮询取回） */
export const MCP_STATUS_POLL_MS = 3000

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
 * opts.enabled=false 时挂零观察零请求（useMcpAuthorizeFlow 空闲期不挂拨测 observer）。
 */
export function useMcpStatus(workspaceId: string, opts?: { enabled?: boolean }): { statuses: McpStatusRow[]; isLoading: boolean } {
    const api = useMobiApi()
    const query = useQuery({
        queryKey: queryKeys.mcpStatus(workspaceId),
        queryFn: async () => {
            const res = await api.mcp.status(workspaceId)
            return res.data
        },
        enabled: opts?.enabled ?? true,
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
 * 手动刷新（「重新检测」钮）：refresh=1 的 GET 先行——daemon 侧无视缓存强制重拨
 * （error 相按「版本+指纹」缓存且指纹不变时恒返回同一份冻结缓存，不带 refresh 的
 * 失效重拉永远拿不回翻转，按钮形同虚设）；随后失效拨测缓存取回 pending 相启动轮询
 * （顺序保证重拉落在重拨 inflight 上而非旧缓存）。清单缓存无时序耦合，直接失效。
 */
export function useMcpRefresh(workspaceId: string): () => void {
    const api = useMobiApi()
    const queryClient = useQueryClient()
    return () => {
        void queryClient.invalidateQueries({ queryKey: queryKeys.mcpServers(workspaceId) })
        void api.mcp.status(workspaceId, { refresh: true }).then(() => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.mcpStatus(workspaceId) })
        })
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
    queryClient.setQueryData(queryKeys.mcpServers(viewId), data.servers)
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

/**
 * OAuth 发起（方案 D）：POST authenticate → { authUrl } 交新窗口打开。失败（SDK 控制
 * 请求 reject → 502）由调用方降级方案 C；成功后原页面轮询拨测状态直至翻转（轮询与
 * 超时归 useMcpAuthorizeFlow hook 编排，视角锚定发起时刻）。
 */
export function useMcpAuthorize() {
    const api = useMobiApi()
    return useMutation({
        mutationFn: async (vars: { name: string; workspaceId?: string }) => {
            const res = await api.mcp.authenticate(vars.name, vars.workspaceId)
            return res.data
        },
    })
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
        mutationFn: async (vars: { name: string; workspaceId?: string }) => {
            const res = await api.mcp.loginStart(vars.name, vars.workspaceId)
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
        mutationFn: async (vars: { name: string; callbackUrl: string; workspaceId?: string; viewId: string }) => {
            await api.mcp.loginPasteback(vars.name, vars.callbackUrl, vars.workspaceId)
            return vars
        },
        onSuccess: vars => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.mcpStatus(vars.viewId) })
        },
    })
}
