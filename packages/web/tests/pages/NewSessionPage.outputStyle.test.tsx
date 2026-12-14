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
 * NewSessionPage 参数区 output style 选择器规格。
 *
 * - 默认选中「跟随 CC 设置」（不携带字段 spawn，CC settings 默认 style 保持权威）
 * - 下拉展开后「跟随 CC 设置」+ 五个内置选项完整（Default / Proactive / Concise / Explanatory / Learning）
 * - 选中 Explanatory 后提交 → spawnSession 收到 outputStyle: 'Explanatory'（CC 规范形）
 * - 显式选中 Default 后提交 → spawnSession 收到 outputStyle: 'default'
 * - 不改默认直接提交 → spawnSession 入参不含 outputStyle 字段
 *
 * 环境注入：通过 localStorage「最近使用工作区」恢复路径预选工作区（绕开
 * EnvironmentBar 交互），让 gate（目录）直接通过以便提交。
 *
 * Select 交互说明：底座是 morph-select（CompactHoverSelect 壳）——触发器是
 * role=combobox 的 button（click 展开），选项 role=option 同文档渲染；
 * identity i18n mock 下「跟随 CC 设置」项 label 即 i18n key 原文。
 * 选择器规格走空输入创建；创建意图规格用真实编辑器粘贴内容后点击提交圆钮。
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, fireEvent, waitFor, cleanup, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { ConfigProvider, App as AntdApp } from 'antd'
import '@testing-library/jest-dom/vitest'
import { DEFAULT_MODEL, type ModelInfo, type Workspace } from '@mobi/shared'
import { NewSessionPage } from '@/pages/NewSessionPage'

// jsdom 无 matchMedia：morph 动效打桩成立即达（尺寸 spring 不必真跑）
vi.mock('motion/react', async (importOriginal) => {
    const { motionReactStub } = await import('../helpers/motionReactStub')
    return motionReactStub(importOriginal)
})

// —— mock spawn mutation：模块级稳定引用（mock 对象跨渲染保持同一身份，避免 effect 无限循环）——
const { spawnSpy } = vi.hoisted(() => ({ spawnSpy: vi.fn() }))
vi.mock('@/core/data/hooks/mutations/useSpawnSession', () => ({
    useSpawnSession: () => ({
        spawnSession: spawnSpy,
        isPending: false,
        error: null,
    }),
}))

// —— mock 画板载体：React.lazy 仍会在挂载时触发 excalidraw 模块图加载（open-color.json
//    在 vitest 下无 JSON import attribute 而炸），本规格与其无关，桩掉 ——
vi.mock('@/features/sketchpad/SketchDrawer', () => ({ SketchDrawer: () => null }))

// —— mock 数据 hooks：单工作区，工作区经 localStorage 恢复路径自动选中 ——
// 注意 machines 必须是模块级稳定引用：capTarget 依赖 machines，逐渲染新数组会让
// capabilities 链路 effect 无限循环（worker 空转挂死，见 useMobiApi 稳定 mock 同款坑）
const { stableMachines } = vi.hoisted(() => ({ stableMachines: [] as never[] }))
vi.mock('@/core/data/hooks/queries/useMachines', () => ({
    useMachines: () => ({ machines: stableMachines, isLoading: false }),
}))
// —— mock daemon 状态（宿主身份/就绪源；单机无机器选择，ticket 201）——
vi.mock('@/core/data/hooks/queries/useDaemonStatus', () => ({
    useDaemonStatus: () => ({
        status: { status: 'ok', host: { hostname: 'test-host', platform: 'darwin', homeDir: '/home/u' } },
        isLoading: false,
    }),
}))
const TEST_WORKSPACE: Workspace = {
    id: 'p1',
    namespace: 'personal',
    machineId: 'm1',
    name: 'demo',
    folders: [{ path: '/home/u/demo', primary: true }],
    createdAt: 0,
    updatedAt: 0,
    seq: 0,
}
vi.mock('@/core/data/hooks/queries/useWorkspaces', () => ({
    useWorkspaces: () => ({ data: [TEST_WORKSPACE] }),
}))

