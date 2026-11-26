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
 * 回路② send-message 回灌规格（generative-ui 票 03）：
 * - Button 点击（用户显式手势）→ 经 UiSendProvider 注入的 sendMessage 发出，
 *   文本含 label 与当前表单值；
 * - 无 provider（会话页外渲染）→ 点击不抛错、不发送；
 * - 无任何自动发送路径：挂载/流式期间即使点击也不发送（验收④的测试面——
 *   onAction 只在交互回调里被 react-lang 调起，代码侧见 renderer.tsx handleAction）。
 */

import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'

import { streamingDisplayState } from '../helpers/streamingContentMock'
vi.mock('@/ui/shared/useStreamingContent', async () =>
    (await import('../helpers/streamingContentMock')).streamingContentMock())

const { Markdown } = await import('@/ui/base/markdown/Markdown')
const { UiSendProvider, OpenUIAnchorProvider } = await import('@/ui/openui/actionContext')
const { useOpenUIActionStore } = await import('@/ui/openui/actionStore')
// 懒 chunk 直连：流式守卫 seam 在 renderer 的 streaming prop（经 Markdown 时由块级
// 揭示状态派生——mock 下即时全显恒 done，测不到 loading 态，故绕过直接渲染）
const OpenUIRenderer = (await import('@/ui/openui/OpenUIRenderer')).default

// 官方 prompt 示例的 contact form（Form(name, buttons, fields) 教学形态）
const FORM_SAMPLE = `root = Stack([title, form])
title = TextContent("Contact Us", "large-heavy")
form = Form("contact", btns, [nameField, msgField])
nameField = FormControl("Name", Input("name", "Your name", "text"))
msgField = FormControl("Message", TextArea("message", "Tell us more...", 4))
btns = Buttons([Button("Submit", Action([@ToAssistant("Submit")]), "primary")])`

const MODAL_SAMPLE = `root = Stack([first, second, modal])
$open = false
first = Button("Open from first", Action([@Set($open, true)]))
second = Button("Open from second", Action([@Set($open, true)]))
modal = Modal("Review", $open, [Form("inside", Buttons([Button("Close review", Action([@Set($open, false)]))]), [FormControl("Details", TextArea("details", "More information", 3), "Optional details")])])`

const fenced = (body: string) => '```openui\n' + body + '\n```'

/** 渲染带 provider 的 fenced 表单，返回 sendMessage spy */
function renderWithProvider(streaming = false, code = FORM_SAMPLE) {
    const sendMessage = vi.fn()
    streamingDisplayState.current = fenced(code)
    render(
        <UiSendProvider sendMessage={sendMessage}>
            <Markdown content={fenced(code)} streaming={streaming} />
        </UiSendProvider>,
    )
    return sendMessage
}

async function ready() {
    await screen.findByText('Contact Us')
    await screen.findByText('Submit')
}

describe('回路②：openui Button → send-message 回灌', () => {
    afterEach(() => cleanup())

    it('点击 Button → sendMessage 收到 label + 当前表单值', async () => {
        const sendMessage = renderWithProvider()
        await ready()

        // 填入表单值（点击时刻的 formState 应携带）
        const input = screen.getByPlaceholderText('Your name')
        fireEvent.change(input, { target: { value: '林墨墨' } })

        fireEvent.click(screen.getByText('Submit'))

        expect(sendMessage).toHaveBeenCalledTimes(1)
        const text = sendMessage.mock.calls[0][0] as string
        expect(text).toContain('Submit')
        // 表头文案经 i18n 参数化（renderer 传入）——期望值也从同一 i18n 实例取，
        // 语言环境（jsdom navigator.language=en）变化不断言死中文
        const { default: i18n } = await import('@/core/config/i18n')
        expect(text).toContain(i18n.t('chat.openuiMessage.formValues', { formName: 'contact' }))
        expect(text).toContain('林墨墨')
    })

    it('操作按钮不触发浏览器原生表单提交', async () => {
        renderWithProvider()
        await ready()
        expect(screen.getByRole('button', { name: 'Submit' })).toHaveAttribute('type', 'button')
    })

    it('继续使用必填校验：先拦截空表单，填完后再发送', async () => {
        const sendMessage = renderWithProvider(false, FORM_SAMPLE.replace('"Your name", "text"', '"Your name", "text", {required: true}'))
        await ready()
        const submit = screen.getByRole('button', { name: 'Submit' })

        fireEvent.click(submit)
        expect(sendMessage).not.toHaveBeenCalled()

        fireEvent.change(screen.getByPlaceholderText('Your name'), { target: { value: '测试名称' } })
        fireEvent.click(submit)
        expect(sendMessage).toHaveBeenCalledTimes(1)
    })

    it('流式期间点击 → 不发送（块自身未封口）', async () => {
        const sendMessage = vi.fn()
        render(
            <UiSendProvider sendMessage={sendMessage}>
                <OpenUIRenderer code={FORM_SAMPLE} streaming />
            </UiSendProvider>,
        )
        await screen.findByText('Contact Us')
        await screen.findByText('Submit')

        fireEvent.click(screen.getByText('Submit'))

        expect(sendMessage).not.toHaveBeenCalled()
    })

    it('无 provider（会话页外渲染）→ 点击不抛错、不发送', async () => {
        streamingDisplayState.current = fenced(FORM_SAMPLE)
        render(<Markdown content={fenced(FORM_SAMPLE)} />)
        await ready()

        expect(() => fireEvent.click(screen.getByText('Submit'))).not.toThrow()
    })

    it('挂载不触发发送（无自动路径）', async () => {
        const sendMessage = renderWithProvider()
        await ready()

        expect(sendMessage).not.toHaveBeenCalled()
    })
})

