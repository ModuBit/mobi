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

import { lazy, useEffect } from 'react'
import { createRootRoute, createRoute, createRouter, redirect, useNavigate } from '@tanstack/react-router'
import { App } from './App'
import { lazyRoute, routeChunkLoaders } from '@/app/routeChunks'
import { SETTINGS_WIDE_QUERY } from '@/features/settings/sections/registry'
import { validateCapabilitySearch } from '@/features/settings/blocks/capabilityLocation'
import { DEFAULT_SETTINGS_SECTION, readLastSettingsSection } from '@/features/settings/sections/lastSettingsSection'

// 页面组件用 React.lazy 拆成独立 chunk（加载器与预取定义见 @/app/routeChunks，
// 该模块独立存在以避免 App ↔ router 循环依赖）。App（root，含 SSEProvider）保持
// eager（所有路由共用）兜 root 级懒加载（LoginPage/MainLayout 自身），
// MainLayout 内层再兜页面级懒加载（跳转时侧边栏不闪、只有内容区出 loading）。

const LoginPage = lazyRoute(routeChunkLoaders.LoginPage)
const MainLayout = lazyRoute(routeChunkLoaders.MainLayout)
const SessionsLayout = lazyRoute(routeChunkLoaders.SessionsLayout)
const SessionDetailPage = lazyRoute(routeChunkLoaders.SessionDetailPage)
const NewSessionPage = lazyRoute(routeChunkLoaders.NewSessionPage)
const SettingsArchivedSection = lazyRoute(routeChunkLoaders.SettingsArchivedSection)
const SettingsPage = lazyRoute(routeChunkLoaders.SettingsPage)
const NotificationsSection = lazyRoute(routeChunkLoaders.NotificationsSection)
const SettingsIndex = lazyRoute(routeChunkLoaders.SettingsIndex)
const WebToolsSection = lazyRoute(routeChunkLoaders.WebToolsSection)
const SkillsSection = lazyRoute(routeChunkLoaders.SkillsSection)
const McpSection = lazyRoute(routeChunkLoaders.McpSection)
const TemporarySecretsSection = lazyRoute(routeChunkLoaders.TemporarySecretsSection)
const PluginsSection = lazyRoute(routeChunkLoaders.PluginsSection)
const MemorySection = lazyRoute(routeChunkLoaders.MemorySection)
const TelemetrySection = lazyRoute(routeChunkLoaders.TelemetrySection)
const MapSection = lazyRoute(routeChunkLoaders.MapSection)
const WorktreeSection = lazyRoute(routeChunkLoaders.WorktreeSection)
const DebugSectionRoute = lazyRoute(routeChunkLoaders.DebugSectionRoute)


// Root route - wraps all routes with App component
const rootRoute = createRootRoute({
    component: App,
})

// 登录路由（无布局）
const loginRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/login',
    component: LoginPage,
})

// 主布局路由 - pathless layout route（不消耗 URL 路径）
const mainLayoutRoute = createRoute({
    getParentRoute: () => rootRoute,
    id: 'mainLayout',
    component: MainLayout,
})

// 索引路由 - 重定向到新对话
const indexRoute = createRoute({
    getParentRoute: () => mainLayoutRoute,
    path: '/',
    beforeLoad: () => {
        throw redirect({ to: '/sessions/new', search: {} })
    },
})

// 会话布局路由
const sessionsLayoutRoute = createRoute({
    getParentRoute: () => mainLayoutRoute,
    path: 'sessions',
    component: SessionsLayout,
})

// 会话索引路由 - 重定向到新对话
const sessionsIndexRoute = createRoute({
    getParentRoute: () => sessionsLayoutRoute,
    path: '/',
    beforeLoad: () => {
        throw redirect({ to: '/sessions/new', search: {} })
    },
})

// 会话详情页
const sessionDetailRoute = createRoute({
    getParentRoute: () => sessionsLayoutRoute,
    path: '$sessionId',
    component: SessionDetailPage,
})

// 新建会话页（?workspaceId= 预设归属工作区；web 创建会话必须选工作区，机器/目录由工作区派生）
const newSessionRoute = createRoute({
    getParentRoute: () => mainLayoutRoute,
    path: 'sessions/new',
    component: NewSessionPage,
    validateSearch: (search: Record<string, unknown>): { workspaceId?: string } => ({
        workspaceId: (search.workspaceId as string) || undefined,
    }),
})

// 旧归档页路由：入口收编进设置页（/settings/archived），深链 replace 重定向不留历史项
const archivedRoute = createRoute({
    getParentRoute: () => mainLayoutRoute,
    path: 'archived',
    beforeLoad: () => {
        throw redirect({ to: '/settings/archived', replace: true })
    },
})

// 设置页 layout 路由（左侧分区导航 / mobile 子页由 SettingsPage 响应式分流）。
// 未知设置段（如手输 /settings/worktree 单数）：不渲染裸 Not Found——重定向按断点分流：
// 宽屏对齐 index 的「记住上次分区」；窄屏 index 语义是入口列表，落回 /settings。
// replace 不留历史项，effect 里跳避免渲染期副作用
function SettingsSectionRedirect() {
    const navigate = useNavigate()
    useEffect(() => {
        const to = window.matchMedia(SETTINGS_WIDE_QUERY).matches
            ? `/settings/${readLastSettingsSection() ?? DEFAULT_SETTINGS_SECTION}`
            : '/settings'
        void navigate({ to, replace: true })
    }, [navigate])
    return null
}

