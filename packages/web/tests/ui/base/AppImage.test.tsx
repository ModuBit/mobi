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

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, fireEvent, act, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { AppImage } from '@/ui/base/display/AppImage'
import { __resetHistoryGuardForTest } from '@/core/lib/drawerHistoryGuard'

const png = 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"/%3E'

/**
 * antd 预览浮层是否处于打开态。jsdom 里 motion 离场动画冻结、DOM 永不卸载,
 * 「容器存在」≠「预览开着」——以 motion 状态类为准（关闭即挂 fade-leave）。
 */
const previewOpen = () => {
    const el = document.querySelector('.ant-image-preview')
    return !!el && !el.className.includes('ant-image-preview-fade-leave')
}

describe('AppImage 预览的返回哨兵（移动端手势返回关预览而非退页面）', () => {
    beforeEach(() => {
        __resetHistoryGuardForTest()
        // 哨兵库清空后，jsdom 的 history.state 仍残留上一用例的哨兵 entry——归位后再断言负面形态
        window.history.replaceState(null, '')
    })
    afterEach(() => cleanup())

    it('预览打开期间推哨兵，popstate（手势返回）关闭预览', async () => {
        const { getByRole } = render(<AppImage src={png} alt="demo" />)
        expect(window.history.state).not.toMatchObject({ mobiHistoryGuard: true })

        fireEvent.click(getByRole('img', { name: 'demo' }))
        await waitFor(() => expect(previewOpen()).toBe(true))
        // 预览打开 → 哨兵已推入 history
        await waitFor(() => expect(window.history.state).toMatchObject({ mobiHistoryGuard: true }))

        // 手势返回：popstate 消费哨兵 → 预览关闭（而非穿透到路由层）。
        // 哨兵回调经原生监听器 setState，act 环境外不 flush——dispatch 需包 act
        act(() => { window.dispatchEvent(new PopStateEvent('popstate')) })
        await waitFor(() => expect(previewOpen()).toBe(false))
    })

    it('预览主动关闭（onOpenChange false）时哨兵随之弹掉，不留孤儿', async () => {
        const { getByRole } = render(<AppImage src={png} alt="demo" />)
        fireEvent.click(getByRole('img', { name: 'demo' }))
        await waitFor(() => expect(previewOpen()).toBe(true))
        // antd 自带的关闭钮
        const close = document.querySelector('.ant-image-preview-close')
        expect(close).not.toBeNull()
        fireEvent.click(close as HTMLElement)
        await waitFor(() => expect(previewOpen()).toBe(false))
        // disposer 微任务 back 弹掉哨兵 → history 不再处于哨兵 entry
        await waitFor(() => expect(window.history.state).not.toMatchObject({ mobiHistoryGuard: true }))
    })

    it('preview=false（禁预览）不推哨兵；消费方自带受控时不接管', async () => {
        const onOpenChange = vi.fn()
        const { getByRole, rerender } = render(<AppImage src={png} alt="no-preview" preview={false} />)
        fireEvent.click(getByRole('img', { name: 'no-preview' }))
        await new Promise(r => setTimeout(r, 50))
        expect(window.history.state).not.toMatchObject({ mobiHistoryGuard: true })
        expect(previewOpen()).toBe(false)

        // 自带受控（open/onOpenChange）：AppImage 尊重其控制权，不代挂哨兵
        rerender(<AppImage src={png} alt="own" preview={{ open: true, onOpenChange }} />)
        await waitFor(() => expect(previewOpen()).toBe(true))
        await new Promise(r => setTimeout(r, 50))
        expect(onOpenChange).not.toHaveBeenCalled()
    })
})
