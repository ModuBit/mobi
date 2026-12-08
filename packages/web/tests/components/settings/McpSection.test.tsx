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

import { describe, expect, it, vi, afterEach, beforeEach } from 'vitest'
import { useSyncExternalStore } from 'react'
import { render, screen, cleanup, fireEvent, waitFor, within, act } from '@testing-library/react'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import '@testing-library/jest-dom/vitest'
import { App as AntdApp } from 'antd'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { McpServerInfo, McpStatusRow, PluginCompatibilityResponse } from '@mobi/shared'

/** 票 05 写面 + 票 08 OAuth 面 mutation 桩（流程用例覆盖 reject / 断言入参；vi.hoisted 先于工厂） */
const { mockCreateAsync, mockEditAsync, mockRemoveAsync, mockAuthorizeAsync, mockClearAuthAsync, mockLoginStartAsync, mockPastebackAsync } = vi.hoisted(() => ({
    mockCreateAsync: vi.fn(async () => ({ data: { servers: [] } })),
    mockEditAsync: vi.fn(async () => ({ data: { servers: [] } })),
    mockRemoveAsync: vi.fn(async () => ({ data: { servers: [] } })),
    mockAuthorizeAsync: vi.fn(async () => ({ flowId: 'sdk-id', authUrl: 'https://idp.test/authorize?client_id=abc' })),
    mockClearAuthAsync: vi.fn(async () => undefined),
    mockLoginStartAsync: vi.fn(async (_vars: { name: string; workspaceId?: string }) => ({ flowId: 'cli-id', loginUrl: 'https://idp.test/authorize?client_id=xyz' })),
    mockPastebackAsync: vi.fn(async (_vars: { name: string; callbackUrl: string }) => undefined),
}))

vi.mock('react-i18next', () => ({
    // t 带 interpolation 投影：冲突提示的 effective/others 值进断言（键 + 参数一并可见）
    useTranslation: () => ({ t: (k: string, opts?: Record<string, unknown>) => (opts ? `${k}:${JSON.stringify(opts)}` : k) }),
    initReactI18next: { type: '3rd-party', init: () => {} },
}))
vi.mock('@/core/data/hooks/queries/useWorkspaces', () => ({
    useWorkspaces: vi.fn(),
}))
const { mockGet } = vi.hoisted(() => ({
    mockGet: vi.fn(async (_url: string, _config: { params: { instanceId: string; workspaceId?: string } }): Promise<{ data: PluginCompatibilityResponse }> => ({
        data: { incompatibility: null },
    })),
}))

vi.mock('axios', () => ({
    default: { create: () => ({ get: mockGet, interceptors: { response: { use: vi.fn() } } }) },
}))
vi.mock('@/core/data/hooks/queries/usePlugins', async importOriginal => ({
    ...await importOriginal<typeof import('@/core/data/hooks/queries/usePlugins')>(),
    usePlugins: vi.fn(() => ({ data: { instances: [] }, isPending: false, isError: false })),
    usePluginSkillDetail: (view: string, target: { instanceId: string; definitionKey: string } | null) => ({
        data: view === 'global' && target?.instanceId === 'install-a' && target.definitionKey === 'guide'
            ? { body: 'PLUGIN SKILL BODY', meta: {} } : undefined,
        isPending: false, error: null,
    }),
}))
vi.mock('@/core/data/hooks/queries/useMcp', async () => {
    const { useMutation } = await import('@tanstack/react-query')
    const oauthFlow = { getStatus: async () => 'pending', cancel: async () => {} }
    return {
    MCP_STATUS_POLL_MS: 3000,
    useMcpServers: vi.fn(),
    useMcpStatus: vi.fn(),
    useMcpRefresh: vi.fn(() => ({ run: () => {}, reloadList: () => {}, busy: false, failed: false })),
    // 票 05：写面 mutation（弹窗常驻挂载，钩子必须齐备）
    useMcpCreate: vi.fn(() => ({ mutateAsync: mockCreateAsync, isPending: false })),
    useMcpEdit: vi.fn(() => ({ mutateAsync: mockEditAsync, isPending: false })),
    useMcpRemove: vi.fn(() => ({ mutateAsync: mockRemoveAsync, isPending: false })),
    // 票 08：OAuth 授权面（同上；纯函数定位器照实复刻；mutate 为 react-query 文档承诺的稳定引用）
    mcpAuthorizeWorkspaceId: (server: { scope: string }, viewId: string) => (server.scope === 'user' ? undefined : viewId),
    useMcpAuthorize: vi.fn(() => ({ mutateAsync: mockAuthorizeAsync, isPending: false })),
    useMcpOAuthFlow: () => oauthFlow,
    useMcpClearAuth: vi.fn(() => ({ mutateAsync: mockClearAuthAsync, isPending: false })),
    useMcpLoginStart: () => useMutation({ mutationFn: (vars: { name: string; workspaceId?: string }) => mockLoginStartAsync(vars) }),
    useMcpLoginPasteback: () => useMutation({ mutationFn: (vars: { name: string; callbackUrl: string; workspaceId?: string }) => mockPastebackAsync(vars) }),
    }
})

import { McpSection } from '@/features/settings/sections/McpSection'
import { PluginsSection } from '@/features/settings/sections/PluginsSection'
import { validateCapabilitySearch } from '@/features/settings/blocks/capabilityLocation'
import { usePlugins } from '@/core/data/hooks/queries/usePlugins'
import type { PluginInstance } from '@/core/data/api/types'
import { useMcpServers, useMcpStatus } from '@/core/data/hooks/queries/useMcp'
import { useWorkspaces } from '@/core/data/hooks/queries/useWorkspaces'

/**
 * 统一渲染壳（票 08 起 McpSection 持 useQueryClient + App.useApp——授权轮询与
 * 成功/超时提示）：QueryClientProvider + AntdApp 包一层。
 */
function createSettingsRouter(path: string) {
    const root = createRootRoute()
    const mcp = createRoute({ getParentRoute: () => root, path: '/settings/mcp', validateSearch: validateCapabilitySearch, component: McpSection })
    const plugins = createRoute({ getParentRoute: () => root, path: '/settings/plugins', validateSearch: validateCapabilitySearch, component: PluginsSection })
    return createRouter({ routeTree: root.addChildren([mcp, plugins]), history: createMemoryHistory({ initialEntries: [path] }) })
}

let router: ReturnType<typeof createSettingsRouter>
beforeEach(async () => {
    router = createSettingsRouter('/settings/mcp')
    await router.load()
})

function renderSection() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return render(
        <QueryClientProvider client={qc}>
            <AntdApp>
                <RouterProvider router={router} />
            </AntdApp>
        </QueryClientProvider>,
    )
}

afterEach(() => {
    cleanup()
    // resetAllMocks（非 clearAllMocks）：mockImplementation 的用例级覆盖必须随用例结束
    // 恢复工厂原始实现（写面桩的 reject 覆盖同样随之还原），避免泄漏进后续用例
    vi.resetAllMocks()
})

