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
 * McpServerFormDialog 组件测试（mcp-mgmt 票 05）：新建/编辑提交流程（mock API）、
 * 表单/JSON 双模式切换不丢已填数据、校验错误就地展示与前端拦截、daemon 400 错误
 * 透传展示、编辑确认步明示清授权代价。
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { App as AntdApp } from 'antd'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { McpServerInfo } from '@mobi/shared'

// ============ 稳定 mock 引用（返回新引用会致 effect 无限循环——工作区已知坑） ============

const mockCreateAsync = vi.hoisted(() => vi.fn(async () => ({ data: { servers: [] } })))
const mockEditAsync = vi.hoisted(() => vi.fn(async () => ({ data: { servers: [] } })))
vi.mock('@/core/data/hooks/queries/useMcp', () => ({
    useMcpCreate: () => ({ mutateAsync: mockCreateAsync, isPending: false }),
    useMcpEdit: () => ({ mutateAsync: mockEditAsync, isPending: false }),
}))

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (k: string) => k }),
    initReactI18next: { type: '3rd-party', init: () => {} },
}))

// 端别受控（setup.ts 的 matchMedia mock 恒不匹配 → useIsMobile 恒 true，需显式钉住）
const mobileState = vi.hoisted(() => ({ current: false }))
vi.mock('@/core/data/hooks/useMediaQuery', () => ({
    useIsMobile: () => mobileState.current,
}))

import { McpServerFormDialog } from '@/features/settings/mcp/McpServerFormDialog'

/** 编辑回填 fixture：stdio 全字段（与票 03 测试同源形状） */
const EDIT_SERVER: McpServerInfo = {
    name: 'files', scope: 'user', transport: 'stdio', approval: null, conflictScopes: [],
    config: { type: 'stdio', command: 'npx', args: ['-y', '@server/files'], env: { FILES_ROOT: '${HOME}/files' } },
}

function renderDialog(props: { server?: McpServerInfo | null; onClose?: () => void } = {}) {
    const onClose = props.onClose ?? vi.fn()
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
        <QueryClientProvider client={qc}>
            <AntdApp>
                <McpServerFormDialog open onClose={onClose} server={props.server ?? null} viewId="global" />
            </AntdApp>
        </QueryClientProvider>,
    )
    return { onClose }
}

/** 弹窗底部主按钮（footer 在 DOM 末尾，querySelectorAll 序取最后一个 = 主钮，WorkspaceFormModal 同手势） */
function okButton(): HTMLButtonElement {
    const btns = [...document.querySelectorAll('[role="dialog"] button')].filter(
        (b): b is HTMLButtonElement => b instanceof HTMLButtonElement,
    )
    const btn = btns[btns.length - 1]
    if (!btn) throw new Error('ok button not found')
    return btn
}

function nameInput(): HTMLInputElement {
    return screen.getByLabelText('settings.mcp.form.name') as HTMLInputElement
}

/** 打开传输类型下拉并选中（自管 Select：pointerDown 开菜单 → click 选项，Select.test 同手势） */
function pickTransport(value: string) {
    fireEvent.pointerDown(screen.getByRole('combobox', { name: 'settings.mcp.form.transport' }), { button: 0, pointerType: 'mouse' })
    fireEvent.click(screen.getByRole('option', { name: value }))
}

/** JSON 模式文本域 */
function jsonArea(): HTMLTextAreaElement {
    return screen.getByTestId('mcp-json-textarea') as HTMLTextAreaElement
}

function switchMode(mode: '表单' | 'JSON') {
    fireEvent.click(screen.getByRole('button', { name: mode === '表单' ? 'settings.mcp.form.modeForm' : 'settings.mcp.form.modeJson' }))
}

beforeEach(() => {
    mockCreateAsync.mockClear()
    mockEditAsync.mockClear()
    mockCreateAsync.mockResolvedValue({ data: { servers: [] } })
    mockEditAsync.mockResolvedValue({ data: { servers: [] } })
})

afterEach(() => {
    cleanup()
    mobileState.current = false
})

