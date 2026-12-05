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

import { describe, expect, it, vi, afterEach, beforeEach } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createContext, useEffect } from 'react'

// MainLayout 周边重依赖全部 mock（PWA / WCO / 布局位移观测），只留布局分支本体与真实分栏组件
const viewport = vi.hoisted(() => ({ mobile: false }))
/** 挂载与渲染计数：零卸载不变量与拖拽预览重渲染隔离靠它断言 */
const mounts = vi.hoisted(() => ({ sidebar: 0, workspace: 0 }))
const renders = vi.hoisted(() => ({ sidebar: 0 }))

vi.mock('@/core/data/hooks/useMediaQuery', () => ({
    useIsMobile: () => viewport.mobile,
    // MainLayout 消费 SETTINGS_WIDE_QUERY 判断设置接管（与 SettingsPage 同断点）；测试视口按宽屏取
    useMediaQuery: (query: string) => query === '(min-width: 992px)',
}))
vi.mock('@/features/layout/AppSidebar', async () => {
    const { useEffect } = await import('react')
    return {
        AppSidebar: () => {
            renders.sidebar += 1
            useEffect(() => {
                mounts.sidebar += 1
            }, [])
            return <div data-testid="app-sidebar" />
        },
    }
})
vi.mock('@/features/layout/mobileMenu', () => ({
    MobileMenuDrawer: () => <div data-testid="mobile-menu-drawer" />,
}))
vi.mock('@/features/layout/WcoTitleBar', () => ({
    WcoTitleBar: () => null,
    resolveChromeColor: () => '#ffffff',
}))
vi.mock('@/features/layout/useWindowControlsOverlay', () => ({
    useWindowControlsOverlay: () => false,
    WcoContext: createContext(false),
}))
vi.mock('@/core/pwa/registerSW', () => ({ registerServiceWorker: () => () => {} }))
vi.mock('@/core/pwa/useUpdateAvailable', () => ({
    useUpdateAvailable: () => null,
    setUpdateReload: vi.fn(),
}))
vi.mock('@/core/lib/layoutShiftObserver', () => ({ startLayoutShiftObserver: () => () => {} }))
vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (k: string) => k }),
    // 导入链上的 i18n 配置模块会消费 initReactI18next
    initReactI18next: { type: '3rd-party', init: vi.fn() },
}))
vi.mock('react-helmet-async', () => ({ Helmet: ({ children }: { children?: React.ReactNode }) => <div>{children}</div> }))
// 分栏的弹簧在 jsdom 不跑帧循环：强制 reduced-motion，落定状态同步可读
vi.mock('motion/react', async (importOriginal) => {
    const actual = await importOriginal<typeof import('motion/react')>()
    return { ...actual, useReducedMotion: () => true }
})

import { MainLayout } from '@/features/layout/MainLayout'
import { useUiStore } from '@/core/data/stores/uiStore'
import { flushMotionFrame, mockPanelRects, dispatchPointer, stubResizableObserver } from '../../helpers/resizablePanels'
import {
    createMemoryHistory,
    createRouter,
    createRootRoute,
    RouterProvider,
    createRoute,
    Outlet,
} from '@tanstack/react-router'

let observer: ReturnType<typeof stubResizableObserver>

/** 内存路由渲染 MainLayout（mount 异步，findBy* 等待 commit）；返回 router 供导航 */
async function renderLayout(path: string) {
    const root = createRootRoute({ component: Outlet })
    // pathless layout route（与真实路由树同构：mainLayout 是 pathless）
    const layout = createRoute({ getParentRoute: () => root, id: 'mainLayout', component: MainLayout })
    const sessions = createRoute({
        getParentRoute: () => layout,
        path: 'sessions/new',
        component: () => {
            useEffect(() => {
                mounts.workspace += 1
            }, [])
            return <div data-testid="workspace-page" />
        },
    })
    const settings = createRoute({
        getParentRoute: () => layout,
        path: 'settings',
        component: Outlet,
    })
    const notifications = createRoute({
        getParentRoute: () => settings,
        path: 'notifications',
        component: () => <div data-testid="settings-page" />,
    })
    const router = createRouter({
        routeTree: root.addChildren([layout.addChildren([sessions, settings.addChildren([notifications])])]),
        history: createMemoryHistory({ initialEntries: [path] }),
    })
    render(<RouterProvider router={router} />)
    return router
}

