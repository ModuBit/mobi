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

import { useEffect, useRef, useState } from 'react'
import type { FeedbackSender } from '@/core/feedback/feedback'
import { usePageFeedback } from '@/core/feedback/usePageFeedback'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'
import { MCP_OAUTH_FLOW_TTL_MS, type McpServerInfo } from '@mobi/shared'
import { mcpAuthorizeWorkspaceId, useMcpAuthorize, useMcpClearAuth, useMcpLoginPasteback, useMcpLoginStart, useMcpOAuthFlow } from '@/core/data/hooks/queries/useMcp'
import { queryKeys } from '@/core/lib/queryKeys'
import { statusKey } from './mcpView'

export const MCP_AUTHORIZE_POLL_MS = 3_000
export const MCP_AUTHORIZE_TIMEOUT_MS = MCP_OAUTH_FLOW_TTL_MS + 30_000

interface Target {
    server: McpServerInfo
    viewId: string
}

type Stage =
    | { phase: 'starting-d' | 'starting-c' }
    | { phase: 'waiting-d'; flowId: string; url: string; manual: boolean; deadline: number }
    | { phase: 'waiting-c' | 'submitting-c'; flowId: string; url: string }
    | { phase: 'failed-start-c' | 'failed-submit-c'; error: unknown }

type Attempt = Target & Stage & { controller: AbortController; feedback: FeedbackSender }

export interface McpLoginSessionView {
    server: McpServerInfo
    /** D 手动开原链接无需回填；未标注时为 C。 */
    mode?: 'open-link' | 'pasteback'
    flowId?: string
    loginUrl: string | null
    starting: boolean
    startError: unknown
    submitting: boolean
    pastebackError: unknown
    retry?: () => void
}

export interface McpClearAuthSessionView {
    server: McpServerInfo
    pending: boolean
    error: unknown
}

export interface McpAuthorizeSession {
    start: (server: McpServerInfo, viewId: string) => Promise<void>
    submitPasteback: (callbackUrl: string) => Promise<void>
    dismissLogin: () => void
    requestClearAuth: (server: McpServerInfo, viewId: string) => void
    confirmClearAuth: () => Promise<void>
    dismissClearAuth: () => void
    pendingKey: string | null
    startingKey: string | null
    login: McpLoginSessionView | null
    clearAuth: McpClearAuthSessionView | null
}

/** 弹窗失败只改变打开方式，不改变 OAuth 通道或链接。 */
function openAuthorizationUrl(url: string): boolean {
    try {
        const win = window.open(url, '_blank')
        if (!win) return false
        win.opener = null
        return true
    } catch {
        return false
    }
}

