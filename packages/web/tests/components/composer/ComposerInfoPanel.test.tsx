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

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '@/core/config/i18n'
import type { MobiApi } from '@/core/data/api/client'
import type { AgentState } from '@/core/data/api/types'
import { ComposerInfoPanel } from '@/pages/session/ComposerInfoPanel'

const { diffView, useIsMobile } = vi.hoisted(() => ({ diffView: vi.fn(), useIsMobile: vi.fn(() => false) }))
vi.mock('@/core/data/hooks/useMediaQuery', () => ({ useIsMobile }))
// 文件跳转需要页面 Router；这里只验审批预览和按钮，不走跳转链。
vi.mock('@/ui/base/display/FileChip', () => ({ FileChip: ({ chip }: { chip: { text: string } }) => <code>{chip.text}</code> }))
// 此处不需要排队消息或其网络拉取。
vi.mock('@/core/data/hooks/queries/useMessages', () => ({ useMessages: () => ({}) }))
// 不运行渲染器本体：审批层必须决定预算超限时完全不调用它。
vi.mock('@/features/chat/tool-card/views/DiffView', () => ({
    DiffView: (props: unknown) => {
        diffView(props)
        return <div data-testid="diff-view" />
    },
}))

const approve = vi.fn().mockResolvedValue(undefined)
const deny = vi.fn().mockResolvedValue(undefined)
const api = { permissions: { approve, deny } } as unknown as MobiApi

function renderPanel(initialRequests: AgentState['requests'], withDraft = false) {
    const queryClient = new QueryClient()
    const onRequestDone = vi.fn()
    const view = (requests: AgentState['requests']) => (
        <QueryClientProvider client={queryClient}>
            <ComposerInfoPanel sessionId="s1" agentState={{ requests }} metadata={null} api={api}
                disabled={false} onRequestDone={onRequestDone} />
            {withDraft && <textarea aria-label="消息草稿" defaultValue="尚未发送的草稿" />}
        </QueryClientProvider>
    )
    const { rerender } = render(view(initialRequests))
    return (requests: AgentState['requests']) => rerender(view(requests))
}

function renderRequest(tool: string, args: Record<string, unknown>) {
    renderPanel({ req: { tool, arguments: { file_path: '/tmp/example.txt', ...args }, createdAt: 1 } })
}

const previewEdit = '先看拟修改'
const allow = '仅允许本次'

beforeEach(async () => {
    vi.clearAllMocks()
    useIsMobile.mockReturnValue(false)
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    await i18n.changeLanguage('zh')
})
afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
})