const sidebarPane = () => document.getElementById('app-sidebar') as HTMLElement
const content = () => document.querySelector('.ant-layout-content') as HTMLElement
const separator = () => screen.getByRole('separator', { name: 'common.sidebar' })
const separatorNode = () => sidebarPane().nextElementSibling as HTMLElement
const pinWidth = () => sidebarPane().style.getPropertyValue('--panel-pin-width')
const isHidden = (el: HTMLElement) => el.hasAttribute('data-hidden')

async function mountWorkspace() {
    const router = await renderLayout('/sessions/new')
    await screen.findByTestId('workspace-page')
    return router
}

/** 面板几何替身（jsdom 无布局）：按给定像素宽返回，侧栏 + 内容区合计即容器宽 */
function armGeometry(sidebar = 240, main = 720) {
    return mockPanelRects(sidebarPane(), document.getElementById('app-content') as HTMLElement, sidebar, main)
}

beforeEach(() => {
    localStorage.removeItem('mobi-ui')
    // 路由的滚动恢复会调 window.scrollTo，jsdom 未实现（只刷「Not implemented」噪声）
    vi.stubGlobal('scrollTo', vi.fn())
    // 每个用例前重新挂载可控 ResizeObserver 桩（afterEach 的 unstubAllGlobals 会还原全局桩）
    observer = stubResizableObserver()
    viewport.mobile = false
    mounts.sidebar = 0
    mounts.workspace = 0
    renders.sidebar = 0
    useUiStore.setState({ sidebarExpanded: true, sidebarWidth: 240 })
})

afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

