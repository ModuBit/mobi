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
 * MCP 清除授权确认弹窗（mcp-mgmt 票 08）：AdaptiveDialog 壳的 logout 语义确认——
 * 走 daemon `mcpClearAuth`（SDK 控制面 API，幂等），成功后 daemon 触发状态重拨、
 * 前端失效拨测缓存取回翻转后的状态。失败透传 daemon 文案就地展示，弹窗不关可重试。
 * 入口只在个人 tab 远程 server 行（stdio 本机进程无 OAuth 语义）。
 */
import { useState } from 'react'
import { App, theme as antTheme } from 'antd'
import { useTranslation } from 'react-i18next'
import styled from '@emotion/styled'
import type { McpServerInfo } from '@mobi/shared'
import { extractHttpDetail } from '@mobi/shared'
import { useMcpClearAuth } from '@/core/data/hooks/queries/useMcp'
import { AdaptiveDialog } from '@/ui/base/interactive/adaptiveDialog/AdaptiveDialog'
import { Button } from '@/ui/base/interactive/button/Button'

const { useToken } = antTheme
type Token = ReturnType<typeof useToken>['token']

const FieldStack = styled.div`
    display: flex;
    flex-direction: column;
    gap: 12px;
`

const ConfirmText = styled.div<{ $token: Token }>`
    font-size: 13px;
    line-height: 1.6;
    color: ${p => p.$token.colorText};
`

/** logout 语义提示：清除后需重新登录授权 */
const HintText = styled.div<{ $token: Token }>`
    font-size: 12px;
    line-height: 1.6;
    color: ${p => p.$token.colorTextTertiary};
    overflow-wrap: anywhere;
`

const ErrorText = styled.div<{ $token: Token }>`
    font-size: 12px;
    line-height: 1.5;
    color: ${p => p.$token.colorError};
    overflow-wrap: anywhere;
`

export interface McpClearAuthDialogProps {
    open: boolean
    onClose: () => void
    /** 清除目标 */
    server: McpServerInfo | null
    /** 清除后失效拨测缓存的视角 id */
    viewId: string
}

export function McpClearAuthDialog({ open, onClose, server, viewId }: McpClearAuthDialogProps) {
    const { token } = useToken()
    const { t } = useTranslation()
    const { message } = App.useApp()
    const clearAuthMutation = useMcpClearAuth(viewId)
    /** daemon 502 透传（CLI/SDK 错误原文） */
    const [submitError, setSubmitError] = useState<string | null>(null)

    const isPending = clearAuthMutation.isPending

    const handleConfirm = async () => {
        if (!server) return
        setSubmitError(null)
        try {
            await clearAuthMutation.mutateAsync(server.name)
            message.success(t('settings.mcp.clearAuth.toastCleared'))
            onClose()
        } catch (error) {
            setSubmitError(extractHttpDetail(error) ?? t('settings.mcp.clearAuth.toastFailed'))
        }
    }

    return (
        <AdaptiveDialog
            open={open && server !== null}
            onOpenChange={next => { if (!next && !isPending) onClose() }}
            title={t('settings.mcp.clearAuth.title')}
            width={440}
            body={(
                <FieldStack>
                    <ConfirmText $token={token}>
                        {server ? t('settings.mcp.clearAuth.confirm', { name: server.name }) : ''}
                    </ConfirmText>
                    <HintText $token={token}>{t('settings.mcp.clearAuth.hint')}</HintText>
                    {submitError && <ErrorText $token={token}>{submitError}</ErrorText>}
                </FieldStack>
            )}
            footer={(
                <>
                    <Button variant="secondary" disabled={isPending} onClick={onClose}>
                        {t('common.cancel')}
                    </Button>
                    <Button variant="danger" loading={isPending} onClick={handleConfirm} data-testid="mcp-clear-auth-confirm">
                        {t('settings.mcp.clearAuth.confirmBtn')}
                    </Button>
                </>
            )}
        />
    )
}