/** 个人视角清单（user scope 五态齐备；daemon 在响应尾部恒量追加系统名单） */
const GLOBAL_SERVERS: McpServerInfo[] = [
    {
        name: 'context7', scope: 'user', transport: 'http', approval: null, conflictScopes: [],
        config: { type: 'http', url: 'https://mcp.context7.com/mcp' },
    },
    {
        name: 'files', scope: 'user', transport: 'stdio', approval: null, conflictScopes: [],
        config: { type: 'stdio', command: 'npx', args: ['-y', '@server/files'], env: { FILES_ROOT: '${HOME}/files' } },
    },
    {
        name: 'linear', scope: 'user', transport: 'http', approval: null, conflictScopes: [],
        config: { type: 'http', url: 'https://mcp.linear.app/mcp' },
    },
    {
        name: 'broken', scope: 'user', transport: 'stdio', approval: null, conflictScopes: [],
        config: { type: 'stdio', command: '/nonexistent/binary' },
    },
    {
        name: 'paused', scope: 'user', transport: 'http', approval: null, conflictScopes: [],
        config: { type: 'http', url: 'https://slow.example.com/mcp' },
    },
    {
        name: 'turned-off', scope: 'user', transport: 'stdio', approval: null, conflictScopes: [],
        config: { type: 'stdio', command: 'off-server' },
    },
]

/** 项目视角清单（project + local + user 合并，daemon 已按 local > project > user 归并） */
const WS_SERVERS: McpServerInfo[] = [
    {
        name: 'context7', scope: 'local', transport: 'http', approval: null, conflictScopes: ['user'],
        config: { type: 'http', url: 'https://mcp.context7.com/mcp', headers: { AUTH: '${CONTEXT7_TOKEN}' } },
    },
    {
        name: 'repo-docs', scope: 'project', transport: 'stdio', approval: 'pending', conflictScopes: [],
        config: { type: 'stdio', command: 'node', args: ['docs-server.js'] },
    },
    {
        name: 'approved-one', scope: 'project', transport: 'stdio', approval: 'approved', conflictScopes: [],
        config: { type: 'stdio', command: 'node', args: ['a.js'] },
    },
    {
        name: 'rejected-one', scope: 'project', transport: 'stdio', approval: 'rejected', conflictScopes: [],
        config: { type: 'stdio', command: 'node', args: ['r.js'] },
    },
]

/** 系统名单（daemon 在每个清单响应尾部恒量追加；scope=system 静态只读） */
const SYSTEM_SERVERS: McpServerInfo[] = [
    { name: 'mobi-core', scope: 'system', transport: 'sdk', approval: null, conflictScopes: [], config: {}, description: '会话核心工具' },
    { name: 'mobi-apps', scope: 'system', transport: 'sdk', approval: null, conflictScopes: [], config: {}, description: '应用工具' },
]

/** 个人视角拨测结果（五态各一行，scope 与清单行对齐；系统行无拨测条目） */
const GLOBAL_STATUS: McpStatusRow[] = [
    { name: 'context7', scope: 'user', status: 'connected', tools: [{ name: 'resolve-library-id', description: 'Resolve library id' }, { name: 'get-library-docs' }] },
    { name: 'files', scope: 'user', status: 'connected', tools: [] },
    { name: 'linear', scope: 'user', status: 'needs-auth' },
    { name: 'broken', scope: 'user', status: 'failed', error: 'connect ECONNREFUSED 127.0.0.1:9' },
    { name: 'paused', scope: 'user', status: 'pending' },
    { name: 'turned-off', scope: 'user', status: 'disabled' },
]

const WS_STATUS: McpStatusRow[] = [
    { name: 'context7', scope: 'local', status: 'connected', tools: [{ name: 'resolve-library-id' }] },
    { name: 'repo-docs', scope: 'project', status: 'pending' },
]

/** 按视角回数据（global | ws-1；两视角尾部都追加系统名单，与 daemon 路由语义一致） */
function mockByScope() {
    vi.mocked(useWorkspaces).mockReturnValue({ data: [{ id: 'ws-1', name: 'Demo Workspace' }] } as never)
    vi.mocked(useMcpServers).mockImplementation((workspaceId: string) => ({
        servers: workspaceId === 'global'
            ? [...GLOBAL_SERVERS, ...SYSTEM_SERVERS]
            : [...WS_SERVERS, ...SYSTEM_SERVERS],
        unreadableFiles: undefined,
        failed: false,
        isLoading: false,
    }))
    vi.mocked(useMcpStatus).mockImplementation((workspaceId: string) => ({
        statuses: workspaceId === 'global' ? GLOBAL_STATUS : WS_STATUS,
        phase: 'resolved',
    }))
}

/** 找某 server 的列表行（ManageRow 上的 data-mcp-name 锚点） */
function rowOf(name: string): HTMLElement {
    return screen.getByText(name).closest('[data-mcp-name]')!
}

const DOCS_PLUGIN: PluginInstance = {
    pluginId: 'package@catalog', instanceId: 'install-a', scope: 'user', source: 'marketplace',
    manifestName: 'docs', displayName: 'Docs', version: '1', enabledIntent: { state: 'enabled' },
    skills: [{ definitionKey: 'skill-finder', name: 'find-docs', invocationName: 'docs:find-docs' }],
    mcpServers: [{ definitionKey: 'mcp-finder', name: 'finder', runtimeName: 'plugin:docs:finder', transport: 'http' }],
    gaps: [],
}

function mockPlugins(getInstances: (view: string) => PluginInstance[]) {
    vi.mocked(usePlugins).mockImplementation(view => ({
        data: { instances: getInstances(view) }, isPending: false, isError: false, dataUpdatedAt: 100,
    }) as ReturnType<typeof usePlugins>)
}

