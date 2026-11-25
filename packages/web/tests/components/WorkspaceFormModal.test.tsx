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

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { App as AntdApp } from 'antd'
import type { ReactNode } from 'react'

// jsdom 没有 ResizeObserver（antd Modal/Select 等组件依赖）
beforeAll(() => {
    vi.stubGlobal('ResizeObserver', class {
        observe() {}
        unobserve() {}
        disconnect() {}
    })
})

afterEach(cleanup)

// ============ 稳定 mock 引用（返回新引用会致 effect 无限循环——工作区已知坑） ============

const daemonStatusResult = vi.hoisted(() => ({
    status: {
        status: 'ok',
        host: { hostname: 'dev-box', platform: 'darwin', homeDir: '/home/u' },
        executor: null,
    },
    isLoading: false,
}))
vi.mock('@/core/data/hooks/queries/useDaemonStatus', () => ({
    useDaemonStatus: () => daemonStatusResult,
}))

const createMutateAsync = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
const updateMutateAsync = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
const createMutationResult = vi.hoisted(() => ({ mutateAsync: createMutateAsync, isPending: false }))
const updateMutationResult = vi.hoisted(() => ({ mutateAsync: updateMutateAsync, isPending: false }))
vi.mock('@/core/data/hooks/mutations/useWorkspaceMutations', () => ({
    useCreateWorkspace: () => createMutationResult,
    useUpdateWorkspace: () => updateMutationResult,
}))

const listingResult = vi.hoisted(() => ({ options: [], isLoading: false }))
vi.mock('@/core/data/hooks/useDirectoryListing', () => ({
    useDirectoryListing: () => listingResult,
    parsePrefixInput: vi.fn(),
}))

vi.mock('react-i18next', async (orig) => {
    const actual = await orig()
    return {
        ...actual,
        useTranslation: () => ({ t: (k: string) => k }),
    }
})

// 端别受控（setup.ts 的 matchMedia mock 恒不匹配 → useIsMobile 恒 true，需显式钉住）
const mobileState = vi.hoisted(() => ({ current: false }))
vi.mock('@/core/data/hooks/useMediaQuery', () => ({
    useIsMobile: () => mobileState.current,
}))

import { WorkspaceFormModal } from '@/ui/shared/WorkspaceFormModal'
import type { Workspace } from '@/core/data/api/types'

function makeWorkspace(overrides: Partial<Workspace> = {}): Workspace {
    return {
        id: 'p1',
        namespace: 'ns',
        name: 'Demo',
        folders: [{ path: '/home/u/demo', primary: true }],
        createdAt: 1,
        updatedAt: 1,
        seq: 1,
        ...overrides,
    }
}

function renderModal(workspace?: Workspace | null) {
    return render(
        <AntdApp>
            <WorkspaceFormModal open onClose={() => {}} workspace={workspace ?? null} />
        </AntdApp>,
    )
}

/** 弹窗底部主按钮（确定/保存）——Modal/sheet 均渲染在 body 门户，不能查 render 容器 */
function okButton(): HTMLButtonElement {
    // PC 走 uiarc Dialog（role=dialog，footer 在 body 之后）；移动端操作按钮在 sheet 内。
    // 双钮均 uiarc Button（css module 哈希类名），按 DOM 序取最后一个 = 主（提交）钮
    const selector = mobileState.current
        ? '[data-testid="bottom-sheet-surface"] button'
        : '[role="dialog"] button'
    const btns = [...document.querySelectorAll(selector)].filter((b): b is HTMLButtonElement => b instanceof HTMLButtonElement)
    const btn = btns[btns.length - 1]
    if (!btn) throw new Error('ok button not found')
    return btn
}