describe('McpServerFormDialog（新建：表单模式）', () => {
    it('渲染新建标题与名称输入，传输类型默认 stdio', () => {
        renderDialog()
        expect(screen.getByText('settings.mcp.form.createTitle')).toBeInTheDocument()
        expect(nameInput()).toBeEnabled()
        expect(screen.getByRole('combobox', { name: 'settings.mcp.form.transport' })).toHaveTextContent('stdio')
    })

    it('前端先行拦截：空名 / 保留名提交不发请求，错误就地展示', async () => {
        renderDialog()
        fireEvent.click(okButton())
        // 字段错误经 FieldMessage 渲染（sr-only 副本 + 可见词组两份），存在性断言用 getAllByText
        expect((await screen.findAllByText('settings.mcp.form.nameRequired')).length).toBeGreaterThan(0)
        expect(mockCreateAsync).not.toHaveBeenCalled()

        fireEvent.change(nameInput(), { target: { value: 'workspace' } })
        fireEvent.click(okButton())
        // t mock 裸键返回（nameReserved 的插值文案由 locale parity 锁定，见 locale 断言测试）
        expect((await screen.findAllByText('settings.mcp.form.nameReserved')).length).toBeGreaterThan(0)
        expect(mockCreateAsync).not.toHaveBeenCalled()
    })

    it('stdio 必填拦截：缺 command 提交不发请求', async () => {
        renderDialog()
        fireEvent.change(nameInput(), { target: { value: 'files' } })
        fireEvent.click(okButton())
        expect((await screen.findAllByText('settings.mcp.form.commandRequired')).length).toBeGreaterThan(0)
        expect(mockCreateAsync).not.toHaveBeenCalled()
    })

    it('合法 stdio 表单提交：mode=form DTO（空 args/env 键省略），成功后关窗', async () => {
        const onClose = vi.fn()
        renderDialog({ onClose })
        fireEvent.change(nameInput(), { target: { value: 'files' } })
        fireEvent.change(screen.getByLabelText('settings.mcp.form.command'), { target: { value: 'npx' } })

        fireEvent.click(okButton())
        await waitFor(() => expect(mockCreateAsync).toHaveBeenCalledTimes(1))
        expect(mockCreateAsync).toHaveBeenCalledWith({
            request: { mode: 'form', name: 'files', form: { transport: 'stdio', command: 'npx' }, scope: 'user' },
            viewId: 'global',
        })
        await waitFor(() => expect(onClose).toHaveBeenCalled())
    })

    it('args / env 行编辑进请求（env 键值成对）', async () => {
        renderDialog()
        fireEvent.change(nameInput(), { target: { value: 'files' } })
        fireEvent.change(screen.getByLabelText('settings.mcp.form.command'), { target: { value: 'npx' } })

        // 加一条参数、一组环境变量
        fireEvent.click(screen.getByRole('button', { name: 'settings.mcp.form.argsAdd' }))
        fireEvent.change(screen.getByLabelText('settings.mcp.form.args-1'), { target: { value: '-y' } })
        fireEvent.click(screen.getByRole('button', { name: 'settings.mcp.form.envAdd' }))
        fireEvent.change(screen.getByLabelText('settings.mcp.form.env-key-1'), { target: { value: 'FILES_ROOT' } })
        fireEvent.change(screen.getByLabelText('settings.mcp.form.env-value-1'), { target: { value: '${HOME}/files' } })

        fireEvent.click(okButton())
        await waitFor(() => expect(mockCreateAsync).toHaveBeenCalledWith({
            request: {
                mode: 'form',
                name: 'files',
                form: {
                    transport: 'stdio',
                    command: 'npx',
                    args: ['-y'],
                    env: { FILES_ROOT: '${HOME}/files' },
                },
                scope: 'user',
            },
            viewId: 'global',
        }))
    })

    it('env 行有值无键：就地报错且不提交（不静默丢值）', async () => {
        renderDialog()
        fireEvent.change(nameInput(), { target: { value: 'files' } })
        fireEvent.change(screen.getByLabelText('settings.mcp.form.command'), { target: { value: 'npx' } })
        fireEvent.click(screen.getByRole('button', { name: 'settings.mcp.form.envAdd' }))
        fireEvent.change(screen.getByLabelText('settings.mcp.form.env-value-1'), { target: { value: 'V' } })

        fireEvent.click(okButton())
        expect(await screen.findByText('settings.mcp.form.keyRequired')).toBeInTheDocument()
        expect(mockCreateAsync).not.toHaveBeenCalled()
    })

    it('传输类型切 http：动态字段换 url / headers', async () => {
        renderDialog()
        fireEvent.change(nameInput(), { target: { value: 'ctx' } })
        pickTransport('http')

        fireEvent.change(screen.getByLabelText('settings.mcp.form.url'), { target: { value: 'https://x.example/mcp' } })
        fireEvent.click(screen.getByRole('button', { name: 'settings.mcp.form.headersAdd' }))
        fireEvent.change(screen.getByLabelText('settings.mcp.form.headers-key-1'), { target: { value: 'AUTH' } })
        fireEvent.change(screen.getByLabelText('settings.mcp.form.headers-value-1'), { target: { value: 't' } })

        fireEvent.click(okButton())
        await waitFor(() => expect(mockCreateAsync).toHaveBeenCalledWith({
            request: {
                mode: 'form',
                name: 'ctx',
                form: { transport: 'http', url: 'https://x.example/mcp', headers: { AUTH: 't' } },
                scope: 'user',
            },
            viewId: 'global',
        }))
    })
})

