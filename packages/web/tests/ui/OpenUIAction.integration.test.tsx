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

const CHOICE_SAMPLE = `root = Stack([Form("choices", Buttons([Button("Save choices", Action([@ToAssistant("Save choices")]))]), [scope, approval])])
scope = FormControl("Scope", Select("scope", [SelectItem("session", "Current session"), SelectItem("workspace", "Whole workspace")], "Choose scope", {required: true}), "Where to apply")
approval = FormControl("Approval", RadioGroup("approval", [RadioItem("Manual", "Ask each time", "manual"), RadioItem("Automatic", "Use policy", "auto")], "manual"), "How to approve")`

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

    it('单行字段保留禁用浏览器自动填充的提示', async () => {
        renderWithProvider(false, FORM_SAMPLE.replace('"Your name", "text"', '"Your name", "email"'))
        const input = await screen.findByPlaceholderText('Your name')
        expect(input).toHaveAttribute('type', 'email')
        expect(input).toHaveAttribute('autocomplete', 'off')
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

describe('下拉和单选沿用 OpenUI 表单协议', () => {
    afterEach(() => {
        cleanup()
        useOpenUIActionStore.getState().clearAll()
    })

    it('字段有可读的标签和提示，空提交报错，选择后按原字段名提交值', async () => {
        const send = renderWithProvider(false, CHOICE_SAMPLE)
        const select = await screen.findByRole('combobox', { name: 'Scope' })
        const group = screen.getByRole('radiogroup', { name: 'Approval' })
        expect(select).toHaveAccessibleDescription('Where to apply')
        expect(group).toHaveAccessibleDescription('How to approve')
        expect(within(group).getByRole('radio', { name: 'Manual' })).toBeChecked()
        const save = screen.getByRole('button', { name: 'Save choices' })
        fireEvent.click(save)
        expect(select).toHaveAttribute('aria-invalid', 'true')
        expect(select).toHaveAccessibleDescription('This field is required')
        expect(send).not.toHaveBeenCalled()

        fireEvent.keyDown(select, { key: 'Enter' })
        fireEvent.click(await screen.findByRole('option', { name: 'Whole workspace' }))
        const automatic = within(group).getByRole('radio', { name: 'Automatic' })
        expect(automatic).toHaveAccessibleDescription('Use policy')
        fireEvent.click(automatic)
        expect(automatic).toBeChecked()
        expect(select).not.toHaveAttribute('aria-invalid', 'true')
        fireEvent.click(save)
        expect(send).toHaveBeenCalledOnce()
        expect(send.mock.calls[0]?.[1].formState).toMatchObject({
            choices: { scope: { value: 'workspace' }, approval: { value: 'auto' } },
        })
    })

    it('流式期间不允许打开下拉或改变单选', async () => {
        render(<OpenUIRenderer code={CHOICE_SAMPLE} streaming />)
        const select = await screen.findByRole('combobox', { name: 'Scope' })
        const group = screen.getByRole('radiogroup', { name: 'Approval' })
        expect(select).toBeDisabled()
        fireEvent.keyDown(select, { key: 'Enter' })
        expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
        const auto = within(group).getByRole('radio', { name: 'Automatic' })
        fireEvent.click(auto)
        expect(auto).not.toBeChecked()
    })

    it('必填单选不改默认值也能直接提交', async () => {
        const source = CHOICE_SAMPLE.replace('[scope, approval]', '[approval]').replace('"manual"), "How to approve"', '"manual", {required: true}), "How to approve"')
        const send = renderWithProvider(false, source)
        expect(await screen.findByRole('radio', { name: 'Manual' })).toBeChecked()
        fireEvent.click(screen.getByRole('button', { name: 'Save choices' }))
        expect(send).toHaveBeenCalledOnce()
        expect(send.mock.calls[0]?.[1].formState).toMatchObject({ choices: { approval: { value: 'manual' } } })
    })

    it('快照显式清空单选时不重新补默认项', async () => {
        useOpenUIActionStore.getState().applyDerived(new Map([['choice-fence', {
            phase: 'done', formState: { choices: { scope: { value: 'workspace' }, approval: { value: '' } } },
        }]]))
        const send = vi.fn()
        render(<UiSendProvider sendMessage={send}><OpenUIAnchorProvider anchor="choice-fence">
            <OpenUIRenderer code={CHOICE_SAMPLE.replace('"manual"), "How to approve"', '"manual", {required: true}), "How to approve"')} streaming={false} />
        </OpenUIAnchorProvider></UiSendProvider>)
        expect(await screen.findByRole('radio', { name: 'Manual' })).not.toBeChecked()
        fireEvent.click(screen.getByRole('button', { name: 'Save choices' }))
        expect(send).not.toHaveBeenCalled()
        expect(screen.getByRole('radiogroup', { name: 'Approval' })).toHaveAccessibleDescription('This field is required')
    })

    it('快照中的已选值优先于占位和历史单选默认值', async () => {
        useOpenUIActionStore.getState().applyDerived(new Map([['choice-fence', {
            phase: 'done', formState: { choices: { scope: { value: 'workspace' }, approval: { value: 'auto' } } },
        }]]))
        render(<OpenUIAnchorProvider anchor="choice-fence"><OpenUIRenderer code={CHOICE_SAMPLE} streaming={false} /></OpenUIAnchorProvider>)
        expect(await screen.findByRole('combobox', { name: 'Scope' })).toHaveTextContent('Whole workspace')
        expect(screen.getByRole('radio', { name: 'Automatic' })).toBeChecked()
    })
})

const MULTI_SAMPLE = `root = Stack([Form("preferences", Buttons([Button("Save choices", Action([@ToAssistant("Save choices")]))]), [checks, tags]), toggles, submit])
$prefs = {email: false}
checks = FormControl("Channels", CheckBoxGroup("channels", [CheckBoxItem("Desktop", "Foreground alerts", "desktop", true), CheckBoxItem("Mobile", "Phone alerts", "mobile", false)]), "Choose notification channels")
tags = FormControl("Topics", Chips("topics", "multiple", [ChipItem("ui", "Interface"), ChipItem("api", "API", Icon("code")), ChipItem("locked", "Unavailable", null, true)], {required: true}, ["ui"]), "Choose topics")
toggles = SwitchGroup("delivery", [SwitchItem("Email", "Daily digest", "email", true), SwitchItem("Push", "Immediate alerts", "push", true)], "sunk", $prefs)
submit = Button("Save delivery", Action([@ToAssistant("Save delivery")]))`

describe('开关与多选的历史 DSL 行为', () => {
    afterEach(() => { cleanup(); useOpenUIActionStore.getState().clearAll() })

    it('开关以 $ 绑定值优先，切换保留其他选项与说明', async () => {
        const send = renderWithProvider(false, MULTI_SAMPLE)
        const email = await screen.findByRole('switch', { name: 'Email' })
        const push = screen.getByRole('switch', { name: 'Push' })
        expect(email).toHaveAccessibleDescription('Daily digest')
        expect(email).not.toBeChecked()
        expect(push).toBeChecked()
        fireEvent.click(email)
        fireEvent.click(push)
        expect(email).toBeChecked()
        expect(push).not.toBeChecked()
        fireEvent.click(screen.getByRole('button', { name: 'Save delivery' }))
        expect(send.mock.calls[0]?.[1].formState).toMatchObject({ $prefs: { email: true, push: false } })
    })

    it('必填复选可直接提交默认项；取消后不会重新补选', async () => {
        const source = MULTI_SAMPLE.replace('false)]), "Choose notification channels"', 'false)], {required: true}), "Choose notification channels"')
        const send = renderWithProvider(false, source)
        const desktop = await screen.findByRole('checkbox', { name: 'Desktop' })
        const save = screen.getByRole('button', { name: 'Save choices' })
        expect(desktop).toBeChecked()
        fireEvent.click(save)
        expect(send).toHaveBeenCalledOnce()
        expect(send.mock.calls[0]?.[1].formState.preferences.channels.value).toEqual({ desktop: true, mobile: false })
        send.mockClear()

        fireEvent.click(desktop)
        expect(desktop).not.toBeChecked()
        fireEvent.click(save)
        expect(send).not.toHaveBeenCalled()
        expect(screen.getByRole('group', { name: 'Channels' })).toHaveAccessibleDescription('At least one option is required')
    })

    it('复选框提交布尔对象；标签多选保留默认项、禁用项和数组值', async () => {
        const send = renderWithProvider(false, MULTI_SAMPLE)
        const checkGroup = await screen.findByRole('group', { name: 'Channels' })
        const desktop = within(checkGroup).getByRole('checkbox', { name: 'Desktop' })
        const mobile = within(checkGroup).getByRole('checkbox', { name: 'Mobile' })
        expect(checkGroup).toHaveAccessibleDescription('Choose notification channels')
        expect(mobile).toHaveAccessibleDescription('Phone alerts')
        expect(desktop).toBeChecked()
        fireEvent.click(within(checkGroup).getByText('Phone alerts'))
        expect(mobile).toBeChecked()
        fireEvent.click(mobile)
        expect(mobile).not.toBeChecked()
        fireEvent.click(within(checkGroup).getByText('Mobile'))
        expect(mobile).toBeChecked()
        const topics = screen.getByRole('listbox', { name: 'Topics' })
        const ui = within(topics).getByRole('option', { name: 'Interface', selected: true })
        const api = within(topics).getByRole('option', { name: 'API', selected: false })
        expect(within(topics).getByRole('option', { name: 'Unavailable' })).toBeDisabled()
        ui.focus()
        fireEvent.keyDown(ui, { key: 'End' })
        expect(api).toHaveFocus()
        expect(api).toHaveAttribute('aria-selected', 'false')
        const save = screen.getByRole('button', { name: 'Save choices' })
        fireEvent.click(save)
        expect(send.mock.calls[0]?.[1].formState.preferences).toMatchObject({
            channels: { value: { desktop: true, mobile: true } }, topics: { value: ['ui'] },
        })
        send.mockClear()
        fireEvent.click(ui)
        fireEvent.click(save)
        expect(send).not.toHaveBeenCalled()
        expect(topics).toHaveAttribute('aria-invalid', 'true')
        expect(topics).toHaveAccessibleDescription('This field is required')
        fireEvent.click(within(topics).getByRole('option', { name: 'API' }))
        fireEvent.click(save)
        expect(send.mock.calls[0]?.[1].formState.preferences.topics.value).toEqual(['api'])
    })

    it('单选标签只存字符串，取消选择后默认项不会重新出现', async () => {
        const send = renderWithProvider(false, MULTI_SAMPLE.replace('"topics", "multiple"', '"topics", "single"'))
        const group = await screen.findByRole('listbox', { name: 'Topics' })
        const ui = within(group).getByRole('option', { name: 'Interface', selected: true })
        const api = within(group).getByRole('option', { name: 'API' })
        const save = screen.getByRole('button', { name: 'Save choices' })
        fireEvent.click(api)
        fireEvent.click(save)
        expect(send.mock.calls[0]?.[1].formState.preferences.topics.value).toBe('api')
        send.mockClear()
        fireEvent.click(api)
        expect(ui).toHaveAttribute('aria-selected', 'false')
        expect(api).toHaveAttribute('aria-selected', 'false')
        fireEvent.click(save)
        expect(send).not.toHaveBeenCalled()
    })

    it('流式期间这些选择不能交互；快照中的 false 和空数组不会被默认值覆盖', async () => {
        useOpenUIActionStore.getState().applyDerived(new Map([['multi-fence', {
            phase: 'done', formState: { preferences: { channels: { value: { desktop: false } }, topics: { value: [] } } },
        }]]))
        const { rerender } = render(<OpenUIAnchorProvider anchor="multi-fence"><OpenUIRenderer code={MULTI_SAMPLE} streaming /></OpenUIAnchorProvider>)
        expect(await screen.findByRole('switch', { name: 'Email' })).toBeDisabled()
        expect(screen.getByRole('checkbox', { name: 'Desktop' })).toBeDisabled()
        fireEvent.click(screen.getByText('Phone alerts'))
        expect(screen.getByRole('checkbox', { name: 'Mobile' })).not.toBeChecked()
        expect(screen.getByRole('option', { name: 'API' })).toBeDisabled()
        rerender(<OpenUIAnchorProvider anchor="multi-fence"><OpenUIRenderer code={MULTI_SAMPLE} streaming={false} /></OpenUIAnchorProvider>)
        expect(screen.getByRole('checkbox', { name: 'Desktop' })).not.toBeChecked()
        expect(within(screen.getByRole('listbox', { name: 'Topics' })).queryAllByRole('option', { selected: true })).toEqual([])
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
