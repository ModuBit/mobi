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
 * WorkspaceSplitter：会话页 聊天 | 检查器 分栏。
 * jsdom 下验证 store 三字段与分栏收起态的映射、比例的读写时机、切会话，以及移动端滑动分支的 history 哨兵；
 * 阻力区手感、动画期裁剪与终端表现由真机 E2E 验收
 */

import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { WorkspaceSplitter } from '@/pages/session/WorkspaceSplitter'
import { DEFAULT_INSPECTOR_STATE, useWorkspaceStore, type SessionInspectorState } from '@/core/data/stores/workspaceStore'
import { __resetHistoryGuardForTest } from '@/core/lib/drawerHistoryGuard'
import { dispatchPointer, flushMotionFrame, mockPanelRects, stubResizableObserver } from '../helpers/resizablePanels'

// jsdom 不驱动真实弹簧帧循环；强制 reduced-motion 让落定状态同步可读，动画手感由真机 E2E 验收
vi.mock('motion/react', async (importOriginal) => {
    const actual = await importOriginal<typeof import('motion/react')>()
    return {
        ...actual,
        useReducedMotion: () => true,
    }
})

// 回 key 并带上插值：断言两侧面板名称如实拼进组名
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, options?: Record<string, unknown>) =>
            options ? `${key}|${String(options.left)}×${String(options.right)}` : key,
    }),
}))

/** 切换移动 / 桌面：mock useIsMobile 读取此变量 */
let mobile = false
vi.mock('@/core/data/hooks/useMediaQuery', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/core/data/hooks/useMediaQuery')>()
    return { ...actual, useIsMobile: () => mobile }
})

const observer = stubResizableObserver()
const S1 = 's1'
const S2 = 's2'

function seed(sessionId: string, state: Partial<SessionInspectorState> = {}) {
    useWorkspaceStore.setState((store) => ({
        sessions: new Map(store.sessions).set(sessionId, { ...DEFAULT_INSPECTOR_STATE, ...state }),
    }))
}

function element(sessionId: string) {
    return (
        <WorkspaceSplitter
            sessionId={sessionId}
            left={<div data-testid="chat-body">聊天</div>}
            right={<div data-testid="inspector-body">检查器</div>}
        />
    )
}

/**
 * 渲染并把几何替身摆到分栏组两栏上（两栏总宽 1200）：屏宽按「挂载时的 store 状态」给，收起的一栏 0。
 * widths() 读两栏当前宽度——motion 写进 style 的 flexGrow，首次交互后即像素宽
 */
function renderSplit(sessionId = S1, state: Partial<SessionInspectorState> = {}) {
    seed(sessionId, state)
    const utils = render(element(sessionId))
    const group = screen.getByRole('group') as HTMLElement
    const chat = group.firstElementChild as HTMLElement
    const inspector = group.lastElementChild as HTMLElement
    const rects = mockPanelRects(chat, inspector, state.chatHidden ? 0 : 600, state.expanded ? 600 : 0)
    observer.fire()
    const widths = () => [chat, inspector].map((pane) => Number.parseFloat(pane.style.flexGrow))
    /** 两侧面板的收起态（下标 0 聊天、1 检查器） */
    const shown = () => [chat.hasAttribute('data-collapsed'), inspector.hasAttribute('data-collapsed')]
    return { ...utils, group, chat, inspector, rects, widths, shown, divider: chat.nextElementSibling as HTMLElement }
}

const sessionOf = (sessionId = S1) => useWorkspaceStore.getState().getSession(sessionId)

/** 模拟外部写入（标题栏按钮、工具条入口、动作链接……都走这几个 store 动作） */
const setExpanded = (expanded: boolean) => act(() => useWorkspaceStore.getState().setExpanded(S1, expanded))
const setChatHidden = (chatHidden: boolean) => act(() => useWorkspaceStore.getState().setChatHidden(S1, chatHidden))

/** 把分隔线从 from 拖到 to 并松手（每步间隔 100ms，慢拖不触发甩动判定） */
function dragDivider(divider: HTMLElement, from: number, to: number, start = 100) {
    dispatchPointer(divider, 'pointerdown', from, start)
    dispatchPointer(divider, 'pointermove', to, start + 100)
    dispatchPointer(divider, 'pointerup', to, start + 200)
}

afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    useWorkspaceStore.getState().clearAll()
})

