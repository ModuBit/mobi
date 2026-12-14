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
import { Alert, AlertViewport } from '@/ui/shadcn/alert/alert'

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

describe('提示组件自行浮动', () => {
    it('Alert 直接在页面中使用也不会进入布局，即使页面限制裁切', () => {
        const page = (open: boolean) => (
            <section aria-label="当前页面" style={{ transform: 'translateZ(0)', overflow: 'hidden' }}>
                <button type="button">原有控件</button>
                <Alert open={open} title="需要关注" />
            </section>
        )
        const { rerender, unmount } = render(page(false))
        const content = screen.getByRole('region', { name: '当前页面' })
        const control = screen.getByRole('button', { name: '原有控件' })
        control.focus()
        rerender(page(true))
        const alert = screen.getByRole('status')
        expect(content).not.toContainElement(alert)
        expect(content.children).toHaveLength(1)
        expect(control).toHaveFocus()
        unmount()
        expect(alert).not.toBeInTheDocument()
    })

    it('位置参数可以为 Alert 及共用浮层单独定位，不把位置参数传给提示面', () => {
        render(
            <AlertViewport placement="top-left">
                <Alert title="跟随共用位置" />
                <Alert title="单独指定位置" placement="bottom-right" />
            </AlertViewport>,
        )
        const grouped = screen.getByText('跟随共用位置').closest('[data-placement]')
        const standalone = screen.getByText('单独指定位置').closest('[data-placement]')
        expect(grouped).toHaveAttribute('data-placement', 'top-left')
        expect(standalone).toHaveAttribute('data-placement', 'bottom-right')
        expect(standalone?.parentElement).toBe(document.body)
        expect(screen.getByText('单独指定位置').closest('[role="status"]')).not.toHaveAttribute('placement')
    })

    it('位置参数移动整个 Toast Stack，清除参数恢复原落点且保留当前条目', () => {
        const { rerender } = render(<FeedbackViewport />)
        act(() => { feedback.success('位置改变后仍保留') })
        const toast = shown('位置改变后仍保留')
        expect(toast).not.toBeNull()
        expect(viewport()).not.toHaveAttribute('data-placement')
        rerender(<FeedbackViewport placement="bottom-center" />)
        expect(viewport()).toHaveAttribute('data-placement', 'bottom-center')
        expect(shown('位置改变后仍保留')).toBe(toast)
        rerender(<FeedbackViewport />)
        expect(viewport()).not.toHaveAttribute('data-placement')
    })

    it('短 Toast 不挂在调用方的裁切容器里', () => {
        render(<section aria-label="当前页面" style={{ transform: 'translateZ(0)', overflow: 'hidden' }}><FeedbackViewport /></section>)
        act(() => { feedback.success('保存成功') })
        expect(screen.getByRole('region', { name: '当前页面' })).not.toContainElement(viewport())
        expect(within(viewport()).getByText('保存成功')).toBeInTheDocument()
    })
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

    it.each(['关闭', '到期'] as const)('最后一条 Toast %s时，空栈的几何变化不会藏掉正在离场的卡片', (reason) => {
        vi.useFakeTimers()
        const geometry = mockToastRoom()
        render(<FeedbackViewport />)
        act(() => { feedback.info('留到淡出结束', 1000) })
        const card = screen.getByRole('listitem', { name: '留到淡出结束' })
        if (reason === '关闭') fireEvent.click(within(card).getByRole('button', { name: 'common.close' }))
        else tick(1000)
        // 最后一项从队列移出后列表高度归零，真实视口跟着缩小。
        geometry.setRoom(16)
        expect(shown('留到淡出结束')).not.toBeInTheDocument()
        expect(card).toBeVisible()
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
