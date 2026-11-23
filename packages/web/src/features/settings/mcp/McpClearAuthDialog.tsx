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
 * 走 daemon `mcpClearAuth`（SDK 控制面 API，幂等）。入口只在个人 tab 远程 server 行
 * （stdio 本机进程无 OAuth 语义）。
 *
 * 纯呈现（架构深化二轮候选 1）：请求 / 失效 / 视角锚定全部归授权会话 module
 * （useMcpAuthorizeSession），本组件只把 session 呈现态画出来、把用户意图（确认 /
 * 关闭）回调给 module。
 */
import { theme as antTheme } from 'antd'
import { useTranslation } from 'react-i18next'
import styled from '@emotion/styled'
import { extractHttpDetail } from '@mobi/shared'
import { AdaptiveDialog } from '@/ui/base/interactive/adaptiveDialog/AdaptiveDialog'
import { Button } from '@/ui/base/interactive/button/Button'
import type { McpClearAuthSessionView } from './useMcpAuthorizeSession'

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
    /** 会话呈现态（null = 关闭；由授权会话 module 驱动） */
    session: McpClearAuthSessionView | null
    /** 确认意图（授权会话 module 处理：成功关弹窗，失败落 session.error） */
    onConfirm: () => void
    onClose: () => void
}

export function McpClearAuthDialog({ session, onConfirm, onClose }: McpClearAuthDialogProps) {
    const { token } = useToken()
    const { t } = useTranslation()

    if (!session) return null
    const { server, pending, error } = session

    return (
        <AdaptiveDialog
            open
            onOpenChange={next => { if (!next && !pending) onClose() }}
            title={t('settings.mcp.clearAuth.title')}
            width={440}
            body={(
                <FieldStack>
                    <ConfirmText $token={token}>{t('settings.mcp.clearAuth.confirm', { name: server.name })}</ConfirmText>
                    <HintText $token={token}>{t('settings.mcp.clearAuth.hint')}</HintText>
                    {error !== null && error !== undefined && (
                        <ErrorText $token={token}>
                            {extractHttpDetail(error) ?? t('settings.mcp.clearAuth.toastFailed')}
                        </ErrorText>
                    )}
                </FieldStack>
            )}
            footer={(
                <>
                    <Button variant="secondary" disabled={pending} onClick={onClose}>
                        {t('common.cancel')}
                    </Button>
                    <Button variant="danger" loading={pending} onClick={onConfirm} data-testid="mcp-clear-auth-confirm">
                        {t('settings.mcp.clearAuth.confirmBtn')}
                    </Button>
                </>
            )}
        />
    )
}
