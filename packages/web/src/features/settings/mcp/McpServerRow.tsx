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
 * MCP 列表行（mcp-mgmt 票 03 + 05 + 08）：ManageRow 槽位结构上的语义皮肤——scope /
 * transport / 冲突徽标 + 拨测状态徽标；needs-auth 行带「授权」钮（票 08 接通 OAuth
 * 发起链路，等待态转「授权中…」disabled）；个人 tab 远程行带「清除授权」入口（确认
 * 弹窗归调用方）。行点击展开/收起详情（内容归 McpServerDetail；可写行经 actions 槽
 * 注入编辑/删除入口——票 05，个人 tab 可写区由调用方传入）；系统行（mobi 注入名单）
 * 静态只读：职责说明作描述行展示，不可展开、无状态徽标、无任何操作。
 * data-mcp-name 供测试按行锚定（SkillRow 的 data-skill-name 同手势）。
 */
import type { ReactNode } from 'react'
import { theme as antTheme } from 'antd'
import { useTranslation } from 'react-i18next'
import styled from '@emotion/styled'
import type { McpServerInfo, McpStatusRow } from '@mobi/shared'
import { Button } from '@/ui/base/interactive/button/Button'
import { ManageRow, ManageRowTag } from '@/features/settings/blocks/ManageRow'
import { McpStatusBadge } from './McpStatusBadge'
import { McpServerDetail } from './McpServerDetail'
import { scopeTagKey } from './mcpView'

const { useToken } = antTheme
type Token = ReturnType<typeof useToken>['token']

/** 冲突徽标（警示档，与中性 ManageRowTag 区分） */
const ConflictTag = styled.span<{ $token: Token }>`
    font-size: 11px;
    line-height: 1;
    padding: 3px 7px;
    border-radius: var(--radius-square);
    white-space: nowrap;
    color: ${p => p.$token.colorWarning};
    background: ${p => p.$token.colorWarningBg};
`

/** 右槽容器：内交互（授权钮）不触发行点击展开（SkillRow 右槽同手势） */
const RightSlot = styled.div`
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
`

/** 详情操作区按钮组（票 05：编辑 / 删除） */
const ActionsGroup = styled.div`
    display: flex;
    align-items: center;
    gap: 8px;
`

export interface McpServerRowProps {
    server: McpServerInfo
    /** 本轮结果和上次结果分开；只有本轮状态能驱动授权操作。 */
    status?: McpStatusRow
    previousStatus?: McpStatusRow
    fallbackStatus?: McpStatusRow['status']
    /** 详情展开态（受控——展开集合归列表持有，搜索过滤/切 tab 时状态不漂移） */
    expanded: boolean
    onToggleExpand: () => void
    /** 写面入口（票 05）：仅个人 tab 可写行传入；缺省无操作区（详情保持只读） */
    onEdit?: () => void
    onDelete?: () => void
    /** OAuth 发起（票 08）：needs-auth 行专属；缺省不渲染授权钮 */
    onAuthorize?: () => void
    /** 发起后的等待态：钮转「授权中…」disabled（原页面轮询拨测直至翻转，归 section 编排） */
    authorizing?: boolean
    /** 清除授权入口（票 08）：个人 tab 远程行专属（logout 语义，确认弹窗归调用方） */
    onClearAuth?: () => void
    provider?: ReactNode
    pluginVariant?: ReactNode
    runtimeName?: string | null
    /** 仅插件行缺乏观测时补充说明；不把未知判成失败。 */
    unobserved?: boolean
}