describe('MainLayout 侧边栏分栏（桌面端）', () => {
    it('侧栏分隔线的抓手命中区经分栏组属性向内容区偏置（1px / 10px），偏置只落在侧栏这一组的根节点上', async () => {
        // 侧栏会话列表的 overlay 滚动条滑块贴在右缘内侧：分隔线左侧收窄到 1px 放行滑块与滚轮，右侧延展到 10px 维持抓取宽度。
        // 偏置必须是这一组自己的——设在祖先上会沿 DOM 继承，把嵌套在内容区的分栏一起带走
        await mountWorkspace()
        const group = sidebarPane().parentElement as HTMLElement
        expect(group.style.getPropertyValue('--handle-hit-before')).toBe('1px')
        expect(group.style.getPropertyValue('--handle-hit-after')).toBe('10px')

        /** jsdom 里已注入的样式文本（emotion 文本节点与 insertRule 两种落法都收） */
        const injectedCss = () =>
            [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules].map((rule) => rule.cssText)).join('\n') +
            [...document.querySelectorAll('style')].map((node) => node.textContent).join('\n')
        expect(injectedCss()).not.toContain('--handle-hit-before')
        expect(injectedCss()).not.toContain('--handle-hit-after')
    })

    it('侧边栏面板静止时钉在目标宽度，内容区带取景框', async () => {
        await mountWorkspace()
        expect(screen.getByTestId('app-sidebar')).toBeTruthy()
        expect(sidebarPane()).toHaveAttribute('data-pinned', 'true')
        expect(pinWidth()).toBe('240px')
        expect(content()).toHaveAttribute('data-framed', 'true')
        expect(separator()).toBeInTheDocument()
    })

    it('持久化的目标宽度决定首屏钉宽', async () => {
        useUiStore.setState({ sidebarWidth: 400 })
        await mountWorkspace()
        expect(pinWidth()).toBe('400px')
    })

    it('刷新前已收起：首屏即收起态（内容区无取景框、左缘不可聚焦）', async () => {
        useUiStore.setState({ sidebarExpanded: false })
        await mountWorkspace()
        expect(sidebarPane()).toHaveAttribute('data-collapsed', 'true')
        expect(content()).not.toHaveAttribute('data-framed')
        expect(screen.queryByRole('separator')).toBeNull()
        // 侧边栏只是收起，实例仍在文档中
        expect(screen.getByTestId('app-sidebar')).toBeTruthy()
    })

    it('顶栏按钮走的 store 翻转驱动分栏收起 / 展开，展开回到目标宽度且不覆盖它', async () => {
        useUiStore.setState({ sidebarWidth: 360 })
        await mountWorkspace()
        armGeometry(360, 600)

        act(() => {
            useUiStore.getState().toggleSidebar()
        })
        expect(sidebarPane()).toHaveAttribute('data-collapsed', 'true')
        expect(sidebarPane()).not.toHaveAttribute('data-pinned')
        expect(content()).not.toHaveAttribute('data-framed')

        act(() => {
            useUiStore.getState().toggleSidebar()
        })
        expect(sidebarPane()).not.toHaveAttribute('data-collapsed')
        expect(content()).toHaveAttribute('data-framed', 'true')
        // 回到目标宽度 360，而不是默认 240
        await flushMotionFrame()
        expect(Number.parseFloat(sidebarPane().style.flexGrow)).toBeCloseTo(360, 1)
        expect(pinWidth()).toBe('360px')
        expect(useUiStore.getState().sidebarWidth).toBe(360)
    })

    it('拖拽收起：越过收起线先预览（取景框实时变平铺、store 不动），不松手拖回即恢复，松手才落定', async () => {
        await mountWorkspace()
        armGeometry()
        const handle = separator()
        const sidebarRendersBeforeDrag = renders.sidebar

        dispatchPointer(handle, 'pointerdown', 240, 100)
        dispatchPointer(handle, 'pointermove', 80, 200)
        expect(content()).not.toHaveAttribute('data-framed')
        expect(useUiStore.getState().sidebarExpanded).toBe(true)
        // 拖拽预览态隔离在 SidebarSplit 内，不触发 AppSidebar 子树重渲染
        expect(renders.sidebar).toBe(sidebarRendersBeforeDrag)

        dispatchPointer(handle, 'pointermove', 260, 320)
        expect(content()).toHaveAttribute('data-framed', 'true')
        expect(sidebarPane()).not.toHaveAttribute('data-collapsed')
        expect(renders.sidebar).toBe(sidebarRendersBeforeDrag)

        dispatchPointer(handle, 'pointermove', 60, 420)
        dispatchPointer(handle, 'pointerup', 60, 540)
        expect(useUiStore.getState().sidebarExpanded).toBe(false)
        expect(sidebarPane()).toHaveAttribute('data-collapsed', 'true')
        expect(content()).not.toHaveAttribute('data-framed')
        // 收起不覆盖目标宽度
        expect(useUiStore.getState().sidebarWidth).toBe(240)
        expect(pinWidth()).toBe('240px')
    })

    it('拖拽调宽落定后写入目标宽度并更新钉宽；双击分隔线重置回 240', async () => {
        await mountWorkspace()
        armGeometry()
        const handle = separator()

        dispatchPointer(handle, 'pointerdown', 240, 100)
        dispatchPointer(handle, 'pointermove', 340, 200)
        // 拖拽中不提前写入
        expect(useUiStore.getState().sidebarWidth).toBe(240)
        dispatchPointer(handle, 'pointerup', 340, 300)
        await flushMotionFrame()
        expect(useUiStore.getState().sidebarWidth).toBe(340)
        expect(pinWidth()).toBe('340px')
        expect(sidebarPane()).toHaveAttribute('data-pinned', 'true')

        fireEvent.doubleClick(handle)
        await flushMotionFrame()
        expect(useUiStore.getState().sidebarWidth).toBe(240)
        expect(pinWidth()).toBe('240px')
    })

    it('收起态左缘：无恢复小标签、分隔线不进无障碍树与焦点序列', async () => {
        await mountWorkspace()
        act(() => {
            useUiStore.getState().toggleSidebar()
        })
        const handle = document.querySelector('[data-restore-disabled]') as HTMLElement
        expect(handle).toBeTruthy()
        expect(handle).toHaveAttribute('aria-hidden', 'true')
        expect(handle).toHaveAttribute('tabindex', '-1')
        expect(handle.querySelector('svg')).toBeNull()
        expect(screen.queryByRole('separator')).toBeNull()
    })

    it('固定像素接线契约：窗口尺寸变化通知分栏重算读数，但不写目标宽度', async () => {
        await mountWorkspace()
        const rects = armGeometry(240, 720)
        observer.fire()
        expect(separator()).toHaveAttribute('aria-valuenow', '25')

        const writes = vi.fn()
        const unsubscribe = useUiStore.subscribe((state, previous) => {
            if (state.sidebarWidth !== previous.sidebarWidth) writes()
        })

        // 窗口缩窄：分隔线读数应随屏幕同步到 300 / (300 + 500) = 38%，证明 ResizeObserver 桩确已触发当前实例
        rects.setWidths(300, 500)
        observer.fire()
        expect(separator()).toHaveAttribute('aria-valuenow', '38')
        expect(writes).not.toHaveBeenCalled()
        expect(useUiStore.getState().sidebarWidth).toBe(240)
        expect(pinWidth()).toBe('240px')
        unsubscribe()
    })
})

