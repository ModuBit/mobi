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
import { render, renderHook, fireEvent, cleanup, act, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'

// ---- hooks / 数据源 mock ----
// t(key) 直接返回 key,断言用 key 字符串
vi.mock('react-i18next', async (original) => ({
    ...await original<typeof import('react-i18next')>(),
    useTranslation: () => ({ t: (key: string) => key }),
}))

const navigate = vi.hoisted(() => vi.fn())
vi.mock('@tanstack/react-router', () => ({
    useNavigate: () => navigate,
    useLocation: ({ select }: { select?: (location: { pathname: string }) => unknown } = {}) => {
        const location = { pathname: '/sessions/current' }
        return select ? select(location) : location
    },
}))

vi.mock('@/core/data/stores/authStore', () => ({
    useAuthStore: () => ({ logout: vi.fn() }),
}))

vi.mock('@/core/data/api/client', () => ({
    useMobiApi: () => ({ auth: { logout: vi.fn() } }),
}))

const viewport = { mobile: true }
vi.mock('@/core/data/hooks/useMediaQuery', () => ({
    useIsMobile: () => viewport.mobile,
}))

vi.mock('@/ui/base/theme/useThemeLocaleToggle', () => ({
    useThemeLocaleToggle: () => ({
        resolvedTheme: 'dark',
        locale: 'zh',
        toggleTheme: vi.fn(),
        toggleLocale: vi.fn(),
    }),
}))

const restart = vi.fn()
vi.mock('@/features/layout/useForceUpdate', () => ({
    // 新形态：hook 返回 { restart, confirmNode }（确认框改为受控渲染的自适应对话框）
    useForceUpdate: () => ({ restart, confirmNode: null }),
}))

// usePwaMode 门控刷新/重启行:用可变对象便于单测切换 PWA/非 PWA
const pwaState = { current: true }
vi.mock('@/ui/shared/usePwaMode', () => ({
    usePwaMode: () => pwaState.current,
}))

// MobileWorkspaceList 自带 API/hooks,mock 掉避免噪声
vi.mock('@/features/layout/MobileWorkspaceList', () => ({
    MobileWorkspaceList: () => null,
}))

// 只给导航焦点回归用真实 BottomSheet；原有用例单测菜单行为，不等 motion。
const sheet = vi.hoisted(() => ({ real: false }))
vi.mock('@/ui/base/interactive/bottom-sheet/BottomSheet', async (original) => {
    const { BottomSheet } = await original<typeof import('@/ui/base/interactive/bottom-sheet/BottomSheet')>()
    return {
        BottomSheet: (props: Parameters<typeof BottomSheet>[0]) => sheet.real
            ? <BottomSheet {...props} />
            : props.open ? <div data-testid="drawer">{props.children}</div> : null,
    }
})

import { Z_OVERLAY } from '@/core/config/theme/cssVars'
import { useUiStore } from '@/core/data/stores/uiStore'
import { useReadyNotificationStore } from '@/core/data/stores/readyNotificationStore'
import { MobileMenuDrawer } from '@/features/layout/mobileMenu'
import { ReadyNotificationHeader, ReadyNotificationPageAction } from '@/features/layout/ReadyNotificationHeader'
import { PageFeedbackHeader, PageFeedbackPlacement } from '@/features/layout/PageFeedbackPlacement'
import { useMenuNavigate } from '@/features/layout/useMenuNavigate'

beforeEach(() => {
    viewport.mobile = true
    sheet.real = false
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    navigate.mockClear()
    useReadyNotificationStore.getState().clear()
    useUiStore.setState({ mobileMenuOpen: true, pendingMenuNavigation: null, menuSheetPresent: false })
})
afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    useUiStore.setState({ mobileMenuOpen: false, pendingMenuNavigation: null, menuSheetPresent: false })
})

