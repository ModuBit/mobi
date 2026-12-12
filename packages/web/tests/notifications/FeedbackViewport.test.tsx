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

import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FeedbackViewport } from '@/app/FeedbackViewport'
import { feedback } from '@/core/feedback/feedback'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

const viewport = () => screen.getByRole('region', { name: 'notification.feedbackRegion' })

afterEach(() => {
    cleanup()
    feedback.dismiss()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
})

describe('应用内操作反馈', () => {
    it('操作反馈只在页面显示，不抢输入焦点，也不发系统通知', () => {
        const showNotification = vi.fn()
        const notification = Object.assign(vi.fn(), { permission: 'granted' })
        vi.stubGlobal('Notification', notification)
        const registration = { ready: Promise.resolve({ showNotification }) }
        const navigatorWithWorker = Object.create(navigator, { serviceWorker: { value: registration } })
        vi.stubGlobal('navigator', navigatorWithWorker)
        render(<><textarea aria-label="草稿" defaultValue="未发送的文本" /><FeedbackViewport /></>)
        const draft = screen.getByRole('textbox', { name: '草稿' })
        draft.focus()
        act(() => { feedback.success('保存成功') })
        expect(within(viewport()).getByText('保存成功')).toBeInTheDocument()
        expect(draft).toHaveFocus()
        expect(draft).toHaveValue('未发送的文本')
        expect(notification).not.toHaveBeenCalled()
        expect(showNotification).not.toHaveBeenCalled()
    })

    it('同一 ID 更新并重启计时，不吞独立的常驻项', () => {
        vi.useFakeTimers()
        render(<FeedbackViewport />)
        act(() => {
            feedback.show({ title: '保留记录', type: 'warning', durationMs: 0 })
            feedback.show({ id: 'batch', title: '正在删除', type: 'loading', durationMs: 3000 })
        })
        act(() => { vi.advanceTimersByTime(2500) })
        act(() => { feedback.show({ id: 'batch', title: '部分失败', description: '第一项\n第二项', type: 'warning', durationMs: 1000 }) })
        expect(within(viewport()).getByText('部分失败')).toBeInTheDocument()
        act(() => { vi.advanceTimersByTime(999) })
        expect(within(viewport()).getByRole('listitem', { name: '部分失败' })).toBeInTheDocument()
        act(() => { vi.advanceTimersByTime(1) })
        expect(within(viewport()).queryByRole('listitem', { name: '部分失败' })).not.toBeInTheDocument()
        expect(within(viewport()).getByRole('listitem', { name: '保留记录' })).toBeInTheDocument()
    })

    it('操作时暂停计时；同条更新保留后续结果，主动关闭不再运行操作', async () => {
        vi.useFakeTimers()
        render(<FeedbackViewport />)
        const action = vi.fn(async () => { feedback.show({ id: 'retained', title: '已处理', type: 'success', durationMs: 0 }) })
        act(() => { feedback.show({ id: 'retained', title: '工作树已保留', type: 'warning', durationMs: 1000, action: { label: '去管理', onClick: action } }) })
        const button = within(viewport()).getByRole('button', { name: '去管理' })
        act(() => { button.focus() })
        act(() => { vi.advanceTimersByTime(5000) })
        expect(button).toHaveFocus()
        await act(async () => { fireEvent.click(button) })
        expect(action).toHaveBeenCalledTimes(1)
        expect(within(viewport()).getByText('已处理')).toBeInTheDocument()
        fireEvent.click(within(viewport()).getByRole('button', { name: 'common.close' }))
        expect(within(viewport()).queryByRole('listitem', { name: '已处理' })).not.toBeInTheDocument()
        expect(action).toHaveBeenCalledTimes(1)
    })
})
