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
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { ConfigProvider, App as AntdApp } from 'antd'

// mock useNotificationSetup：返回受控 enable，隔离真实 pushManager/Service Worker
const mockEnable = vi.hoisted(() => vi.fn().mockResolvedValue('granted'))
vi.mock('@/core/data/hooks/useNotificationSetup', () => ({
    useNotificationSetup: () => ({ permission: 'default', subscribed: false, enable: mockEnable }),
}))
// t(key) 直接返回 key，断言用 key 字符串（与工作区其他组件测试一致）
vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}))

async function renderGate(messagesReady = true, hasCompletedReply = () => true) {
    const { NotificationPermissionGate } = await import('@/features/layout/NotificationPermissionGate')
    return render(
        <ConfigProvider>
            <AntdApp>
                <NotificationPermissionGate messagesReady={messagesReady} hasCompletedReply={hasCompletedReply} />
            </AntdApp>
        </ConfigProvider>
    )
}

describe('NotificationPermissionGate', () => {
    beforeEach(() => {
        vi.useFakeTimers()
        mockEnable.mockReset().mockResolvedValue('granted')
        vi.resetModules()
    })
    afterEach(() => {
        vi.useRealTimers()
        cleanup()
        localStorage.removeItem('mobi:notification-onboarding-dismissed')
        vi.unstubAllGlobals()
    })

    it('首拉完成前不检查历史，等待也不会弹出引导', async () => {
        vi.stubGlobal('Notification', { permission: 'default' })
        const hasCompletedReply = vi.fn(() => true)
        await renderGate(false, hasCompletedReply)
        act(() => { vi.advanceTimersByTime(10_000) })
        expect(hasCompletedReply).not.toHaveBeenCalled()
        expect(screen.queryByText('notification.permissionRequest')).not.toBeInTheDocument()
    })

    it('首拉完成但没有成功回复时不提示', async () => {
        vi.stubGlobal('Notification', { permission: 'default' })
        await renderGate(true, () => false)
        expect(screen.queryByText('notification.permissionRequest')).not.toBeInTheDocument()
    })

    it('完成回复后在当前页面就地解释，不自动请求授权；跳过后刷新也不再提示', async () => {
        vi.stubGlobal('Notification', { permission: 'default' })
        const { unmount } = await renderGate()
        expect(screen.getByText('notification.permissionRequest')).toBeInTheDocument()
        expect(mockEnable).not.toHaveBeenCalled()
        fireEvent.click(screen.getByRole('button', { name: 'notification.permissionLater' }))
        unmount()
        vi.resetModules()
        await renderGate()
        expect(screen.queryByText('notification.permissionRequest')).not.toBeInTheDocument()
    })

    it('点击授权按钮触发 enable（授权 + 订阅，而非仅 requestPermission）', async () => {
        vi.stubGlobal('Notification', { permission: 'default' })
        await renderGate()
        fireEvent.click(screen.getByRole('button', { name: 'notification.permissionRequestBtn' }))
        expect(mockEnable).toHaveBeenCalledOnce()
    })

    it('关闭原生授权提示不算跳过，当前页面可重试，刷新后仍可引导', async () => {
        vi.stubGlobal('Notification', { permission: 'default' })
        mockEnable.mockResolvedValue('default')
        const { unmount } = await renderGate()
        const allow = () => screen.getByRole('button', { name: 'notification.permissionRequestBtn' })
        await act(async () => { fireEvent.click(allow()) })
        expect(allow()).toBeEnabled()
        await act(async () => { fireEvent.click(allow()) })
        expect(mockEnable).toHaveBeenCalledTimes(2)

        unmount()
        vi.resetModules()
        await renderGate()
        expect(allow()).toBeInTheDocument()
    })

    it.each(['denied', 'granted'])('permission=%s 时不打扰，设置页仍可管理', async (permission) => {
        vi.stubGlobal('Notification', { permission })
        const hasCompletedReply = vi.fn(() => true)
        await renderGate(true, hasCompletedReply)
        expect(hasCompletedReply).not.toHaveBeenCalled()
        expect(screen.queryByText('notification.permissionRequest')).not.toBeInTheDocument()
    })
})
