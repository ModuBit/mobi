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
 * 设置页 MCP 分区（mcp-mgmt 票 03 + 05 + 08）：scope-tabbed 骨架上的域特有呈现——
 * tabs 三档（个人 / 每工作区 / 系统）+ 搜索过滤 + server 列表（拨测状态徽标 + 行内
 * 详情展开）+ 写面入口（票 05：个人 tab 新增钮 + 可写行编辑/删除 → 表单/删除弹窗）
 * + OAuth 授权面（票 08：needs-auth 行「授权」→ 新窗口 + 原页面轮询拨测直至翻转，
 * 编排下沉 useMcpAuthorizeFlow——发起时刻锚定视角，等待期切 tab 不影响轮询与翻转；
 * 方案 D 发起失败自动降级手动授权弹窗；个人 tab 远程行「清除授权」确认弹窗）。
 * 结构（tabs + 内容区）与列表行为延续 skill 管理页范式（ScopeTabbedSection /
 * SettingGroupCard / ManageRow；骨架为迭代 3 plugin 管理页预留同构，此处零 MCP 专属
 * 逻辑下沉到骨架）。
 *
 * 数据视角与 daemon 口径一致（票 01 路由语义）：个人与系统两档共用 global 清单
 * （系统名单随其尾部恒量下发，客户端按 scope 分流）；项目档按 workspaceId 逐个拉。
 * 个人 tab 是可写区（写目标恒 user scope）；系统 tab 静态只读；「重新检测」钮失效
 * 当前视角的清单 + 拨测缓存（读面动作，不属于写面）。
 */
