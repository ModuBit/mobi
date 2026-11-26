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

import { describe, expect, it, vi, afterEach } from 'vitest'
import { act, render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { useEffect, useState } from 'react'

/** 媒体查询开关：true=PC（≥992px），false=mobile */
const mediaMatches = { value: true }
vi.mock('@/core/data/hooks/useMediaQuery', () => ({
    useMediaQuery: () => mediaMatches.value,
}))
// 票04 头部收敛后 SettingsPage 不再消费 PageHeader/SidebarToggle/汉堡钮；
// sidebar-toggle / mobile-menu 测试桩保留，用于断言「设置视图内不再出现」
vi.mock('@/features/layout/SidebarToggle', () => ({ SidebarToggle: () => <button data-testid="sidebar-toggle" /> }))
vi.mock('@/features/layout/mobileMenu', () => ({ MobileMenuButton: () => <button data-testid="mobile-menu" /> }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }))
// 锁定调试分区未解锁态，避免受其它用例 localStorage 污染
vi.mock('@/core/lib/debug', () => ({ isDebugUnlocked: () => false }))
// PC 分区导航的 Web 工具徽标依赖 react-query，测试树无 QueryClientProvider——mock 到状态摘要层
vi.mock('@/core/data/hooks/queries/useWebToolsStatus', () => ({
    useWebToolsStatus: () => 'unconfigured',
}))

import { SettingsPage } from '@/pages/SettingsPage'
import { SettingsIndex } from '@/features/settings/sections/SettingsIndex'
import { useSettingTarget } from '@/features/settings/blocks/settingsDestination'
import { MCP_CONNECTION_TARGET, VIBRATION_TARGET } from '@/features/settings/sections/registry'
import { SettingsHeaderActions } from '@/features/settings/blocks/settingsHeaderSlot'
import { Button } from '@/ui/base/interactive/button/Button'
import {
    createMemoryHistory,
    createRouter,
    createRootRoute,
    RouterProvider,
    createRoute,
    Outlet,
} from '@tanstack/react-router'

function NotificationTarget({ configReady }: { configReady?: Promise<void> }) {
    const ref = useSettingTarget<HTMLButtonElement>(VIBRATION_TARGET)
    const [ready, setReady] = useState(!configReady)
    useEffect(() => { void configReady?.then(() => setReady(true)) }, [configReady])
    return <div data-testid="child-outlet">
        <button>另一个操作</button>
        {ready && <button id={VIBRATION_TARGET} ref={ref}>震动反馈</button>}
    </div>
}

function McpTarget() {
    const ref = useSettingTarget<HTMLButtonElement>(MCP_CONNECTION_TARGET)
    return <SettingsHeaderActions><Button id={MCP_CONNECTION_TARGET} ref={ref}>刷新清单</Button></SettingsHeaderActions>
}

/** 用内存路由渲染 SettingsPage（RouterProvider mount 异步，用 findBy* 等待路由 commit） */
async function renderLayout(path: string, { configReady, sectionReady, mcpReady }: {
    configReady?: Promise<void>
    sectionReady?: Promise<void>
    mcpReady?: Promise<void>
} = {}) {
    const root = createRootRoute({ component: Outlet })
    const layout = createRoute({ getParentRoute: () => root, path: 'settings', component: SettingsPage })
    const child = createRoute({
        getParentRoute: () => layout,
        path: 'notifications',
        loader: () => sectionReady,
        component: () => <NotificationTarget configReady={configReady} />,
    })
    const mcp = createRoute({ getParentRoute: () => layout, path: 'mcp', loader: () => mcpReady, component: McpTarget })
    const index = createRoute({ getParentRoute: () => layout, path: '/', component: SettingsIndex })
    const router = createRouter({
        routeTree: root.addChildren([layout.addChildren([index, child, mcp])]),
        history: createMemoryHistory({ initialEntries: [path] }),
    })
    render(<RouterProvider router={router} />)
    return router
}

afterEach(() => cleanup())