describe('WorkspaceSplitter 桌面分栏', () => {
    beforeEach(() => {
        mobile = false
    })

    it('面板配置：两栏都可收起、聊天贴左裁剪、不带恢复小标签、分隔线用细线档；两侧名称走 i18n', async () => {
        const { chat, inspector, divider } = renderSplit(S1, { expanded: true })
        await flushMotionFrame()
        expect(screen.getByRole('group')).toHaveAccessibleName('common.paneSplit|session.split.chat×session.split.inspector')
        expect(screen.getByRole('separator', { name: 'session.split.chat' })).toBe(divider)
        expect(divider).toHaveAttribute('data-visibility', 'subtle')
        expect(chat).toHaveAttribute('data-anchor', 'start')
        expect(chat).not.toHaveAttribute('data-collapsed')
        expect(inspector).not.toHaveAttribute('data-collapsed')
    })

    it('store 状态 ⇔ 初始收起：检查器展开两栏都在；检查器收起；检查器占满（聊天收起）', async () => {
        const both = renderSplit(S1, { expanded: true })
        expect(both.shown()).toEqual([false, false])
        expect(screen.getByRole('separator', { name: 'session.split.chat' })).toBe(both.divider)
        cleanup()

        const collapsed = renderSplit(S1, { expanded: false })
        expect(collapsed.shown()).toEqual([false, true])
        // 检查器收起时聊天占满：首交互前的布局由 flex 因子决定，收起面板的份额要让给展开面板（因子和须 ≥ 1）
        expect(Number.parseFloat(collapsed.chat.style.flexGrow)).toBe(1)
        // 收起期间检查器内容保持挂载，只是整块退出交互；分隔线不可聚焦、不带恢复小标签
        expect(screen.getByTestId('inspector-body').parentElement).toHaveAttribute('inert')
        expect(collapsed.divider).not.toHaveAttribute('role')
        expect(collapsed.divider).toHaveAttribute('data-restore-disabled')
        cleanup()

        const maximized = renderSplit(S1, { expanded: true, chatHidden: true })
        expect(maximized.shown()).toEqual([true, false])
        expect(Number.parseFloat(maximized.inspector.style.flexGrow)).toBe(1)
        expect(screen.getByTestId('chat-body').parentElement).toHaveAttribute('inert')
        expect(maximized.divider).not.toHaveAttribute('role')
    })

    it('检查器收起时 chatHidden 残留为 true 呈现的仍是「检查器收起」——两栏不会同时收起', () => {
        // 最大化后点标题栏「收起文件面板」就是这个状态：chatHidden 没人清，但聊天必须可见
        const { shown } = renderSplit(S1, { expanded: false, chatHidden: true })
        expect(shown()).toEqual([false, true])
        expect(screen.getByTestId('chat-body').parentElement).not.toHaveAttribute('inert')
    })

    it('外部写入经桥接下发：收起检查器、最大化、换边占满、还原；回到的都是换边之前两栏都展开的布局', async () => {
        const { shown, widths } = renderSplit(S1, { expanded: true })

        // 标题栏「收起文件面板」
        setExpanded(false)
        await flushMotionFrame()
        expect(shown()).toEqual([false, true])
        expect(widths()).toEqual([expect.closeTo(1200, 1), expect.closeTo(0, 1)])

        // 工具条入口重新打开
        setExpanded(true)
        await flushMotionFrame()
        expect(shown()).toEqual([false, false])
        expect(widths()).toEqual([expect.closeTo(600, 1), expect.closeTo(600, 1)])

        // 标题栏「最大化」：检查器占满
        setChatHidden(true)
        await flushMotionFrame()
        expect(shown()).toEqual([true, false])
        expect(widths()).toEqual([expect.closeTo(0, 1), expect.closeTo(1200, 1)])

        // 占满时点「收起文件面板」：检查器收起、聊天回来（chatHidden 残留 true）
        setExpanded(false)
        await flushMotionFrame()
        expect(shown()).toEqual([false, true])
        expect(widths()).toEqual([expect.closeTo(1200, 1), expect.closeTo(0, 1)])

        // 再打开：chatHidden 仍是 true → 换边占满，聊天不会跟着展开
        setExpanded(true)
        await flushMotionFrame()
        expect(shown()).toEqual([true, false])
        expect(widths()).toEqual([expect.closeTo(0, 1), expect.closeTo(1200, 1)])

        // 标题栏「恢复」：回到 600 / 600，而不是把检查器压到最小宽度
        setChatHidden(false)
        await flushMotionFrame()
        expect(shown()).toEqual([false, false])
        expect(widths()).toEqual([expect.closeTo(600, 1), expect.closeTo(600, 1)])
    })

    it('分栏组自己落定的收起变化写回 store：向右拖过收起线收起检查器；向左拖过收起线收起聊天（等同最大化）', async () => {
        const { divider, shown } = renderSplit(S1, { expanded: true })

        // 检查器 600 → 向右拖到只剩 60（收起线 120）并松手
        dragDivider(divider, 600, 1140)
        await flushMotionFrame()
        expect(shown()).toEqual([false, true])
        expect(sessionOf()).toMatchObject({ expanded: false, chatHidden: false })

        // 重新展开后向左拖：聊天 600 → 60（收起线 180）
        setExpanded(true)
        await flushMotionFrame()
        dragDivider(divider, 600, 60, 400)
        await flushMotionFrame()
        expect(shown()).toEqual([true, false])
        expect(sessionOf()).toMatchObject({ expanded: true, chatHidden: true })
    })

    it('键盘收起同样写回：Enter 收起聊天（左栏），限值处再按 → 收起检查器', async () => {
        const { divider, shown } = renderSplit(S1, { expanded: true })

        fireEvent.keyDown(divider, { key: 'Enter' })
        await flushMotionFrame()
        expect(shown()).toEqual([true, false])
        expect(sessionOf()).toMatchObject({ expanded: true, chatHidden: true })

        // 分隔线已随聊天收起而失活；经标题栏「恢复」回来后，→ 走到限值（检查器 240）再按一次 → 收起检查器
        setChatHidden(false)
        await flushMotionFrame()
        fireEvent.keyDown(divider, { key: 'End' })
        await flushMotionFrame()
        expect(sessionOf().expanded).toBe(true)
        fireEvent.keyDown(divider, { key: 'ArrowRight' })
        await flushMotionFrame()
        expect(shown()).toEqual([false, true])
        expect(sessionOf()).toMatchObject({ expanded: false, chatHidden: false })
    })

    it('比例只在两栏都展开的落定布局上写：拖拽期间不写 store，拖拽收起与按钮收起都不改比例，重新展开回到收起前宽度', async () => {
        const { divider, widths } = renderSplit(S1, { expanded: true })
        const ratio = () => sessionOf().splitRatio

        // 调宽：分隔线 600 → 760
        dispatchPointer(divider, 'pointerdown', 600, 100)
        dispatchPointer(divider, 'pointermove', 760, 200)
        // 拖拽期间不写 store
        expect(ratio()).toBe(0.5)
        dispatchPointer(divider, 'pointerup', 760, 300)
        await flushMotionFrame()
        expect(widths()).toEqual([expect.closeTo(760, 1), expect.closeTo(440, 1)])
        expect(ratio()).toBeCloseTo(760 / 1200, 6)

        // 拖拽收起检查器：比例保持（不再重置为 0.5）
        dragDivider(divider, 760, 1150, 400)
        await flushMotionFrame()
        expect(sessionOf().expanded).toBe(false)
        expect(ratio()).toBeCloseTo(760 / 1200, 6)

        // 重新展开：回到收起前宽度
        setExpanded(true)
        await flushMotionFrame()
        expect(widths()).toEqual([expect.closeTo(760, 1), expect.closeTo(440, 1)])

        // 标题栏收起：比例照旧
        setExpanded(false)
        await flushMotionFrame()
        expect(ratio()).toBeCloseTo(760 / 1200, 6)
    })

    it('双击分隔线回到 50 / 50，比例随之更新', async () => {
        const { divider, widths } = renderSplit(S1, { expanded: true })

        dragDivider(divider, 600, 760)
        await flushMotionFrame()
        expect(widths()).toEqual([expect.closeTo(760, 1), expect.closeTo(440, 1)])

        fireEvent.doubleClick(divider)
        await flushMotionFrame()
        expect(widths()).toEqual([expect.closeTo(600, 1), expect.closeTo(600, 1)])
        expect(sessionOf().splitRatio).toBeCloseTo(0.5, 6)
    })

    it('份额初值取 store 的 splitRatio：进入会话时的比例就是分栏组的初始布局', async () => {
        const { chat, inspector } = renderSplit(S1, { expanded: true, splitRatio: 0.3 })
        await flushMotionFrame()
        expect(Number.parseFloat(chat.style.flexGrow)).toBeCloseTo(0.3, 5)
        expect(Number.parseFloat(inspector.style.flexGrow)).toBeCloseTo(0.7, 5)
    })

    it('切换会话：分栏按各会话自己的状态与比例重新起布局，切回时恢复', async () => {
        seed(S2, { expanded: false, splitRatio: 0.3 })
        const { divider, rerender } = renderSplit(S1, { expanded: true })
        dragDivider(divider, 600, 960)
        await flushMotionFrame()
        expect(sessionOf().splitRatio).toBeCloseTo(0.8, 3)

        // 切到 s2：检查器收起，初始份额是 s2 自己的比例
        rerender(element(S2))
        const s2Chat = screen.getByRole('group').firstElementChild as HTMLElement
        const s2Inspector = s2Chat.nextElementSibling!.nextElementSibling as HTMLElement
        expect(s2Chat).not.toHaveAttribute('data-collapsed')
        expect(s2Chat.nextElementSibling).not.toHaveAttribute('role')
        expect(s2Inspector).toHaveAttribute('data-collapsed', 'true')
        expect(s2Inspector.firstElementChild).toHaveAttribute('inert')
        // 检查器收起 → 聊天占满；s2 自己的 0.3 份额留到两栏都展开时才生效
        expect(Number.parseFloat(s2Chat.style.flexGrow)).toBe(1)

        // 切回 s1：两栏都展开，份额是 s1 调过的比例
        rerender(element(S1))
        const s1Chat = screen.getByRole('group').firstElementChild as HTMLElement
        expect(s1Chat).not.toHaveAttribute('data-collapsed')
        expect(s1Chat.nextElementSibling).toHaveAttribute('role', 'separator')
        expect(s1Chat.nextElementSibling!.nextElementSibling).not.toHaveAttribute('data-collapsed')
        expect(Number.parseFloat(s1Chat.style.flexGrow)).toBeCloseTo(0.8, 3)
    })

    it('拖拽期间、比例落定后与收起落定后，两栏内容都不重渲', async () => {
        const renders = { left: 0, right: 0 }
        /** 记录渲染次数的内容探针 */
        const Probe = ({ name, children }: { name: 'left' | 'right'; children: ReactNode }) => {
            renders[name] += 1
            return <div data-testid={`${name}-body`}>{children}</div>
        }
        seed(S1, { expanded: true })
        render(
            <WorkspaceSplitter
                sessionId={S1}
                left={<Probe name="left">聊天</Probe>}
                right={<Probe name="right">检查器</Probe>}
            />,
        )
        const group = screen.getByRole('group') as HTMLElement
        const chat = group.firstElementChild as HTMLElement
        const inspector = group.lastElementChild as HTMLElement
        mockPanelRects(chat, inspector, 600, 600)
        observer.fire()
        const divider = chat.nextElementSibling as HTMLElement
        const before = { ...renders }

        // 调宽落定会写 splitRatio；收起落定会写回 expanded——两次 store 写入都不该波及两栏内容
        dragDivider(divider, 600, 760)
        await flushMotionFrame()
        expect(renders).toEqual(before)
        dragDivider(divider, 760, 1150, 400)
        await flushMotionFrame()
        expect(sessionOf().expanded).toBe(false)
        expect(renders).toEqual(before)
        expect(screen.getByTestId('left-body')).toBe(chat.querySelector('[data-testid="left-body"]'))
        expect(screen.getByTestId('right-body')).toBe(inspector.querySelector('[data-testid="right-body"]'))
    })
})

