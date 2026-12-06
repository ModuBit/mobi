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

/**
 * 会话工作区分栏布局：左侧聊天、右侧检查器。
 *
 * - 桌面：建在 ResizablePanels 上的双可收起分栏。向左拖过收起线收起聊天（检查器占满），向右拖过收起线收起检查器。
 *   展开态受控：workspaceStore 的 expanded / chatHidden 映射成分栏的收起数组，分栏自己落定的收起变化写回 store——
 *   既有入口（检查器标题栏按钮、工具条、消息里的链接与工具卡）照旧可用。
 *   检查器是定宽面板：目标宽度按会话记在 workspaceStore，只有用户显式调宽落定才写；侧栏开关、窗口缩放由聊天吸收，
 *   检查器收起再展开、占满再恢复都回到它（细则在分栏组件）
 * - 移动：两栏全屏滑动切换，手势返回收起检查器（MobileSlideSplit）。
 */

import { useId, useRef, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useIsMobile } from '@/core/data/hooks/useMediaQuery'
import { useWorkspaceStore } from '@/core/data/stores/workspaceStore'
import { ResizablePanel, ResizablePanels, type ResizablePanelsHandle } from '@/ui/shadcn/resizable-panels/resizable-panels'
import { usePanelsCollapseSync } from '@/ui/base/layout/usePanelsCollapseSync'
import { MobileSlideSplit } from '@/pages/session/MobileSlideSplit'

/** 聊天最小宽度（px）：到这里开始有阻力，再往左拖过收起线即收起聊天（收起线由分栏组按最小宽度折算） */
const CHAT_MIN_WIDTH = 360
/** 检查器最小宽度（px）：再往右拖过收起线即收起检查器 */
const INSPECTOR_MIN_WIDTH = 240
/** 两栏的默认份额（相对值，折算成像素时只取两者的比例）：对半分——没调过时检查器首次落定按它折算，双击分隔线也回到它 */
const DEFAULT_SPLIT_RATIO = 0.5

export interface WorkspaceSplitterProps {
    sessionId: string
    left: ReactNode
    right: ReactNode
}

export function WorkspaceSplitter({ sessionId, left, right }: WorkspaceSplitterProps) {
    const isMobile = useIsMobile()
    if (isMobile) return <MobileWorkspaceSplit sessionId={sessionId} left={left} right={right} />
    // 按会话键控：分栏组是非受控的，当前宽度与「收起前宽度」都记在组件内部——切换会话时整组重新挂载，
    // 各会话按自己的目标宽度与收起状态起布局，互不串宽
    return <DesktopWorkspaceSplit key={sessionId} sessionId={sessionId} left={left} right={right} />
}

function MobileWorkspaceSplit({ sessionId, left, right }: WorkspaceSplitterProps) {
    const expanded = useWorkspaceStore((s) => s.getSession(sessionId).expanded)
    const setExpanded = useWorkspaceStore((s) => s.setExpanded)

    return <MobileSlideSplit left={left} right={right} expanded={expanded} onExpandedChange={(next) => setExpanded(sessionId, next)} />
}

function DesktopWorkspaceSplit({ sessionId, left, right }: WorkspaceSplitterProps) {
    const { t } = useTranslation()
    const panelsRef = useRef<ResizablePanelsHandle>(null)
    // 面板 id 内部生成
    const chatId = useId()
    const inspectorId = useId()
    const expanded = useWorkspaceStore((s) => s.getSession(sessionId).expanded)
    const chatHidden = useWorkspaceStore((s) => s.getSession(sessionId).chatHidden)
    const setExpanded = useWorkspaceStore((s) => s.setExpanded)
    const setChatHidden = useWorkspaceStore((s) => s.setChatHidden)
    const setInspectorWidth = useWorkspaceStore((s) => s.setInspectorWidth)
    // 检查器目标宽度：调过就把记住的像素宽带给分栏；没调过（null）交给分栏组件自记（见检查器面板的 pinWidth）
    const inspectorWidth = useWorkspaceStore((s) => s.getSession(sessionId).inspectorWidth)

    const chatLabel = t('session.split.chat')
    const inspectorLabel = t('session.split.inspector')

    // 收起数组（下标 0 聊天、1 检查器）。检查器收起时 chatHidden 可能残留 true——占满状态下点「收起文件面板」
    // 没人清它，但那一刻聊天是可见的，所以呈现的仍是「检查器收起」；两栏不会同时收起
    const inspectorCollapsed = !expanded
    const chatCollapsed = expanded && chatHidden

    const handleCollapsedChange = usePanelsCollapseSync(panelsRef, [chatCollapsed, inspectorCollapsed], (collapsed) => {
        setExpanded(sessionId, !collapsed[1])
        setChatHidden(sessionId, collapsed[0])
    })

    return (
        <ResizablePanels
            ref={panelsRef}
            label={t('common.paneSplit', { left: chatLabel, right: inspectorLabel })}
            restoreTab={false}
            dividerVisibility="subtle"
            onCollapsedChange={handleCollapsedChange}
            // 只有用户显式调宽落定才写目标宽度（拖拽落定、键盘调节、双击复位）；收起、恢复、窗口缩放都不经过这里。
            // 回报的是各栏像素宽，第二栏是检查器
            onResizeCommit={([, inspector]) => setInspectorWidth(sessionId, inspector)}
            // 双击回到对半分，按分栏组当前可用宽度换算；复位结果经调宽落定回报，就此成为新的目标宽度
            onReset={(available) => [available * DEFAULT_SPLIT_RATIO, null]}
        >
            <ResizablePanel
                id={chatId}
                label={chatLabel}
                defaultSize={DEFAULT_SPLIT_RATIO}
                minSize={CHAT_MIN_WIDTH}
                collapsible
                defaultCollapsed={chatCollapsed}
                // 内容贴左不动、只从右侧被裁剪（分栏组首栏默认贴右，被挤压时内容会跟着分隔线横移）
                anchor="start"
            >
                {left}
            </ResizablePanel>
            <ResizablePanel
                id={inspectorId}
                label={inspectorLabel}
                defaultSize={DEFAULT_SPLIT_RATIO}
                minSize={INSPECTOR_MIN_WIDTH}
                collapsible
                defaultCollapsed={inspectorCollapsed}
                // 调过：把 store 里的目标宽度带给分栏（静止时钉住、恢复时回到它）；没调过：交给分栏组件自记——
                // 首次以展开态落定的像素宽即目标宽度，也就落在对半份额上
                pinWidth={inspectorWidth ?? 'auto'}
            >
                {right}
            </ResizablePanel>
        </ResizablePanels>
    )
}
