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
 * MCP server 删除确认弹窗（mcp-mgmt 票 05）：AdaptiveDialog 壳的危险操作确认。
 * 远程 server（http/sse/ws）附带 logout 提示——CLI remove 只清本地配置与已存 token，
 * 不代授权服务器侧吊销，用户须先 `claude mcp logout`（spec 决策 4，文档实锤）；
 * stdio 本机进程无此语义，不附。失败透传 daemon 文案就地展示，弹窗不关可重试。
 * 写目标恒 user scope（入口只在个人 tab；项目 tab 写入口归后续票）。
 */
import { useState } from 'react'
import { theme as antTheme } from 'antd'
import { usePageFeedback } from '@/core/feedback/usePageFeedback'
import { useTranslation } from 'react-i18next'
import styled from '@emotion/styled'
import type { McpServerInfo } from '@mobi/shared'
import { extractHttpDetail, mcpWriteTarget } from '@mobi/shared'
import { useMcpRemove } from '@/core/data/hooks/queries/useMcp'
import { AdaptiveDialog } from '@/ui/base/interactive/adaptiveDialog/AdaptiveDialog'
import { Button } from '@/ui/base/interactive/button/Button'
import { isRemoteTransport } from './mcpFormModel'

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

/** logout 提示（远程 server 专属）：弱化但可读，`claude mcp logout` 原文保留 */
const LogoutHint = styled.div<{ $token: Token }>`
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

export interface McpServerDeleteDialogProps {
    open: boolean
    onClose: () => void
    /** 删除目标（名字 + 传输类型决定提示形态） */
    server: McpServerInfo | null
    /** 写后缓存直写的视角 id（个人 tab 恒 MCP_SCOPE_GLOBAL） */
    viewId: string
}

export function McpServerDeleteDialog({ open, onClose, server, viewId }: McpServerDeleteDialogProps) {
    const feedback = usePageFeedback()
    const { token } = useToken()
    const { t } = useTranslation()
    const removeMutation = useMcpRemove()
    /** daemon 400/502 透传（CLI stderr 原文） */
    const [submitError, setSubmitError] = useState<string | null>(null)

    const isPending = removeMutation.isPending

    const handleConfirm = async () => {
        if (!server) return
        setSubmitError(null)
        try {
            // scope/视角策略经 mcpWriteTarget 单源投影
            const target = mcpWriteTarget(server, viewId)
            await removeMutation.mutateAsync({ name: server.name, request: { scope: target.scope, workspaceId: target.workspaceId }, viewId: target.cacheViewId })
            feedback.success(t('settings.mcp.toastDeleted'))
            onClose()
        } catch (error) {
            setSubmitError(extractHttpDetail(error) ?? t('settings.mcp.toastFailed'))
        }
    }

    const remote = server ? isRemoteTransport(server.transport) : false

    return (
        <AdaptiveDialog
            open={open && server !== null}
            onOpenChange={next => { if (!next && !isPending) onClose() }}
            title={t('settings.mcp.delete.title')}
            width={440}
            body={(
                <FieldStack>
                    <ConfirmText $token={token}>
                        {server ? t('settings.mcp.delete.confirm', { name: server.name }) : ''}
                    </ConfirmText>
                    {/* 远程 server 专属：CLI 不代吊销，须先 logout 再删（stdio 不附） */}
                    {remote && <LogoutHint $token={token}>{t('settings.mcp.delete.logoutHint')}</LogoutHint>}
                    {submitError && <ErrorText $token={token}>{submitError}</ErrorText>}
                </FieldStack>
            )}
            footer={(
                <>
                    <Button variant="secondary" disabled={isPending} onClick={onClose}>
                        {t('common.cancel')}
                    </Button>
                    <Button variant="danger" loading={isPending} onClick={handleConfirm} data-testid="mcp-delete-confirm">
                        {t('settings.mcp.delete.confirmBtn')}
                    </Button>
                </>
            )}
        />
    )
}