export function useMcpAuthorizeSession(): McpAuthorizeSession {
    const feedback = usePageFeedback()
    const { t } = useTranslation()
    const queryClient = useQueryClient()
    const authorizeMutation = useMcpAuthorize()
    const loginStartMutation = useMcpLoginStart()
    const pastebackMutation = useMcpLoginPasteback()
    const clearAuthMutation = useMcpClearAuth()
    const { getStatus, cancel } = useMcpOAuthFlow()
    const latest = useRef<Attempt | null>(null)
    const [attempt, setAttempt] = useState<Attempt | null>(null)
    const [clearTarget, setClearTarget] = useState<Target | null>(null)

    // ref 不是第二份业务状态：同一快照同时给异步守卫和渲染，防止旧请求在新渲染前落定。
    function update(next: Attempt | null) {
        latest.current = next
        setAttempt(next)
    }

    function dismissLogin() {
        const previous = latest.current
        if (!previous) return
        update(null)
        previous.controller.abort()
        if ('flowId' in previous) void cancel(previous.flowId).catch(() => {})
    }

    useEffect(() => () => {
        const previous = latest.current
        if (!previous) return
        latest.current = null
        previous.controller.abort()
        if ('flowId' in previous) void cancel(previous.flowId).catch(() => {})
    }, [cancel])

    function newAttempt(target: Target, phase: 'starting-c' | 'starting-d'): Attempt {
        dismissLogin()
        const next = { server: target.server, viewId: target.viewId, phase, controller: new AbortController(), feedback }
        update(next)
        return next
    }

    async function launchCli(target: Target): Promise<void> {
        const waiting = newAttempt(target, 'starting-c')
        try {
            const response = await loginStartMutation.mutateAsync({
                name: target.server.name,
                workspaceId: mcpAuthorizeWorkspaceId(target.server, target.viewId),
                signal: waiting.controller.signal,
            })
            if (latest.current !== waiting) {
                void cancel(response.flowId).catch(() => {})
                return
            }
            update({ ...waiting, phase: 'waiting-c', flowId: response.flowId, url: response.loginUrl })
        } catch (error) {
            if (latest.current === waiting) update({ ...waiting, phase: 'failed-start-c', error })
        }
    }

    async function start(server: McpServerInfo, viewId: string): Promise<void> {
        const target = { server, viewId }
        const waiting = newAttempt(target, 'starting-d')
        try {
            const response = await authorizeMutation.mutateAsync({ name: server.name, workspaceId: mcpAuthorizeWorkspaceId(server, viewId), signal: waiting.controller.signal })
            if (latest.current !== waiting) {
                void cancel(response.flowId).catch(() => {})
                return
            }
            const opened = openAuthorizationUrl(response.authUrl)
            update({ ...waiting, phase: 'waiting-d', flowId: response.flowId, url: response.authUrl, manual: !opened, deadline: Date.now() + MCP_AUTHORIZE_TIMEOUT_MS })
        } catch {
            if (latest.current === waiting) void launchCli(target)
        }
    }

    async function submitPasteback(callbackUrl: string): Promise<void> {
        const previous = latest.current
        if (previous?.phase !== 'waiting-c') return
        const submitting = { ...previous, phase: 'submitting-c' } as const
        update(submitting)
        try {
            await pastebackMutation.mutateAsync({
                name: previous.server.name, flowId: previous.flowId, callbackUrl,
                workspaceId: mcpAuthorizeWorkspaceId(previous.server, previous.viewId),
                viewId: previous.viewId, signal: submitting.controller.signal,
            })
            if (latest.current !== submitting) return
            update(null)
            previous.feedback.success(t('settings.mcp.login.toastDone'))
        } catch (error) {
            if (latest.current !== submitting) return
            // 失败的回填可能已经消费；不再保留旧链接，也不允许再次提交旧码。
            void cancel(previous.flowId).catch(() => {})
            update({
                server: previous.server, viewId: previous.viewId, controller: previous.controller,
                feedback: previous.feedback, phase: 'failed-submit-c', error,
            })
        }
    }

    const dFlow = attempt?.phase === 'waiting-d' ? attempt : null
    useEffect(() => {
        if (!dFlow) return
        const observer = new AbortController()
        let timer: ReturnType<typeof setTimeout> | undefined
        const timeout = setTimeout(() => {
            if (latest.current !== dFlow) return
            observer.abort()
            update(null)
            void cancel(dFlow.flowId).catch(() => {})
            dFlow.feedback.warning(t('settings.mcp.authorizeTimeout', { name: dFlow.server.name }))
        }, Math.max(0, dFlow.deadline - Date.now()))
        async function poll(flow: NonNullable<typeof dFlow>) {
            try {
                const status = await getStatus(flow.flowId, observer.signal)
                if (latest.current !== flow || observer.signal.aborted) return
                if (status !== 'pending') {
                    update(null)
                    if (status === 'success') {
                        void queryClient.invalidateQueries({ queryKey: queryKeys.mcpStatus(flow.viewId) })
                        const workspaceId = mcpAuthorizeWorkspaceId(flow.server, flow.viewId)
                        if (!workspaceId && flow.viewId !== 'global') {
                            void queryClient.invalidateQueries({ queryKey: queryKeys.mcpStatus('global') })
                        }
                        flow.feedback.success(t('settings.mcp.authorizeSuccess', { name: flow.server.name }))
                    } else {
                        const key = status === 'expired' ? 'authorizeTimeout' : status === 'cancelled' ? 'authorizeCancelled' : 'authorizeFailed'
                        flow.feedback.warning(t(`settings.mcp.${key}`, { name: flow.server.name }))
                    }
                    return
                }
            } catch { /* 临时网络错误并不等于授权失败；总截止时间仍生效。 */ }
            if (!observer.signal.aborted && latest.current === flow) timer = setTimeout(() => { void poll(flow) }, MCP_AUTHORIZE_POLL_MS)
        }
        void poll(dFlow)
        return () => {
            observer.abort()
            clearTimeout(timer)
            clearTimeout(timeout)
        }
    }, [dFlow, getStatus, cancel, queryClient, t])

    async function confirmClearAuth() {
        if (!clearTarget) return
        try {
            await clearAuthMutation.mutateAsync({ name: clearTarget.server.name, viewId: clearTarget.viewId })
            feedback.success(t('settings.mcp.clearAuth.toastCleared'))
            setClearTarget(null)
        } catch { /* 弹窗显示错误；允许重新清除。 */ }
    }

    const login: McpLoginSessionView | null = attempt && attempt.phase !== 'starting-d' && (attempt.phase !== 'waiting-d' || attempt.manual) ? {
        server: attempt.server,
        mode: attempt.phase === 'waiting-d' ? 'open-link' : 'pasteback',
        flowId: 'flowId' in attempt ? attempt.flowId : undefined,
        loginUrl: 'url' in attempt ? attempt.url : null,
        starting: attempt.phase === 'starting-c',
        startError: attempt.phase === 'failed-start-c' ? attempt.error : null,
        submitting: attempt.phase === 'submitting-c',
        pastebackError: attempt.phase === 'failed-submit-c' ? attempt.error : null,
        retry: attempt.phase === 'failed-start-c' || attempt.phase === 'failed-submit-c' ? () => { void launchCli(attempt) } : undefined,
    } : null

    return {
        start, submitPasteback, dismissLogin, confirmClearAuth, login,
        requestClearAuth: (server, viewId) => setClearTarget({ server, viewId }),
        dismissClearAuth: () => setClearTarget(null),
        pendingKey: dFlow ? statusKey(dFlow.server.scope, dFlow.server.name) : null,
        startingKey: attempt?.phase === 'starting-d' ? statusKey(attempt.server.scope, attempt.server.name) : null,
        clearAuth: clearTarget && { server: clearTarget.server, pending: clearAuthMutation.isPending, error: clearAuthMutation.error },
    }
}