describe('文字表单和弹层的可访问交互', () => {
    afterEach(() => cleanup())

    it('同名字段在不同表单各自关联标签与提示，校验错误可被该字段读到', async () => {
        const send = renderWithProvider(false, `root = Stack([first, second])
first = Form("first", Buttons([Button("Save first", Action([@ToAssistant("Save first")]))]), [FormControl("First name", Input("name", "First placeholder", "text", {required: true}), "First hint")])
second = Form("second", Buttons([Button("Save second", Action([@ToAssistant("Save second")]))]), [FormControl("Second name", Input("name", "Second placeholder", "text", {required: true}), "Second hint")])`)
        const first = await screen.findByRole('textbox', { name: /First name/ })
        const second = screen.getByRole('textbox', { name: /Second name/ })
        expect(first).toHaveAccessibleDescription('First hint')
        expect(second).toHaveAccessibleDescription('Second hint')
        fireEvent.click(screen.getByRole('button', { name: 'Save second' }))
        expect(send).not.toHaveBeenCalled()
        expect(second).toHaveAttribute('aria-invalid', 'true')
        expect(second).not.toHaveAccessibleDescription('Second hint')
        expect(first).not.toHaveAttribute('aria-invalid', 'true')
    })

    it('关闭弹层后焦点回到实际按下的触发器（即使点击没有让触发器获得焦点）', async () => {
        const send = renderWithProvider(false, MODAL_SAMPLE)
        const first = await screen.findByRole('button', { name: 'Open from first' })
        const second = screen.getByRole('button', { name: 'Open from second' })
        first.focus()
        fireEvent.click(second)
        const dialog = await screen.findByRole('dialog', { name: 'Review' })
        expect(within(dialog).getByRole('textbox', { name: 'Details' })).toHaveAccessibleDescription('Optional details')
        fireEvent.click(within(dialog).getByRole('button', { name: 'Close review' }))
        await waitFor(() => expect(second).toHaveFocus())
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
        expect(send).not.toHaveBeenCalled()
    })
})

describe('档③：发送失败回滚乐观 running', () => {
    afterEach(() => {
        cleanup()
        useOpenUIActionStore.getState().clearAll()
    })

    it('sendMessage reject → 锚点 phase 回滚 idle（否则永久卡 running 且去重拦截重试）', async () => {
        const sendMessage = vi.fn(() => Promise.reject(new Error('daemon 不可达')))
        streamingDisplayState.current = fenced(FORM_SAMPLE)
        render(
            <UiSendProvider sendMessage={sendMessage}>
                <OpenUIAnchorProvider anchor="blk-x">
                    <OpenUIRenderer code={FORM_SAMPLE} streaming={false} />
                </OpenUIAnchorProvider>
            </UiSendProvider>,
        )
        await ready()

        fireEvent.click(screen.getByText('Submit'))
        expect(useOpenUIActionStore.getState().phases.get('blk-x')).toBe('running')

        // reject 在微任务里送达；回滚后 phase 应离开 running
        await vi.waitFor(() => {
            expect(useOpenUIActionStore.getState().phases.get('blk-x')).not.toBe('running')
        })
        expect(useOpenUIActionStore.getState().phases.get('blk-x')).toBe('idle')
    })
})