describe('McpServerFormDialog（新建：JSON 模式）', () => {
    it('表单 → JSON 切换：已填字段序列化进文本；切回表单数据不丢', () => {
        renderDialog()
        fireEvent.change(screen.getByLabelText('settings.mcp.form.command'), { target: { value: 'npx' } })
        fireEvent.click(screen.getByRole('button', { name: 'settings.mcp.form.argsAdd' }))
        fireEvent.change(screen.getByLabelText('settings.mcp.form.args-1'), { target: { value: '-y' } })

        switchMode('JSON')
        const serialized = JSON.parse(jsonArea().value) as Record<string, unknown>
        expect(serialized).toEqual({ type: 'stdio', command: 'npx', args: ['-y'] })

        switchMode('表单')
        expect(screen.getByDisplayValue('npx')).toBeInTheDocument()
        expect(screen.getByDisplayValue('-y')).toBeInTheDocument()
    })

    it('JSON 模式提交 ws 配置：mode=json 原样透传', async () => {
        renderDialog()
        fireEvent.change(nameInput(), { target: { value: 'bridge' } })
        switchMode('JSON')
        fireEvent.change(jsonArea(), { target: { value: '{"type":"ws","url":"wss://x"}' } })

        fireEvent.click(okButton())
        await waitFor(() => expect(mockCreateAsync).toHaveBeenCalledWith({
            request: { mode: 'json', name: 'bridge', json: { type: 'ws', url: 'wss://x' }, scope: 'user' },
            viewId: 'global',
        }))
    })

    it('JSON 模式非法文本：拦截展示且不发请求', async () => {
        renderDialog()
        fireEvent.change(nameInput(), { target: { value: 'bridge' } })
        switchMode('JSON')
        fireEvent.change(jsonArea(), { target: { value: '{oops' } })

        fireEvent.click(okButton())
        expect(await screen.findByText('settings.mcp.form.jsonInvalid')).toBeInTheDocument()
        expect(mockCreateAsync).not.toHaveBeenCalled()
    })

    it('选择 ws 传输类型：自动落 JSON 模式（ws 无表单形态）', () => {
        renderDialog()
        pickTransport('ws')
        expect(screen.getByTestId('mcp-json-textarea')).toBeInTheDocument()
    })

    it('JSON 不可表达示配置时切回表单被拦：留在 JSON 模式提示', () => {
        renderDialog()
        switchMode('JSON')
        fireEvent.change(jsonArea(), { target: { value: '{"type":"ws","url":"wss://x"}' } })

        switchMode('表单')
        expect(screen.getByText('settings.mcp.form.jsonNotFormable')).toBeInTheDocument()
        // 留在 JSON 模式，文本原样
        expect(jsonArea().value).toContain('"ws"')
    })
})

describe('McpServerFormDialog（daemon 错误透传）', () => {
    it('daemon 400 校验拦截：CLI 错误文案就地展示，弹窗不关可重试', async () => {
        const onClose = vi.fn()
        mockCreateAsync.mockRejectedValueOnce({ response: { data: { error: 'Cannot add MCP server "x": this name is reserved.' } } })
        renderDialog({ onClose })
        fireEvent.change(nameInput(), { target: { value: 'x' } })
        fireEvent.change(screen.getByLabelText('settings.mcp.form.command'), { target: { value: 'npx' } })

        fireEvent.click(okButton())
        expect(await screen.findByText('Cannot add MCP server "x": this name is reserved.')).toBeInTheDocument()
        expect(onClose).not.toHaveBeenCalled()
    })

    it('daemon 502 CLI 失败：stderr 原文透传展示', async () => {
        mockCreateAsync.mockRejectedValueOnce({ response: { data: { error: 'spawn claude mcp failed' } } })
        renderDialog()
        fireEvent.change(nameInput(), { target: { value: 'x' } })
        fireEvent.change(screen.getByLabelText('settings.mcp.form.command'), { target: { value: 'npx' } })

        fireEvent.click(okButton())
        expect(await screen.findByText('spawn claude mcp failed')).toBeInTheDocument()
    })
})

