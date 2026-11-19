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
 * MCP 手动授权弹窗（mcp-mgmt 票 08，方案 C 兜底）：`claude mcp login --no-browser`
 * 包装的 paste-back 通路。两步走——①打开 daemon 返回的授权链接完成 IdP 登录；
 * ②把浏览器最终跳转的完整回调地址粘贴回来提交（daemon 写进 CLI stdin，CLI 原生
 * paste-back 语义完成 token 换取）。方案 D 发起失败（SDK 控制请求失败）时由
 * McpSection 自动降级打开本弹窗；发起失败 / 回填失败就地展示 daemon 文案可重试。
 */
import { useEffect, useState } from 'react'
import { App, theme as antTheme } from 'antd'
import { useTranslation } from 'react-i18next'
import styled from '@emotion/styled'
import type { McpServerInfo } from '@mobi/shared'
import { extractHttpDetail } from '@mobi/shared'
import { mcpAuthorizeWorkspaceId, useMcpLoginPasteback, useMcpLoginStart } from '@/core/data/hooks/queries/useMcp'
import { AdaptiveDialog } from '@/ui/base/interactive/adaptiveDialog/AdaptiveDialog'
import { Button } from '@/ui/base/interactive/button/Button'
import { Input } from '@/ui/base/interactive/input/Input'

const { useToken } = antTheme
type Token = ReturnType<typeof useToken>['token']

const FieldStack = styled.div`
    display: flex;
    flex-direction: column;
    gap: 12px;
`

const StepLabel = styled.div<{ $token: Token }>`
    font-size: 12px;
    line-height: 1.6;
    color: ${p => p.$token.colorTextTertiary};
`

/** 授权链接行：可点原文（新窗口）——移动端长按也能复制 */
const UrlLine = styled.a<{ $token: Token }>`
    font-size: 12px;
    line-height: 1.5;
    color: ${p => p.$token.colorLink};
    overflow-wrap: anywhere;
`

const ErrorText = styled.div<{ $token: Token }>`
    font-size: 12px;
    line-height: 1.5;
    color: ${p => p.$token.colorError};
    overflow-wrap: anywhere;
`

export interface McpLoginDialogProps {
    open: boolean
    onClose: () => void
    /** 授权目标（名字 + scope 决定发起视角） */
    server: McpServerInfo | null
    /** 发起视角 id（MCP_SCOPE_GLOBAL = global；workspaceId 落所在 workspace cwd） */
    viewId: string
}

export function McpLoginDialog({ open, onClose, server, viewId }: McpLoginDialogProps) {
    const { token } = useToken()
    const { t } = useTranslation()
    const { message } = App.useApp()
    const loginStartMutation = useMcpLoginStart()
    const pastebackMutation = useMcpLoginPasteback(viewId)
    // mutate 是 react-query 文档承诺的稳定引用：发起放 effect 依赖不致每渲染重跑
    // （mutateAsync 每渲染新引用，进依赖会无限重发起）；提交走 mutateAsync 是事件
    // 驱动，无稳定性诉求
    const { mutate: startLogin } = loginStartMutation
    const { mutateAsync: submitPasteback, isPending: submitting } = pastebackMutation

    /** daemon 返回的授权 URL（方案 C 第一步） */
    const [loginUrl, setLoginUrl] = useState<string | null>(null)
    /** 发起失败的原始错误（展示时才翻译/提取详情——effect 不依赖 t，语言切换不会重发起） */
    const [startError, setStartError] = useState<unknown>(null)
    const [callbackUrl, setCallbackUrl] = useState('')
    const [pastebackError, setPastebackError] = useState<unknown>(null)

    // 打开即发起：方案 C 的授权 URL 由 daemon spawn CLI 取回（秒级），失败就地可重试提示。
    // 依赖只收稳定引用（startLogin 是 react-query 承诺稳定的 mutate 版）——错误态存原始值、
    // 文案在渲染期翻译，避免 t 进依赖（t 引用随 i18n 实例变化会致 effect 重跑、重复发起）
    useEffect(() => {
        if (!open || !server) return
        setLoginUrl(null)
        setStartError(null)
        setPastebackError(null)
        setCallbackUrl('')
        startLogin(
            { name: server.name, workspaceId: mcpAuthorizeWorkspaceId(server, viewId) },
            {
                onSuccess: data => setLoginUrl(data.loginUrl),
                onError: error => setStartError(error),
            },
        )
    }, [open, server, viewId, startLogin])

    const handleSubmit = async () => {
        if (!server || callbackUrl.trim().length === 0) return
        setPastebackError(null)
        try {
            await submitPasteback({ name: server.name, callbackUrl: callbackUrl.trim(), workspaceId: mcpAuthorizeWorkspaceId(server, viewId) })
            message.success(t('settings.mcp.login.toastDone'))
            onClose()
        } catch (error) {
            setPastebackError(error)
        }
    }

    const starting = loginStartMutation.isPending

    return (
        <AdaptiveDialog
            open={open && server !== null}
            onOpenChange={next => { if (!next && !starting && !submitting) onClose() }}
            title={t('settings.mcp.login.title')}
            width={520}
            body={(
                <FieldStack>
                    <StepLabel $token={token}>{t('settings.mcp.login.fallbackHint')}</StepLabel>
                    <StepLabel $token={token}>{t('settings.mcp.login.step1')}</StepLabel>
                    {starting && <StepLabel $token={token}>{t('settings.mcp.login.starting')}</StepLabel>}
                    {loginUrl && (
                        <UrlLine
                            $token={token}
                            href={loginUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            data-testid="mcp-login-url"
                        >
                            {loginUrl}
                        </UrlLine>
                    )}
                    {startError !== null && (
                        <ErrorText $token={token}>
                            {extractHttpDetail(startError) ?? t('settings.mcp.login.startFailed')}
                        </ErrorText>
                    )}
                    <StepLabel $token={token}>{t('settings.mcp.login.step2')}</StepLabel>
                    <Input
                        value={callbackUrl}
                        onChange={e => setCallbackUrl(e.target.value)}
                        placeholder={t('settings.mcp.login.pastePlaceholder')}
                        aria-label={t('settings.mcp.login.step2')}
                        disabled={loginUrl === null || submitting}
                        data-testid="mcp-login-paste"
                    />
                    {pastebackError !== null && (
                        <ErrorText $token={token}>
                            {extractHttpDetail(pastebackError) ?? t('settings.mcp.login.pasteFailed')}
                        </ErrorText>
                    )}
                </FieldStack>
            )}
            footer={(
                <>
                    <Button variant="secondary" disabled={starting || submitting} onClick={onClose}>
                        {t('common.cancel')}
                    </Button>
                    <Button
                        variant="primary"
                        loading={submitting}
                        disabled={loginUrl === null || callbackUrl.trim().length === 0}
                        onClick={() => { void handleSubmit() }}
                        data-testid="mcp-login-submit"
                    >
                        {t('settings.mcp.login.submit')}
                    </Button>
                </>
            )}
        />
    )
}
