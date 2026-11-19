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

import { describe, expect, it, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { App as AntdApp } from 'antd'
import type { McpServerInfo, McpStatusRow } from '@mobi/shared'

/** 票 05 写面 mutation 桩（写流程用例覆盖 reject / 断言入参；vi.hoisted 先于工厂） */
const { mockCreateAsync, mockEditAsync, mockRemoveAsync } = vi.hoisted(() => ({
    mockCreateAsync: vi.fn(async () => ({ data: { servers: [] } })),
    mockEditAsync: vi.fn(async () => ({ data: { servers: [] } })),
    mockRemoveAsync: vi.fn(async () => ({ data: { servers: [] } })),
}))

vi.mock('react-i18next', () => ({
    // t 带 interpolation 投影：冲突提示的 effective/others 值进断言（键 + 参数一并可见）
    useTranslation: () => ({ t: (k: string, opts?: Record<string, unknown>) => (opts ? `${k}:${JSON.stringify(opts)}` : k) }),
    initReactI18next: { type: '3rd-party', init: () => {} },
}))
vi.mock('@/core/data/hooks/queries/useWorkspaces', () => ({
    useWorkspaces: vi.fn(),
}))
vi.mock('@/core/data/hooks/queries/useMcp', () => ({
    useMcpServers: vi.fn(),
    useMcpStatus: vi.fn(),
    useMcpRefresh: vi.fn(() => () => {}),
    // 票 05：写面 mutation（弹窗常驻挂载，钩子必须齐备）
    useMcpCreate: vi.fn(() => ({ mutateAsync: mockCreateAsync, isPending: false })),
    useMcpEdit: vi.fn(() => ({ mutateAsync: mockEditAsync, isPending: false })),
    useMcpRemove: vi.fn(() => ({ mutateAsync: mockRemoveAsync, isPending: false })),
}))

import { McpSection } from '@/features/settings/sections/McpSection'
import { useMcpServers, useMcpStatus } from '@/core/data/hooks/queries/useMcp'
import { useWorkspaces } from '@/core/data/hooks/queries/useWorkspaces'

afterEach(() => {
    cleanup()
    // resetAllMocks（非 clearAllMocks）：mockImplementation 的用例级覆盖必须随用例结束
    // 恢复工厂原始实现（写面桩的 reject 覆盖同样随之还原），避免泄漏进后续用例
    vi.resetAllMocks()
})

/** 个人视角清单（user scope 五态齐备；daemon 在响应尾部恒量追加系统名单） */
const GLOBAL_SERVERS: McpServerInfo[] = [
    {
        name: 'context7', scope: 'user', transport: 'http', approval: null, conflictScopes: [], system: false,
        config: { type: 'http', url: 'https://mcp.context7.com/mcp' },
    },
    {
        name: 'files', scope: 'user', transport: 'stdio', approval: null, conflictScopes: [], system: false,
        config: { type: 'stdio', command: 'npx', args: ['-y', '@server/files'], env: { FILES_ROOT: '${HOME}/files' } },
    },
    {
        name: 'linear', scope: 'user', transport: 'http', approval: null, conflictScopes: [], system: false,
        config: { type: 'http', url: 'https://mcp.linear.app/mcp' },
    },
    {
        name: 'broken', scope: 'user', transport: 'stdio', approval: null, conflictScopes: [], system: false,
        config: { type: 'stdio', command: '/nonexistent/binary' },
    },
    {
        name: 'paused', scope: 'user', transport: 'http', approval: null, conflictScopes: [], system: false,
        config: { type: 'http', url: 'https://slow.example.com/mcp' },
    },
    {
        name: 'turned-off', scope: 'user', transport: 'stdio', approval: null, conflictScopes: [], system: false,
        config: { type: 'stdio', command: 'off-server' },
    },
]

/** 项目视角清单（project + local + user 合并，daemon 已按 local > project > user 归并） */
const WS_SERVERS: McpServerInfo[] = [
    {
        name: 'context7', scope: 'local', transport: 'http', approval: null, conflictScopes: ['user'], system: false,
        config: { type: 'http', url: 'https://mcp.context7.com/mcp', headers: { AUTH: '${CONTEXT7_TOKEN}' } },
    },
    {
        name: 'repo-docs', scope: 'project', transport: 'stdio', approval: 'pending', conflictScopes: [], system: false,
        config: { type: 'stdio', command: 'node', args: ['docs-server.js'] },
    },
    {
        name: 'approved-one', scope: 'project', transport: 'stdio', approval: 'approved', conflictScopes: [], system: false,
        config: { type: 'stdio', command: 'node', args: ['a.js'] },
    },
    {
        name: 'rejected-one', scope: 'project', transport: 'stdio', approval: 'rejected', conflictScopes: [], system: false,
        config: { type: 'stdio', command: 'node', args: ['r.js'] },
    },
    {
        name: 'global-shared', scope: 'user', transport: 'stdio', approval: null, conflictScopes: [], system: false,
        config: { type: 'stdio', command: 'shared' },
    },
]

/** 系统名单（daemon 在每个清单响应尾部恒量追加；scope=system 静态只读） */
const SYSTEM_SERVERS: McpServerInfo[] = [
    { name: 'mobi-core', scope: 'system', transport: 'sdk', approval: null, conflictScopes: [], system: true, config: {}, description: '会话核心工具' },
    { name: 'mobi-apps', scope: 'system', transport: 'sdk', approval: null, conflictScopes: [], system: true, config: {}, description: '应用工具' },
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
        isLoading: false,
    }))
    vi.mocked(useMcpStatus).mockImplementation((workspaceId: string) => ({
        statuses: workspaceId === 'global' ? GLOBAL_STATUS : WS_STATUS,
        isLoading: false,
    }))
}

