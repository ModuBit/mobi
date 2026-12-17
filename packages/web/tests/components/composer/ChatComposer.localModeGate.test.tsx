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
 * ChatComposer local 只读态附件闸（回归测试）。
 *
 * 背景：local 只读态曾有两道不一致的禁用闸——遮罩/发送钮走 chromeDisabled（含
 * showLocalModeCover），而拖拽/发送走 controlsDisabled（不含）。后果：遮罩盖住输入区
 * 但 drop 事件冒泡到 wrapper 仍命中 handler → processFiles 真实调 capabilities.uploadFile
 * 落服务端（附件卡可增删、发不出去、卸载后服务端留孤儿文件）。
 *
 * 本文件锁定修复后的契约：local 只读态下附件通道（拖放/粘贴）与发送同闸关闭，
 * 正常模式不受影响（防误伤）。
 */

import { describe, it, expect, vi, afterEach } from 'vitest'
import { useEffect, useRef } from 'react'
import { render, screen, fireEvent, createEvent, waitFor, cleanup, act } from '@testing-library/react'
import { App } from 'antd'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@testing-library/jest-dom/vitest'
import type { ChatInputHandle } from '@/ui/base/interactive/chat-input'
import { ChatComposer } from '@/pages/session/ChatComposer'
import { useComposerScaffold } from '@/features/composer/useComposerScaffold'
import { usePromptSuggestionStore } from '@/core/data/stores/promptSuggestionStore'

// mock i18n：key 直通桩（断言 key 而非文案；占位符随机取数的 returnObjects 分支
// 对字符串取 length 同样可用，不影响渲染）
vi.mock('react-i18next', () => ({
    initReactI18next: { type: '3rdParty', init: () => {} },
    useTranslation: () => ({
        t: (key: string) => key,
    }),
}))

// 能力探测 mock：uploadFile 间谍是本测试的核心断言点（local 只读态绝不可被调用）
const { uploadFileSpy, deleteUploadSpy, capabilitiesStub } = vi.hoisted(() => {
    const uploadFileSpy = vi.fn(async () => ({ data: { success: true, path: '/uploads/a.txt' } }))
    const deleteUploadSpy = vi.fn(async () => ({ data: { success: true } }))
    const capabilitiesStub = {
        metadata: null,
        metadataLoading: false,
        commands: [],
        searchFiles: vi.fn(async () => ({ data: { success: false } })),
        listDirectory: vi.fn(async () => ({ data: { success: false } })),
        uploadFile: uploadFileSpy,
        deleteUpload: deleteUploadSpy,
        replaceUpload: vi.fn(async () => ({ data: { success: true, path: '/uploads/a.txt' } })),
    }
    return { uploadFileSpy, deleteUploadSpy, capabilitiesStub }
})

vi.mock('@/core/data/hooks/queries/useDirectoryCapabilities', () => ({
    useDirectoryCapabilities: () => capabilitiesStub,
}))

vi.mock('@/core/data/hooks/queries/useSDKMetadata', () => ({
    useSDKMetadata: () => ({ data: undefined }),
}))

vi.mock('@/features/composer/useDirectoryCommands', () => ({
    useDirectoryCommands: () => ({ data: undefined, isLoading: false }),
}))

// ChatComposer 的子树还会引 api client（extractApiError 等），保留真实导出、
// 仅替换 useMobiApi 为稳定引用（mock 对象跨渲染同一身份，避免 effect 循环）
vi.mock('@/core/data/api/client', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/core/data/api/client')>()
    return {
        ...actual,
        useMobiApi: () => ({
            sessions: {
                clearRuntimeStateFields: vi.fn(async () => ({})),
                searchFiles: vi.fn(async () => ({ data: { success: false } })),
                listDirectory: vi.fn(async () => ({ data: { success: false } })),
            },
        }),
    }
})

vi.mock('@/core/data/hooks/mutations/useSwitchOutputStyle', () => ({
    useSwitchOutputStyle: () => ({ mutate: vi.fn(), isPending: false }),
}))

// vitest 未开 globals，渲染型测试必须显式 cleanup，否则 DOM 跨用例累积
const { screenSize } = vi.hoisted(() => ({ screenSize: { mobile: false, fine: undefined as boolean | undefined } }))
vi.mock('@/core/data/hooks/useMediaQuery', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/core/data/hooks/useMediaQuery')>(),
    useIsMobile: () => screenSize.mobile,
    useHasFinePointer: () => screenSize.fine ?? !screenSize.mobile,
}))

afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    screenSize.mobile = false
    screenSize.fine = undefined
    uploadFileSpy.mockClear()
    deleteUploadSpy.mockClear()
})

function renderComposer(props: Partial<Parameters<typeof ChatComposer>[0]> = {}) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return render(
        <QueryClientProvider client={queryClient}>
            <App>
                <ChatComposer sessionId="s1" onSend={vi.fn()} {...props} />
            </App>
        </QueryClientProvider>,
    )
}

function makeFile(name = 'a.txt'): File {
    return new File(['hello'], name, { type: 'text/plain' })
}

/** 在目标元素上派发带 dataTransfer 的 drop 事件（jsdom 构造器不支持 dataTransfer，需手动挂） */
function dispatchDrop(target: Element, files: File[]) {
    const event = createEvent.drop(target)
    Object.defineProperty(event, 'dataTransfer', { value: { files } })
    fireEvent(target, event)
}

describe('ChatComposer local 只读态附件闸', () => {
    it('local 只读态：拖放文件不触发上传、不弹附件卡', () => {
        renderComposer({ mode: 'local' })
        // 遮罩已盖住输入区（前置确认）
        expect(screen.getByText('composer.localModeReadonly')).toBeInTheDocument()

        // drop 落在遮罩文本上（真实场景：遮罩无 stopPropagation，事件冒泡到 wrapper 命中 handler）
        dispatchDrop(screen.getByText('composer.localModeReadonly'), [makeFile()])

        expect(uploadFileSpy).not.toHaveBeenCalled()
        expect(screen.queryByText('a.txt')).toBeNull()
    })

    it('正常模式：拖放文件仍可上传（防误伤）', async () => {
        renderComposer({}) // mode 缺省 = 正常会话

        // drop 落在 composer-card（wrapper 的后代）：冒泡命中 wrapper 的 React onDrop；
        // 刻意不落编辑器元素——jsdom 无 elementFromPoint，ProseMirror 原生 drop handler
        // 会在 posAtCoords 处抛错（测试无关噪声）
        const card = document.querySelector('.composer-card') as HTMLElement
        dispatchDrop(card, [makeFile()])

        await waitFor(() => {
            expect(uploadFileSpy).toHaveBeenCalledWith(makeFile(), expect.objectContaining({ onProgress: expect.any(Function) }))
        })
        // 附件卡正常出现
        await waitFor(() => {
            expect(screen.getByText('a.txt')).toBeInTheDocument()
        })
    })

    it('local 只读态：发送钮卸载；正常模式发送钮在场（同一断言对照）', () => {
        const { unmount } = renderComposer({ mode: 'local' })
        // SubmitButton（composer 内唯一 ArrowUpOutlined 使用方）应随遮罩卸载
        expect(document.querySelector('.anticon-arrow-up')).toBeNull()
        unmount()

        renderComposer({}) // 正常模式：发送钮在场
        expect(document.querySelector('.anticon-arrow-up')).not.toBeNull()
    })
})