const settingsRoute = createRoute({
    getParentRoute: () => mainLayoutRoute,
    path: 'settings',
    component: SettingsPage,
    notFoundComponent: SettingsSectionRedirect,
})
// 设置 index：PC「记住上次分区」——重定向到上次分区（缺省通知）；mobile 保持分组入口列表（SettingsIndex）
const settingsIndexRoute = createRoute({
    getParentRoute: () => settingsRoute,
    path: '/',
    beforeLoad: () => {
        if (window.matchMedia(SETTINGS_WIDE_QUERY).matches) {
            const last = readLastSettingsSection() ?? DEFAULT_SETTINGS_SECTION
            throw redirect({ to: `/settings/${last}` })
        }
    },
    component: SettingsIndex,
})
// 通知与推送分区
const settingsNotificationsRoute = createRoute({
    getParentRoute: () => settingsRoute,
    path: 'notifications',
    component: NotificationsSection,
})
// Web 工具分区
const settingsWebToolsRoute = createRoute({
    getParentRoute: () => settingsRoute,
    path: 'web-tools',
    component: WebToolsSection,
})
// Skills 管理分区（skill-mgmt 迭代 1）
const settingsSkillsRoute = createRoute({
    getParentRoute: () => settingsRoute,
    path: 'skills',
    validateSearch: validateCapabilitySearch,
    component: SkillsSection,
})
// MCP 管理分区（mcp-mgmt 迭代 2）
const settingsMcpRoute = createRoute({
    getParentRoute: () => settingsRoute,
    path: 'mcp',
    validateSearch: validateCapabilitySearch,
    component: McpSection,
})
const settingsTemporarySecretsRoute = createRoute({
    getParentRoute: () => settingsRoute,
    path: 'temporary-secrets',
    component: TemporarySecretsSection,
})
const settingsPluginsRoute = createRoute({
    getParentRoute: () => settingsRoute,
    path: 'plugins',
    validateSearch: validateCapabilitySearch,
    component: PluginsSection,
})
// 长期记忆分区
const settingsMemoryRoute = createRoute({
    getParentRoute: () => settingsRoute,
    path: 'memory',
    component: MemorySection,
})
// 已归档会话分区（列表流，registry layout:'fill'）
const settingsArchivedRoute = createRoute({
    getParentRoute: () => settingsRoute,
    path: 'archived',
    component: SettingsArchivedSection,
})
// 会话遥测分区（OpenTelemetry trace 导出）
const settingsTelemetryRoute = createRoute({
    getParentRoute: () => settingsRoute,
    path: 'telemetry',
    component: TelemetrySection,
})
// 地图分区
const settingsMapRoute = createRoute({
    getParentRoute: () => settingsRoute,
    path: 'map',
    component: MapSection,
})
// Worktree 管理分区（保留/残留工作树的可见性与处置出口）
const settingsWorktreesRoute = createRoute({
    getParentRoute: () => settingsRoute,
    path: 'worktrees',
    component: WorktreeSection,
})
// 调试分区（未解锁渲染空分区）
const settingsDebugRoute = createRoute({
    getParentRoute: () => settingsRoute,
    path: 'debug',
    component: DebugSectionRoute,
})

// dev-only PoC 路由（审查重写票01 门禁）：生产构建被 DEV 常量剔除，代码不进产物
const pocDiffRoute = import.meta.env.DEV
    ? createRoute({
        getParentRoute: () => mainLayoutRoute,
        path: '__poc-diff',
        component: lazy(() => import('./dev/PocPierreDiff')),
    })
    : null

// OpenUI 检阅台沿用登录后的主题和布局，不进入生产构建。
const openuiGalleryRoute = import.meta.env.DEV
    ? createRoute({
        getParentRoute: () => mainLayoutRoute,
        path: '__openui-gallery',
        component: lazy(() => import('./dev/OpenUIGallery')),
    })
    : null

// Create router
export const router = createRouter({
    routeTree: rootRoute.addChildren([
        loginRoute,
        mainLayoutRoute.addChildren([
            indexRoute,
            sessionsLayoutRoute.addChildren([
                sessionsIndexRoute,
                sessionDetailRoute,
            ]),
            newSessionRoute,
            archivedRoute,
            ...(pocDiffRoute ? [pocDiffRoute] : []),
            ...(openuiGalleryRoute ? [openuiGalleryRoute] : []),
            settingsRoute.addChildren([
                settingsIndexRoute,
                settingsNotificationsRoute,
                settingsWebToolsRoute,
                settingsSkillsRoute,
                settingsMcpRoute,
                settingsTemporarySecretsRoute,
                settingsPluginsRoute,
                settingsMemoryRoute,
                settingsArchivedRoute,
                settingsTelemetryRoute,
                settingsMapRoute,
                settingsWorktreesRoute,
                settingsDebugRoute,
            ]),
        ]),
    ]),
})

// Type declaration for router
declare module '@tanstack/react-router' {
    interface Register {
        router: typeof router
    }
}