// 只替换宿主返回的数据；模型校正、编辑器和附件上传流程均走真实页面接线。
const noop = async () => ({ data: { success: false } })
let hostModels: ModelInfo[] | null = null
const uploadFile = async () => ({ data: { success: true, path: '.mobi/fixture.txt' } })
vi.mock('@/core/data/hooks/queries/useDirectoryCapabilities', () => ({
    useDirectoryCapabilities: () => ({
        metadata: hostModels && { models: hostModels },
        metadataLoading: false,
        commands: [],
        searchFiles: noop,
        listDirectory: noop,
        uploadFile,
        deleteUpload: noop,
    }),
}))
vi.mock('@/features/composer/useDirectoryCommands', () => ({
    useDirectoryCommands: () => ({ commandsData: undefined, isLoading: false }),
}))

// —— mock router：useSearch 无 param（走 localStorage 恢复路径）——
const mockNavigate = vi.fn()
vi.mock('@tanstack/react-router', () => ({
    useNavigate: () => mockNavigate,
    useSearch: () => ({}),
}))

// —— mock i18n：identity t（placeholder/label 直返 key，便于定位）——
vi.mock('react-i18next', () => ({
    initReactI18next: { type: '3rdParty', init: () => {} },
    useTranslation: () => ({ t: (key: string) => key }),
}))

// 旧两步路径的独立消息请求也要纳入断言。
const { sendSpy } = vi.hoisted(() => ({ sendSpy: vi.fn(async () => ({})) }))
vi.mock('@/core/data/api/client', () => ({
    useMobiApi: () => ({ messages: { send: sendSpy } }),
}))

// —— mock 指针媒体查询：桌面形态（Sender submitType=enter，子项不折叠）——
vi.mock('@/core/data/hooks/useMediaQuery', () => ({
    useHasFinePointer: () => true,
    useIsMobile: () => false,
}))

// —— 静态化布局组件：避免 router/动画上下文干扰 ——
vi.mock('@/features/layout/SidebarToggle', () => ({ SidebarToggle: () => null }))
vi.mock('@/features/layout/mobileMenu', () => ({ MobileMenuButton: () => null }))
vi.mock('@/ui/base/brand/Logo', () => ({ Logo: () => null }))
vi.mock('@/ui/shared/WorkspaceFormModal', () => ({ WorkspaceFormModal: () => null }))

beforeEach(() => {
    hostModels = null
    spawnSpy.mockReset()
    sendSpy.mockClear()
    mockNavigate.mockClear()
    spawnSpy.mockResolvedValue({ type: 'success', sessionId: 'sess-1' })
    // 预置「最近使用工作区」：进入页面即自动回选，gate 直接通过
    localStorage.setItem('mobi:newSession:lastUsedWorkspace', 'p1')
})
afterEach(() => {
    cleanup()
    localStorage.clear()
})

const wrapper = ({ children }: { children: ReactNode }) => (
    <ConfigProvider>
        <AntdApp>{children}</AntdApp>
    </ConfigProvider>
)

function renderPage() {
    return render(<NewSessionPage />, { wrapper })
}

/** 定位 output style 触发器：morph trigger（role=combobox 的 button），按选中值文本匹配
 *  （默认「跟随 CC 设置」的 i18n key，与权限/模型触发器区分——它们的选中值不含该 key） */
function outputStyleTrigger(selectedLabel = 'composer.outputStyleFollowSetting'): HTMLElement {
    const trigger = screen.getAllByRole('combobox')
        .filter(el => el.tagName === 'BUTTON')
        .find(el => el.textContent?.includes(selectedLabel))
    if (!(trigger instanceof HTMLElement)) throw new Error(`output style trigger not found: ${selectedLabel}`)
    return trigger
}

/** 展开 output style 下拉并点击含指定 label 的选项 */
async function selectOutputStyle(label: string) {
    fireEvent.click(outputStyleTrigger())
    const option = await screen.findByRole('option', { name: new RegExp(label) })
    fireEvent.click(option)
}

function submitButton() {
    return screen.getByRole('button', { name: /^(发送|composer\.send|创建会话|newSession\.create)$/ })
}

async function submit(expectedCount = 1) {
    fireEvent.click(submitButton())
    await waitFor(() => {
        expect(spawnSpy).toHaveBeenCalledTimes(expectedCount)
    })
}