describe('WorkspaceFormModal（PC Modal 形态）', () => {
    it('编辑模式回填 name/folders', async () => {
        const workspace = makeWorkspace({
            folders: [
                { path: '/home/u/demo', primary: true },
                { path: '/home/u/demo/sub', primary: false },
            ],
        })
        renderModal(workspace)

        // 标题为编辑
        expect(await screen.findByText('workspace.edit')).toBeInTheDocument()
        // name 回填
        expect(screen.getByDisplayValue('Demo')).toBeInTheDocument()
        // 两个文件夹路径回填
        expect(screen.getByDisplayValue('/home/u/demo')).toBeInTheDocument()
        expect(screen.getByDisplayValue('/home/u/demo/sub')).toBeInTheDocument()
        // 回填即合法：提交可用
        expect(okButton()).toBeEnabled()
    })

    it('双 primary 校验门禁：提示报错 + 提交禁用', async () => {
        const workspace = makeWorkspace({
            folders: [
                { path: '/a', primary: true },
                { path: '/b', primary: true },
            ],
        })
        renderModal(workspace)

        // shared 出错误码，表单映射 i18n key（mock t 原样返回 key）
        expect(await screen.findByText('workspace.foldersInvalid')).toBeInTheDocument()
        expect(okButton()).toBeDisabled()
    })

    it('移除 primary 行后触发校验报错路径', async () => {
        const workspace = makeWorkspace({
            folders: [
                { path: '/a', primary: true },
                { path: '/b', primary: false },
            ],
        })
        renderModal(workspace)
        await screen.findByDisplayValue('/a')

        // 删除第一行（primary）→ 剩余无 primary → 报错 + 禁用
        const removeButtons = document.querySelectorAll('button[title="workspace.removeFolder"]')
        expect(removeButtons.length).toBe(2)
        fireEvent.click(removeButtons[0])

        await waitFor(() => {
            expect(screen.getByText('workspace.foldersInvalid')).toBeInTheDocument()
        })
        expect(okButton()).toBeDisabled()
        // 第一行已移除，只剩 /b
        expect(screen.queryByDisplayValue('/a')).toBeNull()
        expect(screen.getByDisplayValue('/b')).toBeInTheDocument()
    })

    it('合法编辑提交：走 update 分支；folders 未动时 patch 只传 name（不触发 hub 全量 folders 校验）', async () => {
        const workspace = makeWorkspace()
        renderModal(workspace)
        await screen.findByDisplayValue('Demo')

        fireEvent.click(okButton())

        await waitFor(() => {
            expect(updateMutateAsync).toHaveBeenCalledTimes(1)
        })
        expect(updateMutateAsync).toHaveBeenCalledWith({
            workspaceId: 'p1',
            patch: { name: 'Demo' },
        })
        expect(createMutateAsync).not.toHaveBeenCalled()
    })

    it('folders 被改动时提交携带新 folders（剥掉行 key）', async () => {
        const workspace = makeWorkspace()
        renderModal(workspace)
        const pathInput = await screen.findByRole('combobox', { name: 'workspace.folders' })
        fireEvent.change(pathInput, { target: { value: '/home/u/demo2' } })

        fireEvent.click(okButton())

        await waitFor(() => {
            expect(updateMutateAsync).toHaveBeenCalledWith({
                workspaceId: 'p1',
                patch: {
                    name: 'Demo',
                    folders: [{ path: '/home/u/demo2', primary: true }],
                },
            })
        })
    })
})

