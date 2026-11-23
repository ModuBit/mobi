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

/**
 * MCP 授权会话 module（mcp-mgmt 票 08 / 架构深化候选 2 + 二轮候选 1）：方案 D 发起
 * → 轮询 → 翻转收口 / 超时 / 降级，方案 C 手动授权（login + pasteback），清除授权
 * ——全部授权入口经此一个 interface；**视角锚定**与「何时失效拨测缓存」是私有
 * implementation，弹窗（McpLoginDialog / McpClearAuthDialog）退化为纯呈现。
 *
 * 正确性关键——**视角锚定**：每个会话（方案 D 等待 / 方案 C 弹窗 / 清除授权确认）
 * 在打开时刻记录视角（viewId）与行键（name+scope），此后轮询失效、翻转匹配、
 * pasteback / clearAuth 的缓存失效都锁定该视角，不随组件当前 tab 变化。此前方案 C
 * 与清除授权的 viewId 从渲染上下文现取：等待授权期间切 tab 会用新视角重发起（daemon
 * 顶替旧 CLI login 进程）或缓存失效打错视角。翻转匹配复用 mcpView.statusKey 单源
 * （与呈现层 statusIndex 同一把键），不造第二把键。
 */
import { useEffect, useState } from 'react'
import { App } from 'antd'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'
import type { McpServerInfo } from '@mobi/shared'
import { MCP_OAUTH_FLOW_TTL_MS, MCP_SCOPE_GLOBAL } from '@mobi/shared'
import {
    MCP_STATUS_POLL_MS,
    mcpAuthorizeWorkspaceId,
    useMcpAuthorize,
    useMcpClearAuth,
    useMcpLoginPasteback,
    useMcpLoginStart,
    useMcpStatus,
} from '@/core/data/hooks/queries/useMcp'
import { queryKeys } from '@/core/lib/queryKeys'
import { statusKey } from './mcpView'

/** 授权等待期的状态轮询间隔（= 拨测轮询同一节奏；daemon 回调成功即触发重拨，前端轮询取回翻转结果） */
export const MCP_AUTHORIZE_POLL_MS = MCP_STATUS_POLL_MS
/** 授权等待超时（daemon 流 TTL + 30s 余量：超时先于 daemon 只在极端网络下发生） */
export const MCP_AUTHORIZE_TIMEOUT_MS = MCP_OAUTH_FLOW_TTL_MS + 30_000

/** 等待中的授权：发起时刻锚定的视角与行键（翻转收口只认这一份，不读组件当前视角） */
interface PendingAuthorize {
    name: string
    scope: string
    /** 发起时的视角（viewId）；轮询失效与拨测观察都锁定它 */
    viewId: string
}

/** 方案 C 弹窗会话目标（方案 D 降级打开；锚定打开时刻视角） */
interface LoginSessionTarget {
    server: McpServerInfo
    viewId: string
}

/** 清除授权确认会话目标（行上「清除授权」打开；锚定打开时刻视角——失效拨测缓存用） */
interface ClearAuthSessionTarget {
    server: McpServerInfo
    viewId: string
}

/** 方案 C 弹窗呈现态（null = 关闭）：目标 + 发起/提交 mutation 派生 */
export interface McpLoginSessionView {
    server: McpServerInfo
    /** daemon 取回的授权 URL（发起完成前 null） */
    loginUrl: string | null
    /** 发起在途（daemon spawn CLI 取 URL，秒级） */
    starting: boolean
    /** 发起失败原始错误（呈现层翻译） */
    startError: unknown
    /** pasteback 提交在途 */
    submitting: boolean
    /** pasteback 失败原始错误 */
    pastebackError: unknown
}

/** 清除授权确认弹窗呈现态（null = 关闭） */
export interface McpClearAuthSessionView {
    server: McpServerInfo
    /** 清除请求在途 */
    pending: boolean
    /** 清除失败原始错误（呈现层翻译） */
    error: unknown
}