describe('ComposerInfoPanel 文件审批接力', () => {
    it('文件请求后来时优先露出但不聚焦，已有非文件审批的折叠状态不丢失', () => {
        const bash = { tool: 'Bash', arguments: { command: 'echo hello' }, createdAt: 1 }
        const edit = { tool: 'Edit', arguments: { file_path: '/tmp/settings.json', old_string: 'a', new_string: 'b' }, createdAt: 2 }
        const update = renderPanel({ bash }, true)
        const bashToggle = screen.getByTestId('tool-request-toggle-bash')
        fireEvent.click(bashToggle)
        const draft = screen.getByRole('textbox', { name: '消息草稿' })
        draft.focus()
        update({ bash, edit })

        const card = screen.getByRole('region', { name: '允许修改这个文件？' })
        expect(within(card).getByText('等待确认')).toBeVisible()
        expect(within(card).getByText(/settings\.json$/)).toBeVisible()
        expect(card.compareDocumentPosition(bashToggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
        expect(bashToggle).toHaveAttribute('aria-expanded', 'false')
        expect(draft).toHaveFocus()
        expect(draft).toHaveValue('尚未发送的草稿')

        update({ bash })
        expect(screen.queryByRole('region', { name: '允许修改这个文件？' })).toBeNull()
        expect(bashToggle).toHaveAttribute('aria-expanded', 'false')
        expect(draft).toHaveFocus()
    })

    it('在其他审批中填写拒绝原因时，前插文件卡不移动正在编辑的输入框', () => {
        const bash = { tool: 'Bash', arguments: { command: 'echo hello' }, createdAt: 1 }
        const edit = { tool: 'Edit', arguments: { file_path: 'settings.json', old_string: 'a', new_string: 'b' }, createdAt: 2 }
        const write = { tool: 'Write', arguments: { file_path: 'notes.txt', content: 'draft' }, createdAt: 3 }
        const update = renderPanel({ bash })
        fireEvent.click(screen.getByRole('button', { name: '带原因拒绝' }))
        const reason = screen.getByRole('textbox')
        reason.focus()
        fireEvent.change(reason, { target: { value: '保留原文件' } })
        let scrollport = reason.parentElement
        while (scrollport && scrollport.style.overflow !== 'auto') scrollport = scrollport.parentElement
        if (!scrollport) throw new Error('没有审批滚动容器')
        const scroll = scrollport
        // jsdom 不做排版：按新卡的占位模拟真实浏览器中控件的视口坐标。
        vi.spyOn(scroll, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 400, 200))
        vi.spyOn(reason, 'getBoundingClientRect').mockImplementation(() => new DOMRect(
            0, 200 + scroll.querySelectorAll('[data-file-approval]').length * 150 - scroll.scrollTop, 400, 60,
        ))
        scroll.scrollTop = 40
        const position = reason.getBoundingClientRect().top - scroll.getBoundingClientRect().top
        for (const requests of [{ bash, edit }, { bash, edit, write }, { bash }]) {
            update(requests)
            expect(reason).toHaveFocus()
            expect(reason).toHaveValue('保留原文件')
            expect(reason.getBoundingClientRect().top - scroll.getBoundingClientRect().top).toBe(position)
        }
    })

    it('高风险文件请求仍以拒绝为主，并可填写拒绝原因', async () => {
        renderPanel({ req: { tool: 'Write', arguments: { file_path: 'settings.json', content: 'a' }, createdAt: 1, sdkHints: { defaultToNo: true } } })
        const card = screen.getByRole('region', { name: '允许写入这个文件？' })
        const buttons = within(card).getAllByRole('button')
        expect(buttons[1]).toHaveAccessibleName('拒绝')
        fireEvent.click(within(card).getByRole('button', { name: '带原因拒绝' }))
        fireEvent.change(within(card).getByRole('textbox'), { target: { value: '请保留原配置' } })
        fireEvent.click(within(card).getByRole('button', { name: '发送反馈' }))
        await waitFor(() => expect(deny).toHaveBeenCalledExactlyOnceWith('s1', 'req', { reason: '请保留原配置' }))
        expect(approve).not.toHaveBeenCalled()
    })
})

describe('ComposerInfoPanel 文件审批预览', () => {
    it('在审批前明确全部替换，预览的行号属于片段，关闭不批准且交还焦点', async () => {
        renderRequest('Edit', { old_string: 'old', new_string: 'new', replace_all: true })
        const opener = screen.getByRole('button', { name: previewEdit })
        expect(screen.getByText('替换此文件中所有匹配的片段')).toBeVisible()
        expect(diffView).not.toHaveBeenCalled()

        fireEvent.click(opener)
        const dialog = await screen.findByRole('dialog', { name: previewEdit })
        await waitFor(() => expect(within(dialog).getByText('替换此文件中所有匹配的片段')).toBeVisible())
        expect(within(dialog).getByText('仅显示请求中的修改片段；行号不是文件行号。')).toBeVisible()
        expect(diffView).toHaveBeenCalledWith(expect.objectContaining({ oldString: 'old', newString: 'new', showStats: false }))
        fireEvent.keyDown(dialog, { key: 'Escape' })
        await waitFor(() => expect(opener).toHaveFocus())
        expect(approve).not.toHaveBeenCalled()
        expect(deny).not.toHaveBeenCalled()

        fireEvent.click(screen.getByRole('button', { name: allow }))
        await waitFor(() => expect(approve).toHaveBeenCalledExactlyOnceWith('s1', 'req'))
    })

    it.each([undefined, false])('省略 replace_all 或显式为 false 时是单处替换（%s）', (replaceAll) => {
        renderRequest('Edit', { old_string: 'old', new_string: '', ...(replaceAll === undefined ? {} : { replace_all: replaceAll }) })
        expect(screen.getByText('仅替换此文件中的一处匹配')).toBeVisible()
        expect(screen.queryByText('替换此文件中所有匹配的片段')).toBeNull()
    })

    it('行数超预算时在移动面板分别显示完整的前后片段，不调用 DiffView', async () => {
        useIsMobile.mockReturnValue(true)
        const before = '  a\n'.repeat(200) + 'before-end'
        const after = '  b\nafter-end'
        renderRequest('Edit', { old_string: before, new_string: after, replace_all: true })
        const opener = screen.getByRole('button', { name: previewEdit })
        fireEvent.click(opener)
        const sheet = await screen.findByTestId('bottom-sheet-surface')
        expect(within(sheet).getByText('改动超出对比预览上限，以下是请求中的原始片段。')).toBeVisible()
        expect(within(sheet).getByText('替换前片段')).toBeVisible()
        expect(within(sheet).getByText('替换后片段')).toBeVisible()
        expect(Array.from(sheet.querySelectorAll('pre'), (el) => el.textContent)).toEqual([before, after])
        expect(diffView).not.toHaveBeenCalled()
        fireEvent.click(within(sheet).getByRole('button', { name: '关闭' }))
        await waitFor(() => expect(opener).toHaveFocus())
        expect(approve).not.toHaveBeenCalled()
        expect(deny).not.toHaveBeenCalled()

        fireEvent.click(screen.getByRole('button', { name: '拒绝' }))
        await waitFor(() => expect(deny).toHaveBeenCalledExactlyOnceWith('s1', 'req'))
    })

    it('单行也受合计字符预算约束，纯文本分段可读到原文末尾且不拆开表情', async () => {
        const firstPage = 'x'.repeat(16 * 1024 - 1)
        const before = firstPage + '😀' + 'y'.repeat(16 * 1024 - 12) + 'before-end'
        const after = '  after\n'
        renderRequest('Edit', { old_string: before, new_string: after })
        fireEvent.click(screen.getByRole('button', { name: previewEdit }))
        const dialog = await screen.findByRole('dialog', { name: previewEdit })
        const first = dialog.querySelector('pre')!
        expect(first.textContent).toBe(firstPage)
        fireEvent.click(within(dialog).getByRole('button', { name: '下一段' }))
        const second = first.textContent!
        expect(second.startsWith('😀')).toBe(true)
        expect(firstPage + second).toBe(before)
        expect(within(dialog).getByRole('button', { name: '下一段' })).toBeDisabled()
        fireEvent.click(within(dialog).getByRole('button', { name: '上一段' }))
        expect(first.textContent).toBe(firstPage)
        expect(dialog.querySelectorAll('pre')[1]!.textContent).toBe(after)
        expect(diffView).not.toHaveBeenCalled()
    })

    it.each(['filePath', 'path', 'file'])('卡片与预览显示同一个 %s 目标', async (key) => {
        const file = '/tmp/legacy-settings.json'
        renderPanel({ req: { tool: 'Write', arguments: { [key]: file, content: 'draft' }, createdAt: 1 } })
        const card = screen.getByRole('region', { name: '允许写入这个文件？' })
        expect(within(card).getByText(file)).toBeVisible()
        fireEvent.click(within(card).getByRole('button', { name: '先看拟写入内容' }))
        const dialog = await screen.findByRole('dialog', { name: '先看拟写入内容' })
        await waitFor(() => expect(within(dialog).getByText(file)).toBeVisible())
        expect(approve).not.toHaveBeenCalled()
    })

    it('Write 仍按原请求显示拟写入文本，不冒充 diff、不触发审批', async () => {
        const content = '  first\n\tsecond\n'
        renderRequest('Write', { content })
        const opener = screen.getByRole('button', { name: '先看拟写入内容' })
        fireEvent.click(opener)
        const dialog = await screen.findByRole('dialog', { name: '先看拟写入内容' })
        expect(dialog.querySelector('pre')?.textContent).toBe(content)
        fireEvent.click(within(dialog).getByRole('button', { name: '返回' }))
        await waitFor(() => expect(opener).toHaveFocus())
        expect(diffView).not.toHaveBeenCalled()
        expect(approve).not.toHaveBeenCalled()
        expect(deny).not.toHaveBeenCalled()
    })
})
