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
import { ComposerInfoPanel } from '@/pages/session/ComposerInfoPanel'

const { diffView, useIsMobile } = vi.hoisted(() => ({ diffView: vi.fn(), useIsMobile: vi.fn(() => false) }))
vi.mock('@/core/data/hooks/useMediaQuery', () => ({ useIsMobile }))
// 文件跳转需要页面 Router；这里只验审批预览和按钮，不走跳转链。
vi.mock('@/ui/base/display/FileChip', () => ({ FileChip: () => null }))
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

function renderRequest(tool: string, args: Record<string, unknown>) {
    render(
        <QueryClientProvider client={new QueryClient()}>
            <ComposerInfoPanel
                sessionId="s1"
                agentState={{ requests: { req: { tool, arguments: { file_path: '/tmp/example.txt', ...args }, createdAt: 1 } } }}
                metadata={null}
                api={api}
                disabled={false}
                onRequestDone={vi.fn()}
            />
        </QueryClientProvider>,
    )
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

    it('Write 仍按原请求显示拟写入文本，不冒充 diff、不触发审批', async () => {
        const content = '  first\n\tsecond\n'
        renderRequest('Write', { content })
        fireEvent.click(screen.getByRole('button', { name: '先看拟写入内容' }))
        const dialog = await screen.findByRole('dialog', { name: '先看拟写入内容' })
        expect(dialog.querySelector('pre')?.textContent).toBe(content)
        expect(diffView).not.toHaveBeenCalled()
        expect(approve).not.toHaveBeenCalled()
        expect(deny).not.toHaveBeenCalled()
    })
})
