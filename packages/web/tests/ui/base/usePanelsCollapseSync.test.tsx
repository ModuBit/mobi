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
 * usePanelsCollapseSync：把「外部受控的收起数组」与分栏组自身的收起态双向接起来。
 * 用真实分栏组渲染——桥接的价值全在它和命令式句柄、回报回调之间的时序上，桩掉组件就什么都测不到
 */

import { StrictMode, useState, type RefObject } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import {
    ResizablePanel,
    ResizablePanels,
    type ResizablePanelsHandle,
} from '@/ui/shadcn/resizable-panels/resizable-panels'
import { usePanelsCollapseSync } from '@/ui/base/layout/usePanelsCollapseSync'
import { dispatchPointer, flushMotionFrame, mockPanelRects, stubResizableObserver } from '../../helpers/resizablePanels'

// jsdom 不驱动真实弹簧帧循环；强制 reduced-motion 让落定状态同步可读，动画手感由真机 E2E 验收
vi.mock('motion/react', async (importOriginal) => {
    const actual = await importOriginal<typeof import('motion/react')>()
    return {
        ...actual,
        useReducedMotion: () => true,
    }
})

const observer = stubResizableObserver()

/** 会记下每次命令式调用的 ref：React 提交时往里写句柄，测试经它看到桥接发了哪些命令 */
function spyingRef() {
    const commands = { collapse: vi.fn(), restore: vi.fn() }
    let handle: ResizablePanelsHandle | null = null
    const ref = { current: null as ResizablePanelsHandle | null }
    Object.defineProperty(ref, 'current', {
        configurable: true,
        get: () =>
            handle
                ? {
                      collapse: (index: number) => {
                          commands.collapse(index)
                          handle!.collapse(index)
                      },
                      restore: (...args: Parameters<ResizablePanelsHandle['restore']>) => {
                          commands.restore(...args)
                          handle!.restore(...args)
                      },
                  }
                : null,
        set: (next: ResizablePanelsHandle | null) => {
            handle = next
        },
    })
    return { ref, commands }
}

type TreeProps = {
    innerRef: RefObject<ResizablePanelsHandle | null>
    initialOpen?: boolean
    /** 消费方是否把分栏组的回报写回自己的状态 */
    adopt?: boolean
    onExpandedChange: (expanded: boolean) => void
}

/** 「主栏 | 可收起的右栏」消费方：右栏展开态由 open 受控，桥接把两边的收起变化接通 */
function Tree({ innerRef, initialOpen = true, adopt = true, onExpandedChange }: TreeProps) {
    const [open, setOpen] = useState(initialOpen)
    const handleCollapsedChange = usePanelsCollapseSync(innerRef, [false, !open], (collapsed) => {
        onExpandedChange(!collapsed[1])
        if (adopt) setOpen(!collapsed[1])
    })
    return (
        <>
            <button onClick={() => setOpen((value) => !value)}>toggle</button>
            <ResizablePanels ref={innerRef} label="树分栏" restoreTab={false} onCollapsedChange={handleCollapsedChange}>
                <ResizablePanel id="main" label="主栏" defaultSize={80} minSize={320}>
                    <div data-testid="main-body">主栏</div>
                </ResizablePanel>
                <ResizablePanel id="tree" label="文件树" defaultSize={20} minSize={200} collapsible defaultCollapsed={!open}>
                    <div data-testid="tree-body">树</div>
                </ResizablePanel>
            </ResizablePanels>
        </>
    )
}

/** 渲染并把几何替身摆成「两栏总宽 1200，右栏展开时 240px」 */
function renderTree({ initialOpen = true, adopt = true }: { initialOpen?: boolean; adopt?: boolean } = {}) {
    const { ref, commands } = spyingRef()
    const onExpandedChange = vi.fn()
    const utils = render(<Tree innerRef={ref} initialOpen={initialOpen} adopt={adopt} onExpandedChange={onExpandedChange} />)
    const main = utils.container.querySelector('#main') as HTMLElement
    const tree = utils.container.querySelector('#tree') as HTMLElement
    const rects = mockPanelRects(main, tree, initialOpen ? 960 : 1200, initialOpen ? 240 : 0)
    observer.fire()
    return { ...utils, commands, onExpandedChange, main, tree, rects }
}

type PairProps = {
    innerRef: RefObject<ResizablePanelsHandle | null>
    /** 首次渲染时的收起数组（初始态经面板的 defaultCollapsed 表达） */
    initial: boolean[]
    onCollapsedChange: (collapsed: boolean[]) => void
}