describe('McpServerFormDialog（编辑：两步确认）', () => {
    it('编辑回填：command/args/env 预填，名称固定不可改', () => {
        renderDialog({ server: EDIT_SERVER })
        expect(screen.getByText('settings.mcp.form.editTitle')).toBeInTheDocument()
        expect(nameInput()).toBeDisabled()
        expect(screen.getByDisplayValue('files')).toBeInTheDocument()
        expect(screen.getByDisplayValue('npx')).toBeInTheDocument()
        expect(screen.getByDisplayValue('-y')).toBeInTheDocument()
        expect(screen.getByDisplayValue('${HOME}/files')).toBeInTheDocument()
    })

    it('编辑提交先进确认步：明示清除 OAuth 授权（官方语义）；确认后带原名单发 edit 请求', async () => {
        const onClose = vi.fn()
        renderDialog({ server: EDIT_SERVER, onClose })

        fireEvent.click(okButton())
        // 确认步：警告文案 + 返回/确认双钮
        expect(await screen.findByText('settings.mcp.editConfirm.warning')).toBeInTheDocument()
        expect(mockEditAsync).not.toHaveBeenCalled()

        fireEvent.click(screen.getByTestId('mcp-edit-confirm'))
        await waitFor(() => expect(mockEditAsync).toHaveBeenCalledTimes(1))
        expect(mockEditAsync).toHaveBeenCalledWith({
            name: 'files',
            request: {
                mode: 'form',
                form: {
                    transport: 'stdio',
                    command: 'npx',
                    args: ['-y', '@server/files'],
                    env: { FILES_ROOT: '${HOME}/files' },
                },
                scope: 'user',
                expectedConfig: EDIT_SERVER.config,
            },
            viewId: 'global',
        })
        await waitFor(() => expect(onClose).toHaveBeenCalled())
    })

    it('确认步可返回修改（已填内容保持），返回后再提交重新进确认步', async () => {
        renderDialog({ server: EDIT_SERVER })

        fireEvent.click(okButton())
        expect(await screen.findByText('settings.mcp.editConfirm.warning')).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'settings.mcp.editConfirm.back' }))

        // 回到编辑步：表单仍在且数据未丢
        expect(screen.getByDisplayValue('npx')).toBeInTheDocument()
        expect(screen.queryByText('settings.mcp.editConfirm.warning')).toBeNull()

        fireEvent.click(okButton())
        expect(await screen.findByText('settings.mcp.editConfirm.warning')).toBeInTheDocument()
        expect(mockEditAsync).not.toHaveBeenCalled()
    })

    it('自动恢复失败且目标缺失时，用新增恢复原定义，而不是再次编辑', async () => {
        const onClose = vi.fn()
        mockEditAsync.mockRejectedValueOnce({ response: { data: { error: 'automatic recovery failed', editRecovery: 'missing' } } })
        renderDialog({ server: EDIT_SERVER, onClose })
        fireEvent.change(screen.getByLabelText('settings.mcp.form.command'), { target: { value: 'new-command' } })
        fireEvent.click(okButton())
        fireEvent.click(await screen.findByTestId('mcp-edit-confirm'))

        expect(await screen.findByText('automatic recovery failed')).toBeInTheDocument()
        expect(screen.queryByTestId('mcp-edit-confirm')).not.toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'settings.mcp.editConfirm.restore' }))
        await waitFor(() => expect(mockCreateAsync).toHaveBeenCalledWith({
            request: { mode: 'json', name: 'files', scope: 'user', json: EDIT_SERVER.config },
            viewId: 'global',
        }))
        expect(mockEditAsync).toHaveBeenCalledTimes(1)
        await waitFor(() => expect(onClose).toHaveBeenCalled())
    })

    it('外部修改冲突要求重新打开当前定义，不重复提交旧草稿', async () => {
        mockEditAsync.mockRejectedValueOnce({ response: { data: { error: 'definition changed', editRecovery: 'conflict' } } })
        renderDialog({ server: EDIT_SERVER })
        fireEvent.click(okButton())
        fireEvent.click(await screen.findByTestId('mcp-edit-confirm'))

        expect(await screen.findByText('definition changed')).toBeInTheDocument()
        expect(screen.queryByTestId('mcp-edit-confirm')).not.toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'settings.mcp.editConfirm.restore' })).not.toBeInTheDocument()
    })

    it('编辑确认失败（daemon 502）：错误透传展示，弹窗不关', async () => {
        const onClose = vi.fn()
        mockEditAsync.mockRejectedValueOnce({ response: { data: { error: 're-add failed: bad command' } } })
        renderDialog({ server: EDIT_SERVER, onClose })

        fireEvent.click(okButton())
        await screen.findByText('settings.mcp.editConfirm.warning')
        fireEvent.click(screen.getByTestId('mcp-edit-confirm'))

        expect(await screen.findByText('re-add failed: bad command')).toBeInTheDocument()
        expect(onClose).not.toHaveBeenCalled()
    })
})