describe('WorkspaceFormModal（新建 + onCreated 回填）', () => {
    beforeEach(() => {
        // 本文件 mock 为 hoisted 共享实例，清掉前序 describe 的调用记录
        vi.clearAllMocks()
    })

    it('新建提交走 create 分支并回调 onCreated 携带创建出的实体', async () => {
        const createdWorkspace = makeWorkspace({ id: 'p-new', name: 'Fresh' })
        createMutateAsync.mockResolvedValueOnce(createdWorkspace)
        const onCreated = vi.fn()

        render(
            <AntdApp>
                <WorkspaceFormModal open onClose={() => {}} workspace={null} onCreated={onCreated} />
            </AntdApp>,
        )
        // 只填名称时 folder 路径仍为空 → 门禁拦截
        const nameInput = await screen.findByPlaceholderText('workspace.namePlaceholder')
        fireEvent.change(nameInput, { target: { value: 'Fresh' } })
        expect(await screen.findByText('workspace.folderPathRequired')).toBeInTheDocument()
        expect(okButton()).toBeDisabled()

        // 补上合法路径（homeDir=/home/u）后即可提交（路径输入是自管 Combobox）
        const pathInput = await screen.findByRole('combobox', { name: 'workspace.folders' })
        fireEvent.change(pathInput, { target: { value: '/home/u/fresh' } })
        await waitFor(() => {
            expect(okButton()).toBeEnabled()
        })

        fireEvent.click(okButton())

        await waitFor(() => {
            expect(createMutateAsync).toHaveBeenCalledWith({
                name: 'Fresh',
                folders: [{ path: '/home/u/fresh', primary: true }],
            })
        })
        // 创建出的实体原样回传，供调用方自动回填选中
        await waitFor(() => {
            expect(onCreated).toHaveBeenCalledWith(createdWorkspace)
        })
        expect(updateMutateAsync).not.toHaveBeenCalled()
    })

    it('先填目录即可生成名称，并以宿主绝对路径创建工作区', async () => {
        renderModal()
        const folder = await screen.findByRole('combobox', { name: 'workspace.folders' })
        expect(screen.queryByText('workspace.nameRequired')).not.toBeInTheDocument()
        expect(screen.queryByText('workspace.folderPathRequired')).not.toBeInTheDocument()
        expect(okButton()).toBeDisabled()

        const name = screen.getByPlaceholderText('workspace.namePlaceholder')
        fireEvent.change(folder, { target: { value: '~/first/' } })
        expect(name).toHaveValue('first')
        fireEvent.change(name, { target: { value: '自定义名称' } })
        fireEvent.change(folder, { target: { value: '~/second' } })
        expect(name).toHaveValue('自定义名称')
        fireEvent.click(okButton())

        await waitFor(() => expect(createMutateAsync).toHaveBeenCalledWith({
            name: '自定义名称', folders: [{ path: '/home/u/second', primary: true }],
        }))
    })

    it('home 外路径门禁：提示须位于宿主主目录内 + 提交禁用（与创建会话 cwd 同一约束）', async () => {
        renderModal(makeWorkspace())

        // 新建场景无初始快照：home 外路径整体拦截（hostHomeDir 来自 daemonStatus mock = /home/u）
        const pathInput = await screen.findByRole('combobox', { name: 'workspace.folders' })
        fireEvent.change(pathInput, { target: { value: '/etc/secret' } })

        expect(await screen.findByText('workspace.folderOutsideHome')).toBeInTheDocument()
        expect(okButton()).toBeDisabled()
    })

    it('存量 home 外工作区：folders 未动时纯改名可保存（patch 只传 name，不做 home 校验）', async () => {
        // 早于 hub 前置校验创建的存量工作区，folder 在 home 外（homeDir=/home/u）
        renderModal(makeWorkspace({
            folders: [{ path: '/etc/legacy', primary: true }],
        }))

        // 未动 folders：不触发 home 校验，可直接提交
        expect(okButton()).toBeEnabled()

        const nameInput = screen.getByDisplayValue('Demo')
        fireEvent.change(nameInput, { target: { value: 'Renamed' } })
        fireEvent.click(okButton())

        await waitFor(() => {
            // folders 未变不传——hub 对显式传入的 folders 做全量校验，纯改名不应被存量 path 连坐
            expect(updateMutateAsync).toHaveBeenCalledWith({
                workspaceId: 'p1',
                patch: { name: 'Renamed' },
            })
        })
    })
})

describe('WorkspaceFormModal（移动端底部 sheet 形态）', () => {
    beforeEach(() => {
        mobileState.current = true
    })

    afterEach(() => {
        mobileState.current = false
        cleanup()
    })

    it('渲染为底部 sheet 而非 Modal，表单与操作按钮可用', async () => {
        renderModal(makeWorkspace())

        expect(await screen.findByText('workspace.edit')).toBeInTheDocument()
        expect(document.querySelector('[data-testid="bottom-sheet-surface"]')).not.toBeNull()
        expect(document.querySelector('.ant-modal')).toBeNull()
        // 编辑回填即合法：sheet 内主按钮可用
        expect(okButton()).toBeEnabled()
        expect(screen.getByDisplayValue('Demo')).toBeInTheDocument()
    })

    it('校验不通过时禁用 sheet 内提交按钮', async () => {
        renderModal(makeWorkspace({
            folders: [
                { path: '/a', primary: true },
                { path: '/b', primary: true },
            ],
        }))

        expect(await screen.findByText('workspace.foldersInvalid')).toBeInTheDocument()
        expect(okButton()).toBeDisabled()
    })
})