describe('插件版本兼容性', () => {
    const endpoint = '/api/plugins/compatibility'
    const warning = /settings\.plugins\.versionIncompatible/
    const incompatibility = { requiredRange: '>=2.1.0', currentVersion: '2.0.0' }

    it('列表不检查；打开个人插件详情才显示版本要求，且不改变启用意图', async () => {
        mockByScope()
        mockPlugins(() => [DOCS_PLUGIN, { ...DOCS_PLUGIN, instanceId: 'install-b', displayName: 'Other' }])
        mockGet.mockResolvedValueOnce({ data: { incompatibility } })
        await router.navigate({ to: '/settings/plugins' })
        renderSection()
        expect(mockGet).not.toHaveBeenCalled()
        expect(screen.queryByText(warning)).toBeNull()

        fireEvent.click(screen.getByRole('link', { name: /Docs/ }))
        expect(await screen.findByRole('alert')).toHaveTextContent(warning)
        expect(screen.getByRole('alert')).toHaveTextContent(incompatibility.requiredRange)
        expect(screen.getByRole('alert')).toHaveTextContent(incompatibility.currentVersion)
        expect(screen.getByText('settings.plugins.intent.enabled')).toBeVisible()
        expect(screen.getByText('settings.plugins.openIn.mcp')).toBeVisible()
        expect(mockGet).toHaveBeenCalledWith(endpoint, expect.objectContaining({ params: { instanceId: 'install-a' } }))

        await act(async () => { await router.navigate({ to: '/settings/plugins', search: { instanceId: 'install-b' } }) })
        await waitFor(() => expect(mockGet).toHaveBeenCalledWith(endpoint, expect.objectContaining({ params: { instanceId: 'install-b' } })))
        expect(screen.queryByText(warning)).toBeNull()

        fireEvent.click(screen.getByRole('link', { name: 'settings.plugins.backToList' }))
        expect(await screen.findByRole('link', { name: /Docs/ })).toBeVisible()
        expect(mockGet).toHaveBeenCalledTimes(2)
        expect(screen.queryByText(warning)).toBeNull()
    })

    it('同一安装实例在不同工作区的诊断隔离，切换时不沿用旧告警', async () => {
        mockByScope()
        mockPlugins(() => [{ ...DOCS_PLUGIN, scope: 'project' }])
        mockGet.mockResolvedValueOnce({ data: { incompatibility } })
        await router.navigate({ to: '/settings/plugins', search: { workspaceId: 'ws-1', instanceId: 'install-a' } })
        renderSection()
        expect(await screen.findByText(warning)).toBeVisible()
        expect(mockGet).toHaveBeenCalledWith(endpoint, expect.objectContaining({ params: { instanceId: 'install-a', workspaceId: 'ws-1' } }))

        await act(async () => { await router.navigate({ to: '/settings/plugins', search: { workspaceId: 'ws-2', instanceId: 'install-a' } }) })
        await waitFor(() => expect(mockGet).toHaveBeenCalledWith(endpoint, expect.objectContaining({ params: { instanceId: 'install-a', workspaceId: 'ws-2' } })))
        expect(screen.queryByText(warning)).toBeNull()
    })

    it('系统插件不请求版本诊断', async () => {
        mockByScope()
        mockPlugins(() => [{ ...DOCS_PLUGIN, scope: 'system', source: 'bundled' }])
        await router.navigate({ to: '/settings/plugins', search: { workspaceId: 'system', instanceId: 'install-a' } })
        renderSection()
        expect(screen.getByText('settings.plugins.installation.system')).toBeVisible()
        expect(mockGet).not.toHaveBeenCalled()
        expect(screen.queryByText(warning)).toBeNull()
    })
})