describe('MainLayout 移动端与设置路由族分支', () => {
    it('移动端：侧边栏面板与分隔线隐藏，内容区无取景框，持久状态不受影响', async () => {
        viewport.mobile = true
        await mountWorkspace()
        expect(isHidden(sidebarPane())).toBe(true)
        expect(isHidden(separatorNode())).toBe(true)
        expect(screen.queryByRole('separator')).toBeNull()
        expect(content()).not.toHaveAttribute('data-framed')
        expect(useUiStore.getState()).toMatchObject({ sidebarExpanded: true, sidebarWidth: 240 })
    })

    it('跨桌面 / 移动断点：侧边栏与页面子树都不重挂（零卸载）', async () => {
        await mountWorkspace()
        expect(mounts).toMatchObject({ sidebar: 1, workspace: 1 })

        viewport.mobile = true
        act(() => {
            useUiStore.getState().setTheme('light')
        })
        expect(isHidden(sidebarPane())).toBe(true)

        viewport.mobile = false
        act(() => {
            useUiStore.getState().setTheme('dark')
        })
        expect(isHidden(sidebarPane())).toBe(false)
        expect(sidebarPane()).toHaveAttribute('data-pinned', 'true')
        expect(mounts).toMatchObject({ sidebar: 1, workspace: 1 })
    })

    it('工作区路由：主侧栏可见，内容区带取景框', async () => {
        await mountWorkspace()
        expect(isHidden(sidebarPane())).toBe(false)
        expect(isHidden(separator())).toBe(false)
        expect(content()).toHaveAttribute('data-framed', 'true')
    })

    it('设置路由族：主侧栏让位（隐藏但保挂载），内容区交由设置全屏接管（无取景框、无 1px 外框细边）', async () => {
        await renderLayout('/settings/notifications')
        await screen.findByTestId('settings-page')
        expect(isHidden(sidebarPane())).toBe(true)
        expect(isHidden(separatorNode())).toBe(true)
        expect(screen.queryByRole('separator')).toBeNull()
        // 侧边栏只是隐藏：AppSidebar 实例仍在文档中（零卸载，返回时零 refetch）
        expect(screen.getByTestId('app-sidebar')).toBeTruthy()
        expect(content()).not.toHaveAttribute('data-framed')
        expect(content().style.borderLeft).toBe('')
        expect(content().style.borderTop).toBe('')
        expect(content().style.borderBottom).toBe('')
        expect(content().style.borderRight).toBe('')
    })

    it('进出设置全屏接管：侧边栏实例不重挂，返回后恢复钉宽与取景框', async () => {
        const router = await mountWorkspace()
        await act(async () => {
            await router.navigate({ to: '/settings/notifications' })
        })
        expect(await screen.findByTestId('settings-page')).toBeTruthy()
        expect(isHidden(sidebarPane())).toBe(true)

        await act(async () => {
            await router.navigate({ to: '/sessions/new' })
        })
        expect(await screen.findByTestId('workspace-page')).toBeTruthy()
        expect(isHidden(sidebarPane())).toBe(false)
        expect(sidebarPane()).toHaveAttribute('data-pinned', 'true')
        expect(content()).toHaveAttribute('data-framed', 'true')
        expect(mounts.sidebar).toBe(1)
    })

    it('返回来源记录：落在工作区路由时写入 sessionStorage，设置路由不覆盖', async () => {
        sessionStorage.clear()
        await mountWorkspace()
        expect(sessionStorage.getItem('settings.returnOrigin')).toBe('/sessions/new')
    })
})
