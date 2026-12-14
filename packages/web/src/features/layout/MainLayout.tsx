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
import { usePanelsCollapseSync } from '@/ui/base/layout/usePanelsCollapseSync'
import { Outlet, useLocation } from '@tanstack/react-router'
import { useEffect, useRef, useState, Suspense, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Helmet } from 'react-helmet-async'
import { UpdatePrompt } from './UpdatePrompt'
import { ReadyNotificationHeader, ReadyNotificationPageAction } from './ReadyNotificationHeader'
import { PageFeedbackPlacement } from './PageFeedbackPlacement'
import { registerServiceWorker } from '@/core/pwa/registerSW'
import { setUpdateReload, useUpdateAvailable } from '@/core/pwa/useUpdateAvailable'
import { startLayoutShiftObserver } from '@/core/lib/layoutShiftObserver'
import { setSettingsReturnOrigin, isSettingsReturnOriginCandidate } from './settingsReturnOrigin'

const { useToken } = antTheme

/** 内容区最小宽度（px）：窗口窄到「侧边栏目标宽度 + 内容区」放不下时，侧边栏让位、内容区不被挤破 */
const CONTENT_MIN_WIDTH = 360

/**
 * 侧栏分隔线的抓手命中区：向内容区一侧偏置。侧栏会话列表的 overlay 滚动条滑块贴在侧栏右缘内侧（约 8px 宽），
 * 若沿用对称 6px 抓手会盖住滑块并拦截滚轮；左侧收窄到 1px 放行滚动条，右侧延展到 10px 维持 12px 抓取宽度。
 * 经分栏组自己的 handleHitArea 属性声明（而不是设在祖先上）：偏置只属于侧栏这一组，嵌套在内容区的分栏各用各的默认值
 */
const SIDEBAR_HANDLE_HIT_AREA = { before: 1, after: 10 }

/** 分栏宿主：作为主区域的 flex 子项铺满，分栏根节点（自带 width / height 100%）在其内展开 */
const PanelsHost = styled.div`
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
`

/**
 * 内容区取景框（圆角 / 描边 / 上下边距）的过渡：与侧边栏收起、展开同步变平铺、再同步恢复。
 * 描边宽度恒为 1px、只过渡颜色——宽度参与过渡会逐帧触发布局
 */
const ContentFrame = styled(Layout.Content)`
    transition:
        border-color var(--mobi-duration-mid) var(--mobi-ease-in-out),
        border-radius var(--mobi-duration-mid) var(--mobi-ease-in-out),
        margin var(--mobi-duration-mid) var(--mobi-ease-in-out);
    @media (prefers-reduced-motion: reduce) {
        transition: none;
    }
`

/**
 * 桌面侧边栏与内容区的可调宽分栏壳。
 * 独立承接侧栏宽度 / 展开态 / 拖拽预览态订阅：拖拽越过收起线或调宽落定时只重渲染分栏壳与取景框，
 * 作为 props 传入的 sidebar / content 子树保持引用稳定、不随之重渲染
 */