describe('WorkspaceSplitter 移动端 history 哨兵', () => {
    beforeEach(() => {
        __resetHistoryGuardForTest()
        mobile = true
    })

    it('移动端不走分栏组：两栏都在，检查器展开时推哨兵，手势返回收起检查器', () => {
        seed(S1, { expanded: true })
        render(element(S1))
        expect(screen.queryByRole('group')).toBeNull()
        expect(screen.getByTestId('chat-body')).toBeInTheDocument()
        expect(screen.getByTestId('inspector-body')).toBeInTheDocument()
        expect(window.history.state).toMatchObject({ mobiHistoryGuard: true })

        // 模拟移动端全屏手势返回
        window.dispatchEvent(new PopStateEvent('popstate'))
        expect(sessionOf().expanded).toBe(false)
    })

    it('检查器收起时不推哨兵，手势返回交由路由层', () => {
        seed(S1, { expanded: false })
        const before = window.history.state
        render(element(S1))
        expect(window.history.state).toBe(before)
    })

    it('桌面端即使检查器展开也不推哨兵（桌面无全屏手势）', () => {
        mobile = false
        seed(S1, { expanded: true })
        const before = window.history.state
        render(element(S1))
        expect(screen.getByRole('group')).toBeInTheDocument()
        expect(window.history.state).toBe(before)
    })
})