describe('McpSection（票 03：tabs + 列表 + 状态徽标）', () => {
    it('插件 MCP 从插件清单成行，连接后才显示工具，不提供配置写面或 OAuth 入口', () => {
        mockByScope()
        mockPlugins(view => view === 'global' ? [DOCS_PLUGIN] : [])
        const { runtimeName } = DOCS_PLUGIN.mcpServers[0]!
        vi.mocked(useMcpStatus).mockReturnValue({ phase: 'resolved', statuses: [{
            name: runtimeName!, scope: 'user', pluginInstanceId: DOCS_PLUGIN.instanceId, status: 'connected',
            tools: [{ name: 'fixture_tool' }],
        }] })
        renderSection()
        const row = rowOf('finder')
        expect(within(row).getByText(/settings\.plugins\.providedBy.*Docs/)).toBeVisible()
        expect(within(row).getByText('settings.mcp.status.connected')).toBeVisible()
        expect(within(row).queryByTestId('mcp-row-clear-auth')).toBeNull()
        fireEvent.click(row)
        expect(screen.getByText('fixture_tool')).toBeVisible()
        expect(screen.getByText('settings.mcp.pluginReadOnly')).toBeVisible()
        expect(screen.queryByTestId('mcp-row-edit')).toBeNull()
        expect(screen.queryByTestId('mcp-row-delete')).toBeNull()
    })

    it('只在检查中按身份显示上次结果；新连接不借旧工具，终态不借旧状态', () => {
        mockByScope()
        mockPlugins(() => [DOCS_PLUGIN])
        const previousServers: McpStatusRow[] = [
            ...GLOBAL_STATUS,
            { name: 'plugin:docs:finder', scope: 'user', pluginInstanceId: 'another-install', status: 'connected' },
        ]
        let snapshot: ReturnType<typeof useMcpStatus> = {
            phase: 'pending', statuses: [{ name: 'context7', scope: 'user', status: 'pending' }], previousServers,
        }
        let publish = () => {}
        const subscribe = (listener: () => void) => { publish = listener; return () => { publish = () => {} } }
        const getSnapshot = () => snapshot
        vi.mocked(useMcpStatus).mockImplementation(function useObservedStatus() {
            return useSyncExternalStore(subscribe, getSnapshot)
        })
        renderSection()
        const history = 'settings.mcp.status.previousResult'
        expect(within(rowOf('context7')).getByText(history)).toBeVisible()
        expect(within(rowOf('linear')).getByText(history)).toBeVisible()
        expect(within(rowOf('linear')).queryByTestId('mcp-row-authorize')).toBeNull()
        expect(within(rowOf('finder')).queryByText(history)).toBeNull()
        fireEvent.click(rowOf('context7'))
        expect(screen.getByText('resolve-library-id')).toBeVisible()

        const connected = { name: 'context7', scope: 'user', status: 'connected' } as const
        act(() => { snapshot = { ...snapshot, statuses: [connected] }; publish() })
        expect(within(rowOf('context7')).queryByText(history)).toBeNull()
        expect(screen.queryByText('resolve-library-id')).toBeNull()
        expect(screen.getByText('settings.mcp.detail.toolsUnknown')).toBeVisible()
        expect(within(rowOf('linear')).getByText(history)).toBeVisible()

        act(() => { snapshot = { phase: 'resolved', statuses: [connected] }; publish() })
        expect(screen.queryByText(history)).toBeNull()
        expect(within(rowOf('linear')).getByText('settings.mcp.status.undetermined')).toBeVisible()
    })

    it('插件需要授权时只展示观测，不打开普通 MCP 授权入口', () => {
        mockByScope()
        mockPlugins(() => [DOCS_PLUGIN])
        vi.mocked(useMcpStatus).mockReturnValue({ phase: 'resolved', statuses: [{
            name: 'plugin:docs:finder', scope: 'user', pluginInstanceId: 'install-a', status: 'needs-auth',
        }] })
        renderSection()
        expect(within(rowOf('finder')).getByText('settings.mcp.status.needsAuth')).toBeVisible()
        expect(within(rowOf('finder')).queryByTestId('mcp-row-authorize')).toBeNull()
    })

    it('插件登记不完整时显示部分结果提示，不报成没有安装', async () => {
        mockByScope()
        vi.mocked(usePlugins).mockReturnValue({
            data: { instances: [], incomplete: true }, isPending: false, isError: false,
        } as ReturnType<typeof usePlugins>)
        await router.navigate({ to: '/settings/plugins' })
        renderSection()
        expect(screen.getByText('settings.plugins.listPartial')).toBeInTheDocument()
        expect(screen.queryByText('settings.plugins.empty')).not.toBeInTheDocument()
    })

    it('插件清单到详情再到同名 MCP 的确切实例；反向来源链接和历史保留项目视角', async () => {
        mockByScope()
        const shared = { ...DOCS_PLUGIN, scope: 'project' as const, displayName: 'Shared Docs' }
        const local = { ...DOCS_PLUGIN, instanceId: 'install-b', scope: 'local' as const, displayName: 'Local Docs' }
        mockPlugins(view => view === 'ws-1' ? [shared, local] : [DOCS_PLUGIN])
        vi.mocked(useMcpStatus).mockReturnValue({ phase: 'resolved', statuses: [{
            name: 'plugin:docs:finder', scope: 'project', pluginInstanceId: 'install-a', status: 'connected', tools: [{ name: 'shared-only-tool' }],
        }, {
            name: 'plugin:docs:finder', scope: 'local', pluginInstanceId: 'install-b', status: 'connected', tools: [{ name: 'local-only-tool' }],
        }] })
        await router.navigate({ to: '/settings/plugins', search: { workspaceId: 'ws-1' } })
        renderSection()
        fireEvent.click(screen.getByRole('link', { name: /Local Docs/ }))
        fireEvent.click(await screen.findByText('settings.plugins.openIn.mcp'))
        expect(await screen.findByText('local-only-tool')).toBeVisible()
        expect(screen.queryByText('shared-only-tool')).toBeNull()
        expect(screen.getByRole('tab', { name: 'Demo Workspace' })).toHaveAttribute('aria-selected', 'true')
        expect(screen.getAllByText('finder')).toHaveLength(2)
        expect(router.state.location.search).toEqual({ workspaceId: 'ws-1', instanceId: 'install-b', definitionKey: 'mcp-finder' })

        fireEvent.click(screen.getByRole('link', { name: /Local Docs/ }))
        expect(await screen.findByText('settings.plugins.openIn.mcp')).toBeVisible()
        expect(router.state.location.search).toEqual({ workspaceId: 'ws-1', instanceId: 'install-b', definitionKey: undefined })
        await act(async () => { router.history.back() })
        expect(await screen.findByText('local-only-tool')).toBeVisible()
        expect(screen.queryByText('shared-only-tool')).toBeNull()
    })

    it('同一份插件内容只成一行，详情保留两种安装范围，旧 MCP 链接仍精确对应结果', async () => {
        mockByScope()
        const shared = { ...DOCS_PLUGIN, scope: 'project' as const, displayGroupId: 'install-b' }
        const local = { ...DOCS_PLUGIN, instanceId: 'install-b', scope: 'local' as const, displayGroupId: 'install-b' }
        mockPlugins(view => view === 'ws-1' ? [shared, local] : [])
        vi.mocked(useMcpStatus).mockReturnValue({ phase: 'resolved', statuses: [{
            name: 'plugin:docs:finder', scope: 'project', pluginInstanceId: 'install-a', status: 'connected', tools: [{ name: 'shared-only-tool' }],
        }, {
            name: 'plugin:docs:finder', scope: 'local', pluginInstanceId: 'install-b', status: 'connected', tools: [{ name: 'local-only-tool' }],
        }] })
        await router.navigate({ to: '/settings/plugins', search: { workspaceId: 'ws-1' } })
        renderSection()
        expect(screen.getAllByRole('link', { name: /Docs/ })).toHaveLength(1)
        await act(async () => { await router.navigate({ to: '/settings/plugins', search: { workspaceId: 'ws-1', instanceId: 'install-a' } }) })
        expect(await screen.findByText('settings.plugins.installation.project')).toBeVisible()
        expect(screen.getByText('settings.plugins.installation.local')).toBeVisible()
        fireEvent.click(screen.getByText('settings.plugins.openIn.mcp'))
        expect(await screen.findByText('shared-only-tool')).toBeVisible()
        expect(screen.queryByText('local-only-tool')).toBeNull()
        expect(screen.getAllByText('finder')).toHaveLength(1)
        expect(router.state.location.search).toEqual({ workspaceId: 'ws-1', instanceId: 'install-a', definitionKey: 'mcp-finder' })
    })

    it('停用插件详情仍列出 Skill 和 MCP，但只有 Skill 可在原页查看正文', async () => {
        mockByScope()
        mockPlugins(() => [{ ...DOCS_PLUGIN, enabledIntent: { state: 'disabled' },
            skills: [{ definitionKey: 'guide', name: 'Guide', invocationName: '/docs:guide' }] }])
        await router.navigate({ to: '/settings/plugins', search: { instanceId: 'install-a' } })
        renderSection()
        expect(screen.getByText('settings.plugins.intent.disabled')).toBeVisible()
        expect(screen.getByText('finder')).toBeVisible()
        expect(screen.queryByText('settings.plugins.openIn.mcp')).toBeNull()
        // 与技能管理页同一交互：整行可点并登记为悬停行，不必点标题
        const skillRow = screen.getByText('/docs:guide').closest('[data-glide-row]')!
        expect(skillRow.getAttribute('role')).toBe('button')
        fireEvent.click(screen.getByText('/docs:guide'))
        expect(await screen.findByText('PLUGIN SKILL BODY')).toBeVisible()
        expect(router.state.location.pathname).toBe('/settings/plugins')
    })

    it('系统插件只读取系统默认环境，停用定义不出现在 MCP 管理页', async () => {
        mockByScope()
        const active = { ...DOCS_PLUGIN, scope: 'system' as const, source: 'bundled' as const }
        const disabled = { ...active, instanceId: 'disabled-bundled', enabledIntent: { state: 'disabled' as const },
            mcpServers: [{ definitionKey: 'mcp-sleep', name: 'sleep', runtimeName: 'plugin:docs:sleep', transport: 'stdio' as const }] }
        const unknown = { ...active, instanceId: 'unknown-bundled', enabledIntent: { state: 'unknown' as const },
            mcpServers: [{ definitionKey: 'mcp-maybe', name: 'maybe', runtimeName: 'plugin:docs:maybe', transport: 'http' as const }] }
        mockPlugins(view => view === 'system' ? [active, disabled, unknown] : [])
        vi.mocked(useMcpStatus).mockReturnValue({ phase: 'resolved', statuses: [{
            name: 'plugin:docs:finder', scope: 'system', pluginInstanceId: 'install-a', status: 'connected', tools: [],
        }, {
            name: 'plugin:docs:sleep', scope: 'system', pluginInstanceId: 'disabled-bundled', status: 'connected', tools: [{ name: 'stale-tool' }],
        }] })
        await router.navigate({ to: '/settings/mcp', search: { workspaceId: 'system', instanceId: 'install-a', definitionKey: 'mcp-finder' } })
        renderSection()
        expect(useMcpStatus).toHaveBeenCalledWith('system', { enabled: true, inventoryRevision: 100 })
        expect(screen.getByText('settings.mcp.systemProbeHint')).toBeVisible()
        expect(screen.getByText('settings.mcp.detail.noTools')).toBeVisible()
        expect(rowOf('mobi-apps')).toHaveAttribute('data-mcp-system', 'true')
        expect(screen.queryByText('sleep')).toBeNull()
        expect(within(rowOf('maybe')).getByText('settings.plugins.intent.unknown')).toBeVisible()
        await act(async () => { await router.navigate({ to: '/settings/mcp', search: { workspaceId: 'system', instanceId: 'disabled-bundled', definitionKey: 'mcp-sleep' } }) })
        expect(screen.queryByText('sleep')).toBeNull()
        expect(screen.queryByText('stale-tool')).toBeNull()
    })

    it('默认个人 tab：只渲染 user scope 行，系统名单不出现；状态徽标与 scope/transport 徽标齐备', () => {
        mockByScope()
        renderSection()

        expect(screen.getByText('context7')).toBeTruthy()
        expect(screen.getByText('files')).toBeTruthy()
        expect(screen.queryByText('mobi-core')).toBeNull()

        // 五态徽标（个人清单五态各一行；connected 两行共用 → getAllByText）
        expect(screen.getAllByText('settings.mcp.status.connected').length).toBe(2)
        expect(screen.getByText('settings.mcp.status.needsAuth')).toBeTruthy()
        expect(screen.getByText('settings.mcp.status.failed')).toBeTruthy()
        expect(screen.getByText('settings.mcp.status.pending')).toBeTruthy()
        expect(screen.getByText('settings.mcp.status.disabled')).toBeTruthy()

        // 行徽标：scope + transport（同名多行 → getAllByText）
        expect(screen.getAllByText('settings.mcp.scope.user').length).toBeGreaterThan(0)
        expect(screen.getAllByText('http').length).toBeGreaterThan(0)
        expect(screen.getAllByText('stdio').length).toBeGreaterThan(0)

        // 个人 tab 可写区标记（操作入口归票 05 的占位交代）
        expect(screen.getByText('settings.mcp.personalHint')).toBeTruthy()
    })

    it('tabs 三档齐全（个人 / 每工作区 / 系统）', () => {
        mockByScope()
        renderSection()

        const tabs = within(screen.getByTestId('mcp-tabs'))
        expect(tabs.getByText('settings.mcp.tabGlobal')).toBeTruthy()
        expect(tabs.getByText('Demo Workspace')).toBeTruthy()
        expect(tabs.getByText('settings.mcp.tabSystem')).toBeTruthy()
    })

    it('tabs 排序对齐 skills 页惯例：系统 | 个人 | 项目（系统恒定项不随工作区增长被推远）', () => {
        mockByScope()
        renderSection()

        const labels = Array.from(screen.getByTestId('mcp-tabs').querySelectorAll('[role="tab"]'))
            .map(el => el.textContent)
        expect(labels).toEqual(['settings.mcp.tabSystem', 'settings.mcp.tabGlobal', 'Demo Workspace'])
    })

    it('切换项目 tab：project + local + user 行合流，scope 徽标区分；系统行不出现', async () => {
        mockByScope()
        renderSection()

        fireEvent.click(within(screen.getByTestId('mcp-tabs')).getByText('Demo Workspace'))
        await waitFor(() => expect(screen.getByText('repo-docs')).toBeTruthy())

        expect(screen.getByText('settings.mcp.scope.local')).toBeTruthy()
        expect(screen.getAllByText('settings.mcp.scope.project').length).toBe(3)
        // 归属口径（2026-11-23 修正生效口径偏离，对齐 skill 管理页）：user-only 行不进项目 tab
        expect(screen.queryByText('global-shared')).toBeNull()
        expect(screen.queryByText('mobi-apps')).toBeNull()
    })

    it('系统 tab：静态只读行 + 职责说明；无状态徽标、不可展开、可写区标记退场', async () => {
        mockByScope()
        renderSection()

        fireEvent.click(within(screen.getByTestId('mcp-tabs')).getByText('settings.mcp.tabSystem'))
        await waitFor(() => expect(screen.getByText('mobi-core')).toBeTruthy())

        expect(screen.getByText('会话核心工具')).toBeTruthy()
        expect(screen.getByText('应用工具')).toBeTruthy()
        expect(screen.queryByText('context7')).toBeNull()
        expect(screen.queryByText('settings.mcp.personalHint')).toBeNull()

        const coreRow = rowOf('mobi-core')
        expect(coreRow.getAttribute('data-mcp-system')).toBe('true')
        // 只读：无行级 button role、无状态徽标
        expect(coreRow.querySelector('[role="button"]')).toBeNull()
        expect(within(coreRow).queryByText('settings.mcp.status.connected')).toBeNull()
    })

    it('failed 行徽标 title 携带失败原因（hover 语义）', () => {
        mockByScope()
        renderSection()

        const badge = rowOf('broken').querySelector('[data-mcp-status="failed"]')!
        expect(badge.getAttribute('title')).toBe('connect ECONNREFUSED 127.0.0.1:9')
    })

    it('needs-auth 行渲染「授权」钮（可点，票 08 接通）；非 needs-auth 行无此钮', () => {
        mockByScope()
        renderSection()

        const btn = within(rowOf('linear')).getByRole('button', { name: 'settings.mcp.authorize' }) as HTMLButtonElement
        expect(btn.disabled).toBe(false)
        // connected / stdio 行不渲染授权钮
        expect(within(rowOf('context7')).queryByTestId('mcp-row-authorize')).toBeNull()
        expect(within(rowOf('files')).queryByTestId('mcp-row-authorize')).toBeNull()
    })
})

