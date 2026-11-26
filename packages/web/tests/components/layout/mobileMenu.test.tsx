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
import { render, renderHook, fireEvent, cleanup, act } from '@testing-library/react'
import type { ReactNode } from 'react'

// ---- hooks / 数据源 mock ----
// t(key) 直接返回 key,断言用 key 字符串
vi.mock('react-i18next', async (original) => ({
    ...await original<typeof import('react-i18next')>(),
    useTranslation: () => ({ t: (key: string) => key }),
}))

vi.mock('@tanstack/react-router', () => ({
    useNavigate: () => vi.fn(),
    useLocation: () => ({ pathname: '/' }),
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

// BottomSheet 渲染重(Radix portal + history guard + motion),mock 成裸 div 透传 children
vi.mock('@/ui/base/interactive/bottom-sheet/BottomSheet', () => ({
    BottomSheet: ({ children, open }: { children: ReactNode; open: boolean }) =>
        open ? <div data-testid="drawer">{children}</div> : null,
}))

import { useUiStore } from '@/core/data/stores/uiStore'
import { MobileMenuDrawer } from '@/features/layout/mobileMenu'
import { useMenuNavigate } from '@/features/layout/useMenuNavigate'

beforeEach(() => {
    viewport.mobile = true
    useUiStore.setState({ mobileMenuOpen: true, pendingMenuNavigation: null, menuSheetPresent: false })
})
afterEach(() => {
    cleanup()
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
