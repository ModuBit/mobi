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
 * MCP 行详情（mcp-mgmt 票 03）：行内展开的只读回显——失败原因 / 批准态（只读，
 * v1 引导终端 claude，#133 落地后换对话内批准卡）/ 同名冲突与实际生效 / 配置原样
 * （`${VAR}` 不展开）/ 工具清单及描述（来自拨测）/ 安全提示一句话。
 * 操作区由票 05 经 actions 槽注入（仅个人 tab 可写行；系统行不可展开无此段）。
 * 批准流归 #133，授权发起归票 08。
 * 各段「有才显示」：无失败原因 / 无批准态 / 无冲突 / 空配置 / 拨测未出工具时整段隐藏。
 */
import type { ReactNode } from 'react'
import { theme as antTheme } from 'antd'
import { useTranslation } from 'react-i18next'
import styled from '@emotion/styled'
import type { McpServerInfo, McpStatusRow } from '@mobi/shared'
import { approvalLabelKey, configEchoRows, securityHintKey, scopeTagKey } from './mcpView'

const { useToken } = antTheme
type Token = ReturnType<typeof useToken>['token']

/** 详情面板：淡底 + 行内衬对齐（列表行 10px 16px 的纵向外延），整块读作该行的展开区 */
const Panel = styled.div<{ $token: Token }>`
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 12px 16px;
    background: ${p => p.$token.colorFillQuaternary};
`

/** 分段小标题（SkillDetailSheet SectionTitle 同款语义） */
const SectionLabel = styled.div<{ $token: Token }>`
    font-size: 12px;
    font-weight: 500;
    color: ${p => p.$token.colorTextTertiary};
`

/** 分段：标题 + 内容纵向排布 */
const Section = styled.div`
    display: flex;
    flex-direction: column;
    gap: 6px;
`

/** 失败原因（拨测透传原文，红档弱化不闪烁） */
const ErrorText = styled.div<{ $token: Token }>`
    font-size: 12px;
    line-height: 1.5;
    color: ${p => p.$token.colorError};
    overflow-wrap: anywhere;
`

/** 同名冲突提示（警示档） */
const ConflictText = styled.div<{ $token: Token }>`
    font-size: 12px;
    line-height: 1.5;
    color: ${p => p.$token.colorWarning};
`

/** 弱化说明行（批准引导 / 空工具 / 安全提示共用） */
const HintText = styled.div<{ $token: Token }>`
    font-size: 12px;
    line-height: 1.5;
    color: ${p => p.$token.colorTextTertiary};
`

/** 批准态行：⏸ 前缀只在待批准时出现（票面约定），文字带批准档警示/成功色 */
const ApprovalText = styled.span<{ $token: Token; $warn: boolean }>`
    font-size: 12px;
    color: ${p => (p.$warn ? p.$token.colorWarning : p.$token.colorSuccess)};
`

/** 配置回显键值行（SkillDetailSheet MetaRow 同款：左灰右深 + 发丝线） */
const ConfigRow = styled.div<{ $token: Token }>`
    display: flex;
    justify-content: space-between;
    gap: 12px;
    font-size: 12px;
    padding: 5px 0;
    border-bottom: 1px solid ${p => p.$token.colorBorderSecondary};

    &:last-child { border-bottom: none; }
`

const ConfigKey = styled.span<{ $token: Token }>`
    color: ${p => p.$token.colorTextTertiary};
    flex-shrink: 0;
`

const ConfigValue = styled.span<{ $token: Token }>`
    color: ${p => p.$token.colorText};
    text-align: right;
    /* 命令 / URL / 变量引用（dollar 花括号写法）按原文断行（值可能是长 args 数组 JSON） */
    font-family: var(--font-mono, monospace);
    overflow-wrap: anywhere;
    word-break: break-all;
`

/** 工具行：名 + 描述两行 */
const ToolItem = styled.div`
    display: flex;
    flex-direction: column;
    gap: 2px;
`

const ToolName = styled.div<{ $token: Token }>`
    font-size: 13px;
    font-weight: 500;
    color: ${p => p.$token.colorText};
    overflow-wrap: anywhere;
`

const ToolDesc = styled.div<{ $token: Token }>`
    font-size: 12px;
    line-height: 1.5;
    color: ${p => p.$token.colorTextTertiary};
    overflow-wrap: anywhere;
`

// 跳过原因是排错所需的信息，不降成普通描述的次要色阶。
const SkippedToolsLabel = styled(SectionLabel)`
    color: ${p => p.$token.colorTextSecondary};
`

const SkippedToolReason = styled(ToolDesc)`
    color: ${p => p.$token.colorTextSecondary};
`

/** 操作区（actions 槽）：按钮横排，收在详情末尾 */
const ActionsRow = styled.div`
    display: flex;
    align-items: center;
    gap: 8px;
`

export interface McpServerDetailProps {
    server: McpServerInfo
    /** 拨测结果（缺 = 拨测未出该行结果：失败原因与工具两段不渲染） */
    status?: McpStatusRow
    /** 写面操作区（票 05 经行注入：编辑 / 删除；可写行才传） */
    actions?: ReactNode
    provider?: ReactNode
    runtimeName?: string | null
}