describe('McpSection（票 08：OAuth 授权链路）', () => {
    beforeEach(() => {
        mockAuthorizeAsync.mockClear()
        mockClearAuthAsync.mockClear()
        mockLoginStartAsync.mockClear()
        mockPastebackAsync.mockClear()
    })

    it('点授权：POST authenticate → 新窗口打开 authUrl + 行转「授权中…」disabled', async () => {
        mockByScope()
        const openSpy = vi.spyOn(window, 'open').mockReturnValue({} as Window)
        renderSection()

        fireEvent.click(within(rowOf('linear')).getByTestId('mcp-row-authorize'))
        await waitFor(() => expect(openSpy).toHaveBeenCalledWith('https://idp.test/authorize?client_id=abc', '_blank'))
        // 发起视角：user scope server 恒走 global（workspaceId undefined）
        expect(mockAuthorizeAsync).toHaveBeenCalledWith(expect.objectContaining({ name: 'linear', workspaceId: undefined }))
        // 等待态：钮转「授权中…」并 disabled（原页面轮询直至翻转）
        await waitFor(() => expect(within(rowOf('linear')).getByTestId('mcp-row-authorize')).toBeDisabled())
        expect(within(rowOf('linear')).getByTestId('mcp-row-authorize').textContent).toContain('settings.mcp.authorizing')
        openSpy.mockRestore()
    })

    it('新窗口被拦（open 返回 null）→ 展示同一个 D 授权链接，不切换到 C', async () => {
        mockByScope()
        // 不带 noopener 特性时 open 返回 null 才是真实的「被拦」信号（票 09 发现的恒假分支修复）
        vi.spyOn(window, 'open').mockReturnValue(null)
        renderSection()

        fireEvent.click(within(rowOf('linear')).getByTestId('mcp-row-authorize'))
        expect(await screen.findByTestId('mcp-login-url')).toHaveTextContent('https://idp.test/authorize?client_id=abc')
        expect(screen.queryByTestId('mcp-login-paste')).toBeNull()
        expect(mockLoginStartAsync).not.toHaveBeenCalled()
    })

    it('发起失败（SDK 控制请求失败）→ 自动降级手动授权弹窗（方案 C）', async () => {
        mockByScope()
        mockAuthorizeAsync.mockRejectedValueOnce(new Error('SDK auth failed'))
        renderSection()

        fireEvent.click(within(rowOf('linear')).getByTestId('mcp-row-authorize'))
        // 弹窗打开并展示 daemon 取回的授权 URL
        expect(await screen.findByTestId('mcp-login-url')).toHaveTextContent('https://idp.test/authorize?client_id=xyz')
        expect(mockLoginStartAsync.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ name: 'linear', workspaceId: undefined }))
        // 不进入「授权中…」等待态（发起在途的短暂置位随失败回弹——Button label 相切
        // 换的 exit 动画会让旧文案暂留 DOM，textContent 拼接两段；精确匹配只认在位
        // label，disabled 复位一并断言）
        const authorizeBtn = within(rowOf('linear')).getByTestId('mcp-row-authorize')
        expect(authorizeBtn).not.toBeDisabled()
        expect(within(authorizeBtn).getByText('settings.mcp.authorize')).toBeInTheDocument()
    })

    it('项目 tab 的 local 行发起授权：workspaceId 随行携带（cwd 规则的入参面）', async () => {
        mockByScope()
        // ws 视角覆盖出 needs-auth 行（fixture 里 context7 是 connected，无授权钮）
        vi.mocked(useMcpStatus).mockImplementation((workspaceId: string) => ({
            statuses: workspaceId === 'global' ? GLOBAL_STATUS : [{ name: 'context7', scope: 'local', status: 'needs-auth' }],
            phase: 'resolved',
        }))
        const openSpy = vi.spyOn(window, 'open').mockReturnValue({} as Window)
        renderSection()
        fireEvent.click(within(screen.getByTestId('mcp-tabs')).getByText('Demo Workspace'))
        await waitFor(() => expect(screen.getByText('context7')).toBeTruthy())

        fireEvent.click(within(rowOf('context7')).getByTestId('mcp-row-authorize'))
        await waitFor(() => expect(mockAuthorizeAsync).toHaveBeenCalledWith(expect.objectContaining({ name: 'context7', workspaceId: 'ws-1' })))
        openSpy.mockRestore()
    })

    it('清除授权入口：个人 tab 远程行专属（stdio 行不带）；确认后按名字发起', async () => {
        mockByScope()
        renderSection()

        // http 行有入口；stdio 行没有
        expect(within(rowOf('context7')).getByTestId('mcp-row-clear-auth')).toBeTruthy()
        expect(within(rowOf('files')).queryByTestId('mcp-row-clear-auth')).toBeNull()

        fireEvent.click(within(rowOf('context7')).getByTestId('mcp-row-clear-auth'))
        fireEvent.click(screen.getByTestId('mcp-clear-auth-confirm'))
        // 授权会话 module 锚定打开时刻视角（个人 tab = global）随 vars 下传
        await waitFor(() => expect(mockClearAuthAsync).toHaveBeenCalledWith({ name: 'context7', viewId: 'global' }))
    })

    it('项目 tab 行不带清除授权入口（个人 tab 专属）', async () => {
        mockByScope()
        renderSection()
        fireEvent.click(within(screen.getByTestId('mcp-tabs')).getByText('Demo Workspace'))
        await waitFor(() => expect(screen.getByText('context7')).toBeTruthy())
        expect(within(rowOf('context7')).queryByTestId('mcp-row-clear-auth')).toBeNull()
    })
})