describe('NewSessionPage output style 选择器', () => {
    it('默认选中「跟随 CC 设置」（Select 值显示 i18n key）', async () => {
        renderPage()
        // gate 经 localStorage 恢复路径通过后输入区启用，选择器随即渲染
        await waitFor(() => {
            expect(outputStyleTrigger()).not.toBeDisabled()
        })
        expect(outputStyleTrigger().textContent).toContain('composer.outputStyleFollowSetting')
    })

    it('下拉展开后「跟随 CC 设置」+ 五个内置选项完整（共 6 项）', async () => {
        renderPage()
        await waitFor(() => {
            expect(outputStyleTrigger()).not.toBeDisabled()
        })
        fireEvent.click(outputStyleTrigger())
        await screen.findByRole('option', { name: /composer\.outputStyleFollowSetting/ })
        const texts = screen.getAllByRole('option').map(el => el.textContent ?? '').join('\n')
        for (const label of ['composer.outputStyleFollowSetting', 'Default', 'Proactive', 'Concise', 'Explanatory', 'Learning']) {
            expect(texts).toContain(label)
        }
        expect(screen.getAllByRole('option')).toHaveLength(6)
    })

    it('选中 Explanatory 后提交 → spawnSession 收到 outputStyle: Explanatory（CC 规范形）', async () => {
        renderPage()
        await waitFor(() => {
            expect(outputStyleTrigger()).not.toBeDisabled()
        })
        await selectOutputStyle('Explanatory')
        await waitFor(() => {
            expect(outputStyleTrigger('Explanatory')).not.toBeDisabled()
        })

        await submit()
        expect(spawnSpy).toHaveBeenCalledWith(expect.objectContaining({
            outputStyle: 'Explanatory',
            directory: '/home/u/demo',
        }))
    })

    it('显式选中 Default 后提交 → spawnSession 收到 outputStyle: default（显式选择仍显式传）', async () => {
        renderPage()
        await waitFor(() => {
            expect(outputStyleTrigger()).not.toBeDisabled()
        })
        await selectOutputStyle('Default')
        await waitFor(() => {
            expect(outputStyleTrigger('Default')).not.toBeDisabled()
        })

        await submit()
        expect(spawnSpy).toHaveBeenCalledWith(expect.objectContaining({ outputStyle: 'default' }))
    })

    it('默认（跟随 CC 设置）直接提交 → spawnSession 入参不含 outputStyle 字段', async () => {
        renderPage()
        await waitFor(() => {
            expect(outputStyleTrigger()).not.toBeDisabled()
        })

        await submit()
        // 字段值 undefined（对象键存在但 JSON 序列化后不携带——CC settings 默认 style 保持权威）
        const input = spawnSpy.mock.calls[0][0] as Record<string, unknown>
        expect(input.outputStyle).toBeUndefined()
        expect(input.creationId).toMatch(UUID_V4)
        expect(input.firstMessage).toBeUndefined()
        expect(sendSpy).not.toHaveBeenCalled()
    })
})

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const findEditor = () => screen.findByRole('textbox', { name: 'composer.inputLabel' })

function pasteInto(editor: HTMLElement, text: string, html = '') {
    fireEvent.paste(editor, {
        clipboardData: {
            types: html ? ['text/plain', 'text/html'] : ['text/plain'],
            items: [],
            getData: (type: string) => type === 'text/plain' ? text : type === 'text/html' ? html : '',
        },
    })
}