/** 「两栏都可收起」消费方（如会话页 聊天 | 检查器）：收起数组整体受控，四个按钮模拟外部写入各种目标状态 */
function Pair({ innerRef, initial, onCollapsedChange }: PairProps) {
    const [collapsed, setCollapsed] = useState(initial)
    const [first] = useState(initial)
    const handleCollapsedChange = usePanelsCollapseSync(innerRef, collapsed, (next) => {
        onCollapsedChange(next)
        setCollapsed(next)
    })
    return (
        <>
            <button onClick={() => setCollapsed([false, false])}>都展开</button>
            <button onClick={() => setCollapsed([false, true])}>收起右栏</button>
            <button onClick={() => setCollapsed([true, false])}>收起左栏</button>
            <button onClick={() => setCollapsed([true, true])}>都收起</button>
            <ResizablePanels ref={innerRef} label="双可收起分栏" restoreTab={false} onCollapsedChange={handleCollapsedChange}>
                <ResizablePanel id="left" label="左栏" defaultSize={600} minSize={360} collapsible defaultCollapsed={first[0]}>
                    <div data-testid="left-body">左栏</div>
                </ResizablePanel>
                <ResizablePanel id="right" label="右栏" defaultSize={600} minSize={240} collapsible defaultCollapsed={first[1]}>
                    <div data-testid="right-body">右栏</div>
                </ResizablePanel>
            </ResizablePanels>
        </>
    )
}

/** 渲染双可收起分栏并把几何替身摆成 600 / 600（总宽 1200） */
function renderPair(initial: boolean[] = [false, false]) {
    const { ref, commands } = spyingRef()
    const onCollapsedChange = vi.fn()
    const utils = render(<Pair innerRef={ref} initial={initial} onCollapsedChange={onCollapsedChange} />)
    const left = utils.container.querySelector('#left') as HTMLElement
    const right = utils.container.querySelector('#right') as HTMLElement
    const rects = mockPanelRects(left, right, initial[0] ? 0 : 600, initial[1] ? 0 : 600)
    observer.fire()
    /** 两侧面板的收起态（下标 0 左栏、1 右栏） */
    const shown = () => [left.hasAttribute('data-collapsed'), right.hasAttribute('data-collapsed')]
    return { ...utils, commands, onCollapsedChange, left, right, rects, shown }
}

/** 分隔线：展开态带无障碍角色，收起态（restoreTab=false）摘掉角色——两种情况都是主栏的下一个兄弟节点 */
const dividerOf = (main: HTMLElement) => main.nextElementSibling as HTMLElement

afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
})