describe('McpSection（票 03：行详情展开）', () => {
    it('点击行展开详情：配置回显原样（${VAR} 不展开）+ 安全提示 stdio 档', () => {
        mockByScope()
        renderSection()

        fireEvent.click(screen.getByText('files'))
        const detail = screen.getByTestId('mcp-server-detail')

        // ${VAR} 引用原样（env 对象 JSON 序列化，值内的引用不被展开）
        expect(within(detail).getByText('{"FILES_ROOT":"${HOME}/files"}')).toBeTruthy()
        expect(within(detail).getByText('["-y","@server/files"]')).toBeTruthy()
        expect(within(detail).getByText('settings.mcp.security.stdio')).toBeTruthy()
        // connected 行无失败原因段
        expect(within(detail).queryByText('settings.mcp.detail.error')).toBeNull()

        // 再点收起
        fireEvent.click(screen.getByText('files'))
        expect(screen.queryByTestId('mcp-server-detail')).toBeNull()
    })

    it('工具清单及描述（来自拨测）；无工具时显示未提供工具', () => {
        mockByScope()
        renderSection()

        fireEvent.click(screen.getByText('context7'))
        let detail = screen.getByTestId('mcp-server-detail')
        expect(within(detail).getByText('resolve-library-id')).toBeTruthy()
        expect(within(detail).getByText('Resolve library id')).toBeTruthy()
        expect(within(detail).getByText('get-library-docs')).toBeTruthy()
        expect(within(detail).getByText('settings.mcp.security.remote')).toBeTruthy()

        // 收起后再展开 files：两行详情可同时驻留，断言前先收敛到单个
        fireEvent.click(screen.getByText('context7'))
        fireEvent.click(screen.getByText('files'))
        detail = screen.getByTestId('mcp-server-detail')
        expect(within(detail).getByText('settings.mcp.detail.noTools')).toBeTruthy()
    })

    it('已连接但工具全部跳过时，详情解释原因，不误报未提供工具或连接失败', () => {
        mockByScope()
        vi.mocked(useMcpStatus).mockReturnValue({ phase: 'resolved', statuses: [{
            name: 'context7', scope: 'user', status: 'connected', tools: [],
            skippedTools: [{ name: 'skipped_tool', reason: 'invalid-parameter-name', parameter: 'bad field' }],
        }] })
        renderSection()
        expect(within(rowOf('context7')).getByText('settings.mcp.status.connected')).toBeVisible()
        fireEvent.click(rowOf('context7'))
        const detail = within(screen.getByTestId('mcp-server-detail'))
        expect(detail.getByText('settings.mcp.detail.skippedTools:{"count":1}')).toBeVisible()
        expect(detail.getByText('skipped_tool')).toBeVisible()
        expect(detail.getByText('settings.mcp.detail.invalidParameterNamed:{"parameter":"bad field"}')).toBeVisible()
        expect(detail.queryByText('settings.mcp.detail.noTools')).toBeNull()
        expect(detail.queryByText('settings.mcp.detail.error')).toBeNull()
    })

    it('同轮已连接行可先展开，未知工具不冒充空列表，随后补上工具', () => {
        mockByScope()
        vi.mocked(useMcpStatus).mockReturnValue({ phase: 'pending', statuses: [
            { name: 'context7', scope: 'user', status: 'connected' },
            { name: 'files', scope: 'user', status: 'pending' },
        ] })
        const view = renderSection()
        expect(within(rowOf('context7')).getByText('settings.mcp.status.connected')).toBeVisible()
        expect(within(rowOf('files')).getByText('settings.mcp.status.pending')).toBeVisible()
        fireEvent.click(rowOf('context7'))
        let detail = screen.getByTestId('mcp-server-detail')
        expect(within(detail).getByText('settings.mcp.detail.toolsUnknown')).toBeVisible()
        expect(within(detail).queryByText('settings.mcp.detail.noTools')).toBeNull()

        vi.mocked(useMcpStatus).mockReturnValue({ phase: 'pending', statuses: [
            { name: 'context7', scope: 'user', status: 'connected', tools: [{ name: 'late_tool' }] },
            { name: 'files', scope: 'user', status: 'pending' },
        ] })
        fireEvent.change(screen.getByPlaceholderText('settings.mcp.searchPlaceholder'), { target: { value: 'context7' } })
        detail = screen.getByTestId('mcp-server-detail')
        expect(within(detail).getByText('late_tool')).toBeVisible()
        expect(within(detail).queryByText('settings.mcp.detail.toolsUnknown')).toBeNull()
        view.unmount()
    })

    it('failed 行详情展示失败原因段', () => {
        mockByScope()
        renderSection()

        fireEvent.click(screen.getByText('broken'))
        const detail = screen.getByTestId('mcp-server-detail')
        expect(within(detail).getByText('settings.mcp.detail.error')).toBeTruthy()
        expect(within(detail).getByText('connect ECONNREFUSED 127.0.0.1:9')).toBeTruthy()
    })

    it('项目 tab 批准态只读展示：待批准/已拒绝附终端 claude 引导，已批准无引导', async () => {
        mockByScope()
        renderSection()
        fireEvent.click(within(screen.getByTestId('mcp-tabs')).getByText('Demo Workspace'))
        await waitFor(() => expect(screen.getByText('repo-docs')).toBeTruthy())

        // 待批准：⏸ 前缀 + 引导
        fireEvent.click(screen.getByText('repo-docs'))
        let detail = screen.getByTestId('mcp-server-detail')
        expect(within(detail).getByText('settings.mcp.approval.pending')).toBeTruthy()
        expect(within(detail).getByText('settings.mcp.approval.guide')).toBeTruthy()
        fireEvent.click(screen.getByText('repo-docs'))

        // 已拒绝：同样附引导
        fireEvent.click(screen.getByText('rejected-one'))
        detail = screen.getByTestId('mcp-server-detail')
        expect(within(detail).getByText('settings.mcp.approval.rejected')).toBeTruthy()
        expect(within(detail).getByText('settings.mcp.approval.guide')).toBeTruthy()
        fireEvent.click(screen.getByText('rejected-one'))

        // 已批准：无引导行
        fireEvent.click(screen.getByText('approved-one'))
        detail = screen.getByTestId('mcp-server-detail')
        expect(within(detail).getByText('settings.mcp.approval.approved')).toBeTruthy()
        expect(within(detail).queryByText('settings.mcp.approval.guide')).toBeNull()
    })

    it('同名冲突行：冲突徽标 + 详情交代实际生效 scope 与其余定义层', async () => {
        mockByScope()
        renderSection()
        fireEvent.click(within(screen.getByTestId('mcp-tabs')).getByText('Demo Workspace'))
        await waitFor(() => expect(screen.getByText('context7')).toBeTruthy())

        expect(within(rowOf('context7')).getByText('settings.mcp.conflict')).toBeTruthy()
        // 无冲突行不带徽标
        expect(within(rowOf('repo-docs')).queryByText('settings.mcp.conflict')).toBeNull()

        fireEvent.click(screen.getByText('context7'))
        const detail = screen.getByTestId('mcp-server-detail')
        // effective = 实际生效层（local），others = 其余定义层（user）
        expect(within(detail).getByText('settings.mcp.conflictDetail:{"effective":"settings.mcp.scope.local","others":"settings.mcp.scope.user"}')).toBeTruthy()
    })

    it('行键盘 Enter 触发展开（可点行键盘可达）', () => {
        mockByScope()
        renderSection()

        const row = rowOf('files')
        fireEvent.keyDown(row, { key: 'Enter' })
        expect(screen.getByTestId('mcp-server-detail')).toBeTruthy()
    })
})