describe('SettingsPage 响应式壳', () => {
    it('PC（≥992px）：全屏接管壳——返回键 + 搜索框 + 分组导航与子内容', async () => {
        mediaMatches.value = true
        await renderLayout('/settings/notifications')
        // 等子路由 Outlet 内容出现（RouterProvider 异步 commit）后再断言
        expect(await screen.findByTestId('child-outlet')).toBeTruthy()
        // 分区名两处出现：侧栏导航项 + 内容区页题（Codex 形态）；debug 入口默认不可见（未解锁）
        expect(screen.getAllByText('settings.sections.notifications.title')).toHaveLength(2)
        expect(screen.getAllByText('settings.sections.webTools.title')).toHaveLength(1)
        expect(screen.queryByText('settings.sections.debug.title')).toBeNull()
        // 接管壳三件：返回键 / 分区搜索 / 分组标题
        expect(screen.getByRole('button', { name: 'common.back' })).toBeTruthy()
        expect(screen.getByRole('searchbox', { name: 'settings.search' })).toBeTruthy()
        expect(screen.getByText('settings.groups.general.title')).toBeTruthy()
        expect(screen.getByText('settings.groups.tools.title')).toBeTruthy()
    })

    it('PC 搜索过滤：关键词过滤分区，空态提示', async () => {
        mediaMatches.value = true
        await renderLayout('/settings/notifications')
        expect(await screen.findByTestId('child-outlet')).toBeTruthy()
        const search = screen.getByRole('searchbox', { name: 'settings.search' })
        // i18n mock 下 titleKey 即文案，'notifications' 命中通知分区；页题恒显示当前分区，不受过滤影响
        fireEvent.change(search, { target: { value: 'notifications' } })
        expect(screen.getAllByText('settings.sections.notifications.title')).toHaveLength(2)
        expect(screen.queryByText('settings.sections.webTools.title')).toBeNull()
        // 无命中 → 空态提示、侧栏分区行全部消失（页题属内容区，仍显示当前分区）
        fireEvent.change(search, { target: { value: '不存在的关键词xyz' } })
        expect(screen.getByText('settings.searchEmpty')).toBeTruthy()
        expect(screen.getAllByText('settings.sections.notifications.title')).toHaveLength(1)
    })

    it.each([true, false])('搜索振动别名跳到具体设置项，PC=%s', async (wide) => {
        mediaMatches.value = wide
        const router = await renderLayout(wide ? '/settings/notifications' : '/settings')
        const search = await screen.findByRole('searchbox', { name: 'settings.search' })
        fireEvent.change(search, { target: { value: '振动' } })
        const result = screen.getByRole('button', { name: /notification\.settings\.vibration/ })
        fireEvent.click(result)
        const target = await screen.findByRole('button', { name: '震动反馈' })
        await waitFor(() => expect(document.activeElement).toBe(target))
        expect(router.state.location.hash).toBe('notification-vibration')
        expect(router.state.location.pathname).toBe('/settings/notifications')
        if (wide) {
            result.focus()
            fireEvent.click(result)
            await waitFor(() => expect(document.activeElement).toBe(target))
        }
        if (!wide) {
            fireEvent.click(screen.getByRole('button', { name: 'common.back' }))
            expect((await screen.findByRole<HTMLInputElement>('searchbox', { name: 'settings.search' })).value).toBe('振动')
        }
    })

    it.each(['继续输入', '重聚焦', '键盘操作', '滚动', '点其他位置'])('PC 等待慢查询时%s，旧目标就绪后不滚动或夺焦；同 URL 新选择可接管', async (action) => {
        mediaMatches.value = true
        const config = Promise.withResolvers<void>()
        const scroll = vi.spyOn(Element.prototype, 'scrollIntoView')
        try {
            const router = await renderLayout('/settings/notifications', { configReady: config.promise })
            const search = await screen.findByRole('searchbox', { name: 'settings.search' })
            const other = screen.getByRole('button', { name: '另一个操作' })
            search.focus()
            fireEvent.change(search, { target: { value: '振动' } })
            fireEvent.click(screen.getByRole('button', { name: /notification\.settings\.vibration/ }))
            await waitFor(() => expect(router.state.location.hash).toBe(VIBRATION_TARGET))
            expect(screen.queryByRole('button', { name: '震动反馈' })).toBeNull()

            if (action === '继续输入') fireEvent.change(search, { target: { value: '震动' } })
            if (action === '重聚焦') {
                search.blur()
                search.focus()
            }
            if (action === '键盘操作') fireEvent.keyDown(search, { key: 'ArrowLeft' })
            if (action === '滚动') fireEvent.wheel(other)
            if (action === '点其他位置') fireEvent.click(other)
            const focus = document.activeElement
            scroll.mockClear()
            await act(async () => config.resolve())
            const target = screen.getByRole('button', { name: '震动反馈' })
            expect(document.activeElement).toBe(focus)
            expect(scroll).not.toHaveBeenCalled()

            const historyLength = router.history.length
            fireEvent.click(screen.getByRole('button', { name: /notification\.settings\.vibration/ }))
            expect(document.activeElement).toBe(target)
            expect(scroll).toHaveBeenCalledTimes(1)
            expect(router.history.length).toBe(historyLength)
        } finally {
            scroll.mockRestore()
        }
    })

    it('PC 等待另一分区时，新选择接管，慢分区加载后不夺焦', async () => {
        mediaMatches.value = true
        const mcp = Promise.withResolvers<void>()
        const router = await renderLayout(`/settings/notifications#${VIBRATION_TARGET}`, { mcpReady: mcp.promise })
        const search = await screen.findByRole('searchbox', { name: 'settings.search' })
        const current = await screen.findByRole('button', { name: '震动反馈' })
        await waitFor(() => expect(document.activeElement).toBe(current))

        search.focus()
        fireEvent.change(search, { target: { value: '重连' } })
        fireEvent.click(screen.getByRole('button', { name: /settings\.itemSearch\.mcpConnection/ }))
        await waitFor(() => expect(router.history.location.pathname).toBe('/settings/mcp'))
        expect(screen.getByRole('button', { name: '震动反馈' })).toBe(current)

        fireEvent.change(search, { target: { value: '振动' } })
        fireEvent.click(screen.getByRole('button', { name: /notification\.settings\.vibration/ }))
        await act(async () => mcp.resolve())
        expect(router.history.location.pathname).toBe('/settings/notifications')
        expect(document.activeElement).toBe(screen.getByRole('button', { name: '震动反馈' }))
        expect(screen.queryByRole('button', { name: '刷新清单' })).toBeNull()
    })

    it('移动端等待分区加载时继续输入，旧目标不夺焦；返回保留新草稿', async () => {
        mediaMatches.value = false
        const section = Promise.withResolvers<void>()
        const scroll = vi.spyOn(Element.prototype, 'scrollIntoView')
        try {
            await renderLayout('/settings', { sectionReady: section.promise })
            const search = await screen.findByRole('searchbox', { name: 'settings.search' })
            search.focus()
            fireEvent.change(search, { target: { value: '振动' } })
            fireEvent.click(screen.getByRole('button', { name: /notification\.settings\.vibration/ }))
            expect(screen.queryByRole('button', { name: '震动反馈' })).toBeNull()
            fireEvent.change(search, { target: { value: '重连' } })
            scroll.mockClear()
            await act(async () => section.resolve())
            const target = await screen.findByRole('button', { name: '震动反馈' })
            expect(document.activeElement).not.toBe(target)
            expect(scroll).not.toHaveBeenCalled()

            fireEvent.click(screen.getByRole('button', { name: 'common.back' }))
            expect((await screen.findByRole<HTMLInputElement>('searchbox', { name: 'settings.search' })).value).toBe('重连')
            fireEvent.click(screen.getByRole('button', { name: /settings\.itemSearch\.mcpConnection/ }))
            const next = await screen.findByRole('button', { name: '刷新清单' })
            await waitFor(() => expect(document.activeElement).toBe(next))
        } finally {
            scroll.mockRestore()
        }
    })

    it('PC 的 MCP 页头按钮可重复定位，保留当前系统视角', async () => {
        mediaMatches.value = true
        const router = await renderLayout('/settings/mcp?workspaceId=system#mcp-connection-check')
        const target = await screen.findByRole('button', { name: '刷新清单' })
        await waitFor(() => expect(document.activeElement).toBe(target))
        fireEvent.change(screen.getByRole('searchbox', { name: 'settings.search' }), { target: { value: '重连' } })
        const result = screen.getByRole('button', { name: /settings\.itemSearch\.mcpConnection/ })
        result.focus()
        fireEvent.click(result)
        await waitFor(() => expect(document.activeElement).toBe(target))
        expect(router.state.location.search).toMatchObject({ workspaceId: 'system' })
    })

    it('移动总览突出通知入口，搜索时仍用普通结果进入原分区', async () => {
        mediaMatches.value = false
        const router = await renderLayout('/settings')
        expect(await screen.findByText('settings.groups.general.title')).toBeTruthy()
        expect(screen.getByText('settings.sections.notifications.desc')).toBeTruthy()
        const search = screen.getByRole('searchbox', { name: 'settings.search' })
        fireEvent.change(search, { target: { value: 'notifications' } })
        expect(screen.queryByText('settings.sections.notifications.desc')).toBeNull()
        fireEvent.click(screen.getByRole('button', { name: 'settings.sections.notifications.title', exact: true }))
        expect(await screen.findByTestId('child-outlet')).toBeTruthy()
        expect(router.state.location.pathname).toBe('/settings/notifications')
        expect(router.state.location.hash).toBe('')
    })

    it('mobile（<992px）：不渲染分区导航，渲染子内容 + 返回键', async () => {
        mediaMatches.value = false
        await renderLayout('/settings/notifications')
        expect(await screen.findByTestId('child-outlet')).toBeTruthy()
        expect(screen.queryByText('settings.sections.webTools.title')).toBeNull()
        // debug 入口默认不可见（未解锁）
        expect(screen.queryByText('settings.sections.debug.title')).toBeNull()
        expect(screen.getByRole('button', { name: 'common.back' })).toBeTruthy()
    })

    it('mobile 未知子路由段：回入口态标题（settings.title），不崩溃；返回键离开设置而非回列表', async () => {
        mediaMatches.value = false
        // fuzzy notFoundMode 下 layout 仍渲染，activeSectionId 对未知段须返回 null 而非类型谎言。
        // 票04 头部收敛：返回键恒在（入口态语义 = 离开设置），无汉堡并存
        await renderLayout('/settings/foo')
        expect(await screen.findByText('settings.title')).toBeTruthy()
        expect(screen.getByRole('button', { name: 'common.back' })).toBeTruthy()
        expect(screen.queryByTestId('mobile-menu')).toBeNull()
        expect(screen.queryByTestId('sidebar-toggle')).toBeNull()
    })
})