/** 找某 server 的列表行（ManageRow 上的 data-mcp-name 锚点） */
function rowOf(name: string): HTMLElement {
    return screen.getByText(name).closest('[data-mcp-name]')!
}

describe('McpSection（票 03：tabs + 列表 + 状态徽标）', () => {
    it('默认个人 tab：只渲染 user scope 行，系统名单不出现；状态徽标与 scope/transport 徽标齐备', () => {
        mockByScope()
        render(<McpSection />)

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
        render(<McpSection />)

        const tabs = within(screen.getByTestId('mcp-tabs'))
        expect(tabs.getByText('settings.mcp.tabGlobal')).toBeTruthy()
        expect(tabs.getByText('Demo Workspace')).toBeTruthy()
        expect(tabs.getByText('settings.mcp.tabSystem')).toBeTruthy()
    })

    it('切换项目 tab：project + local + user 行合流，scope 徽标区分；系统行不出现', async () => {
        mockByScope()
        render(<McpSection />)

        fireEvent.click(within(screen.getByTestId('mcp-tabs')).getByText('Demo Workspace'))
        await waitFor(() => expect(screen.getByText('repo-docs')).toBeTruthy())

        expect(screen.getByText('settings.mcp.scope.local')).toBeTruthy()
        expect(screen.getAllByText('settings.mcp.scope.project').length).toBe(3)
        // user scope 行也在此 cwd 生效（daemon 项目视角的合并口径）
        expect(screen.getByText('global-shared')).toBeTruthy()
        expect(screen.queryByText('mobi-apps')).toBeNull()
    })

    it('系统 tab：静态只读行 + 职责说明；无状态徽标、不可展开、可写区标记退场', async () => {
        mockByScope()
        render(<McpSection />)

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
        render(<McpSection />)

        const badge = rowOf('broken').querySelector('[data-mcp-status="failed"]')!
        expect(badge.getAttribute('title')).toBe('connect ECONNREFUSED 127.0.0.1:9')
    })

    it('needs-auth 行渲染「授权」占位钮（disabled，票 08 接通）', () => {
        mockByScope()
        render(<McpSection />)

        const btn = within(rowOf('linear')).getByRole('button', { name: 'settings.mcp.authorize' }) as HTMLButtonElement
        expect(btn.disabled).toBe(true)
    })
})