export interface McpAuthorizeSession {
    /**
     * 方案 D 发起：viewId 传发起时刻的视角（组件当前 tab 的 listScope），此后固定不动。
     * 发起失败（SDK 控制请求失败）或新窗口被拦 → 自动降级打开方案 C 弹窗（锚定本视角）。
     */
    start: (server: McpServerInfo, viewId: string) => Promise<void>
    /** 方案 C pasteback 提交（LoginDialog 提交钮经此；成功 toast + 关弹窗 + 失效锚定视角） */
    submitPasteback: (callbackUrl: string) => Promise<void>
    /** 关闭方案 C 弹窗 */
    dismissLogin: () => void
    /** 打开清除授权确认（锚定打开时刻视角） */
    requestClearAuth: (server: McpServerInfo, viewId: string) => void
    /** 清除授权确认（ClearAuthDialog 确认钮经此；成功 toast + 关弹窗 + 失效锚定视角） */
    confirmClearAuth: () => Promise<void>
    /** 关闭清除授权确认 */
    dismissClearAuth: () => void
    /** 「授权中…」渲染的行键（scope:name；null = 空闲。同名跨 scope 行不串态） */
    pendingKey: string | null
    /** 发起在途（POST authenticate → 新窗口落定前）的行键：钮提前禁用防双击双流 */
    startingKey: string | null
    /** 方案 C 弹窗呈现态（null = 关闭） */
    login: McpLoginSessionView | null
    /** 清除授权确认弹窗呈现态（null = 关闭） */
    clearAuth: McpClearAuthSessionView | null
}