describe('桌面输入框建议', () => {
    it.each(['Tab', 'ArrowRight'])('%s 不会用建议替换空代码块', async (key) => {
        const sessionId = `empty-code-${key}`
        const suggestion = '保留这个代码块'
        const { unmount } = renderComposer({ sessionId })
        try {
            const editor = await screen.findByLabelText('composer.inputLabel')
            act(() => editor.focus())
            act(() => usePromptSuggestionStore.getState().setSuggestion(sessionId, suggestion))
            expect(editor).toHaveAccessibleDescription(/保留这个代码块/)
            // TipTap 的 Mod+Alt+C 把当前空段落变成空代码块，不经过整档回填或文本镜像。
            if (fireEvent.keyDown(editor, { key: 'c', altKey: true, metaKey: true })) {
                fireEvent.keyDown(editor, { key: 'c', altKey: true, ctrlKey: true })
            }
            await waitFor(() => expect(editor.querySelector('pre code')?.textContent).toBe(''))
            fireEvent.keyDown(editor, { key })
            expect(editor.querySelector('pre code')).toBeInTheDocument()
            expect(editor).not.toHaveTextContent(suggestion)
            expect(editor).not.toHaveAccessibleDescription()
            expect(usePromptSuggestionStore.getState().bySession.has(sessionId)).toBe(true)
        } finally {
            unmount()
            usePromptSuggestionStore.getState().clearSession(sessionId)
        }
    })
    it.each(['Tab', 'ArrowRight'])('空输入框显示迟到的建议，%s 只填入草稿', async (key) => {
        const sessionId = `desktop-suggestion-${key}`
        const suggestion = '请检查滚动效果'
        const onSend = vi.fn()
        const { unmount } = renderComposer({ sessionId, onSend })
        const editor = await screen.findByLabelText('composer.inputLabel')
        const getClientRects = Object.getOwnPropertyDescriptor(Range.prototype, 'getClientRects')
        const getBoundingClientRect = Object.getOwnPropertyDescriptor(Range.prototype, 'getBoundingClientRect')
        Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [] })
        Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect() })
        try {
            act(() => editor.focus())
            expect(fireEvent.keyDown(editor, { key: 'Tab' })).toBe(true)
            act(() => usePromptSuggestionStore.getState().setSuggestion(sessionId, suggestion))
            expect(editor).toHaveAccessibleDescription(/请检查滚动效果/)
            expect(editor).not.toHaveTextContent(suggestion)
            expect(screen.getByRole('button', { name: 'composer.send' })).toBeDisabled()
            expect(fireEvent.keyDown(editor, { key: 'Tab', shiftKey: true })).toBe(true)
            expect(fireEvent.keyDown(editor, { key: 'Tab', isComposing: true })).toBe(true)
            expect(editor).not.toHaveTextContent(suggestion)

            expect(fireEvent.keyDown(editor, { key })).toBe(false)
            await waitFor(() => expect(editor).toHaveTextContent(suggestion))
            expect(editor).toHaveFocus()
            expect(screen.getByLabelText('composer.inputLabel')).toBe(editor)
            expect(editor).not.toHaveAccessibleDescription()
            expect(usePromptSuggestionStore.getState().bySession.has(sessionId)).toBe(false)
            expect(fireEvent.keyDown(editor, { key: 'Tab' })).toBe(true)
            expect(onSend).not.toHaveBeenCalled()
        } finally {
            unmount()
            if (getClientRects) Object.defineProperty(Range.prototype, 'getClientRects', getClientRects)
            else Reflect.deleteProperty(Range.prototype, 'getClientRects')
            if (getBoundingClientRect) Object.defineProperty(Range.prototype, 'getBoundingClientRect', getBoundingClientRect)
            else Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect')
            usePromptSuggestionStore.getState().clearSession(sessionId)
        }
    })
})