import { useMemo, useRef, useState } from 'react'
import { theme as antTheme } from 'antd'
import { Plus, RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import styled from '@emotion/styled'
import { MCP_SCOPE_GLOBAL, type McpServerInfo } from '@mobi/shared'
import { useWorkspaces } from '@/core/data/hooks/queries/useWorkspaces'
import { useMcpRefresh, useMcpServers, useMcpStatus } from '@/core/data/hooks/queries/useMcp'
import { Button } from '@/ui/base/interactive/button/Button'
import { SearchField } from '@/ui/base/interactive/search-field/SearchField'
import { SettingGroupCard } from '@/features/settings/blocks/SettingGroupCard'
import { SettingsHeaderActions } from '@/features/settings/blocks/settingsHeaderSlot'
import { ScopeTabbedSection } from '@/features/settings/blocks/ScopeTabbedSection'
import { Skeleton } from '@/ui/shadcn/skeleton/skeleton'
import { HoverGlideLayer } from '@/ui/base/motion/GlideLayer'
import { McpServerFormDialog } from '@/features/settings/mcp/McpServerFormDialog'
import { McpServerDeleteDialog } from '@/features/settings/mcp/McpServerDeleteDialog'
import { McpLoginDialog } from '@/features/settings/mcp/McpLoginDialog'
import { McpClearAuthDialog } from '@/features/settings/mcp/McpClearAuthDialog'
import { McpServerRow } from '@/features/settings/mcp/McpServerRow'
import { useMcpAuthorizeFlow } from '@/features/settings/mcp/useMcpAuthorizeFlow'
import { isRemoteTransport } from '@/features/settings/mcp/mcpFormModel'
import { MCP_TAB_SYSTEM, belongsToTab, isWritableServer, serverMatchesNeedle, statusIndex, statusKey } from '@/features/settings/mcp/mcpView'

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

/** 列表加载骨架行：内衬对齐 ManageRow（10px 16px），占位形状对齐行内容（名字+徽标两行） */
const SkeletonRow = styled.div`
    padding: 10px 16px;
`

/** 列表容器：滑移底色层（HoverGlideLayer）的定位与指针监听范围 */
const ListArea = styled.div`
    position: relative;
`

export function McpSection() {
    const { token } = useToken()
    const { t } = useTranslation()
    const [tab, setTab] = useState<string>(MCP_SCOPE_GLOBAL)
    const [keyword, setKeyword] = useState('')
    /** 展开中的行（scope:name 键维度——同名跨 scope 行共存时状态不串；跨搜索/切 tab 保持） */
    const [expandedKeys, setExpandedKeys] = useState<ReadonlySet<string>>(() => new Set())
    /** 写面弹窗目标（票 05：'new' = 新建 / 行对象 = 编辑目标；写目标恒 user scope） */
    const [formTarget, setFormTarget] = useState<McpServerInfo | 'new' | null>(null)
    const [deleteTarget, setDeleteTarget] = useState<McpServerInfo | null>(null)
    /** 手动授权（方案 C）弹窗目标：授权流（方案 D）发起失败/被拦自动降级打开 */
    const [loginTarget, setLoginTarget] = useState<McpServerInfo | null>(null)
    /** 清除授权确认弹窗目标（个人 tab 远程行） */
    const [clearAuthTarget, setClearAuthTarget] = useState<McpServerInfo | null>(null)
    const listAreaRef = useRef<HTMLDivElement>(null)

    const { data: workspaces } = useWorkspaces()

    // 系统 tab 是纯前端视角：清单与拨测请求恒落 global（系统名单随 global 清单尾部下发）
    const listScope = tab === MCP_TAB_SYSTEM ? MCP_SCOPE_GLOBAL : tab
    const { servers, isLoading } = useMcpServers(listScope)
    const { statuses } = useMcpStatus(listScope)
    const refresh = useMcpRefresh(listScope)
    const authorizeFlow = useMcpAuthorizeFlow({ onDegraded: setLoginTarget })

    const statusMap = useMemo(() => statusIndex(statuses), [statuses])

    const tabOptions = useMemo(() => [
        { value: MCP_SCOPE_GLOBAL, label: t('settings.mcp.tabGlobal') },
        ...(workspaces ?? []).map(w => ({ value: w.id, label: w.name })),
        { value: MCP_TAB_SYSTEM, label: t('settings.mcp.tabSystem') },
    ], [workspaces, t])

    /** scope 视角过滤 + 当前 tab 搜索过滤（两步走，空词全过） */
    const visible = useMemo(
        () => servers.filter(s => belongsToTab(s, tab) && serverMatchesNeedle(s, keyword)),
        [servers, tab, keyword],
    )

    const isPersonal = tab === MCP_SCOPE_GLOBAL
    const isSystem = tab === MCP_TAB_SYSTEM
    const searching = keyword.trim().length > 0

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
            {/* 页级动作进标题行：「重新检测」= 失效当前视角的清单 + 拨测缓存（读面动作） */}
            <SettingsHeaderActions>
                <Button variant="ghost" size="sm" onClick={refresh} data-testid="mcp-refresh">
                    <RefreshCw size={13} />
                    {t('settings.mcp.refresh')}
                </Button>
            </SettingsHeaderActions>
            <ScopeTabbedSection
                options={tabOptions}
                activeScope={tab}
                onScopeChange={setTab}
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
                                onClick={() => setFormTarget('new')}
                                data-testid="mcp-add-server"
                            >
                                <Plus size={13} />
                                {t('settings.mcp.addServer')}
                            </Button>
                        </WritableBar>
                    )}
                    <ListArea ref={listAreaRef}>
                        {/* 滑移底色层：hover 最淡一档跨行弹簧滑移（skill 管理页同款；可点行才标记 data-glide-row） */}
                        <HoverGlideLayer containerRef={listAreaRef} $background={token.colorBgTextHover} $radius="var(--radius-control-sm)" />
                        {isLoading ? loadingCard
                            : visible.length > 0 ? (
                                <SettingGroupCard>
                                    {visible.map(server => {
                                        const rowKey = statusKey(server.scope, server.name)
                                        return (
                                            <McpServerRow
                                                key={rowKey}
                                                server={server}
                                                status={statusMap[rowKey]}
                                                expanded={expandedKeys.has(rowKey)}
                                                onToggleExpand={() => toggleExpand(rowKey)}
                                                onEdit={isPersonal && isWritableServer(server) ? () => setFormTarget(server) : undefined}
                                                onDelete={isPersonal && isWritableServer(server) ? () => setDeleteTarget(server) : undefined}
                                                onAuthorize={isSystem ? undefined : () => { void authorizeFlow.start(server, listScope) }}
                                                authorizing={authorizeFlow.pendingKey === rowKey || authorizeFlow.startingKey === rowKey}
                                                onClearAuth={isPersonal && isRemoteTransport(server.transport) ? () => setClearAuthTarget(server) : undefined}
                                            />
                                        )
                                    })}
                                </SettingGroupCard>
                            ) : emptyCard(searching
                                ? t('settings.mcp.searchEmpty')
                                : isSystem ? t('settings.mcp.emptySystem') : t('settings.mcp.empty'))}
                    </ListArea>
                </Content>
            </ScopeTabbedSection>

            {/* 写面弹窗（票 05）：写目标恒 user scope，缓存直写个人视角（global） */}
            <McpServerFormDialog
                open={formTarget !== null}
                server={formTarget === 'new' ? null : formTarget}
                viewId={MCP_SCOPE_GLOBAL}
                onClose={() => setFormTarget(null)}
            />
            <McpServerDeleteDialog
                open={deleteTarget !== null}
                server={deleteTarget}
                viewId={MCP_SCOPE_GLOBAL}
                onClose={() => setDeleteTarget(null)}
            />
            {/* OAuth 授权面（票 08）：手动授权（方案 C）+ 清除授权确认 */}
            <McpLoginDialog
                open={loginTarget !== null}
                server={loginTarget}
                viewId={listScope}
                onClose={() => setLoginTarget(null)}
            />
            <McpClearAuthDialog
                open={clearAuthTarget !== null}
                server={clearAuthTarget}
                viewId={listScope}
                onClose={() => setClearAuthTarget(null)}
            />
        </Wrap>
    )
}
