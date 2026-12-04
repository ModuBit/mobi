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

import { theme as antTheme, Layout } from 'antd'
import { ClassNames } from '@emotion/react'
import styled from '@emotion/styled'
import { SIDEBAR_WIDTH, useUiStore, resolveTheme } from '@/core/data/stores/uiStore'
import { MobiLogo } from '@/ui/base/brand/MobiLogo'
import { useIsMobile, useMediaQuery } from '@/core/data/hooks/useMediaQuery'
import { SETTINGS_WIDE_QUERY, isSettingsPath } from '@/domain/navigation/settingsPath'
import { AppSidebar } from './AppSidebar'
import { MobileMenuDrawer } from './mobileMenu'
import { WcoTitleBar, resolveChromeColor } from './WcoTitleBar'
import { useWindowControlsOverlay, WcoContext } from './useWindowControlsOverlay'
import { ResizablePanel, ResizablePanels, type ResizablePanelsHandle } from '@/ui/shadcn/resizable-panels/resizable-panels'
import { Outlet, useLocation } from '@tanstack/react-router'
import { useEffect, useLayoutEffect, useRef, useState, Suspense } from 'react'
import { useTranslation } from 'react-i18next'
import { Helmet } from 'react-helmet-async'
import { UpdatePrompt } from './UpdatePrompt'
import { registerServiceWorker } from '@/core/pwa/registerSW'
import { setUpdateReload, useUpdateAvailable } from '@/core/pwa/useUpdateAvailable'
import { startLayoutShiftObserver } from '@/core/lib/layoutShiftObserver'
import { setSettingsReturnOrigin, isSettingsReturnOriginCandidate } from './settingsReturnOrigin'

const { useToken } = antTheme

/** 内容区最小宽度（px）：窗口窄到「侧边栏目标宽度 + 内容区」放不下时，侧边栏让位、内容区不被挤破 */
const CONTENT_MIN_WIDTH = 360

/**
 * 分栏宿主：作为主区域的 flex 子项铺满，分栏根节点（自带 width / height 100%）在其内展开。
 * 抓手命中区向内容区一侧偏置：侧栏会话列表的 overlay 滚动条滑块贴在侧栏右缘内侧（约 8px 宽），
 * 若沿用对称 6px 抓手会盖住滑块并拦截滚轮；左侧收窄到 1px 放行滚动条，右侧延展到 10px
 * 维持 12px 抓取宽度
 */
const PanelsHost = styled.div`
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    --handle-hit-before: 1px;
    --handle-hit-after: 10px;
`

/**
 * 内容区取景框（圆角 / 描边 / 上下边距）的过渡：与侧边栏收起、展开同步变平铺、再同步恢复。
 * 描边宽度恒为 1px、只过渡颜色——宽度参与过渡会逐帧触发布局
 */
const ContentFrame = styled(Layout.Content)`
    transition:
        border-color 0.2s ease,
        border-radius 0.2s ease,
        margin 0.2s ease;
    @media (prefers-reduced-motion: reduce) {
        transition: none;
    }
`

/**
 * 主布局组件
 * 桌面端用 ResizablePanels 把侧边栏与内容区分栏（侧边栏可拖拽调宽、可收起），
 * 移动端与设置全屏接管下侧边栏面板只隐藏不卸载
 */