describe('移动端输入栏', () => {
    const fullControl = () => screen.queryByRole('combobox', { name: 'composer.outputStyle' })

    it.each(['采纳', '关闭'] as const)('手机建议与输入卡分开，%s 不会直接发送或重挂编辑器', async (action) => {
        screenSize.mobile = true
        const sessionId = `mobile-suggestion-${action}`
        const suggestion = '请检查手机上的滚动效果'
        const onSend = vi.fn()
        usePromptSuggestionStore.getState().setSuggestion(sessionId, suggestion)
        // TipTap 等 DOM observer 处理完光标滚动前，需要 jsdom 缺失的 Range 几何。
        const getClientRects = Object.getOwnPropertyDescriptor(Range.prototype, 'getClientRects')
        const getBoundingClientRect = Object.getOwnPropertyDescriptor(Range.prototype, 'getBoundingClientRect')
        Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [] })
        Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect() })
        const { unmount } = renderComposer({ sessionId, onSend })
        try {
            const editor = await screen.findByLabelText('composer.inputLabel')
            const card = editor.closest('.composer-card')
            expect(card).toHaveAttribute('data-sender', 'compact')
            expect(card).not.toContainElement(screen.getByText(suggestion))
            if (action === '采纳') {
                fireEvent.click(screen.getByRole('button', { name: suggestion }))
                await waitFor(() => expect(editor).toHaveTextContent(suggestion))
                expect(card).toHaveAttribute('data-sender', 'full')
            } else {
                fireEvent.click(screen.getByRole('button', { name: 'common.close' }))
                expect(editor).not.toHaveTextContent(suggestion)
                expect(card).toHaveAttribute('data-sender', 'compact')
            }
            expect(screen.queryByRole('button', { name: suggestion })).not.toBeInTheDocument()
            expect(screen.getByLabelText('composer.inputLabel')).toBe(editor)
            expect(onSend).not.toHaveBeenCalled()
        } finally {
            unmount()
            if (getClientRects) Object.defineProperty(Range.prototype, 'getClientRects', getClientRects)
            else Reflect.deleteProperty(Range.prototype, 'getClientRects')
            if (getBoundingClientRect) Object.defineProperty(Range.prototype, 'getBoundingClientRect', getBoundingClientRect)
            else Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect')
            usePromptSuggestionStore.getState().clearSession(sessionId)
        }
    })

    it('简版只保留附件和发送两端动作，聚焦后才出现权限模式', async () => {
        screenSize.mobile = true
        renderComposer({ sessionId: 'mobile-permission', onPermissionModeChange: vi.fn() })
        const editor = await screen.findByLabelText('composer.inputLabel')
        expect(screen.queryByRole('combobox', { name: 'composer.permissionMode' })).not.toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'composer.attach' })).toBeVisible()
        expect(screen.getByRole('button', { name: 'composer.send' })).toBeVisible()
        act(() => editor.focus())
        expect(screen.getByRole('combobox', { name: 'composer.permissionMode' })).toBeVisible()
    })

    it.each([false, true])('虚拟键盘确认收起后只清除输入焦点，草稿存在=%j', async (hasDraft) => {
        screenSize.mobile = true
        const vk = Object.assign(new EventTarget(), { overlaysContent: true, boundingRect: { height: 0 } })
        const initial = Object.getOwnPropertyDescriptor(navigator, 'virtualKeyboard')
        Object.defineProperty(navigator, 'virtualKeyboard', { configurable: true, value: vk })
        const geometry = (height: number) => act(() => {
            vk.boundingRect.height = height
            vk.dispatchEvent(new Event('geometrychange'))
        })
        const getClientRects = Object.getOwnPropertyDescriptor(Range.prototype, 'getClientRects')
        Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [] })
        try {
            const { unmount } = renderComposer({
                sessionId: `mobile-keyboard-${hasDraft}`,
                ...(hasDraft && { draftRequest: { nonce: 1, segments: { text: '草稿', files: [], images: [], quotes: [] } } }),
            })
            const editor = await screen.findByLabelText('composer.inputLabel')
            if (hasDraft) await waitFor(() => expect(editor).toHaveTextContent('草稿'))
            act(() => editor.focus())
            geometry(0)
            expect(editor).toHaveFocus()
            geometry(260)
            expect(editor).toHaveFocus()
            geometry(0)
            await waitFor(() => expect(editor).not.toHaveFocus())
            await waitFor(() => expect(editor.closest('.composer-card')).toHaveAttribute('data-sender', hasDraft ? 'full' : 'compact'))
            if (hasDraft) expect(editor).toHaveTextContent('草稿')
            unmount()
        } finally {
            if (initial) Object.defineProperty(navigator, 'virtualKeyboard', initial)
            else Reflect.deleteProperty(navigator, 'virtualKeyboard')
            if (getClientRects) Object.defineProperty(Range.prototype, 'getClientRects', getClientRects)
            else Reflect.deleteProperty(Range.prototype, 'getClientRects')
        }
    })

    it.each(['cancel', 'change'] as const)('简版打开附件与系统选择器均不展开，只有选到文件才展开：%s', async (result) => {
        screenSize.mobile = true
        vi.spyOn(HTMLButtonElement.prototype, 'getBoundingClientRect')
            .mockReturnValue(DOMRect.fromRect({ x: 16, y: 200, width: 44, height: 32 }))
        let picker: HTMLInputElement | undefined
        vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) {
            picker = this
        })
        renderComposer({ sessionId: `mobile-compact-attach-${result}` })
        const editor = await screen.findByLabelText('composer.inputLabel')
        const card = editor.closest('.composer-card')
        fireEvent.keyDown(screen.getByRole('button', { name: 'composer.attach' }), { key: 'ArrowDown' })
        await screen.findByRole('menu')
        expect(card).toHaveAttribute('data-sender', 'compact')
        fireEvent.click(screen.getByRole('menuitem', { name: 'composer.attachFile' }))
        expect(picker).toBeDefined()
        expect(card).toHaveAttribute('data-sender', 'compact')
        if (result === 'change') fireEvent.change(picker!, { target: { files: [makeFile()] } })
        else fireEvent(picker!, new Event('cancel'))
        await waitFor(() => expect(card).toHaveAttribute('data-sender', result === 'change' ? 'full' : 'compact'))
        expect(editor).not.toHaveFocus()
    })

    it.each(['return', 'late-return', 'outside', 'closed'] as const)('完整态经过系统选择器只恢复原本打开的键盘：%s', async (scenario) => {
        screenSize.mobile = true
        vi.spyOn(HTMLButtonElement.prototype, 'getBoundingClientRect')
            .mockReturnValue(DOMRect.fromRect({ x: 16, y: 200, width: 44, height: 32 }))
        const vk = Object.assign(new EventTarget(), { overlaysContent: true, boundingRect: { height: 0 } })
        const initial = Object.getOwnPropertyDescriptor(navigator, 'virtualKeyboard')
        Object.defineProperty(navigator, 'virtualKeyboard', { configurable: true, value: vk })
        let picker: HTMLInputElement | undefined
        vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) { picker = this })
        const { unmount } = renderComposer({ sessionId: `mobile-picker-${scenario}` })
        try {
            const editor = await screen.findByLabelText('composer.inputLabel')
            act(() => editor.focus())
            if (scenario !== 'closed') act(() => {
                vk.boundingRect.height = 240
                vk.dispatchEvent(new Event('geometrychange'))
            })
            const attach = screen.getByRole('button', { name: 'composer.attach' })
            fireEvent(attach, new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }))
            expect(await screen.findByRole('menu')).toBeVisible()
            expect(editor).toHaveFocus()
            fireEvent.click(screen.getByRole('menuitem', { name: 'composer.attachFile' }))
            expect(picker).toBeDefined()
            const dismissKeyboard = () => act(() => {
                vk.boundingRect.height = 0
                vk.dispatchEvent(new Event('geometrychange'))
            })
            if (scenario !== 'late-return') dismissKeyboard()
            // 键盘归零发生在选择器开始后，不能当成用户主动清焦点。
            expect(editor).toHaveFocus()
            if (scenario !== 'late-return') act(() => editor.blur())
            if (scenario === 'outside') fireEvent.pointerDown(document.body)
            fireEvent(picker!, new Event('cancel'))
            if (scenario === 'late-return') dismissKeyboard()
            if (scenario === 'return' || scenario === 'late-return') {
                await act(async () => { await new Promise(requestAnimationFrame) })
                expect(editor).toHaveFocus()
                act(() => {
                    vk.boundingRect.height = 240
                    vk.dispatchEvent(new Event('geometrychange'))
                })
                dismissKeyboard()
                expect(editor).not.toHaveFocus()
            } else expect(editor).not.toHaveFocus()
        } finally {
            unmount()
            if (initial) Object.defineProperty(navigator, 'virtualKeyboard', initial)
            else Reflect.deleteProperty(navigator, 'virtualKeyboard')
        }
    })

    it('空编辑器切模型时不向面板交出焦点，选完就能继续输入', async () => {
        screenSize.mobile = true
        const onModelChange = vi.fn()
        renderComposer({ sessionId: 'mobile-empty-model-focus', onModelChange })
        const editor = await screen.findByLabelText('composer.inputLabel')
        act(() => editor.focus())
        const model = screen.getByRole('button', { name: 'composer.model' })
        // 默认 mousedown 会把焦点转给按钮；点击本身必须继续派发。
        expect(fireEvent.mouseDown(model, { button: 0 })).toBe(false)
        fireEvent.click(model, { detail: 1 })
        const select = screen.getByRole('combobox', { name: 'composer.modelPanel.selectModel' })
        fireEvent.click(select, { detail: 1 })
        expect(editor).toHaveFocus()
        fireEvent.click(screen.getByRole('option', { name: /Sonnet/i }), { detail: 1 })
        expect(onModelChange).toHaveBeenCalledTimes(1)
        expect(editor).toHaveFocus()
        expect(editor.closest('.composer-card')).toHaveAttribute('data-sender', 'full')
    })

    it('编辑时的 Escape 先关闭最上层工具，工具都已关闭才停止本轮', async () => {
        screenSize.mobile = true
        const onAbort = vi.fn()
        renderComposer({ sessionId: 'mobile-escape-tools', running: true, onAbort, onModelChange: vi.fn() })
        const editor = await screen.findByLabelText('composer.inputLabel')
        act(() => editor.focus())
        fireEvent.click(screen.getByRole('button', { name: 'composer.model' }), { detail: 1 })
        const select = screen.getByRole('combobox', { name: 'composer.modelPanel.selectModel' })
        fireEvent.click(select, { detail: 1 })
        expect(editor).toHaveFocus()
        fireEvent.keyDown(editor, { key: 'Escape' })
        expect(onAbort).not.toHaveBeenCalled()
        expect(select).toHaveAttribute('aria-expanded', 'false')
        expect(screen.getByRole('dialog', { name: 'composer.model' })).toBeInTheDocument()
        fireEvent.keyDown(editor, { key: 'Escape' })
        expect(onAbort).not.toHaveBeenCalled()
        expect(screen.queryByRole('dialog', { name: 'composer.model' })).not.toBeInTheDocument()
        fireEvent.keyDown(editor, { key: 'Escape' })
        expect(onAbort).toHaveBeenCalledExactlyOnceWith('turn')
    })

    it('窄屏布局使用鼠标键盘时，Enter 发送后光标留在编辑器', async () => {
        screenSize.mobile = true
        screenSize.fine = true
        const onSend = vi.fn()
        renderComposer({ sessionId: 'narrow-fine-submit', onSend,
            draftRequest: { nonce: 1, segments: { text: '第一条', files: [], images: [], quotes: [] } },
        })
        const editor = await screen.findByLabelText('composer.inputLabel')
        await waitFor(() => expect(editor).toHaveTextContent('第一条'))
        act(() => editor.focus())
        fireEvent.keyDown(editor, { key: 'Enter' })
        expect(onSend).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: '第一条' }))
        await act(async () => { await new Promise(requestAnimationFrame) })
        expect(editor).toHaveFocus()
    })

    it('触屏编辑器按 Shift+Enter 时收起已打开的模型浮层', async () => {
        screenSize.mobile = true
        const onSend = vi.fn()
        renderComposer({ sessionId: 'mobile-submit-with-tool', onSend, onModelChange: vi.fn(),
            draftRequest: { nonce: 1, segments: { text: '第一条', files: [], images: [], quotes: [] } },
        })
        const editor = await screen.findByLabelText('composer.inputLabel')
        await waitFor(() => expect(editor).toHaveTextContent('第一条'))
        act(() => editor.focus())
        fireEvent.click(screen.getByRole('button', { name: 'composer.model' }), { detail: 1 })
        expect(screen.getByRole('dialog', { name: 'composer.model' })).toBeInTheDocument()
        fireEvent.keyDown(editor, { key: 'Enter', shiftKey: true })
        expect(onSend).toHaveBeenCalledTimes(1)
        expect(screen.queryByRole('dialog', { name: 'composer.model' })).not.toBeInTheDocument()
        await waitFor(() => expect(editor.closest('.composer-card')).toHaveAttribute('data-sender', 'compact'))
        expect(editor).not.toHaveFocus()
    })

    it.each([false, true])('接受发送后结束移动编辑，不等待回复（排队=%j）', async (running) => {
        screenSize.mobile = true
        const onSend = vi.fn()
        renderComposer({ sessionId: `mobile-focused-submit-${running}`, onSend, running,
            draftRequest: { nonce: 1, segments: { text: '下一条', files: [], images: [], quotes: [] } },
        })
        await waitFor(() => expect(screen.getByRole('button', { name: 'composer.send' })).toBeEnabled())
        const editor = screen.getByLabelText('composer.inputLabel')
        act(() => editor.focus())
        fireEvent.click(screen.getByRole('button', { name: 'composer.send' }))
        expect(onSend).toHaveBeenCalledTimes(1)
        await waitFor(() => expect(editor.closest('.composer-card')).toHaveAttribute('data-sender', 'compact'))
        expect(editor).not.toHaveFocus()
    })

    it('有效附件开始上传就展开，上传挡住提交时保留草稿和编辑焦点', async () => {
        screenSize.mobile = true
        uploadFileSpy.mockImplementationOnce(() => new Promise(() => {}))
        const onSend = vi.fn()
        renderComposer({ sessionId: 'mobile-upload-pending', onSend })
        const editor = await screen.findByLabelText('composer.inputLabel')
        const card = editor.closest('.composer-card')!
        dispatchDrop(card, [makeFile()])
        expect(screen.getByText('a.txt')).toBeVisible()
        expect(card).toHaveAttribute('data-sender', 'full')
        expect(editor).not.toHaveFocus()
        act(() => editor.focus())
        fireEvent.click(screen.getByRole('button', { name: 'composer.send' }))
        expect(onSend).not.toHaveBeenCalled()
        expect(screen.getByText('a.txt')).toBeVisible()
        expect(editor).toHaveFocus()
    })

    it('空输入框聚焦展开，打开附件菜单时不收起，点到外部才收起', async () => {
        screenSize.mobile = true
        // DropdownMenu 会拒绝尺寸为零的锚点；jsdom 没有布局。
        vi.spyOn(HTMLButtonElement.prototype, 'getBoundingClientRect')
            .mockReturnValue(DOMRect.fromRect({ x: 16, y: 200, width: 44, height: 32 }))
        renderComposer({ sessionId: 'mobile-empty' })
        const editor = await screen.findByLabelText('composer.inputLabel')
        expect(fullControl()).not.toBeInTheDocument()
        act(() => editor.focus())
        expect(fullControl()).toBeInTheDocument()

        const attach = screen.getByRole('button', { name: 'composer.attach' })
        act(() => attach.focus())
        fireEvent.keyDown(attach, { key: 'ArrowDown' })
        const menu = await screen.findByRole('menu')
        expect(attach).toHaveAttribute('aria-expanded', 'true')
        expect(fullControl()).toBeInTheDocument()
        fireEvent.keyDown(menu, { key: 'Escape' })
        await waitFor(() => expect(menu).not.toBeInTheDocument())
        act(() => (document.activeElement as HTMLElement).blur())
        fireEvent.pointerDown(document.body, { button: 0 })
        await waitFor(() => expect(fullControl()).not.toBeInTheDocument())
        expect(screen.getByLabelText('composer.inputLabel')).toBe(editor)
    })

    it('栏内按压后编辑器 blur，不在松手前隐藏未获焦的工具', async () => {
        screenSize.mobile = true
        renderComposer({ sessionId: 'mobile-unfocused-press', onModelChange: vi.fn() })
        const editor = await screen.findByLabelText('composer.inputLabel')
        act(() => editor.focus())
        const model = screen.getByRole('button', { name: 'composer.model' })

        const pressEvent = (type: 'pointerdown' | 'pointerup') => {
            const event = new MouseEvent(type, { bubbles: true, button: 0 })
            // jsdom 的 PointerEvent 桩不一定保留指针身份；这里要驱动真实的按压配对。
            Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true } })
            return event
        }
        fireEvent(model, pressEvent('pointerdown'))
        // Safari 指针点击按钮时，编辑器失焦但焦点不会转给按钮。
        act(() => editor.blur())
        await act(async () => { await new Promise(requestAnimationFrame) })
        expect(model).toBeVisible()
        fireEvent(model, pressEvent('pointerup'))
        fireEvent.click(model, { detail: 1 })
        expect(screen.getByRole('dialog', { name: 'composer.model' })).toBeInTheDocument()
    })

    it('外点收起模型后，让完整工具行保留到面板退场完成', async () => {
        screenSize.mobile = true
        renderComposer({ sessionId: 'mobile-retiring-model', onModelChange: vi.fn() })
        const editor = await screen.findByLabelText('composer.inputLabel')
        act(() => editor.focus())
        fireEvent.click(screen.getByRole('button', { name: 'composer.model' }), { detail: 1 })
        expect(screen.getByRole('dialog', { name: 'composer.model' })).toBeInTheDocument()

        fireEvent.pointerDown(document.body)
        act(() => editor.blur())
        await act(async () => { await new Promise(requestAnimationFrame) })
        expect(screen.queryByRole('dialog', { name: 'composer.model' })).not.toBeInTheDocument()
        expect(fullControl()).toBeInTheDocument()
        await waitFor(() => expect(fullControl()).not.toBeInTheDocument())
    })

    it('发送后原按钮被停止钮替换且不触发 blur，也会自动收回', async () => {
        screenSize.mobile = true
        const onSend = vi.fn()
        renderComposer({ sessionId: 'mobile-running-submit', running: true, onSend,
            draftRequest: { nonce: 1, segments: { text: '下一条', files: [], images: [], quotes: [] } },
        })
        await waitFor(() => expect(screen.getByRole('button', { name: 'composer.send' })).toBeEnabled())
        const send = screen.getByRole('button', { name: 'composer.send' })
        // 触屏的发送后焦点策略不重新聚焦编辑器。
        act(() => send.focus())
        fireEvent.click(send)
        expect(onSend).toHaveBeenCalledWith(expect.objectContaining({ text: '下一条' }))
        expect(send).not.toBeInTheDocument()
        await waitFor(() => expect(fullControl()).not.toBeInTheDocument())
    })

    it.each([
        { text: '草稿', files: [], images: [], quotes: [] },
        { text: '', files: [{ id: 'f1', filename: 'draft.txt', path: '/draft.txt', mimeType: 'text/plain', size: 5 }], images: [], quotes: [] },
        { text: '', files: [], images: [], quotes: [{ messageId: 'm1', role: 'agent' as const, excerpt: '引用草稿' }] },
    ])('回填有内容时，离开仍保留完整版：%j', async (segments) => {
        screenSize.mobile = true
        renderComposer({ sessionId: `mobile-${segments.text ? 'text' : segments.files.length ? 'file' : 'quote'}`, draftRequest: { nonce: 1, segments } })
        const editor = await screen.findByLabelText('composer.inputLabel')
        await waitFor(() => expect(screen.getByRole('button', { name: 'composer.send' })).toBeEnabled())
        act(() => editor.blur())
        fireEvent.pointerDown(document.body, { button: 0 })
        expect(fullControl()).toBeInTheDocument()
        expect(screen.getByLabelText('composer.inputLabel')).toBe(editor)
    })
})