describe('McpSection（票 03：搜索过滤与空态/loading）', () => {
    it('系统 tab 禁用个人拨测', async () => {
        mockByScope()
        renderSection()
        fireEvent.click(within(screen.getByTestId('mcp-tabs')).getByText('settings.mcp.tabSystem'))
        await waitFor(() => expect(vi.mocked(useMcpStatus)).toHaveBeenCalledWith('system', { enabled: false }))
        expect(screen.queryByTestId('mcp-refresh')).toBeNull()
    })

    it('清单请求失败不冒充空列表，拨测失败有明确提示', () => {
        mockByScope()
        vi.mocked(useMcpServers).mockReturnValue({ servers: [], unreadableFiles: undefined, isLoading: false, failed: true })
        vi.mocked(useMcpStatus).mockReturnValue({ statuses: [], phase: 'error' })
        renderSection()
        expect(screen.getByText('settings.mcp.listFailed')).toBeTruthy()
        expect(screen.getByText('settings.mcp.probeFailed')).toBeTruthy()
        expect(screen.queryByText('settings.mcp.empty')).toBeNull()
    })
    it('搜索过滤当前 tab：命中保留、未命中隐藏；无命中显示搜索空态', () => {
        mockByScope()
        renderSection()

        fireEvent.change(screen.getByPlaceholderText('settings.mcp.searchPlaceholder'), { target: { value: 'context7' } })
        expect(screen.getByText('context7')).toBeTruthy()
        expect(screen.queryByText('files')).toBeNull()

        fireEvent.change(screen.getByPlaceholderText('settings.mcp.searchPlaceholder'), { target: { value: 'zzz-no-hit' } })
        expect(screen.getByText('settings.mcp.searchEmpty')).toBeTruthy()
    })

    it('项目 tab 搜索同样生效（过滤当前 tab 而非全局）', async () => {
        mockByScope()
        renderSection()
        fireEvent.click(within(screen.getByTestId('mcp-tabs')).getByText('Demo Workspace'))
        await waitFor(() => expect(screen.getByText('repo-docs')).toBeTruthy())

        fireEvent.change(screen.getByPlaceholderText('settings.mcp.searchPlaceholder'), { target: { value: 'repo' } })
        expect(screen.getByText('repo-docs')).toBeTruthy()
        expect(screen.queryByText('global-shared')).toBeNull()
    })

    it('空列表显示空态文案', () => {
        vi.mocked(useWorkspaces).mockReturnValue({ data: [] } as never)
        vi.mocked(useMcpServers).mockReturnValue({ servers: [], unreadableFiles: undefined, failed: false, isLoading: false })
        vi.mocked(useMcpStatus).mockReturnValue({ statuses: [], phase: 'resolved' })
        renderSection()

        expect(screen.getByText('settings.mcp.empty')).toBeTruthy()
    })

    it('加载中显示骨架（role=status 占位）', () => {
        vi.mocked(useWorkspaces).mockReturnValue({ data: [] } as never)
        vi.mocked(useMcpServers).mockReturnValue({ servers: [], unreadableFiles: undefined, failed: false, isLoading: true })
        vi.mocked(useMcpStatus).mockReturnValue({ statuses: [], phase: 'resolved' })
        renderSection()

        expect(screen.getAllByRole('status').length).toBeGreaterThan(0)
    })
})