describe('MobileMenuDrawer 断点切换', () => {
    it('菜单打开时切到桌面，后续的通知导航立即执行，切回移动不会重开菜单', () => {
        const { rerender, queryByTestId } = render(<MobileMenuDrawer />)
        const { result } = renderHook(useMenuNavigate)
        expect(queryByTestId('drawer')).not.toBeNull()

        viewport.mobile = false
        rerender(<MobileMenuDrawer />)
        const go = vi.fn()
        act(() => { result.current(go) })
        expect(go).toHaveBeenCalledOnce()

        viewport.mobile = true
        rerender(<MobileMenuDrawer />)
        expect(queryByTestId('drawer')).toBeNull()
    })

    it('关闭动画中切到桌面，已等待的导航在抽屉卸载后执行一次', () => {
        const { rerender, queryByTestId } = render(<MobileMenuDrawer />)
        const { result } = renderHook(useMenuNavigate)
        const go = vi.fn()
        act(() => { result.current(go) })
        expect(go).not.toHaveBeenCalled()

        viewport.mobile = false
        rerender(<MobileMenuDrawer />)
        expect(queryByTestId('drawer')).toBeNull()
        expect(go).toHaveBeenCalledOnce()
        expect(useUiStore.getState().pendingMenuNavigation).toBeNull()
        rerender(<MobileMenuDrawer />)
        expect(go).toHaveBeenCalledOnce()
    })
})

describe('移动菜单中的完成提醒', () => {
    async function renderMenu() {
        sheet.real = true
        render(
            <ReadyNotificationHeader>
                <PageFeedbackPlacement readyNotice={<ReadyNotificationPageAction />}>
                    <PageFeedbackHeader active>
                        <header aria-label="会话页头" />
                    </PageFeedbackHeader>
                </PageFeedbackPlacement>
                <MobileMenuDrawer />
            </ReadyNotificationHeader>,
        )
        return screen.findByRole('dialog', { name: 'nav.menu' })
    }

    const ready = (id: string, name: string) => act(() => useReadyNotificationStore.getState().push({
        sessionId: id, sessionName: name, body: '', url: `/sessions/${id}`,
    }))

    it('唯一按钮进入真实对话框，等菜单卸载才提交导航', async () => {
        const dialog = await renderMenu()
        ready('s1', '第一项')
        expect(screen.getAllByRole('button', { name: 'notification.replyReadyNamed' })).toHaveLength(1)
        const pill = within(dialog).getByRole('button', { name: 'notification.replyReadyNamed' })
        expect(within(screen.getByRole('banner', { name: '会话页头' })).queryByRole('button')).toBeNull()
        pill.focus()
        expect(pill).toHaveFocus()
        let menuPresentAtNavigation: boolean | undefined
        navigate.mockImplementationOnce(() => { menuPresentAtNavigation = dialog.isConnected })

        fireEvent.click(pill)
        expect(useUiStore.getState().mobileMenuOpen).toBe(false)
        expect(navigate).not.toHaveBeenCalled()
        await waitFor(() => expect(navigate).toHaveBeenCalledExactlyOnceWith({ to: '/sessions/s1' }))
        expect(menuPresentAtNavigation).toBe(false)
    })

    it('聚合列表有可访问名称和键盘焦点；离场中重开不执行已选导航', async () => {
        const dialog = await renderMenu()
        const sheetLayer = Number(dialog.style.getPropertyValue('--sheet-z-top') || Infinity)
        // 锚定菜单的触屏遮罩在基线下一档，主体也不能被底部菜单盖住。
        expect(sheetLayer).toBeLessThan(Z_OVERLAY - 1)
        ready('s1', '第一项')
        ready('s2', '第二项')
        const pill = within(dialog).getByRole('button', { name: 'notification.replyReadyCount' })
        expect(pill).toHaveAttribute('aria-haspopup', 'menu')
        expect(pill).toHaveAttribute('aria-expanded', 'false')
        vi.spyOn(pill, 'getBoundingClientRect').mockReturnValue(new DOMRect(250, 100, 100, 44))
        fireEvent.click(pill)

        const menu = await screen.findByRole('menu', { name: 'notification.replyReadyCount' })
        expect(pill).toHaveAttribute('aria-expanded', 'true')
        expect(useUiStore.getState().mobileMenuOpen).toBe(true)
        const target = within(menu).getByRole('menuitem', { name: '第二项' })
        target.focus()
        expect(target).toHaveFocus()
        fireEvent.keyDown(target, { key: 'Enter' })
        expect(useUiStore.getState().mobileMenuOpen).toBe(false)
        expect(navigate).not.toHaveBeenCalled()
        expect(screen.queryByRole('button', { name: 'notification.replyReadyCount' })).toBeNull()

        act(() => useUiStore.getState().setMobileMenuOpen(true))
        const reopened = await screen.findByRole('dialog', { name: 'nav.menu' })
        expect(within(reopened).getByRole('button', { name: 'notification.replyReadyCount' })).toBeInTheDocument()
        fireEvent.click(screen.getByTestId('bottom-sheet-overlay'))
        await waitFor(() => expect(useUiStore.getState().menuSheetPresent).toBe(false))
        expect(navigate).not.toHaveBeenCalled()
        const restored = screen.getByRole('button', { name: 'notification.replyReadyCount' })
        expect(dialog).not.toContainElement(restored)
        expect(screen.getByRole('banner', { name: '会话页头' })).not.toContainElement(restored)
    })
})