export function MainLayout() {
    const { t } = useTranslation()
    const { token } = useToken()
    const isMobile = useIsMobile()
    const location = useLocation()
    const sidebarExpanded = useUiStore((s) => s.sidebarExpanded)
    // 侧边栏目标宽度：分栏静止时侧边栏恒为此宽（窄窗让位 / 拉宽恢复由分栏的 CSS 钉宽承担，这里不做校正）
    const sidebarWidth = useUiStore((s) => s.sidebarWidth)
    /** 拖拽越过收起线的预览期：侧栏正在收窄、尚未落定。只驱动内容区取景框，不动持久化的展开状态 */
    const [previewCollapsed, setPreviewCollapsed] = useState(false)
    const panelsRef = useRef<ResizablePanelsHandle>(null)
    // 设置路由族 → 全屏视图接管（ChatGPT 形态）：主侧栏让位（display:none 保挂载，零卸载）、
    // 内容区交由 SettingsPage 自带侧栏 + 分区内容。判断收口在 isSettingsPath（registry 单一真相）；
    // 宽屏断点与 SettingsPage 的 SETTINGS_WIDE_QUERY 同源——768–991px 频段两个判断必须一致，
    // 否则主侧栏被隐藏而设置壳渲染 mobile 形态，用户失去全部导航出口
    const isSettingsWide = useMediaQuery(SETTINGS_WIDE_QUERY)
    const settingsTakeover = isSettingsWide && isSettingsPath(location.pathname)

    // 移动端走抽屉菜单、设置全屏接管由设置页自带侧栏：两种状态下侧边栏面板与分隔线只隐藏不卸载
    const sidebarHidden = isMobile || settingsTakeover

    // 顶栏按钮只翻转 store；这里把翻转驱动成分栏的收起 / 展开动画。分栏自身交互落定后经 onCollapsedChange
    // 回写 store，走到这里时状态已一致，句柄幂等跳过。用 layout effect：点击当帧起播，不留一帧空档
    const bridgedExpanded = useRef(sidebarExpanded)
    useLayoutEffect(() => {
        const previous = bridgedExpanded.current
        bridgedExpanded.current = sidebarExpanded
        if (previous === sidebarExpanded) return
        if (sidebarExpanded) panelsRef.current?.restore(0)
        else panelsRef.current?.collapse(0)
    }, [sidebarExpanded])

    // 返回链路来源：停留在非设置路由时持续刷新记录（sessionStorage per-tab）
    useEffect(() => {
        if (isSettingsReturnOriginCandidate(location.pathname)) {
            setSettingsReturnOrigin(location.pathname)
        }
    }, [location.pathname])
    // 解析后档位只消费不推导——data-theme / antd algorithm 归 ThemeProvider 单源
    // （见 core/config/theme/ThemeProvider.tsx），本组件只额外负责浏览器 chrome 色
    const resolvedTheme = useUiStore((s) => resolveTheme(s.theme, s.systemIsDark))

    // PWA 更新：回调广播到 useUpdateAvailable 的订阅方（PC 侧栏图标 / 移动端悬浮钮各自消费）
    const updateReload = useUpdateAvailable()

    // WCO 标题栏：桌面 PWA 启用时替代系统标题栏；PC Web / 移动端 / standalone 返回 false 不受影响
    const isWco = useWindowControlsOverlay()

    /** 内容区是否作为「悬浮面」呈现：桌面端、未被设置接管且侧栏展开——圆角、描边、上下呼吸同进同退。
     *  拖拽预览收起期间同样取平，与侧栏收窄同步 */
    const framedContent = !sidebarHidden && sidebarExpanded && !previewCollapsed
    const frameEdge = framedContent ? token.colorBorder : token.colorBgLayout

    // 应用主题：同步浏览器 chrome（标签栏/地址栏）theme-color
    // theme-color 取 resolveChromeColor —— 与 WcoTitleBar 同源、与 html 背景一致
    // （data-theme 属性由 ThemeProvider 单源写入，此处不再重复）
    useEffect(() => {
        const chromeColor = resolveChromeColor(resolvedTheme)
        document.querySelectorAll('meta[name="theme-color"]')
            .forEach(m => m.setAttribute('content', chromeColor))
    }, [resolvedTheme])

    // 注册 Service Worker（DEV 也注册 dev-sw type:module，含 push handler；不再跳过）
    useEffect(() => {
        const unregister = registerServiceWorker((reload) => {
            setUpdateReload(reload)
        })
        return unregister
    }, [])

    // dev-only layout-shift 源归因观测器（docs/research-claude-ai-perf.md §2.5）：
    // 位移源按 data-perf-region 归因输出到 console 与 window.__mobiPerf，生产空转
    useEffect(() => startLayoutShiftObserver(), [])

    return (
        <WcoContext.Provider value={isWco}>
            <Helmet>
                <title>{t('siteTitle')}</title>
            </Helmet>
            {/* 移动端顶栏悬浮更新胶囊（MainLayout 挂载即全局）；PC 端入口在 SidebarHeader / WcoTitleBar。
                关闭 = 清空 reload 状态，SW 下次更新才再提示 */}
            {isMobile && <UpdatePrompt onUpdate={updateReload} onClose={() => setUpdateReload(null)} />}
            {/* 外层 column 容器：WCO 标题栏在上（独立于下方 row Layout 的横向流），不受 AppSidebar overflow 裁剪。
                键盘 overlay 模式（index.html 早期脚本开启）：100dvh 恒为全屏高，键盘高度经 --kb-inset 变量
                （useKeyboardViewport 在事件时刻写一次终值）腾出空间；平滑由本层 padding-bottom 的
                transition 插值（时长/曲线取自 --kb-anim）——插值虽仍逐帧
                layout，但已无 JS 逐帧回调、React 逐帧通知与 resize 广播风暴（2026-11-01 掉帧重构）。
                无此 API 的浏览器变量恒缺省走 0px 兜底，回落 resizes-content 视口收缩路径 */}
            <div style={{
                height: '100dvh',
                paddingBottom: 'var(--kb-inset, 0px)',
                transition: 'padding-bottom var(--kb-anim)',
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
            }}>
                {isWco && <WcoTitleBar />}
                <Layout style={{
                    flex: 1,
                    minHeight: 0,
                    overflow: 'hidden',
                    flexDirection: 'row',
                    background: token.colorBgContainer,
                }}>
                    {/* 侧边栏与内容区分栏。树结构在移动端 / 设置接管 / 桌面三态下完全一致，只靠样式隐藏侧栏——
                        AppSidebar 与页面子树（Outlet）在任何状态下都不重挂（返回零 refetch、页面状态不丢） */}
                    <PanelsHost>
                        <ClassNames>
                            {({ css }) => {
                                // 移动端 / 设置全屏接管时隐藏侧边栏面板与分隔线（!important 避免与组件 CSS module 顺序竞争）
                                const hiddenClass = sidebarHidden ? css`display: none !important;` : undefined
                                return (
                                    <ResizablePanels
                                        ref={panelsRef}
                                        label={t('common.mainSplit')}
                                        restoreTab={false}
                                        dividerVisibility="interactive"
                                        handleClassName={hiddenClass}
                                        onPreviewCollapseChange={(collapsed) => setPreviewCollapsed(collapsed[0] === true)}
                                        onCollapsedChange={(collapsed) => useUiStore.getState().setSidebarExpanded(!collapsed[0])}
                                        // 只有用户显式调宽落定才写目标宽度；收起、恢复、窗口缩放都不经过这里
                                        onResizeCommit={([width]) => {
                                            if (width !== undefined) useUiStore.getState().setSidebarWidth(width)
                                        }}
                                        onReset={() => [SIDEBAR_WIDTH.default, null]}
                                    >
                                        <ResizablePanel
                                            id="app-sidebar"
                                            label={t('common.sidebar')}
                                            defaultSize={sidebarWidth}
                                            minSize={SIDEBAR_WIDTH.min}
                                            maxSize={SIDEBAR_WIDTH.max}
                                            collapsible
                                            defaultCollapsed={!sidebarExpanded}
                                            anchor="start"
                                            pinWidth={sidebarWidth}
                                            className={hiddenClass}
                                        >
                                            <AppSidebar />
                                        </ResizablePanel>
                                        <ResizablePanel
                                            id="app-content"
                                            label={t('common.contentArea')}
                                            defaultSize={CONTENT_MIN_WIDTH}
                                            minSize={CONTENT_MIN_WIDTH}
                                        >
                                            {/* 取景框：侧栏展开时内容区是浮在布局底色上的面（左上左下圆角 + 三边描边 + 上下 4px 呼吸），
                                                收起 / 预览收起时变平铺 */}
                                            <ContentFrame
                                                data-framed={framedContent || undefined}
                                                style={{
                                                    flex: 1,
                                                    display: 'flex',
                                                    overflow: 'hidden',
                                                    minWidth: 0,
                                                    /* 仅在桌面非接管态保留恒定 1px 描边、只过渡颜色（见 ContentFrame），避免收起/展开动画期间描边宽度变化
                                                       触发布局，且未成框时取内容区底色不透父底。移动端与设置全屏接管不参与侧栏收起过渡，四边直接去描边：
                                                       否则描边取画布底色，会在设置页自带侧栏（colorBgContainer）外缘露出 1px 色差细线 */
                                                    borderLeft: sidebarHidden ? undefined : `1px solid ${frameEdge}`,
                                                    borderTop: sidebarHidden ? undefined : `1px solid ${frameEdge}`,
                                                    borderBottom: sidebarHidden ? undefined : `1px solid ${frameEdge}`,
                                                    borderRight: sidebarHidden ? undefined : `1px solid ${token.colorBgLayout}`,
                                                    borderRadius: framedContent ? 'var(--radius-panel) 0 0 var(--radius-panel)' : 0,
                                                    marginBlock: framedContent ? 4 : 0,
                                                    background: token.colorBgLayout,
                                                }}>
                                                {/* 页面级懒加载 chunk 的内层边界：跳转时只内容区出 loading，
                                                    侧边栏/布局骨架保持不动（外层 App 的 Suspense 只兜 MainLayout 自身） */}
                                                <Suspense fallback={<ContentLoadingFallback />}>
                                                    <Outlet />
                                                </Suspense>
                                            </ContentFrame>
                                        </ResizablePanel>
                                    </ResizablePanels>
                                )
                            }}
                        </ClassNames>
                    </PanelsHost>
                </Layout>
            </div>
            {/* 移动端底部弹出菜单 */}
            <MobileMenuDrawer />
        </WcoContext.Provider>
    )
}

/** 内容区路由 chunk 拉取期间的占位：局部居中 MobiLogo 小跳（loop），布局（侧边栏）保持可见，避免全屏白闪 */
function ContentLoadingFallback() {
    return (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <MobiLogo size={48} />
        </div>
    )
}