/** useComposerScaffold 粘贴闸测试壳：把 handlePasteNative 接到 document 级 paste 监听
 * （模拟 ChatInput 的接入面），attachmentsDisabled 即 ChatComposer 传入的控件禁用谓词 */
function PasteHarness({ disabled }: { disabled: boolean }) {
    const wrapperRef = useRef<HTMLDivElement>(null)
    const shellRef = useRef<ChatInputHandle | null>(null)
    const { handlePasteNative } = useComposerScaffold({
        capTarget: null,
        workingDir: undefined,
        text: '',
        wrapperRef,
        shellRef,
        onTextChange: () => {},
        attachmentsDisabled: disabled,
        attachmentSessionId: undefined,
    })
    useEffect(() => {
        const handler = (e: Event) => { handlePasteNative(e as ClipboardEvent) }
        document.addEventListener('paste', handler)
        return () => document.removeEventListener('paste', handler)
    }, [handlePasteNative])
    return <div ref={wrapperRef} />
}

function renderPasteHarness(disabled: boolean) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return render(
        <QueryClientProvider client={queryClient}>
            <App>
                <PasteHarness disabled={disabled} />
            </App>
        </QueryClientProvider>,
    )
}

/** 在 document 上派发带 clipboardData 的 paste 事件（单文件项，模拟截图/文件粘贴） */
function dispatchPasteWithFile() {
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', {
        value: {
            items: [{ kind: 'file', getAsFile: () => makeFile('pasted.txt') }],
            getData: () => '',
        },
    })
    fireEvent(document, event)
}

describe('useComposerScaffold 粘贴附件闸', () => {
    it('attachmentsDisabled 时：粘贴文件不上传（local 只读态短路）', () => {
        renderPasteHarness(true)
        dispatchPasteWithFile()
        expect(uploadFileSpy).not.toHaveBeenCalled()
    })

    it('未禁用时：粘贴文件仍上传（防误伤）', () => {
        renderPasteHarness(false)
        dispatchPasteWithFile()
        expect(uploadFileSpy).toHaveBeenCalled()
    })
})