export function useMcpAuthorizeSession(): McpAuthorizeSession {
    const { t } = useTranslation()
    const { message } = App.useApp()
    const queryClient = useQueryClient()
    const authorizeMutation = useMcpAuthorize()
    const loginStartMutation = useMcpLoginStart()
    const pastebackMutation = useMcpLoginPasteback()
    const clearAuthMutation = useMcpClearAuth()

    const [pending, setPending] = useState<PendingAuthorize | null>(null)
    /** 发起在途的行键（start 进口即置位——mutateAsync 落定前的数秒窗口钮要禁用防双击双流） */
    const [startingKey, setStartingKey] = useState<string | null>(null)
    const [loginTarget, setLoginTarget] = useState<LoginSessionTarget | null>(null)
    const [clearAuthTarget, setClearAuthTarget] = useState<ClearAuthSessionTarget | null>(null)

    // 等待期自带锚定视角的拨测 observer：keep-alive 保证组件切走 tab 后该查询仍
    // active，轮询失效才会在后台真正重发；空闲期 enabled 关闭，零请求零观察
    const { statuses } = useMcpStatus(pending?.viewId ?? MCP_SCOPE_GLOBAL, { enabled: pending !== null })

    /**
     * 发起授权（方案 D）：POST authenticate → 新窗口打开授权页 → 原页面转轮询；
     * 发起失败（SDK 控制请求失败）或新窗口被弹窗拦截 → 降级打开方案 C 弹窗（同一会话
     * 接管，锚定发起时刻视角）。
     */
    const start = async (server: McpServerInfo, viewId: string) => {
        const rowKey = statusKey(server.scope, server.name)
        setStartingKey(rowKey)
        try {
            const { authUrl } = await authorizeMutation.mutateAsync({
                name: server.name,
                workspaceId: mcpAuthorizeWorkspaceId(server, viewId),
            })
            // 不带 features：被拦时可靠返回 null（'noopener' 特性下规范恒返回 null，误判成被拦）
            const win = window.open(authUrl, '_blank')
            if (!win) {
                // 新窗口被拦：用户浏览器拒绝弹窗 → 手动授权通路不依赖弹窗放行
                setLoginTarget({ server, viewId })
                return
            }
            win.opener = null // 手动切断 opener（与 noopener 特性安全性等价，防授权页反控本页）
            setPending({ name: server.name, scope: server.scope, viewId })
        } catch {
            // 方案 D 发起失败（SDK 控制请求失败）→ 自动降级方案 C
            setLoginTarget({ server, viewId })
        } finally {
            setStartingKey(null)
        }
    }

    // 方案 C 打开即发起：daemon spawn CLI 取回授权 URL（秒级）。mutate 是 react-query
    // 承诺的稳定引用（mutateAsync 每渲染新引用，进依赖会无限重发起）；reset 清上一
    // 会话的 data/error——新弹窗首帧不得携带旧 loginUrl
    const { mutate: startLogin, reset: resetLoginStart } = loginStartMutation
    useEffect(() => {
        if (!loginTarget) return
        resetLoginStart()
        startLogin({
            name: loginTarget.server.name,
            workspaceId: mcpAuthorizeWorkspaceId(loginTarget.server, loginTarget.viewId),
        })
    }, [loginTarget, startLogin, resetLoginStart])

    /** 方案 C pasteback 提交：成功 toast + 关弹窗（失效已随 hook onSuccess 锚定视角完成） */
    const submitPasteback = async (callbackUrl: string) => {
        if (!loginTarget) return
        try {
            await pastebackMutation.mutateAsync({
                name: loginTarget.server.name,
                callbackUrl,
                workspaceId: mcpAuthorizeWorkspaceId(loginTarget.server, loginTarget.viewId),
                viewId: loginTarget.viewId,
            })
            message.success(t('settings.mcp.login.toastDone'))
            setLoginTarget(null)
        } catch {
            // 失败呈现走 pastebackMutation.error 派生；弹窗不关可改后重试
        }
    }

    /** 清除授权确认：成功 toast + 关弹窗（logout 语义，幂等） */
    const confirmClearAuth = async () => {
        if (!clearAuthTarget) return
        try {
            await clearAuthMutation.mutateAsync({ name: clearAuthTarget.server.name, viewId: clearAuthTarget.viewId })
            message.success(t('settings.mcp.clearAuth.toastCleared'))
            setClearAuthTarget(null)
        } catch {
            // 失败呈现走 clearAuthMutation.error 派生；弹窗不关可重试
        }
    }

    // 等待期轮询：失效锚定视角的拨测缓存取回翻转结果；超时提示并回到 needs-auth 常态
    useEffect(() => {
        if (!pending) return
        const startedAt = Date.now()
        const timer = window.setInterval(() => {
            if (Date.now() - startedAt > MCP_AUTHORIZE_TIMEOUT_MS) {
                setPending(null)
                message.warning(t('settings.mcp.authorizeTimeout', { name: pending.name }))
                return
            }
            void queryClient.invalidateQueries({ queryKey: queryKeys.mcpStatus(pending.viewId) })
        }, MCP_AUTHORIZE_POLL_MS)
        return () => window.clearInterval(timer)
    }, [pending, queryClient, message, t])

    // 翻转收口：锚定视角里 name+scope 键对齐的行离开 needs-auth 即结束等待
    //（connected 提示成功；failed 交行徽标呈现）
    useEffect(() => {
        if (!pending) return
        const row = statuses.find(s => statusKey(s.scope, s.name) === statusKey(pending.scope, pending.name))
        if (row && row.status !== 'needs-auth') {
            setPending(null)
            if (row.status === 'connected') message.success(t('settings.mcp.authorizeSuccess', { name: pending.name }))
        }
    }, [statuses, pending, message, t])

    const login: McpLoginSessionView | null = loginTarget && {
        server: loginTarget.server,
        loginUrl: loginStartMutation.data?.loginUrl ?? null,
        starting: loginStartMutation.isPending,
        startError: loginStartMutation.error,
        submitting: pastebackMutation.isPending,
        pastebackError: pastebackMutation.error,
    }
    const clearAuth: McpClearAuthSessionView | null = clearAuthTarget && {
        server: clearAuthTarget.server,
        pending: clearAuthMutation.isPending,
        error: clearAuthMutation.error,
    }

    return {
        start,
        submitPasteback,
        dismissLogin: () => setLoginTarget(null),
        requestClearAuth: (server, viewId) => setClearAuthTarget({ server, viewId }),
        confirmClearAuth,
        dismissClearAuth: () => setClearAuthTarget(null),
        pendingKey: pending ? statusKey(pending.scope, pending.name) : null,
        startingKey,
        login: login || null,
        clearAuth: clearAuth || null,
    }
}