describe('MobileMenuDrawer 刷新按钮', () => {
    let reloadSpy: ReturnType<typeof vi.fn>

    beforeEach(() => {
        vi.useFakeTimers()
        reloadSpy = vi.fn()
        // jsdom 无 location.reload 实现,与 forceUpdate.test.ts 同套 mock
        Object.defineProperty(window, 'location', {
            value: { ...window.location, reload: reloadSpy },
            writable: true,
        })
        restart.mockClear()
        // 默认 PWA 模式(刷新/重启行渲染);非 PWA 用例自行置 false
        pwaState.current = true
    })

    afterEach(() => {
        vi.useRealTimers()
        cleanup()
    })

    it('刷新:reload 必须被推迟(非同步),让 React 先 flush drawer 关闭态', () => {
        // 移动端 PWA 实测:同步 window.location.reload() 紧随 setState 会被 Android Chrome
        // standalone 吞掉(drawer 关了但页面不重载)。必须延到下一 task 触发。
        render(<MobileMenuDrawer />)

        // drawer 内含「刷新」文案(t('nav.refresh') → 'nav.refresh')
        const drawer = document.querySelector('[data-testid="drawer"]')!
        const refreshSpan = Array.from(drawer.querySelectorAll('span'))
            .find(s => s.textContent === 'nav.refresh')
        expect(refreshSpan).toBeTruthy()

        act(() => {
            fireEvent.click(refreshSpan!)
        })

        // 关键断言 1:点击后同步态,reload 尚未调用(被 setTimeout 推迟)
        expect(reloadSpy).not.toHaveBeenCalled()
        // drawer 关闭已发起(setMobileMenuOpen(false))
        expect(useUiStore.getState().mobileMenuOpen).toBe(false)

        // 关键断言 2:推进定时器后,reload 才触发
        act(() => {
            vi.runOnlyPendingTimers()
        })
        expect(reloadSpy).toHaveBeenCalledTimes(1)
    })

    it('重启:走 restart(确认框异步路径),不直接 reload', () => {
        render(<MobileMenuDrawer />)
        const drawer = document.querySelector('[data-testid="drawer"]')!
        const checkSpan = Array.from(drawer.querySelectorAll('span'))
            .find(s => s.textContent === 'nav.restart')
        expect(checkSpan).toBeTruthy()

        act(() => {
            fireEvent.click(checkSpan!)
        })

        expect(restart).toHaveBeenCalledTimes(1)
        // 重启不直接 reload(由确认后的 forceUpdateAndReload 异步触发)
        expect(reloadSpy).not.toHaveBeenCalled()
    })

    it('非 PWA:刷新/重启行不渲染(浏览器有自带刷新按钮)', () => {
        pwaState.current = false
        render(<MobileMenuDrawer />)
        const drawer = document.querySelector('[data-testid="drawer"]')!
        const spans = Array.from(drawer.querySelectorAll('span'))
            .map(s => s.textContent)
        // 刷新/重启 两个标签都不出现(主题/语言等其它项照常)
        expect(spans).not.toContain('nav.refresh')
        expect(spans).not.toContain('nav.restart')
    })
})