function SidebarSplit({ hidden, sidebar, content }: { hidden: boolean; sidebar: ReactNode; content: ReactNode }) {
    const { t } = useTranslation()
    const { token } = useToken()
    const sidebarExpanded = useUiStore((s) => s.sidebarExpanded)
    // 侧边栏目标宽度：分栏静止时侧边栏恒为此宽（窄窗让位 / 拉宽恢复由分栏的 CSS 钉宽承担，这里不做校正）
    const sidebarWidth = useUiStore((s) => s.sidebarWidth)
    /** 拖拽越过收起线的预览期：侧栏正在收窄、尚未落定。只驱动内容区取景框，不动持久化的展开状态 */
    const [previewCollapsed, setPreviewCollapsed] = useState(false)
    const panelsRef = useRef<ResizablePanelsHandle>(null)

    // 顶栏按钮只翻转 store；这里把翻转驱动成分栏的收起 / 展开动画。桥接只在属性与呈现态不一致时发命令，
    // 首次挂载由面板的 defaultCollapsed 表达（与文件树 / 会话页分栏同一套约定）
    const handleCollapsedChange = usePanelsCollapseSync(panelsRef, [!sidebarExpanded, false], (collapsed) => {
        useUiStore.getState().setSidebarExpanded(!collapsed[0])
    })

    /** 内容区是否作为「悬浮面」呈现：桌面端、未被设置接管且侧栏展开——圆角、描边、上下呼吸同进同退。
     *  拖拽预览收起期间同样取平，与侧栏收窄同步 */
    const framedContent = !hidden && sidebarExpanded && !previewCollapsed
    const frameEdge = framedContent ? token.colorBorder : token.colorBgLayout
    // 仅在桌面非接管态保留恒定 1px 描边、只过渡颜色（见 ContentFrame），避免收起/展开动画期间描边宽度变化
    // 触发布局，且未成框时取内容区底色不透父底。移动端与设置全屏接管不参与侧栏收起过渡，四边直接去描边：
    // 否则描边取画布底色，会在设置页自带侧栏（colorBgContainer）外缘露出 1px 色差细线
    const borders = hidden
        ? undefined
        : {
              borderLeft: `1px solid ${frameEdge}`,
              borderTop: `1px solid ${frameEdge}`,
              borderBottom: `1px solid ${frameEdge}`,
              borderRight: `1px solid ${token.colorBgLayout}`,
          }

    return (
        <PanelsHost>
            <ResizablePanels
                ref={panelsRef}
                label={t('common.mainSplit')}
                restoreTab={false}
                dividerVisibility="interactive"
                handleHitArea={SIDEBAR_HANDLE_HIT_AREA}
                onPreviewCollapseChange={(collapsed) => setPreviewCollapsed(collapsed[0] === true)}
                onCollapsedChange={handleCollapsedChange}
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
                    pinWidth={sidebarWidth}
                    hidden={hidden}
                >
                    {sidebar}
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
                            ...borders,
                            borderRadius: framedContent ? 'var(--radius-panel) 0 0 var(--radius-panel)' : 0,
                            marginBlock: framedContent ? 4 : 0,
                            background: token.colorBgLayout,
                        }}
                    >
                        {content}
                    </ContentFrame>
                </ResizablePanel>
            </ResizablePanels>
        </PanelsHost>
    )
}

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
    // 设置路由族 → 全屏视图接管（ChatGPT 形态）：主侧栏让位（display:none 保挂载，零卸载）、
    // 内容区交由 SettingsPage 自带侧栏 + 分区内容。判断收口在 isSettingsPath（registry 单一真相）；
    // 宽屏断点与 SettingsPage 的 SETTINGS_WIDE_QUERY 同源——768–991px 频段两个判断必须一致，
    // 否则主侧栏被隐藏而设置壳渲染 mobile 形态，用户失去全部导航出口
    const isSettingsWide = useMediaQuery(SETTINGS_WIDE_QUERY)
    const settingsTakeover = isSettingsWide && isSettingsPath(location.pathname)

    // 移动端走抽屉菜单、设置全屏接管由设置页自带侧栏：两种状态下侧边栏面板与分隔线只隐藏不卸载
    const sidebarHidden = isMobile || settingsTakeover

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
                <ReadyNotificationHeader>
                    <PageFeedbackPlacement readyNotice={<ReadyNotificationPageAction />}>
                        <Layout style={{
                            flex: 1,
                            minHeight: 0,
                            overflow: 'hidden',
                            flexDirection: 'row',
                            background: token.colorBgContainer,
                        }}>
                            {/* 侧边栏与内容区分栏。树结构在移动端 / 设置接管 / 桌面三态下完全一致，只靠面板级 hidden 隐藏侧栏——
                                AppSidebar 与页面子树（Outlet）在任何状态下都不重挂（返回零 refetch、页面状态不丢） */}
                            <SidebarSplit
                                hidden={sidebarHidden}
                                sidebar={<AppSidebar />}
                                content={(
                                    /* 页面级懒加载 chunk 的内层边界：跳转时只内容区出 loading，
                                       侧边栏/布局骨架保持不动（外层 App 的 Suspense 只兜 MainLayout 自身） */
                                    <Suspense fallback={<ContentLoadingFallback />}>
                                        <Outlet />
                                    </Suspense>
                                )}
                            />
                        </Layout>
                    </PageFeedbackPlacement>
                    {/* 菜单的页头动作在 sheet 内渲染；菜单仍走自己的 portal。 */}
                    <MobileMenuDrawer />
                </ReadyNotificationHeader>
            </div>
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