describe('usePanelsCollapseSync', () => {
    it('外部收起数组翻转 → 只对变化的下标发命令，分隔线随之进入 / 退出收起态', async () => {
        const { commands, main, tree } = renderTree()
        const divider = dividerOf(main)
        expect(screen.getByRole('separator', { name: '主栏' })).toBe(divider)
        expect(tree).not.toHaveAttribute('data-collapsed')

        // 展开 → 收起：只对右栏（下标 1）发 collapse
        fireEvent.click(screen.getByRole('button', { name: 'toggle' }))
        await flushMotionFrame()
        expect(commands.collapse).toHaveBeenCalledTimes(1)
        expect(commands.collapse).toHaveBeenCalledWith(1)
        expect(commands.restore).not.toHaveBeenCalled()
        expect(tree).toHaveAttribute('data-collapsed', 'true')
        // 同一个分隔线节点：收起后摘掉无障碍角色、退出 Tab 序
        expect(dividerOf(main)).toBe(divider)
        expect(divider).not.toHaveAttribute('role')
        expect(divider).toHaveAttribute('tabindex', '-1')

        // 收起 → 展开：只对右栏发 restore
        fireEvent.click(screen.getByRole('button', { name: 'toggle' }))
        await flushMotionFrame()
        expect(commands.restore).toHaveBeenCalledTimes(1)
        expect(commands.restore).toHaveBeenCalledWith(1)
        expect(commands.collapse).toHaveBeenCalledTimes(1)
        expect(tree).not.toHaveAttribute('data-collapsed')
        expect(screen.getByRole('separator', { name: '主栏' })).toBe(divider)
    })

    it('首次挂载不发命令：初始态由 defaultCollapsed 表达', () => {
        const { commands, tree } = renderTree({ initialOpen: false })
        expect(commands.collapse).not.toHaveBeenCalled()
        expect(commands.restore).not.toHaveBeenCalled()
        expect(tree).toHaveAttribute('data-collapsed', 'true')
    })

    it('StrictMode 双调用下首挂与翻转都不重复发命令', async () => {
        const { ref, commands } = spyingRef()
        const onExpandedChange = vi.fn()
        const utils = render(
            <StrictMode>
                <Tree innerRef={ref} initialOpen={false} onExpandedChange={onExpandedChange} />
            </StrictMode>,
        )
        const main = utils.container.querySelector('#main') as HTMLElement
        const tree = utils.container.querySelector('#tree') as HTMLElement
        mockPanelRects(main, tree, 1200, 0)
        observer.fire()
        expect(commands.collapse).not.toHaveBeenCalled()
        expect(commands.restore).not.toHaveBeenCalled()

        fireEvent.click(screen.getByRole('button', { name: 'toggle' }))
        await flushMotionFrame()
        expect(commands.restore).toHaveBeenCalledTimes(1)
        expect(tree).not.toHaveAttribute('data-collapsed')
    })

    it('组件侧收起（拖拽越过收起线）→ 回调给消费方；消费方写回后不回声发命令', async () => {
        const { commands, onExpandedChange, main, tree } = renderTree()
        const divider = dividerOf(main)

        // 右栏 240px → 向右拖到只剩 60px（收起线 100px）并松手
        dispatchPointer(divider, 'pointerdown', 960, 100)
        dispatchPointer(divider, 'pointermove', 1140, 200)
        dispatchPointer(divider, 'pointerup', 1140, 300)
        await flushMotionFrame()
        expect(onExpandedChange).toHaveBeenCalledTimes(1)
        expect(onExpandedChange).toHaveBeenCalledWith(false)
        expect(tree).toHaveAttribute('data-collapsed', 'true')
        // 回报引起的属性变化不回声
        expect(commands.collapse).not.toHaveBeenCalled()
        expect(commands.restore).not.toHaveBeenCalled()

        // 消费方随后主动展开：这才发命令，且不再重复回调
        fireEvent.click(screen.getByRole('button', { name: 'toggle' }))
        await flushMotionFrame()
        expect(commands.restore).toHaveBeenCalledTimes(1)
        expect(commands.restore).toHaveBeenCalledWith(1)
        expect(tree).not.toHaveAttribute('data-collapsed')
        expect(onExpandedChange).toHaveBeenCalledTimes(1)
    })

    it('键盘收起与双击展开同样经回报到达消费方', async () => {
        const { onExpandedChange, main, tree } = renderTree()
        fireEvent.keyDown(dividerOf(main), { key: 'Enter' })
        await flushMotionFrame()
        expect(onExpandedChange).toHaveBeenLastCalledWith(false)
        expect(tree).toHaveAttribute('data-collapsed', 'true')

        // 收起态分隔线不可操作：双击不重置、不回报
        fireEvent.doubleClick(dividerOf(main))
        await flushMotionFrame()
        expect(tree).toHaveAttribute('data-collapsed', 'true')
        expect(onExpandedChange).toHaveBeenCalledTimes(1)

        fireEvent.click(screen.getByRole('button', { name: 'toggle' }))
        await flushMotionFrame()
        fireEvent.doubleClick(dividerOf(main))
        await flushMotionFrame()
        expect(onExpandedChange).toHaveBeenCalledTimes(1)
        expect(tree).not.toHaveAttribute('data-collapsed')
    })

    it('消费方不采纳回报时分栏停在组件侧的状态，直到消费方给出与它不同的意图', async () => {
        const { commands, onExpandedChange, main, tree } = renderTree({ adopt: false })
        const divider = dividerOf(main)

        dispatchPointer(divider, 'pointerdown', 960, 100)
        dispatchPointer(divider, 'pointermove', 1140, 200)
        dispatchPointer(divider, 'pointerup', 1140, 300)
        await flushMotionFrame()
        expect(onExpandedChange).toHaveBeenLastCalledWith(false)
        expect(tree).toHaveAttribute('data-collapsed', 'true')
        expect(commands.collapse).not.toHaveBeenCalled()

        // 消费方第一次翻转：意图（收起）与分栏当前状态一致 → 不发命令
        fireEvent.click(screen.getByRole('button', { name: 'toggle' }))
        await flushMotionFrame()
        expect(tree).toHaveAttribute('data-collapsed', 'true')
        expect(commands.collapse).not.toHaveBeenCalled()
        expect(commands.restore).not.toHaveBeenCalled()

        // 第二次翻转：意图（展开）与分栏当前状态不同 → 发命令
        fireEvent.click(screen.getByRole('button', { name: 'toggle' }))
        await flushMotionFrame()
        expect(commands.restore).toHaveBeenCalledTimes(1)
        expect(tree).not.toHaveAttribute('data-collapsed')
    })
})