describe('NewSessionPage 创建意图', () => {
    it('双击只提交一次；失败保留富文本，重试原请求成功后跳转，不另发消息', async () => {
        let respondWithFailure!: () => void
        spawnSpy.mockImplementationOnce(() => new Promise(resolve => {
            respondWithFailure = () => resolve({ type: 'error', message: 'Connection lost' })
        }))
        renderPage()
        pasteInto(await findEditor(), 'first message', '<p><strong>first message</strong></p>')
        expect(screen.getByText('first message', { selector: 'strong' })).toBeInTheDocument()

        const sendButton = submitButton()
        act(() => {
            sendButton.click()
            sendButton.click()
        })
        expect(spawnSpy).toHaveBeenCalledTimes(1)
        const firstInput = spawnSpy.mock.calls[0][0]

        await act(async () => { respondWithFailure() })
        expect(mockNavigate).not.toHaveBeenCalledWith(expect.objectContaining({ to: '/sessions/$sessionId' }))
        await screen.findByText('first message', { selector: 'strong' })

        expect(firstInput).toMatchObject({
            directory: '/home/u/demo',
            workspaceId: 'p1',
            creationId: expect.stringMatching(UUID_V4),
            firstMessage: {
                localId: expect.stringMatching(/\S/),
                content: [{ type: 'text', text: '**first message**' }],
            },
        })
        await submit(2)
        expect(spawnSpy).toHaveBeenLastCalledWith(firstInput)
        await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith({
            to: '/sessions/$sessionId', params: { sessionId: 'sess-1' },
        }))
        expect(sendSpy).not.toHaveBeenCalled()
    })

    it.each(['空白', '富文本与附件'])('结果未知后宿主模型清单到达，无修改重试仍重放%s的完整请求', async (draft) => {
        localStorage.setItem('mobi:newSession:model', 'opus')
        spawnSpy.mockResolvedValueOnce({ type: 'error', message: 'Connection lost' })
        const { rerender } = renderPage()
        if (draft !== '空白') {
            const editor = await findEditor()
            pasteInto(editor, 'first message', '<p><strong>first message</strong></p>')
            fireEvent.paste(editor, {
                clipboardData: {
                    types: ['Files'],
                    items: [{ kind: 'file', getAsFile: () => new File(['fixture'], 'fixture.txt', { type: 'text/plain' }) }],
                    getData: () => '',
                },
            })
            await screen.findByText('fixture.txt')
            await waitFor(() => expect(submitButton()).not.toBeDisabled())
        }
        await submit()
        const [firstInput] = spawnSpy.mock.calls[0]
        expect(firstInput).toMatchObject({ model: 'opus', creationId: expect.stringMatching(UUID_V4) })
        if (draft === '空白') {
            expect(firstInput.firstMessage).toBeUndefined()
        } else {
            expect(firstInput.firstMessage).toMatchObject({ content: [
                { type: 'document', filename: 'fixture.txt', source: { type: 'url', value: '.mobi/fixture.txt' } },
                { type: 'text', text: '**first message**' },
            ] })
        }

        hostModels = [{ value: 'new-model', displayName: 'New Model', description: 'host model' }]
        rerender(<NewSessionPage />)
        // 偏好与面板确实经过页面的自动校正，而不是让测试直接设置表单值。
        await waitFor(() => expect(localStorage.getItem('mobi:newSession:model')).toBe(DEFAULT_MODEL))
        expect(screen.getAllByRole('button', { name: 'newSession.model' })[0]).toHaveTextContent('Auto')
        if (draft !== '空白') {
            expect(screen.getByText('first message', { selector: 'strong' })).toBeInTheDocument()
            expect(screen.getByText('fixture.txt')).toBeInTheDocument()
        }
        await submit(2)
        expect(spawnSpy).toHaveBeenLastCalledWith(firstInput)
    })

    it.each(['正文', '配置'])('失败后修改%s再提交，生成新的创建及消息标识', async (changed) => {
        spawnSpy.mockResolvedValueOnce({ type: 'error', message: 'Connection lost' })
        renderPage()
        pasteInto(await findEditor(), 'First message')
        await submit()
        const editor = await findEditor()
        await waitFor(() => expect(editor).toHaveTextContent('First message'))

        if (changed === '正文') {
            pasteInto(editor, ' revised')
            expect(editor).toHaveTextContent('First message revised')
        } else {
            await selectOutputStyle('Explanatory')
        }

        await submit(2)
        const [first, second] = spawnSpy.mock.calls.map(([input]) => input)
        expect(second).toMatchObject({
            creationId: expect.stringMatching(UUID_V4),
            firstMessage: {
                localId: expect.stringMatching(/\S/),
                content: [{ type: 'text', text: changed === '正文' ? 'First message revised' : 'First message' }],
            },
        })
        expect(second.outputStyle).toBe(changed === '配置' ? 'Explanatory' : undefined)
        expect(second.creationId).not.toBe(first.creationId)
        expect(second.firstMessage.localId).not.toBe(first.firstMessage.localId)
    })
})