describe('McpSection（票 05：写面入口与弹窗）', () => {
    // 弹窗 message toast 走 App 上下文 + McpSection 持 useQueryClient（票 08 起）：
    // 统一用文件级 renderSection（QueryClientProvider + AntdApp 双壳）

    it('个人 tab 可写区：新增入口在位（替换「入口即将开放」占位语义），点击打开新建弹窗', () => {
        mockByScope()
        renderSection()

        const addBtn = screen.getByTestId('mcp-add-server')
        expect(addBtn).toBeTruthy()
        expect(screen.getByText('settings.mcp.personalHint')).toBeTruthy()

        fireEvent.click(addBtn)
        expect(screen.getByText('settings.mcp.form.createTitle')).toBeTruthy()
    })

    it('可写行详情展开：编辑 / 删除入口在位；点击删除打开确认弹窗（远程行附 logout 提示）', () => {
        mockByScope()
        renderSection()

        fireEvent.click(screen.getByText('context7'))
        const detail = screen.getByTestId('mcp-server-detail')
        expect(within(detail).getByTestId('mcp-row-edit')).toBeTruthy()
        expect(within(detail).getByTestId('mcp-row-delete')).toBeTruthy()

        // context7 是 http（远程）：删除弹窗附 claude mcp logout 提示
        fireEvent.click(within(detail).getByTestId('mcp-row-delete'))
        expect(screen.getByText('settings.mcp.delete.title')).toBeTruthy()
        expect(screen.getByText('settings.mcp.delete.logoutHint')).toBeTruthy()
    })

    it('stdio 行删除弹窗不附 logout 提示（本机进程无授权服务器）', () => {
        mockByScope()
        renderSection()

        fireEvent.click(screen.getByText('files'))
        fireEvent.click(within(screen.getByTestId('mcp-server-detail')).getByTestId('mcp-row-delete'))
        expect(screen.getByText('settings.mcp.delete.title')).toBeTruthy()
        expect(screen.queryByText('settings.mcp.delete.logoutHint')).toBeNull()
    })

    it('确认删除：按名单发 remove 请求（user scope / 个人视角缓存定位）', async () => {
        mockByScope()
        renderSection()

        fireEvent.click(screen.getByText('files'))
        fireEvent.click(within(screen.getByTestId('mcp-server-detail')).getByTestId('mcp-row-delete'))
        fireEvent.click(screen.getByTestId('mcp-delete-confirm'))

        await waitFor(() => expect(mockRemoveAsync).toHaveBeenCalledTimes(1))
        expect(mockRemoveAsync).toHaveBeenCalledWith({ name: 'files', request: { scope: 'user', workspaceId: undefined }, viewId: 'global' })
    })

    it('点击编辑：预填弹窗（编辑标题 + 名单回显），保存进确认步', () => {
        mockByScope()
        renderSection()

        fireEvent.click(screen.getByText('files'))
        fireEvent.click(within(screen.getByTestId('mcp-server-detail')).getByTestId('mcp-row-edit'))

        expect(screen.getByText('settings.mcp.form.editTitle')).toBeTruthy()
        const nameInput = screen.getByLabelText('settings.mcp.form.name') as HTMLInputElement
        expect(nameInput.value).toBe('files')
        expect(nameInput.disabled).toBe(true)

        fireEvent.click(screen.getByTestId('mcp-form-submit'))
        expect(screen.getByText('settings.mcp.editConfirm.warning')).toBeTruthy()
    })

    it('编辑恢复入口在清单刷新移除原行后仍可恢复打开时的定义', async () => {
        mockByScope()
        const removal = Promise.withResolvers<never>()
        mockEditAsync.mockReturnValueOnce(removal.promise)
        let list = { servers: GLOBAL_SERVERS, isLoading: false, failed: false }
        let publish = () => {}
        const subscribe = (listener: () => void) => {
            publish = listener
            return () => { publish = () => {} }
        }
        const getSnapshot = () => list
        vi.mocked(useMcpServers).mockImplementation(function useObservedList() {
            return useSyncExternalStore(subscribe, getSnapshot)
        })
        renderSection()
        fireEvent.click(screen.getByText('files'))
        fireEvent.click(within(screen.getByTestId('mcp-server-detail')).getByTestId('mcp-row-edit'))
        fireEvent.click(screen.getByTestId('mcp-form-submit'))
        fireEvent.click(screen.getByTestId('mcp-edit-confirm'))

        act(() => { list = { ...list, servers: [] }; publish() })
        expect(screen.queryByText('files', { selector: '[data-mcp-name] *' })).not.toBeInTheDocument()
        await act(async () => { removal.reject({ response: { data: { error: 'definition missing', editRecovery: 'missing' } } }) })
        fireEvent.click(await screen.findByRole('button', { name: 'settings.mcp.editConfirm.restore' }))
        expect(mockCreateAsync).toHaveBeenCalledWith({
            request: { mode: 'json', name: 'files', scope: 'user', json: GLOBAL_SERVERS.find(row => row.name === 'files')!.config },
            viewId: 'global',
        })
    })

    it('新建表单校验拦截：空名提交不发请求，错误就地展示', async () => {
        mockByScope()
        renderSection()

        fireEvent.click(screen.getByTestId('mcp-add-server'))
        fireEvent.click(screen.getByTestId('mcp-form-submit'))

        // 字段错误经 FieldMessage 渲染（sr-only 副本 + 可见词组两份），用 findAllByText
        expect((await screen.findAllByText('settings.mcp.form.nameRequired')).length).toBeGreaterThan(0)
        expect(mockCreateAsync).not.toHaveBeenCalled()
    })

    it('项目 tab 为只读区：行详情无编辑 / 删除入口', async () => {
        mockByScope()
        renderSection()
        fireEvent.click(within(screen.getByTestId('mcp-tabs')).getByText('Demo Workspace'))
        await waitFor(() => expect(screen.getByText('repo-docs')).toBeTruthy())

        fireEvent.click(screen.getByText('repo-docs'))
        expect(within(screen.getByTestId('mcp-server-detail')).queryByTestId('mcp-row-edit')).toBeNull()
        expect(within(screen.getByTestId('mcp-server-detail')).queryByTestId('mcp-row-delete')).toBeNull()
    })
})