describe('McpSection（票 03：行详情展开）', () => {
    it('点击行展开详情：配置回显原样（${VAR} 不展开）+ 安全提示 stdio 档', () => {
        mockByScope()
        render(<McpSection />)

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
        render(<McpSection />)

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

    it('failed 行详情展示失败原因段', () => {
        mockByScope()
        render(<McpSection />)

        fireEvent.click(screen.getByText('broken'))
        const detail = screen.getByTestId('mcp-server-detail')
        expect(within(detail).getByText('settings.mcp.detail.error')).toBeTruthy()
        expect(within(detail).getByText('connect ECONNREFUSED 127.0.0.1:9')).toBeTruthy()
    })

    it('项目 tab 批准态只读展示：待批准/已拒绝附终端 claude 引导，已批准无引导', async () => {
        mockByScope()
        render(<McpSection />)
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
        render(<McpSection />)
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
        render(<McpSection />)

        const row = rowOf('files')
        fireEvent.keyDown(row, { key: 'Enter' })
        expect(screen.getByTestId('mcp-server-detail')).toBeTruthy()
    })
})

describe('McpSection（票 03：搜索过滤与空态/loading）', () => {
    it('搜索过滤当前 tab：命中保留、未命中隐藏；无命中显示搜索空态', () => {
        mockByScope()
        render(<McpSection />)

        fireEvent.change(screen.getByPlaceholderText('settings.mcp.searchPlaceholder'), { target: { value: 'context7' } })
        expect(screen.getByText('context7')).toBeTruthy()
        expect(screen.queryByText('files')).toBeNull()

        fireEvent.change(screen.getByPlaceholderText('settings.mcp.searchPlaceholder'), { target: { value: 'zzz-no-hit' } })
        expect(screen.getByText('settings.mcp.searchEmpty')).toBeTruthy()
    })

    it('项目 tab 搜索同样生效（过滤当前 tab 而非全局）', async () => {
        mockByScope()
        render(<McpSection />)
        fireEvent.click(within(screen.getByTestId('mcp-tabs')).getByText('Demo Workspace'))
        await waitFor(() => expect(screen.getByText('repo-docs')).toBeTruthy())

        fireEvent.change(screen.getByPlaceholderText('settings.mcp.searchPlaceholder'), { target: { value: 'repo' } })
        expect(screen.getByText('repo-docs')).toBeTruthy()
        expect(screen.queryByText('global-shared')).toBeNull()
    })

    it('空列表显示空态文案', () => {
        vi.mocked(useWorkspaces).mockReturnValue({ data: [] } as never)
        vi.mocked(useMcpServers).mockReturnValue({ servers: [], isLoading: false })
        vi.mocked(useMcpStatus).mockReturnValue({ statuses: [], isLoading: false })
        render(<McpSection />)

        expect(screen.getByText('settings.mcp.empty')).toBeTruthy()
    })

    it('加载中显示骨架（role=status 占位）', () => {
        vi.mocked(useWorkspaces).mockReturnValue({ data: [] } as never)
        vi.mocked(useMcpServers).mockReturnValue({ servers: [], isLoading: true })
        vi.mocked(useMcpStatus).mockReturnValue({ statuses: [], isLoading: false })
        render(<McpSection />)

        expect(screen.getAllByRole('status').length).toBeGreaterThan(0)
    })
})

describe('McpSection（票 05：写面入口与弹窗）', () => {
    /** 新用例包 AntdApp：弹窗的 message toast 走 App 上下文（WorkspaceFormModal 测试同手势） */
    function renderSection() {
        return render(
            <AntdApp>
                <McpSection />
            </AntdApp>,
        )
    }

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
        expect(mockRemoveAsync).toHaveBeenCalledWith({ name: 'files', viewId: 'global' })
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