export function McpServerRow({ server, status, previousStatus, fallbackStatus, expanded, onToggleExpand, onEdit, onDelete, onAuthorize, authorizing, onClearAuth, provider, pluginVariant, runtimeName, unobserved }: McpServerRowProps) {
    const { token } = useToken()
    const { t } = useTranslation()
    const historical = previousStatus && (!status || status.status === 'pending') ? previousStatus : undefined
    const displayed = historical ?? status
    const displayState = displayed?.status ?? fallbackStatus

    // 系统行（mobi 注入名单）：静态只读——职责说明即描述行，轻弱化表示不可管理
    if (server.scope === 'system' && !server.plugin) {
        return (
            <ManageRow
                name={server.name}
                description={server.description}
                opacity={0.75}
                data-mcp-name={server.name}
                data-mcp-system="true"
                badges={<ManageRowTag>{t(scopeTagKey(server.scope))}</ManageRowTag>}
            />
        )
    }

    return (
        <>
            <ManageRow
                name={server.plugin?.serverName ?? server.name}
                description={server.plugin ? t('settings.plugins.providedBy', { name: server.plugin.displayName }) : undefined}
                interactive
                data-glide-row=""
                data-mcp-name={server.name}
                role="button"
                tabIndex={0}
                aria-expanded={expanded}
                onClick={onToggleExpand}
                onKeyDown={e => {
                    // 只接管「行自身」获焦时的 Enter/Space：焦点在右槽授权钮等交互后代上时
                    // 事件属于它们（行级再拦会吞掉按钮的键盘操作）
                    if (e.target !== e.currentTarget) return
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        onToggleExpand()
                    }
                }}
                supporting={pluginVariant}
                badges={
                    <>
                        {!server.plugin && <ManageRowTag>{t(scopeTagKey(server.scope))}</ManageRowTag>}
                        <ManageRowTag>{server.transport}</ManageRowTag>
                        {server.plugin?.enabled === null && <ManageRowTag>{t('settings.plugins.intent.unknown')}</ManageRowTag>}
                        {historical && <ManageRowTag>{t('settings.mcp.status.previousResult')}</ManageRowTag>}
                        {unobserved && <ManageRowTag>{t('settings.mcp.status.unobserved')}</ManageRowTag>}
                        {server.conflictScopes.length > 0 && (
                            <ConflictTag $token={token}>{t('settings.mcp.conflict')}</ConflictTag>
                        )}
                    </>
                }
                right={
                    <RightSlot onClick={e => e.stopPropagation()} role="presentation">
                        {displayState && <McpStatusBadge status={displayState} error={displayed?.error} />}
                        {/* 授权钮（票 08）：needs-auth 行专属；等待态转「授权中…」disabled */}
                        {status?.status === 'needs-auth' && onAuthorize && (
                            <Button
                                variant="secondary"
                                size="sm"
                                disabled={authorizing}
                                onClick={onAuthorize}
                                title={t('settings.mcp.authorizeHint')}
                                data-testid="mcp-row-authorize"
                            >
                                {authorizing ? t('settings.mcp.authorizing') : t('settings.mcp.authorize')}
                            </Button>
                        )}
                        {/* 清除授权入口（票 08）：个人 tab 远程行专属（logout 语义） */}
                        {onClearAuth && (
                            <Button
                                variant="ghost"
                                size="sm"
                                onClick={onClearAuth}
                                title={t('settings.mcp.clearAuth.hint')}
                                data-testid="mcp-row-clear-auth"
                            >
                                {t('settings.mcp.clearAuth.action')}
                            </Button>
                        )}
                    </RightSlot>
                }
            />
            {expanded && (
                <McpServerDetail
                    server={server}
                    status={displayed}
                    provider={provider}
                    runtimeName={runtimeName}
                    actions={onEdit || onDelete ? (
                        <ActionsGroup>
                            {onEdit && (
                                <Button variant="secondary" size="sm" onClick={onEdit} data-testid="mcp-row-edit">
                                    {t('settings.mcp.actionEdit')}
                                </Button>
                            )}
                            {onDelete && (
                                <Button variant="ghost" danger size="sm" onClick={onDelete} data-testid="mcp-row-delete">
                                    {t('settings.mcp.actionDelete')}
                                </Button>
                            )}
                        </ActionsGroup>
                    ) : undefined}
                />
            )}
        </>
    )
}