describe('usePanelsCollapseSync（两栏都可收起）', () => {
    it('换边占满（相邻两栏一收一展同时翻转）→ 只发一条收起命令，收起新收起的那栏；对侧随之展开，不回声', async () => {
        const { commands, onCollapsedChange, shown } = renderPair()

        fireEvent.click(screen.getByRole('button', { name: '收起右栏' }))
        await flushMotionFrame()
        expect(shown()).toEqual([false, true])

        // 左收右展：收起左栏这一条命令即可，右栏随同一条命令展开——不先 restore 再 collapse
        fireEvent.click(screen.getByRole('button', { name: '收起左栏' }))
        await flushMotionFrame()
        expect(shown()).toEqual([true, false])
        expect(commands.collapse).toHaveBeenCalledTimes(2)
        expect(commands.collapse).toHaveBeenLastCalledWith(0)
        expect(commands.restore).not.toHaveBeenCalled()

        // 右收左展同理
        fireEvent.click(screen.getByRole('button', { name: '收起右栏' }))
        await flushMotionFrame()
        expect(shown()).toEqual([false, true])
        expect(commands.collapse).toHaveBeenCalledTimes(3)
        expect(commands.collapse).toHaveBeenLastCalledWith(1)
        expect(commands.restore).not.toHaveBeenCalled()

        // 这些都是外部写入驱动的变化，分栏组不回报
        expect(onCollapsedChange).not.toHaveBeenCalled()
    })

    it('两栏全收起的状态被忽略：不发命令、分栏停在原状态；之后的有效变化照常同步', async () => {
        const { commands, onCollapsedChange, shown } = renderPair()

        fireEvent.click(screen.getByRole('button', { name: '都收起' }))
        await flushMotionFrame()
        expect(commands.collapse).not.toHaveBeenCalled()
        expect(commands.restore).not.toHaveBeenCalled()
        expect(shown()).toEqual([false, false])

        // 分栏当前状态仍是「都展开」：接着收起右栏，只发这一条命令
        fireEvent.click(screen.getByRole('button', { name: '收起右栏' }))
        await flushMotionFrame()
        expect(shown()).toEqual([false, true])
        expect(commands.collapse).toHaveBeenCalledTimes(1)
        expect(commands.collapse).toHaveBeenCalledWith(1)

        // 已有一栏收起时同样拦得住：右栏不会跟着收起，之后还原照常
        fireEvent.click(screen.getByRole('button', { name: '都收起' }))
        await flushMotionFrame()
        expect(shown()).toEqual([false, true])
        expect(commands.collapse).toHaveBeenCalledTimes(1)
        fireEvent.click(screen.getByRole('button', { name: '都展开' }))
        await flushMotionFrame()
        expect(shown()).toEqual([false, false])
        expect(commands.restore).toHaveBeenCalledTimes(1)
        expect(commands.restore).toHaveBeenCalledWith(1)
        expect(onCollapsedChange).not.toHaveBeenCalled()
    })

    it('只变一个下标时仍是对应的单条命令；分栏组自己回报的变化不回声', async () => {
        const { commands, shown, left } = renderPair([true, false])

        // 左栏收起态 → 都展开：只对左栏发 restore
        fireEvent.click(screen.getByRole('button', { name: '都展开' }))
        await flushMotionFrame()
        expect(shown()).toEqual([false, false])
        expect(commands.restore).toHaveBeenCalledTimes(1)
        expect(commands.restore).toHaveBeenCalledWith(0)
        expect(commands.collapse).not.toHaveBeenCalled()

        // 分栏组侧：Enter 收起左栏（两栏都可收起时 Enter 收左栏）→ 回报给消费方，写回后不回声
        fireEvent.keyDown(left.nextElementSibling as HTMLElement, { key: 'Enter' })
        await flushMotionFrame()
        expect(shown()).toEqual([true, false])
        expect(commands.collapse).not.toHaveBeenCalled()
        expect(commands.restore).toHaveBeenCalledTimes(1)
    })
})
