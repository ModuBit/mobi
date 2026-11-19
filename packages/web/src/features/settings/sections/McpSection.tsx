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
 * + OAuth 授权面（票 08：needs-auth 行「授权」→ 新窗口 + 原页面轮询拨测直至翻转；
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
import { useEffect, useMemo, useRef, useState } from 'react'
import { App, theme as antTheme } from 'antd'
import { Plus, RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'
import styled from '@emotion/styled'
import { MCP_SCOPE_GLOBAL, type McpServerInfo } from '@mobi/shared'
import { useWorkspaces } from '@/core/data/hooks/queries/useWorkspaces'
import {
    mcpAuthorizeWorkspaceId,
    useMcpAuthorize,
    useMcpRefresh,
    useMcpServers,
    useMcpStatus,
} from '@/core/data/hooks/queries/useMcp'
import { queryKeys } from '@/core/lib/queryKeys'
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

/** 授权等待期的状态轮询间隔（daemon 回调成功即触发重拨，前端轮询取回翻转结果） */
const MCP_AUTHORIZE_POLL_MS = 3000
/** 授权等待超时（略大于 daemon 流 TTL 10 分钟：超时先于 daemon 只在极端网络下发生） */
const MCP_AUTHORIZE_TIMEOUT_MS = 630_000

export function McpSection() {
    const { token } = useToken()
    const { t } = useTranslation()
    const { message } = App.useApp()
    const queryClient = useQueryClient()
    const [tab, setTab] = useState<string>(MCP_SCOPE_GLOBAL)
    const [keyword, setKeyword] = useState('')
    /** 展开中的行（按 name；跨搜索/切 tab 保持，行重挂由 key 稳定性保证） */
    const [expandedNames, setExpandedNames] = useState<ReadonlySet<string>>(() => new Set())
    /** 写面弹窗目标（票 05：新建开关 + 编辑/删除目标行；写目标恒 user scope） */
    const [creating, setCreating] = useState(false)
    const [editTarget, setEditTarget] = useState<McpServerInfo | null>(null)
    const [deleteTarget, setDeleteTarget] = useState<McpServerInfo | null>(null)
    /** OAuth 授权等待中的 server 名（票 08：发起成功 → 轮询拨测直至翻转/超时） */
    const [authorizingName, setAuthorizingName] = useState<string | null>(null)
    /** 手动授权（方案 C）弹窗目标：方案 D 发起失败自动降级打开 */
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
    const authorizeMutation = useMcpAuthorize()

    const statusMap = useMemo(() => statusIndex(statuses), [statuses])

    /**
     * 发起授权（方案 D）：POST authenticate → 新窗口打开授权页 → 原页面转轮询；
     * 发起失败（SDK 控制请求失败）或新窗口被弹窗拦截 → 自动降级方案 C 弹窗。
     */
    const startAuthorize = async (server: McpServerInfo) => {
        try {
            const { authUrl } = await authorizeMutation.mutateAsync({
                name: server.name,
                workspaceId: mcpAuthorizeWorkspaceId(server, tab),
            })
            // 不带 features：被拦时可靠返回 null（'noopener' 特性下规范恒返回 null，误判成被拦）
            const win = window.open(authUrl, '_blank')
            if (!win) {
                // 新窗口被拦：用户浏览器拒绝弹窗 → 手动授权通路不依赖弹窗放行
                setLoginTarget(server)
                return
            }
            win.opener = null // 手动切断 opener（与 noopener 特性安全性等价，防授权页反控本页）
            setAuthorizingName(server.name)
        } catch {
            // 方案 D 发起失败（SDK 控制请求失败）→ 自动降级方案 C
            setLoginTarget(server)
        }
    }

    // 授权等待期轮询：失效拨测缓存取回翻转结果；超时提示并回到 needs-auth 常态
    useEffect(() => {
        if (!authorizingName) return
        const startedAt = Date.now()
        const timer = window.setInterval(() => {
            if (Date.now() - startedAt > MCP_AUTHORIZE_TIMEOUT_MS) {
                setAuthorizingName(null)
                message.warning(t('settings.mcp.authorizeTimeout', { name: authorizingName }))
                return
            }
            void queryClient.invalidateQueries({ queryKey: queryKeys.mcpStatus(listScope) })
        }, MCP_AUTHORIZE_POLL_MS)
        return () => window.clearInterval(timer)
    }, [authorizingName, listScope, queryClient, message, t])

    // 翻转收口：行状态离开 needs-auth 即结束等待（connected 提示成功；failed 交行徽标呈现）
    useEffect(() => {
        if (!authorizingName) return
        const row = statuses.find(s => s.name === authorizingName)
        if (row && row.status !== 'needs-auth') {
            setAuthorizingName(null)
            if (row.status === 'connected') message.success(t('settings.mcp.authorizeSuccess', { name: authorizingName }))
        }
    }, [statuses, authorizingName, message, t])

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

    const toggleExpand = (name: string) => {
        setExpandedNames(prev => {
            const next = new Set(prev)
            if (next.has(name)) next.delete(name)
            else next.add(name)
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
                                onClick={() => setCreating(true)}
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
                                    {visible.map(server => (
                                        <McpServerRow
                                            key={`${server.scope}:${server.name}`}
                                            server={server}
                                            status={statusMap[statusKey(server.scope, server.name)]}
                                            expanded={expandedNames.has(server.name)}
                                            onToggleExpand={() => toggleExpand(server.name)}
                                            onEdit={isPersonal && isWritableServer(server) ? () => setEditTarget(server) : undefined}
                                            onDelete={isPersonal && isWritableServer(server) ? () => setDeleteTarget(server) : undefined}
                                            onAuthorize={isSystem ? undefined : () => { void startAuthorize(server) }}
                                            authorizing={authorizingName === server.name}
                                            onClearAuth={isPersonal && isRemoteTransport(server.transport) ? () => setClearAuthTarget(server) : undefined}
                                        />
                                    ))}
                                </SettingGroupCard>
                            ) : emptyCard(searching
                                ? t('settings.mcp.searchEmpty')
                                : isSystem ? t('settings.mcp.emptySystem') : t('settings.mcp.empty'))}
                    </ListArea>
                </Content>
            </ScopeTabbedSection>

            {/* 写面弹窗（票 05）：写目标恒 user scope，缓存直写个人视角（global） */}
            <McpServerFormDialog
                open={creating || editTarget !== null}
                server={editTarget}
                viewId={MCP_SCOPE_GLOBAL}
                onClose={() => { setCreating(false); setEditTarget(null) }}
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