export function McpServerDetail({ server, status, actions, provider, runtimeName }: McpServerDetailProps) {
    const { token } = useToken()
    const { t } = useTranslation()

    const configRows = configEchoRows(server.config)
    const tools = status?.status === 'connected' ? status.tools : undefined
    const skippedTools = status?.status === 'connected' ? status.skippedTools : undefined
    const pendingApproval = server.approval === 'pending' || server.approval === 'rejected'

    return (
        <Panel $token={token} data-testid="mcp-server-detail">
            {server.plugin && (
                <Section>
                    <SectionLabel $token={token}>{t('settings.mcp.detail.runtimeName')}</SectionLabel>
                    <ConfigValue as="code" $token={token} style={{ textAlign: 'start' }}>{runtimeName ?? t('settings.plugins.invocationUnknown')}</ConfigValue>
                    <HintText $token={token}>{t('settings.mcp.pluginReadOnly')}</HintText>
                    {provider}
                </Section>
            )}
            {status?.error && (
                <Section>
                    <SectionLabel $token={token}>{t('settings.mcp.detail.error')}</SectionLabel>
                    <ErrorText $token={token}>{status.error}</ErrorText>
                </Section>
            )}

            {/* 批准态只读展示（仅 project scope 行有值）：⏸ 待批准 / 已批准 / 已拒绝；
                非已批准附终端 claude 引导（v1，#133 落地后换对话内批准卡） */}
            {server.approval && (
                <Section>
                    <SectionLabel $token={token}>{t('settings.mcp.detail.approval')}</SectionLabel>
                    <ApprovalText $token={token} $warn={pendingApproval}>
                        {server.approval === 'pending' && <span aria-hidden="true">⏸ </span>}
                        {t(approvalLabelKey(server.approval))}
                    </ApprovalText>
                    {server.approval !== 'approved' && (
                        <HintText $token={token}>{t('settings.mcp.approval.guide')}</HintText>
                    )}
                </Section>
            )}

            {/* 同名冲突：清单行的 scope 已是实际生效定义（daemon 按 local > project > user 归并），
                此处交代「还有哪几层也定义了它」 */}
            {server.conflictScopes.length > 0 && (
                <ConflictText $token={token}>
                    {t('settings.mcp.conflictDetail', {
                        effective: t(scopeTagKey(server.scope)),
                        others: server.conflictScopes.map(s => t(scopeTagKey(s))).join(' / '),
                    })}
                </ConflictText>
            )}

            {configRows.length > 0 && (
                <Section>
                    <SectionLabel $token={token}>{t('settings.mcp.detail.config')}</SectionLabel>
                    <div>
                        {configRows.map(row => (
                            <ConfigRow key={row.key} $token={token}>
                                <ConfigKey $token={token}>{row.key}</ConfigKey>
                                <ConfigValue $token={token}>{row.value}</ConfigValue>
                            </ConfigRow>
                        ))}
                    </div>
                </Section>
            )}

            {status?.status === 'connected' && (!skippedTools?.length || tools?.length !== 0) && (
                <Section>
                    <SectionLabel $token={token}>{t('settings.mcp.detail.tools')}</SectionLabel>
                    {!tools ? (
                        <HintText $token={token}>{t('settings.mcp.detail.toolsUnknown')}</HintText>
                    ) : tools.length > 0 ? (
                        tools.map(tool => (
                            <ToolItem key={tool.name}>
                                <ToolName $token={token}>{tool.name}</ToolName>
                                {tool.description && <ToolDesc $token={token}>{tool.description}</ToolDesc>}
                            </ToolItem>
                        ))
                    ) : (
                        <HintText $token={token}>{t('settings.mcp.detail.noTools')}</HintText>
                    )}
                </Section>
            )}

            {!!skippedTools?.length && (
                <Section>
                    <SkippedToolsLabel $token={token}>{t('settings.mcp.detail.skippedTools', { count: skippedTools.length })}</SkippedToolsLabel>
                    {skippedTools.map(tool => (
                        <ToolItem key={tool.name}>
                            <ToolName $token={token}>{tool.name}</ToolName>
                            <SkippedToolReason $token={token}>
                                {tool.reason === 'invalid-parameter-name'
                                    ? tool.parameter
                                        ? t('settings.mcp.detail.invalidParameterNamed', { parameter: tool.parameter })
                                        : t('settings.mcp.detail.invalidParameterName')
                                    : t('settings.mcp.detail.invalidInputSchema')}
                            </SkippedToolReason>
                        </ToolItem>
                    ))}
                </Section>
            )}

            <Section>
                <SectionLabel $token={token}>{t('settings.mcp.detail.security')}</SectionLabel>
                <HintText $token={token}>{t(securityHintKey(server.transport))}</HintText>
            </Section>

            {actions && (
                <Section>
                    <ActionsRow>{actions}</ActionsRow>
                </Section>
            )}
        </Panel>
    )
}
