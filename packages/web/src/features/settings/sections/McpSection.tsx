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

/** MCP 设置：按归属展示清单，在当前视角取观测；插件定义与普通配置走不同的管理入口。 */
import { useMemo, useRef, useState } from 'react'
import { theme as antTheme } from 'antd'
import { Plus, RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import styled from '@emotion/styled'
import { MCP_SCOPE_GLOBAL, type McpServerInfo } from '@mobi/shared'
import { useWorkspaces } from '@/core/data/hooks/queries/useWorkspaces'
import { useMcpRefresh, useMcpServers, useMcpStatus } from '@/core/data/hooks/queries/useMcp'
import { usePlugins } from '@/core/data/hooks/queries/usePlugins'
import { CapabilityHint, CapabilityTarget, PluginProviderLink, PluginVariantHint } from '@/features/settings/blocks/capabilityRows'
import { useCapabilityFilter, useCapabilityLocation } from '@/features/settings/blocks/capabilityLocation'
import { collapsePluginRows, isPluginVisibleInCapabilityList, matchesCapability, pluginDisplayKey, pluginsForView, separatePluginVersions } from '@/features/settings/blocks/pluginView'
import { useScopeOptions } from '@/features/settings/blocks/useScopeOptions'
import { Button } from '@/ui/base/interactive/button/Button'
import { SearchField } from '@/ui/base/interactive/search-field/SearchField'
import { SettingGroupCard } from '@/features/settings/blocks/SettingGroupCard'
import { SettingsHeaderActions } from '@/features/settings/blocks/settingsHeaderSlot'
import { useSettingTarget } from '@/features/settings/blocks/settingsDestination'
import { MCP_CONNECTION_TARGET } from './registry'
import { ScopeTabbedSection } from '@/features/settings/blocks/ScopeTabbedSection'
import { Skeleton } from '@/ui/shadcn/skeleton/skeleton'
import { HoverGlideLayer } from '@/ui/base/motion/GlideLayer'
import { McpServerFormDialog } from '@/features/settings/mcp/McpServerFormDialog'
import { McpServerDeleteDialog } from '@/features/settings/mcp/McpServerDeleteDialog'
import { McpLoginDialog } from '@/features/settings/mcp/McpLoginDialog'
import { McpClearAuthDialog } from '@/features/settings/mcp/McpClearAuthDialog'
import { McpServerRow } from '@/features/settings/mcp/McpServerRow'
import { useMcpAuthorizeSession } from '@/features/settings/mcp/useMcpAuthorizeSession'
import { isRemoteTransport } from '@/features/settings/mcp/mcpFormModel'
import { MCP_TAB_SYSTEM, belongsToTab, isWritableServer, projectPluginMcpRows, serverMatchesNeedle, statusIndex, statusKey } from '@/features/settings/mcp/mcpView'

const { useToken } = antTheme
type Token = ReturnType<typeof useToken>['token']

const Wrap = styled.div<{ $token: Token }>`
    display: flex;
    flex-direction: column;
    gap: 14px;
`

/** tabs 下方的内容列：搜索框 / 个人 tab 可写区标记 / 列表纵向排布 */
const Content = styled.div`
    display: flex;
    flex-direction: column;
    gap: 10px;
`

/** 个人 tab 可写区：说明文案 + 新增入口（票 05）；窄屏允许换行防挤压 */
const WritableBar = styled.div<{ $token: Token }>`
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
`

const WritableHint = styled.div<{ $token: Token }>`
    font-size: 12px;
    color: ${p => p.$token.colorTextTertiary};
    line-height: 1.5;
`

const EmptyHint = styled.div<{ $token: Token }>`
    padding: 24px 16px;
    font-size: 13px;
    color: ${p => p.$token.colorTextTertiary};
    text-align: center;
`

const Notice = styled.div<{ $token: Token }>`
    font-size: 13px;
    line-height: 1.5;
    color: ${p => p.$token.colorTextSecondary};
    overflow-wrap: anywhere;
`

/** 列表加载骨架行：内衬对齐 ManageRow（10px 16px），占位形状对齐行内容（名字+徽标两行） */
const SkeletonRow = styled.div`
    padding: 10px 16px;
`

/** 列表容器：滑移底色层（HoverGlideLayer）的定位与指针监听范围 */
const ListArea = styled.div`
    position: relative;
`

const NEW_SERVER = Symbol('new MCP server')

export function McpSection() {
    const { token } = useToken()
    const { t } = useTranslation()
    const { workspaceId: tab, instanceId, definitionKey, changeScope, clearTarget } = useCapabilityLocation('mcp')
    const { keyword, setKeyword } = useCapabilityFilter(tab, instanceId, definitionKey)
    /** 行展开只保存当前视角的标识，跨视角的同名行不继承。 */
    const [expandedKeys, setExpandedKeys] = useState<ReadonlySet<string>>(() => new Set())
    // 编辑的基线与恢复内容属于本次操作，不随清单回读（甚至移除原行）而变化。
    const [formTarget, setFormTarget] = useState<McpServerInfo | typeof NEW_SERVER | null>(null)
    const [deleteTarget, setDeleteTarget] = useState<string | null>(null)
    const listAreaRef = useRef<HTMLDivElement>(null)

    const { data: workspaces } = useWorkspaces()
    const isSystem = tab === MCP_TAB_SYSTEM
    const isPersonal = tab === MCP_SCOPE_GLOBAL
    const { servers, isLoading, failed: listFailed, unreadableFiles, incompletePlugins } = useMcpServers(tab)
    const pluginQuery = usePlugins(tab)
    const viewPlugins = pluginsForView(pluginQuery.data?.instances, tab)
    const pluginRows = projectPluginMcpRows(viewPlugins.filter(isPluginVisibleInCapabilityList), servers)
    const canProbe = !isSystem || pluginRows.some(row => !!row.observationKey)
    // 每份成功取得的插件清单使用独立状态快照；换清单后不能先读上一份的同名观测。
    const inventoryRevision = pluginRows.length ? pluginQuery.dataUpdatedAt : undefined
    const { statuses, previousServers, phase } = useMcpStatus(tab, { enabled: canProbe, ...(inventoryRevision && { inventoryRevision }) })
    const refresh = useMcpRefresh(tab)
    const connectionTargetRef = useSettingTarget<HTMLButtonElement>(MCP_CONNECTION_TARGET, !canProbe || !refresh.busy)
    const authorizeSession = useMcpAuthorizeSession()
    const statusMap = useMemo(() => statusIndex(statuses), [statuses])
    const previousStatusMap = useMemo(() => statusIndex(phase === 'pending' ? previousServers : undefined), [phase, previousServers])
    const fallbackStatus = phase === 'pending' ? 'pending' : 'undetermined'
    const { tabOptions } = useScopeOptions({ workspaces, systemValue: MCP_TAB_SYSTEM, bundledLabel: t('settings.mcp.tabSystem'), personalLabel: t('settings.mcp.tabGlobal') })
    const standalone = servers.filter(server => !server.plugin && belongsToTab(server, tab))
    const visible = standalone.filter(server => serverMatchesNeedle(server, keyword))
    const target = definitionKey ? pluginRows.find(row => row.instance.instanceId === instanceId && row.definition.definitionKey === definitionKey) : undefined
    const visiblePlugins = collapsePluginRows(
        pluginRows.filter(row => row === target || serverMatchesNeedle(row.server, keyword)
            || matchesCapability(keyword, row.instance.manifestName)),
        ({ instance, definition }) => ({ plugin: instance, definitionKey: definition.definitionKey }),
        row => row === target,
    )
    const separate = separatePluginVersions(viewPlugins.filter(isPluginVisibleInCapabilityList))
    const targetDisabled = !!definitionKey && viewPlugins.some(plugin => plugin.instanceId === instanceId
        && !isPluginVisibleInCapabilityList(plugin) && plugin.mcpServers.some(def => def.definitionKey === definitionKey))
    const targetMissing = !!definitionKey && !pluginQuery.isPending && !pluginQuery.isError && !target && !targetDisabled
    const searching = keyword.trim().length > 0
    const unreadable = unreadableFiles ?? []
    const editingServer = formTarget === NEW_SERVER ? null : formTarget
    const deletingServer = isPersonal ? standalone.find(server => server.name === deleteTarget && isWritableServer(server)) ?? null : null
    const onScopeChange = (next: string) => {
        setFormTarget(null)
        setDeleteTarget(null)
        changeScope(next)
    }

    const toggleExpand = (rowKey: string) => {
        setExpandedKeys(prev => {
            const next = new Set(prev)
            if (next.has(rowKey)) next.delete(rowKey)
            else next.add(rowKey)
            return next
        })
    }

    /** 列表壳：加载骨架 / 空态提示（搜索无命中与视角空名单文案区分） */
    const loadingCard = (
        <SettingGroupCard>
            {Array.from({ length: 4 }, (_, i) => (
                <SkeletonRow key={i}>
                    <Skeleton lines={2} label={t('common.loading')} />
                </SkeletonRow>
            ))}
        </SettingGroupCard>
    )
    const emptyCard = (message: string) => (
        <SettingGroupCard>
            <EmptyHint $token={token}>{message}</EmptyHint>
        </SettingGroupCard>
    )

    return (
        <Wrap $token={token}>
            {/* 「重新检查」请求当前视角的新观测，并刷新清单。 */}
            <SettingsHeaderActions>
                {!canProbe ? (
                    <Button variant="ghost" size="sm" onClick={refresh.reloadList} data-testid="mcp-list-refresh"
                        id={MCP_CONNECTION_TARGET} ref={connectionTargetRef} data-settings-target="">
                        <RefreshCw size={13} />
                        {t('settings.mcp.reloadList')}
                    </Button>
                ) : (
                    <Button variant="ghost" size="sm" onClick={refresh.run} disabled={refresh.busy} data-testid="mcp-refresh"
                        id={MCP_CONNECTION_TARGET} ref={connectionTargetRef} data-settings-target="">
                        <RefreshCw size={13} />
                        {t('settings.mcp.refresh')}
                    </Button>
                )}
            </SettingsHeaderActions>
            <ScopeTabbedSection
                options={tabOptions}
                activeScope={tab}
                onScopeChange={onScopeChange}
                tabsTestId="mcp-tabs"
                tabsAriaLabel={t('settings.mcp.tabsAria')}
            >
                <Content>
                    <SearchField
                        value={keyword}
                        onValueChange={setKeyword}
                        placeholder={t('settings.mcp.searchPlaceholder')}
                        aria-label={t('settings.mcp.searchPlaceholder')}
                    />
                    {/* 个人 tab 可写区（票 05）：说明 + 新增入口；写目标恒 user scope */}
                    {isPersonal && (
                        <WritableBar $token={token}>
                            <WritableHint $token={token}>{t('settings.mcp.personalHint')}</WritableHint>
                            <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => setFormTarget(NEW_SERVER)}
                                data-testid="mcp-add-server"
                            >
                                <Plus size={13} />
                                {t('settings.mcp.addServer')}
                            </Button>
                        </WritableBar>
                    )}
                    {listFailed && <Notice $token={token} role="alert">{t('settings.mcp.listFailed')}</Notice>}
                    {unreadable.length > 0 && (
                        <Notice $token={token} role="status">
                            {t('settings.mcp.listPartial')}
                            <ul>{unreadable.map(path => <li key={path}>{path}</li>)}</ul>
                        </Notice>
                    )}
                    {!isSystem && !!incompletePlugins?.length && (
                        <Notice $token={token} role="status">
                            {t('settings.mcp.pluginListPartial')}
                            <ul>{incompletePlugins.map(id => <li key={id}>{id}</li>)}</ul>
                        </Notice>
                    )}
                    {pluginQuery.isError && <CapabilityHint role="alert">{t('settings.plugins.listFailed')}</CapabilityHint>}
                    {(targetMissing || targetDisabled) && (
                        <CapabilityHint role="status">
                            {t(targetDisabled ? 'settings.plugins.targetDisabled' : 'settings.plugins.targetMissing')}
                            <Button variant="ghost" size="sm" onClick={clearTarget}>{t('settings.plugins.clearTarget')}</Button>
                        </CapabilityHint>
                    )}
                    {isSystem && pluginRows.length > 0 && <CapabilityHint>{t('settings.mcp.systemProbeHint')}</CapabilityHint>}
                    {canProbe && (refresh.failed || phase === 'error') && (
                        <Notice $token={token} role="alert">{t('settings.mcp.probeFailed')}</Notice>
                    )}
                    {canProbe && !refresh.failed && phase === 'pending' && (visible.length > 0 || visiblePlugins.length > 0) && (
                        <Notice $token={token} role="status">{t('settings.mcp.status.pending')}</Notice>
                    )}
                    <ListArea ref={listAreaRef}>
                        {/* 滑移底色层：hover 最淡一档跨行弹簧滑移（skill 管理页同款；可点行才标记 data-glide-row） */}
                        <HoverGlideLayer containerRef={listAreaRef} $background={token.colorBgTextHover} $radius="var(--radius-control-sm)" />
                        {visible.length + visiblePlugins.length > 0 ? (
                                <SettingGroupCard>
                                    {visible.map(server => {
                                        const observedKey = statusKey(server.scope, server.name)
                                        const rowKey = JSON.stringify([tab, 'standalone', observedKey])
                                        const managesCredentials = !isSystem
                                        return (
                                            <McpServerRow
                                                key={rowKey}
                                                server={server}
                                                status={statusMap[observedKey]}
                                                previousStatus={previousStatusMap[observedKey]}
                                                fallbackStatus={fallbackStatus}
                                                expanded={expandedKeys.has(rowKey)}
                                                onToggleExpand={() => toggleExpand(rowKey)}
                                                onEdit={isPersonal && isWritableServer(server) ? () => setFormTarget(server) : undefined}
                                                onDelete={isPersonal && isWritableServer(server) ? () => setDeleteTarget(server.name) : undefined}
                                                onAuthorize={managesCredentials ? () => { void authorizeSession.start(server, tab) } : undefined}
                                                authorizing={authorizeSession.pendingKey === observedKey || authorizeSession.startingKey === observedKey}
                                                onClearAuth={managesCredentials && isPersonal && isRemoteTransport(server.transport) ? () => authorizeSession.requestClearAuth(server, tab) : undefined}
                                            />
                                        )
                                    })}
                                    {visiblePlugins.map(row => {
                                        const { instance, definition, server, observationKey } = row
                                        const rowKey = JSON.stringify([tab, 'plugin', row.key])
                                        const selected = row === target
                                        return (
                                            <CapabilityTarget key={pluginDisplayKey(instance, definition.definitionKey)} selected={selected}>
                                                <McpServerRow
                                                    server={server}
                                                    pluginVariant={separate.has(instance.pluginId) ? <PluginVariantHint plugin={instance} /> : undefined}
                                                    status={observationKey ? statusMap[observationKey] : undefined}
                                                    previousStatus={observationKey ? previousStatusMap[observationKey] : undefined}
                                                    fallbackStatus={observationKey ? fallbackStatus : undefined}
                                                    runtimeName={definition.runtimeName}
                                                    unobserved={!observationKey}
                                                    provider={<PluginProviderLink plugin={instance} workspaceId={tab} />}
                                                    expanded={selected || expandedKeys.has(rowKey)}
                                                    onToggleExpand={() => selected ? clearTarget() : toggleExpand(rowKey)}
                                                />
                                            </CapabilityTarget>
                                        )
                                    })}
                                </SettingGroupCard>
                            ) : isLoading || pluginQuery.isPending ? loadingCard
                                : !listFailed && !pluginQuery.isError && unreadable.length === 0 && emptyCard(searching
                                    ? t('settings.mcp.searchEmpty')
                                    : isSystem ? t('settings.mcp.emptySystem') : t('settings.mcp.empty'))}
                    </ListArea>
                </Content>
            </ScopeTabbedSection>

            {/* 写面弹窗（票 05）：写目标恒 user scope，缓存直写个人视角（global） */}
            <McpServerFormDialog
                open={isPersonal && (formTarget === NEW_SERVER || editingServer !== null)}
                server={editingServer}
                viewId={MCP_SCOPE_GLOBAL}
                onClose={() => setFormTarget(null)}
            />
            <McpServerDeleteDialog
                open={deletingServer !== null}
                server={deletingServer}
                viewId={MCP_SCOPE_GLOBAL}
                onClose={() => setDeleteTarget(null)}
            />
            {/* OAuth 授权面（票 08）：目标态与视角锚定归授权会话 module，弹窗纯呈现 */}
            <McpLoginDialog
                session={authorizeSession.login}
                onSubmit={url => { void authorizeSession.submitPasteback(url) }}
                onClose={authorizeSession.dismissLogin}
            />
            <McpClearAuthDialog
                session={authorizeSession.clearAuth}
                onConfirm={() => { void authorizeSession.confirmClearAuth() }}
                onClose={authorizeSession.dismissClearAuth}
            />
        </Wrap>
    )
}
