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
 * 包装的 paste-back 通路，两步走——①打开 daemon 返回的授权链接完成 IdP 登录；②把
 * 浏览器最终跳转的完整回调地址粘贴回来提交（daemon 写进 CLI stdin，CLI 原生
 * paste-back 语义完成 token 换取）。
 *
 * 纯呈现（架构深化二轮候选 1）：发起 / 提交 / 失效 / 视角锚定全部归授权会话 module
 * （useMcpAuthorizeSession），本组件只把 session 呈现态画出来、把用户意图（提交 /
 * 关闭）回调给 module。
 */
import { useState } from 'react'
import { theme as antTheme } from 'antd'
import { useTranslation } from 'react-i18next'
import styled from '@emotion/styled'
import { extractHttpDetail } from '@mobi/shared'
import { AdaptiveDialog } from '@/ui/base/interactive/adaptiveDialog/AdaptiveDialog'
import { Button } from '@/ui/base/interactive/button/Button'
import { Input } from '@/ui/base/interactive/input/Input'
import type { McpLoginSessionView } from './useMcpAuthorizeSession'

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
    /** 会话呈现态（null = 关闭；由授权会话 module 驱动） */
    session: McpLoginSessionView | null
    /** pasteback 提交意图（授权会话 module 处理：成功关弹窗，失败落 session.pastebackError） */
    onSubmit: (callbackUrl: string) => void
    onClose: () => void
}

export function McpLoginDialog({ session, onSubmit, onClose }: McpLoginDialogProps) {
    const { token } = useToken()
    const { t } = useTranslation()
    const [draft, setDraft] = useState<{ flowId?: string; value: string } | null>(null)

    if (!session) return null
    const { mode, flowId, loginUrl, starting, startError, submitting, pastebackError, retry } = session
    const openLinkOnly = mode === 'open-link'
    const callbackUrl = draft && draft.flowId === flowId ? draft.value : ''

    const handleSubmit = () => {
        if (callbackUrl.trim().length === 0) return
        onSubmit(callbackUrl.trim())
    }

    return (
        <AdaptiveDialog
            open
            onOpenChange={next => { if (!next) onClose() }}
            title={t(openLinkOnly ? 'settings.mcp.login.openLinkTitle' : 'settings.mcp.login.title')}
            width={520}
            body={(
                <FieldStack>
                    <StepLabel $token={token}>{t(openLinkOnly ? 'settings.mcp.login.openLinkHint' : 'settings.mcp.login.fallbackHint')}</StepLabel>
                    {!openLinkOnly && <StepLabel $token={token}>{t('settings.mcp.login.step1')}</StepLabel>}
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
                    {startError !== null && startError !== undefined && (
                        <ErrorText $token={token}>
                            {extractHttpDetail(startError) ?? t('settings.mcp.login.startFailed')}
                        </ErrorText>
                    )}
                    {!openLinkOnly && !retry && <>
                        <StepLabel $token={token}>{t('settings.mcp.login.step2')}</StepLabel>
                        <Input
                            value={callbackUrl}
                            onChange={e => setDraft({ flowId, value: e.target.value })}
                            placeholder={t('settings.mcp.login.pastePlaceholder')}
                            aria-label={t('settings.mcp.login.step2')}
                            disabled={loginUrl === null || submitting}
                            data-testid="mcp-login-paste"
                        />
                    </>}
                    {pastebackError !== null && pastebackError !== undefined && (
                        <ErrorText $token={token}>
                            {extractHttpDetail(pastebackError) ?? t('settings.mcp.login.pasteFailed')}
                        </ErrorText>
                    )}
                </FieldStack>
            )}
            footer={(
                <>
                    <Button variant="secondary" onClick={onClose}>
                        {t('common.cancel')}
                    </Button>
                    {retry ? <Button variant="primary" onClick={retry}>{t('settings.mcp.login.retry')}</Button> : !openLinkOnly && (
                        <Button
                            variant="primary"
                            loading={submitting}
                            disabled={loginUrl === null || callbackUrl.trim().length === 0}
                            onClick={handleSubmit}
                            data-testid="mcp-login-submit"
                        >
                            {t('settings.mcp.login.submit')}
                        </Button>
                    )}
                </>
            )}
        />
    )
}
