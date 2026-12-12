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
import { captureLoginFeedback, feedbackQueue } from '@/core/feedback/feedback'

const feedback = captureLoginFeedback()

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

const viewport = () => screen.getByRole('region', { name: 'notification.feedbackRegion' })
const shown = (title: string) => screen.queryByRole('listitem', { name: title })
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })

/** jsdom 不计算布局：只模拟 Toast 视口最终盒子和独立变化的视觉视口。 */
function mockToastRoom() {
    let height = 180
    const top = 120
    const visual = Object.assign(new EventTarget(), { offsetTop: 0, height: 600 })
    vi.stubGlobal('visualViewport', visual)
    const callbacks = new Map<Element, () => void>()
    vi.stubGlobal('ResizeObserver', class {
        constructor(private callback: () => void) {}
        observe(target: Element) { callbacks.set(target, this.callback) }
        disconnect() {
            for (const [target, callback] of callbacks) if (callback === this.callback) callbacks.delete(target)
        }
    })
    const rect = Element.prototype.getBoundingClientRect
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        if (this.getAttribute('aria-label') === 'notification.feedbackRegion') return new DOMRect(100, top, 360, height)
        return rect.call(this)
    })
    return {
        // 审批占位样式变化：不伴随 window.resize。
        setRoom(next: number) {
            height = next
            act(() => { callbacks.forEach((callback, target) => {
                if (target.getAttribute('aria-label') === 'notification.feedbackRegion') callback()
            }) })
        },
        setVisualHeight(next: number) {
            visual.height = next
            act(() => { visual.dispatchEvent(new Event('resize')) })
        },
    }
}

afterEach(() => {
    cleanup()
    feedbackQueue.dismiss()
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

    it('收拢与排队期间不耗时，每条升到首位后按原顺序拿到完整预算', () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
        render(<FeedbackViewport />)
        const titles = ['第一条', '第二条', '第三条', '第四条']
        act(() => { titles.forEach(title => feedback.info(title, 1000)) })
        for (const title of titles.toReversed()) {
            tick(999)
            expect(shown(title)).toBeInTheDocument()
            const accessible = within(viewport()).getAllByRole('listitem')
            expect(accessible).toHaveLength(1)
            expect(accessible[0]).toHaveAccessibleName(title)
            tick(1)
            expect(shown(title)).not.toBeInTheDocument()
        }
    })

    it('新条目盖住已经计时的首条时，只暂停旧条目的剩余时间', () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
        render(<FeedbackViewport />)
        act(() => { feedback.info('旧反馈', 1000) })
        tick(400)
        act(() => { feedback.info('新反馈', 1000) })
        tick(1000)
        tick(599)
        expect(shown('旧反馈')).toBeInTheDocument()
        tick(1)
        expect(shown('旧反馈')).not.toBeInTheDocument()
    })

    it('键盘聚焦展开全部三条；Esc 只在提示内生效，关闭最后一条后归还焦点', () => {
        render(<><input aria-label="草稿" /><FeedbackViewport /></>)
        const input = screen.getByRole('textbox', { name: '草稿' })
        const close = (title: string) => within(screen.getByRole('listitem', { name: title })).getByRole('button', { name: 'common.close' })
        input.focus()
        act(() => { ['最早', '中间', '最新'].forEach(title => feedback.info(title, 0)) })
        fireEvent.keyDown(input, { key: 'Escape' })
        expect(shown('最新')).toBeInTheDocument()
        expect(shown('中间')).not.toBeInTheDocument()
        act(() => close('最新').focus())
        expect(within(viewport()).getAllByRole('listitem')).toHaveLength(3)
        act(() => close('最早').focus())
        fireEvent.keyDown(close('最早'), { key: 'Escape' })
        expect(close('最新')).toHaveFocus()
        fireEvent.keyDown(close('最新'), { key: 'Escape' })
        expect(close('中间')).toHaveFocus()
        fireEvent.keyDown(close('中间'), { key: 'Escape' })
        expect(input).toHaveFocus()
    })

    it('触屏点开后，第三条也能执行独立的动作', async () => {
        render(<FeedbackViewport />)
        const action = vi.fn()
        act(() => {
            feedback.show({ title: '最早', type: 'info', durationMs: 0, action: { label: '查看', onClick: action } })
            feedback.info('中间', 0)
            feedback.info('最新', 0)
        })
        fireEvent.click(within(viewport()).getByText('最新'))
        expect(within(viewport()).getAllByRole('listitem')).toHaveLength(3)
        await act(async () => { fireEvent.click(within(viewport()).getByRole('button', { name: '查看' })) })
        expect(action).toHaveBeenCalledTimes(1)
        expect(shown('最早')).not.toBeInTheDocument()
    })

    it.each([0, 24])('审批给 Toast 留 %ipx 时暂缓展示，空间够了再完整显示', height => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
        const geometry = mockToastRoom()
        render(<FeedbackViewport />)
        geometry.setRoom(height)
        act(() => { feedback.success('审批期间的反馈', 1000) })
        expect(shown('审批期间的反馈')).not.toBeInTheDocument()
        tick(5000)
        geometry.setRoom(180)
        tick(999)
        expect(shown('审批期间的反馈')).toBeInTheDocument()
        tick(1)
        expect(shown('审批期间的反馈')).not.toBeInTheDocument()
    })

    it.each([0, 135])('键盘将视觉视口压到 %ipx 时暂停首条，恢复后接着计时且不抢输入焦点', height => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
        const geometry = mockToastRoom()
        render(<><input aria-label="审批输入" /><FeedbackViewport /></>)
        const input = screen.getByRole('textbox', { name: '审批输入' })
        input.focus()
        act(() => { feedback.success('尚未看完', 1000) })
        tick(400)
        act(() => within(viewport()).getByRole('button', { name: 'common.close' }).focus())
        geometry.setVisualHeight(height)
        expect(input).toHaveFocus()
        tick(5000)
        expect(shown('尚未看完')).not.toBeInTheDocument()
        geometry.setVisualHeight(600)
        tick(599)
        expect(shown('尚未看完')).toBeInTheDocument()
        expect(input).toHaveFocus()
        tick(1)
        expect(shown('尚未看完')).not.toBeInTheDocument()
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
