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

import { createRef, type ReactElement, type RefObject } from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import {
    ResizablePanel,
    ResizablePanels,
    type ResizablePanelsHandle,
    type ResizablePanelsProps,
    type ResizablePanelProps,
} from '@/ui/shadcn/resizable-panels/resizable-panels'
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

/** 样式表拆成的规则：选择器列表、声明块、所在 @media 条件（顶层为空串），以及在「上游 + 本地覆盖」里的源码顺序 */
type Rule = { selectors: string[]; declarations: string; media: string; order: number }

/** 按顶层逗号拆选择器列表——:is(...) / :not(...) 参数里的逗号不是分隔符 */
function splitSelectors(prelude: string): string[] {
    const selectors: string[] = []
    let depth = 0
    let current = ''
    for (const char of prelude) {
        if (char === '(') depth += 1
        if (char === ')') depth -= 1
        if (char === ',' && depth === 0) {
            selectors.push(current.trim())
            current = ''
        } else {
            current += char
        }
    }
    if (current.trim()) selectors.push(current.trim())
    return selectors
}

/** 把 css 片段拆成规则：去注释后逐字符数花括号——每条规则带选择器列表、声明块，以及所在的 @media 条件（顶层为空串） */
function rulesOf(source: string, orderOffset = 0): Rule[] {
    const rules: Rule[] = []
    /** 尚未闭合的花括号各自的前导（选择器，或 @media 条件） */
    const open: string[] = []
    let buffer = ''
    for (const char of source.replace(/\/\*[\s\S]*?\*\//g, '')) {
        if (char === '{') {
            open.push(buffer.trim())
            buffer = ''
        } else if (char === '}') {
            const prelude = open.pop() ?? ''
            if (prelude && !prelude.startsWith('@')) {
                rules.push({
                    selectors: splitSelectors(prelude),
                    declarations: buffer.trim(),
                    media: open[0] ?? '',
                    order: orderOffset + rules.length,
                })
            }
            buffer = ''
        } else {
            buffer += char
        }
    }
    return rules
}

/** 组件样式表：上游原样区 + 本地覆盖区的规则（顺序编号贯穿两区，层叠裁决的「后声明者胜」靠它） */
function readStylesheet(): { all: Rule[]; localMods: Rule[] } {
    const css = readFileSync(
        join(__dirname, '../../../src/ui/shadcn/resizable-panels/resizable-panels.module.css'),
        'utf8',
    )
    const localStart = css.lastIndexOf('================= 本地覆盖（localMods）')
    const upstream = rulesOf(css.slice(0, localStart))
    const localMods = rulesOf(css.slice(localStart), upstream.length)
    return { all: [...upstream, ...localMods], localMods }
}

/** 命中谓词的规则里，某属性的声明值列表（同一声明块内多次声明按出现顺序） */
const declared = (rules: Rule[], matches: (rule: Rule) => boolean, property: string) =>
    rules
        .filter(matches)
        .flatMap((rule) =>
            [...rule.declarations.matchAll(new RegExp(`(?:^|[;\\s])${property}\\s*:\\s*([^;]+)`, 'g'))].map((match) => match[1].trim()),
        )

/** 只选中这一个选择器的顶层规则 */
const only = (selector: string) => (rule: Rule) => rule.media === '' && rule.selectors.length === 1 && rule.selectors[0] === selector

/** 分隔线在某一瞬间的样子：类、属性，以及是否处于 hover / 键盘聚焦 */
type ElementState = { classes: string[]; attrs: Record<string, string | undefined>; hover?: boolean; focusVisible?: boolean }

/** 选择器的特异性（按 class 计数——本样式表没有 id 与标签选择器；:is / :not 取参数里最高的） */
function specificityOf(selector: string): number {
    return [...selector.matchAll(/\.[\w-]+|\[[^\]]+\]|:(?:is|not)\(([^)]*)\)|:[\w-]+/g)].reduce((sum, match) => {
        const inner = match[1]
        return sum + (inner === undefined ? 1 : Math.max(...inner.split(',').map((arg) => specificityOf(arg.trim()))))
    }, 0)
}

/**
 * 把「只由简单选择器组成」的选择器（.类 / [属性] / [属性="值"] / :is(...) / :not(...) / :hover / :focus-visible）
 * 匹配到元素上。带后代组合器、伪元素等不认识的写法一律不匹配——它们作用的不是分隔线本体
 */
function matchesCompound(selector: string, element: ElementState): boolean {
    let rest = selector
    while (rest) {
        let part: RegExpExecArray | null
        if ((part = /^\.([\w-]+)/.exec(rest))) {
            if (!element.classes.includes(part[1])) return false
        } else if ((part = /^\[([\w-]+)(?:="([^"]*)")?\]/.exec(rest))) {
            const actual = element.attrs[part[1]]
            if (part[2] === undefined ? actual === undefined : actual !== part[2]) return false
        } else if ((part = /^:(hover|focus-visible)/.exec(rest))) {
            if (!element[part[1] === 'hover' ? 'hover' : 'focusVisible']) return false
        } else if ((part = /^:is\(([^)]*)\)/.exec(rest))) {
            if (!part[1].split(',').some((arg) => matchesCompound(arg.trim(), element))) return false
        } else if ((part = /^:not\(([^)]*)\)/.exec(rest))) {
            if (matchesCompound(part[1].trim(), element)) return false
        } else {
            return false
        }
        rest = rest.slice(part[0].length)
    }
    return true
}

/**
 * 层叠裁决某属性最终生效的声明值：规则按源码顺序参与，「特异性高者胜、同特异性后声明者胜」。
 * 只模拟悬停能力这一个媒体条件（涉及分隔线本体的 @media 只有它）
 */
function cascade(rules: Rule[], element: ElementState, property: string, { hoverCapable = true } = {}): string | null {
    let winner: { specificity: number; value: string } | null = null
    for (const rule of rules) {
        if (rule.media.includes('(hover: hover)') && !hoverCapable) continue
        const values = declared([rule], () => true, property)
        if (!values.length) continue
        for (const selector of rule.selectors) {
            if (!matchesCompound(selector, element)) continue
            const specificity = specificityOf(selector)
            if (!winner || specificity >= winner.specificity) winner = { specificity, value: values[values.length - 1] }
        }
    }
    return winner?.value ?? null
}

type PanelAProps = { defaultCollapsed?: boolean; anchor?: 'start' | 'end'; pinWidth?: number | 'auto'; className?: string; hidden?: boolean }

function renderPair(props: Partial<ResizablePanelsProps> = {}, panelAProps: PanelAProps = {}) {
    const ref = createRef<ResizablePanelsHandle>()
    const pair = (first: PanelAProps) => (
        <ResizablePanels ref={ref} label="主分栏" {...props}>
            <ResizablePanel
                id="sidebar"
                label="侧边栏"
                defaultSize={240}
                minSize={200}
                maxSize={480}
                collapsible
                defaultCollapsed={first.defaultCollapsed}
                anchor={first.anchor}
                pinWidth={first.pinWidth}
                className={first.className}
                hidden={first.hidden}
            >
                <div data-testid="sidebar-body">侧栏内容</div>
            </ResizablePanel>
            <ResizablePanel id="content" label="内容区" defaultSize={960} minSize={360}>
                <div data-testid="content-body">正文内容</div>
            </ResizablePanel>
        </ResizablePanels>
    )
    const result = render(pair(panelAProps))
    const panelA = result.container.querySelector('#sidebar') as HTMLElement
    const panelB = result.container.querySelector('#content') as HTMLElement
    const rects = mockPanelRects(
        panelA,
        panelB,
        panelAProps.defaultCollapsed ? 0 : 240,
        panelAProps.defaultCollapsed ? 1200 : 960,
    )
    // 触发一次 ResizeObserver，使组件拿到 available=1200
    observer.fire()
    return {
        ...result,
        ref,
        panelA,
        panelB,
        rects,
        /** 以新的首面板配置重渲染（面板 DOM 节点不变，几何替身继续生效） */
        rerenderPair(first: PanelAProps) {
            result.rerender(pair(first))
        },
    }
}

/** 两栏都可收起的分栏（如会话页 聊天 | 检查器）：左 600 / 右 600，总宽 1200；inspectorProps 给检查器声明目标宽度，initial 是首帧量到的屏幕宽 */
function renderBothCollapsible(props: Partial<ResizablePanelsProps> = {}, inspectorProps: { pinWidth?: number | 'auto' } = {}, initial: [number, number] = [600, 600]) {
    const ref = createRef<ResizablePanelsHandle>()
    const utils = render(
        <ResizablePanels ref={ref} label="聊天分栏" {...props}>
            <ResizablePanel id="chat" label="聊天" defaultSize={600} minSize={360} collapsible anchor="start">
                <div data-testid="chat-body">聊天内容</div>
            </ResizablePanel>
            <ResizablePanel id="inspector" label="检查器" defaultSize={600} minSize={240} collapsible pinWidth={inspectorProps.pinWidth}>
                <div data-testid="inspector-body">检查器内容</div>
            </ResizablePanel>
        </ResizablePanels>,
    )
    const chat = utils.container.querySelector('#chat') as HTMLElement
    const inspector = utils.container.querySelector('#inspector') as HTMLElement
    const rects = mockPanelRects(chat, inspector, initial[0], initial[1])
    observer.fire()
    /** 两栏当前宽度（motion 写进 style 的 flexGrow，交互后即像素宽） */
    const widths = () => [chat, inspector].map((pane) => Number.parseFloat(pane.style.flexGrow))
    return { ...utils, ref, chat, inspector, rects, widths }
}

/** 两栏都可收起、默认对半（相对份额 0.5 : 0.5，和恰为 1）的分栏：钉宽面板被 CSS 冻结后其余面板的份额和小于 1（会话页形态） */
function renderHalfShares(inspectorProps: { pinWidth?: number | 'auto' } = {}) {
    const utils = render(
        <ResizablePanels label="聊天分栏">
            <ResizablePanel id="chat" label="聊天" defaultSize={0.5} minSize={360} collapsible anchor="start">
                <div data-testid="chat-body">聊天内容</div>
            </ResizablePanel>
            <ResizablePanel id="inspector" label="检查器" defaultSize={0.5} minSize={240} collapsible pinWidth={inspectorProps.pinWidth}>
                <div data-testid="inspector-body">检查器内容</div>
            </ResizablePanel>
        </ResizablePanels>,
    )
    const chat = utils.container.querySelector('#chat') as HTMLElement
    const inspector = utils.container.querySelector('#inspector') as HTMLElement
    mockPanelRects(chat, inspector, 600, 600)
    observer.fire()
    return { ...utils, chat, inspector }
}

afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
})

describe('ResizablePanels', () => {
    it('挂载即收起：收起面板的份额按比例让给展开面板——首次交互前展开面板占满容器，彼此比例不变', () => {
        // 首次交互前布局纯由 flex 因子决定（jsdom 不做布局，因子就是能读到的全部输入）。
        // flex 只在因子之和 ≥ 1 时把容器分完：和小于 1 时只分配「空闲空间 × 因子和」，展开面板会占不满
        /** 面板须直接作为分栏组的子元素传入（组件不展开 Fragment），读回各面板的初始 flex 因子 */
        const mount = (...panels: ReactElement<ResizablePanelProps>[]) => {
            const utils = render(<ResizablePanels label="相对份额分栏">{panels}</ResizablePanels>)
            return () =>
                [...utils.container.firstElementChild!.children]
                    .filter((node) => node.id)
                    .map((node) => Number.parseFloat((node as HTMLElement).style.flexGrow))
        }

        // 相对份额 0.5 : 0.5（和恰为 1），右栏挂载即收起 → 左栏因子必须 ≥ 1 才占满
        const halfPair = mount(
            <ResizablePanel key="chat" id="chat" label="聊天" defaultSize={0.5} minSize={360} collapsible anchor="start">
                <div>聊天</div>
            </ResizablePanel>,
            <ResizablePanel key="inspector" id="inspector" label="检查器" defaultSize={0.5} minSize={240} collapsible defaultCollapsed>
                <div>检查器</div>
            </ResizablePanel>,
        )
        expect(halfPair()).toEqual([expect.closeTo(1, 9), 0])
        cleanup()

        // 三栏 50 : 30 : 20，中间挂载即收起 → 余下两栏按原比例（50 : 20）分掉全部份额
        const triple = mount(
            <ResizablePanel key="a" id="a" label="甲" defaultSize={50} minSize={100} collapsible>
                <div>甲</div>
            </ResizablePanel>,
            <ResizablePanel key="b" id="b" label="乙" defaultSize={30} minSize={100} collapsible defaultCollapsed>
                <div>乙</div>
            </ResizablePanel>,
            <ResizablePanel key="c" id="c" label="丙" defaultSize={20} minSize={100} collapsible>
                <div>丙</div>
            </ResizablePanel>,
        )
        const [a, , c] = triple()
        expect(a + c).toBeGreaterThanOrEqual(1)
        // jsdom 会舍入 CSSOM 的 flex 系数；这里比较无单位比例，不是浏览器像素验收。
        expect(a / c).toBeCloseTo(50 / 20, 5)
        cleanup()

        // 都展开时份额原样使用（比值不变）
        const open = mount(
            <ResizablePanel key="chat" id="chat" label="聊天" defaultSize={0.3} minSize={360} collapsible>
                <div>聊天</div>
            </ResizablePanel>,
            <ResizablePanel key="inspector" id="inspector" label="检查器" defaultSize={0.7} minSize={240} collapsible>
                <div>检查器</div>
            </ResizablePanel>,
        )
        expect(open()).toEqual([expect.closeTo(0.3, 9), expect.closeTo(0.7, 9)])
    })

    it('范围内 1:1 跟手调宽，松手后通过 onResizeCommit 上报目标像素宽', async () => {
        const onResizeCommit = vi.fn()
        const { panelA } = renderPair({ onResizeCommit })
        const handle = screen.getByRole('separator', { name: '侧边栏' })

        dispatchPointer(handle, 'pointerdown', 240, 100)
        dispatchPointer(handle, 'pointermove', 340, 200)
        await flushMotionFrame()
        expect(Number.parseFloat(panelA.style.flexGrow)).toBeCloseTo(340, 1)

        dispatchPointer(handle, 'pointerup', 340, 300)
        expect(onResizeCommit).toHaveBeenCalledTimes(1)
        expect(onResizeCommit.mock.calls[0]?.[0]?.[0]).toBeCloseTo(340, 1)
    })

    it('超出最小/最大边界进入阻力区（弹性衰减），松手回弹回允许边界', async () => {
        const onResizeCommit = vi.fn()
        const { panelA } = renderPair({ onResizeCommit })
        const handle = screen.getByRole('separator', { name: '侧边栏' })

        // 下限阻力区：240 → 140（大于收起线 100，但低于最小值 200）
        dispatchPointer(handle, 'pointerdown', 240, 100)
        dispatchPointer(handle, 'pointermove', 140, 220)
        await flushMotionFrame()
        const resistedLow = Number.parseFloat(panelA.style.flexGrow)
        expect(resistedLow).toBeLessThan(200)
        expect(resistedLow).toBeGreaterThan(170)

        dispatchPointer(handle, 'pointerup', 140, 350)
        await flushMotionFrame()
        expect(Number.parseFloat(panelA.style.flexGrow)).toBeCloseTo(200, 1)
        expect(onResizeCommit.mock.calls[0]?.[0]?.[0]).toBeCloseTo(200, 1)

        // 上限阻力区：200 → 560（超过最大值 480）
        dispatchPointer(handle, 'pointerdown', 200, 400)
        dispatchPointer(handle, 'pointermove', 560, 520)
        await flushMotionFrame()
        const resistedHigh = Number.parseFloat(panelA.style.flexGrow)
        expect(resistedHigh).toBeGreaterThan(480)
        expect(resistedHigh).toBeLessThan(524)

        dispatchPointer(handle, 'pointerup', 560, 660)
        await flushMotionFrame()
        expect(Number.parseFloat(panelA.style.flexGrow)).toBeCloseTo(480, 1)
        expect(onResizeCommit.mock.calls[1]?.[0]?.[0]).toBeCloseTo(480, 1)
    })

    it('越过 100px 收起线实时触发预览收起，不松手拖回线外实时回展，松手才落定侧边栏收起', async () => {
        const onPreviewCollapseChange = vi.fn()
        const onCollapsedChange = vi.fn()
        const onResizeCommit = vi.fn()
        const { panelA } = renderPair({ onPreviewCollapseChange, onCollapsedChange, onResizeCommit })
        const handle = screen.getByRole('separator', { name: '侧边栏' })

        dispatchPointer(handle, 'pointerdown', 240, 100)
        // 越过收起线（100px）：进入预览收起，但尚未落定
        dispatchPointer(handle, 'pointermove', 80, 200)
        await flushMotionFrame()
        expect(onPreviewCollapseChange).toHaveBeenLastCalledWith([true, false])
        expect(onCollapsedChange).not.toHaveBeenCalled()
        expect(Number.parseFloat(panelA.style.flexGrow)).toBe(0)

        // 不松手拖回 100px 外侧：实时退出预览收起并恢复跟手
        dispatchPointer(handle, 'pointermove', 260, 320)
        await flushMotionFrame()
        expect(onPreviewCollapseChange).toHaveBeenLastCalledWith([false, false])
        expect(onCollapsedChange).not.toHaveBeenCalled()
        expect(Number.parseFloat(panelA.style.flexGrow)).toBeCloseTo(260, 1)

        // 再次越线并松手：落定侧边栏收起，不触发 onResizeCommit 覆盖目标宽度
        dispatchPointer(handle, 'pointermove', 60, 420)
        dispatchPointer(handle, 'pointerup', 60, 540)
        expect(onCollapsedChange).toHaveBeenCalledTimes(1)
        expect(onCollapsedChange).toHaveBeenCalledWith([true, false])
        expect(onResizeCommit).not.toHaveBeenCalled()
        expect(panelA).toHaveAttribute('data-collapsed', 'true')
    })

    it('向左快速甩动即使未过 100px 也触发收起，收起态向右快速甩动触发回展', () => {
        const onCollapsedChange = vi.fn()
        const { panelA } = renderPair({ onCollapsedChange, restoreTab: true })
        const handle = screen.getByRole('separator', { name: '侧边栏' })

        // 240 → 160 → 120 in 20ms：速度 -2000 px/s，速度投影后远小于 100px → 收起
        dispatchPointer(handle, 'pointerdown', 240, 100)
        dispatchPointer(handle, 'pointermove', 160, 110)
        dispatchPointer(handle, 'pointermove', 120, 120)
        dispatchPointer(handle, 'pointerup', 120, 125)
        expect(onCollapsedChange).toHaveBeenLastCalledWith([true, false])
        expect(panelA).toHaveAttribute('data-collapsed', 'true')

        // 收起态向右快甩：0 → 40 → 80 in 20ms → 投影越过 100px → 回展
        dispatchPointer(handle, 'pointerdown', 0, 200)
        dispatchPointer(handle, 'pointermove', 40, 210)
        dispatchPointer(handle, 'pointermove', 80, 220)
        dispatchPointer(handle, 'pointerup', 80, 225)
        expect(onCollapsedChange).toHaveBeenLastCalledWith([false, false])
        expect(panelA).not.toHaveAttribute('data-collapsed')
    })

    it('拖拽中按 Escape 撤销回到按下前宽度与状态，不触发 onResizeCommit', async () => {
        const onPreviewCollapseChange = vi.fn()
        const onCollapsedChange = vi.fn()
        const onResizeCommit = vi.fn()
        const { panelA } = renderPair({ onPreviewCollapseChange, onCollapsedChange, onResizeCommit })
        const handle = screen.getByRole('separator', { name: '侧边栏' })

        dispatchPointer(handle, 'pointerdown', 240, 100)
        dispatchPointer(handle, 'pointermove', 70, 200)
        expect(onPreviewCollapseChange).toHaveBeenLastCalledWith([true, false])

        fireEvent.keyDown(handle, { key: 'Escape' })
        await flushMotionFrame()
        expect(onPreviewCollapseChange).toHaveBeenLastCalledWith([false, false])
        expect(onCollapsedChange).not.toHaveBeenCalled()
        expect(onResizeCommit).not.toHaveBeenCalled()
        expect(Number.parseFloat(panelA.style.flexGrow)).toBeCloseTo(240, 1)
    })

    it('从收起态拖回后松手属于恢复而非调宽：落定展开但不触发 onResizeCommit', async () => {
        const onResizeCommit = vi.fn()
        const onCollapsedChange = vi.fn()
        const { panelA, rects } = renderPair({ onResizeCommit, onCollapsedChange, restoreTab: true }, { defaultCollapsed: true })
        const handle = screen.getByRole('separator', { name: '侧边栏' })
        // 面板初始收起：屏幕几何同步为 (0, 1200)
        rects.setWidths(0, 1200)

        dispatchPointer(handle, 'pointerdown', 0, 100)
        // 向右拖到 300px 并松手：面板恢复展开
        dispatchPointer(handle, 'pointermove', 300, 200)
        dispatchPointer(handle, 'pointerup', 300, 300)
        await flushMotionFrame()
        expect(panelA).not.toHaveAttribute('data-collapsed')
        expect(onCollapsedChange).toHaveBeenLastCalledWith([false, false])
        expect(onResizeCommit).not.toHaveBeenCalled()
    })

    it('从静止态命令式收起/展开时，内容锁在收起前宽度只被裁剪；收起落定后锁留在恢复落点上（下次展开内容不重排），展开落定后锁释放', async () => {
        const { ref, panelA } = renderPair()
        act(() => {
            ref.current?.collapse(0)
        })
        // reduced-motion 下 glide 同步落定。收起落定后面板宽为 0，内容层多宽都看不见，却决定下次展开要不要重排：
        // 锁留在恢复落点（这里是收起前的 240）上，展开时内容宽度不变——掉回下限宽的话，靠观察尺寸排版的内容（如终端）
        // 要晚几帧才坐定，那时面板已经滑出来一大截
        expect(panelA).toHaveAttribute('data-collapsed', 'true')
        expect(panelA.style.getPropertyValue('--panel-lock-width')).toBe('240px')

        act(() => {
            ref.current?.restore(0, 400)
        })
        expect(panelA).not.toHaveAttribute('data-collapsed')
        expect(panelA.style.getPropertyValue('--panel-lock-width')).toBe('')
    })

    it('收起时锁的宽度就是之后展开落定的宽度：对栏钉宽 600 时，收起的这栏锁在「两栏总宽 − 600」上', async () => {
        const { ref, chat, inspector, rects, widths } = renderBothCollapsible({ restoreTab: false }, { pinWidth: 600 })
        // 屏幕按面板当前宽度实时给（同步落定后占满的几何立即生效）
        rects.useLiveFlex()
        act(() => { ref.current?.collapse(0) })
        await flushMotionFrame()
        expect(chat).toHaveAttribute('data-collapsed', 'true')
        const locked = chat.style.getPropertyValue('--panel-lock-width')
        expect(locked).not.toBe('')
        // 下一次展开落定的宽度与收起时锁的宽度相等：展开全程内容层宽度不变，不重排
        act(() => { ref.current?.restore(0) })
        await flushMotionFrame()
        expect(widths()[0]).toBeCloseTo(Number.parseFloat(locked), 3)
        expect(chat.style.getPropertyValue('--panel-lock-width')).toBe('')
    })

    it('命令式 collapse / restore(targetWidthPx) 落定到目标宽，且不触发 onCollapsedChange 与 onResizeCommit', async () => {
        const onCollapsedChange = vi.fn()
        const onResizeCommit = vi.fn()
        const { ref, panelA } = renderPair({ onCollapsedChange, onResizeCommit })

        act(() => {
            ref.current?.collapse(0)
        })
        await flushMotionFrame()
        expect(panelA).toHaveAttribute('data-collapsed', 'true')
        expect(Number.parseFloat(panelA.style.flexGrow)).toBe(0)

        act(() => {
            ref.current?.restore(0, 350)
        })
        await flushMotionFrame()
        expect(panelA).not.toHaveAttribute('data-collapsed')
        expect(Number.parseFloat(panelA.style.flexGrow)).toBeCloseTo(350, 1)
        expect(onCollapsedChange).not.toHaveBeenCalled()
        expect(onResizeCommit).not.toHaveBeenCalled()
    })

    it('restore() 没有可回的宽度（挂载即收起、从未展开、未钉宽）时展开到默认份额，而不是最小宽度', async () => {
        const { ref, panelA } = renderPair({}, { defaultCollapsed: true })
        expect(panelA).toHaveAttribute('data-collapsed', 'true')

        act(() => {
            ref.current?.restore(0)
        })
        await flushMotionFrame()
        expect(panelA).not.toHaveAttribute('data-collapsed')
        // 默认份额 240 : 960 = 两成，折算到两栏总宽 1200 → 240px（最小宽度是 200）
        expect(Number.parseFloat(panelA.style.flexGrow)).toBeCloseTo(240, 1)
    })

    it('默认份额折算后不足最小宽度时落在最小宽度；展开过的面板重新展开回到记忆宽', async () => {
        const { ref, panelA, rects } = renderPair({}, { defaultCollapsed: true })

        // 窄组（两栏总宽 600）：默认份额只有 120px，不足最小宽度 200
        rects.setWidths(0, 600)
        observer.fire()
        act(() => {
            ref.current?.restore(0)
        })
        await flushMotionFrame()
        expect(Number.parseFloat(panelA.style.flexGrow)).toBeCloseTo(200, 1)

        // 记忆宽优先于默认份额：展开到 340 后收起，重新展开回到 340
        rects.setWidths(340, 860)
        observer.fire()
        act(() => {
            ref.current?.collapse(0)
        })
        await flushMotionFrame()
        act(() => {
            ref.current?.restore(0, 340)
        })
        await flushMotionFrame()
        act(() => {
            ref.current?.collapse(0)
        })
        await flushMotionFrame()
        act(() => {
            ref.current?.restore(0)
        })
        await flushMotionFrame()
        expect(Number.parseFloat(panelA.style.flexGrow)).toBeCloseTo(340, 1)
    })

    it('两栏都可收起：对侧已收起时再收起本栏即换边占满，对侧随之展开', async () => {
        const { ref, chat, inspector, widths } = renderBothCollapsible()

        act(() => {
            ref.current?.collapse(1)
        })
        await flushMotionFrame()
        expect(widths()).toEqual([expect.closeTo(1200, 1), expect.closeTo(0, 1)])

        act(() => {
            ref.current?.collapse(0)
        })
        await flushMotionFrame()
        expect(chat).toHaveAttribute('data-collapsed', 'true')
        expect(inspector).not.toHaveAttribute('data-collapsed')
        expect(widths()).toEqual([expect.closeTo(0, 1), expect.closeTo(1200, 1)])

        // 反向换边同样成立
        act(() => {
            ref.current?.collapse(1)
        })
        await flushMotionFrame()
        expect(chat).not.toHaveAttribute('data-collapsed')
        expect(inspector).toHaveAttribute('data-collapsed', 'true')
        expect(widths()).toEqual([expect.closeTo(1200, 1), expect.closeTo(0, 1)])
    })

    it('恢复宽取自最后一次「两栏都展开」的布局：换边占满后还原任何一栏都回到该布局，单栏占满宽不被当成恢复宽', async () => {
        const { ref, chat, inspector, widths } = renderBothCollapsible()
        const divider = chat.nextElementSibling as HTMLElement

        // 调成 800 / 400（与默认份额 600 / 600 不同），之后不再拖动
        dispatchPointer(divider, 'pointerdown', 600, 100)
        dispatchPointer(divider, 'pointermove', 800, 200)
        dispatchPointer(divider, 'pointerup', 800, 300)
        await flushMotionFrame()
        expect(widths()).toEqual([expect.closeTo(800, 1), expect.closeTo(400, 1)])

        // 收起右栏 → 换边（左栏收起、右栏占满 1200）
        act(() => {
            ref.current?.collapse(1)
        })
        await flushMotionFrame()
        act(() => {
            ref.current?.collapse(0)
        })
        await flushMotionFrame()
        expect(widths()).toEqual([expect.closeTo(0, 1), expect.closeTo(1200, 1)])

        // 还原左栏：回到 800 / 400。若把换边时左栏的占满宽 1200 记成恢复宽，右栏会被压到最小宽度 240
        act(() => {
            ref.current?.restore(0)
        })
        await flushMotionFrame()
        expect(widths()).toEqual([expect.closeTo(800, 1), expect.closeTo(400, 1)])

        // 反向同理：左栏收起 → 换边 → 还原右栏
        act(() => {
            ref.current?.collapse(0)
        })
        await flushMotionFrame()
        act(() => {
            ref.current?.collapse(1)
        })
        await flushMotionFrame()
        expect(widths()).toEqual([expect.closeTo(1200, 1), expect.closeTo(0, 1)])
        act(() => {
            ref.current?.restore(1)
        })
        await flushMotionFrame()
        expect(widths()).toEqual([expect.closeTo(800, 1), expect.closeTo(400, 1)])
        expect(inspector).not.toHaveAttribute('data-collapsed')
    })

    it('自定义 onReset 收到分栏组当前的可用宽度：按容器宽换算的重置目标随容器宽变化', async () => {
        const onReset = vi.fn((available: number) => [available / 2, null] as (number | null)[])
        const { widths, rects } = renderBothCollapsible({ onReset })

        fireEvent.doubleClick(screen.getByRole('separator', { name: '聊天' }))
        await flushMotionFrame()
        expect(onReset).toHaveBeenCalledExactlyOnceWith(1200)
        expect(widths()).toEqual([expect.closeTo(600, 1), expect.closeTo(600, 1)])

        // 容器缩到 1000（左栏被窗口缩放挤到 400）：换算基准跟着变
        rects.setWidths(400, 600)
        observer.fire()
        fireEvent.doubleClick(screen.getByRole('separator', { name: '聊天' }))
        await flushMotionFrame()
        expect(onReset).toHaveBeenLastCalledWith(1000)
        expect(widths()).toEqual([expect.closeTo(500, 1), expect.closeTo(500, 1)])
    })

    it('钉宽面板：静止时声明目标宽与让位空间（其余面板下限 + 分隔线），拖拽期间不钉、落定后恢复', async () => {
        const { panelA, panelB } = renderPair({}, { pinWidth: 460 })
        expect(panelA).toHaveAttribute('data-pinned', 'true')
        expect(panelA.style.getPropertyValue('--panel-pin-width')).toBe('460px')
        expect(panelA.style.getPropertyValue('--panel-pin-rest')).toBe('361px')
        expect(panelB).not.toHaveAttribute('data-pinned')

        const handle = screen.getByRole('separator', { name: '侧边栏' })
        dispatchPointer(handle, 'pointerdown', 240, 100)
        expect(panelA).not.toHaveAttribute('data-pinned')
        dispatchPointer(handle, 'pointermove', 300, 200)
        expect(panelA).not.toHaveAttribute('data-pinned')
        dispatchPointer(handle, 'pointerup', 300, 300)
        await flushMotionFrame()
        expect(panelA).toHaveAttribute('data-pinned', 'true')
    })

    it('份额模式下钉宽面板不参与 grow 分配：其余面板的因子整体放大到和为 1，分栏组不被留白', async () => {
        // 相对份额 0.5 : 0.5 之和恰为 1；检查器被 CSS 钉住后 flex-grow 归 0，聊天只剩 0.5 —— 按 Flexbox §9.7
        // 只分配「空闲空间 × 0.5」，右半边是空白。份额模式（首次交互前）必须把其余面板的因子放大到和为 1
        const numeric = renderHalfShares({ pinWidth: 600 })
        await flushMotionFrame()
        expect(numeric.inspector).toHaveAttribute('data-pinned', 'true')
        expect(Number.parseFloat(numeric.chat.style.flexGrow)).toBeCloseTo(1, 5)
        cleanup()

        // 自记形态同一规则：首次量到尺寸、记下目标宽之前按原份额，记下后（钉住生效）即时放大
        const auto = renderHalfShares({ pinWidth: 'auto' })
        await flushMotionFrame()
        expect(auto.inspector.style.getPropertyValue('--panel-pin-width')).toBe('600px')
        expect(Number.parseFloat(auto.chat.style.flexGrow)).toBeCloseTo(1, 5)
    })

    it('分栏组窄到两栏下限之和都放不下：下限按组内容宽（扣掉可见分隔线）等比缩小，两栏正好填满', () => {
        const { container, chat, inspector } = renderBothCollapsible()
        const group = container.querySelector('[role="group"]') as HTMLElement
        // 组内容宽 500：可分 499（一条分隔线），下限 360 / 240 按 499 / 600 等比缩小
        vi.spyOn(group, 'getBoundingClientRect').mockReturnValue({ width: 500 } as DOMRect)
        observer.fire()
        expect(chat.style.getPropertyValue('--panel-min')).toBe('299.4px')
        expect(inspector.style.getPropertyValue('--panel-min')).toBe('199.6px')
    })

    it('收起动画期间不钉；展开后恢复钉宽', async () => {
        const { ref, panelA } = renderPair({}, { pinWidth: 460 })
        act(() => {
            ref.current?.collapse(0)
        })
        await flushMotionFrame()
        expect(panelA).not.toHaveAttribute('data-pinned')
        expect(panelA).toHaveAttribute('data-collapsed', 'true')

        act(() => {
            ref.current?.restore(0)
        })
        await flushMotionFrame()
        expect(panelA).toHaveAttribute('data-pinned', 'true')
    })

    it('restore() 未显式传宽时展开到 pinWidth；窄窗放不下时让位到可用上限，且不让位覆盖目标宽', async () => {
        const onResizeCommit = vi.fn()
        const { ref, panelA, panelB, rects } = renderPair({ onResizeCommit }, { pinWidth: 460 })
        act(() => {
            ref.current?.collapse(0)
        })
        await flushMotionFrame()
        expect(panelA).toHaveAttribute('data-collapsed', 'true')

        // 窄窗（总宽 779）：侧栏上限 = 779 − 内容区下限 360
        rects.setWidths(0, 779)
        observer.fire()
        act(() => {
            ref.current?.restore(0)
        })
        await flushMotionFrame()
        expect(Number.parseFloat(panelA.style.flexGrow)).toBeCloseTo(419, 1)
        expect(Number.parseFloat(panelB.style.flexGrow)).toBeCloseTo(360, 1)
        expect(panelA.style.getPropertyValue('--panel-pin-width')).toBe('460px')
        expect(onResizeCommit).not.toHaveBeenCalled()
    })

    it('从收起态拖回展开：钉宽面板松手后回到目标宽而非松手处，且不触发 onResizeCommit', async () => {
        const onResizeCommit = vi.fn()
        const { panelA, rects } = renderPair(
            { onResizeCommit, restoreTab: true },
            { defaultCollapsed: true, pinWidth: 460 },
        )
        const handle = screen.getByRole('separator', { name: '侧边栏' })
        rects.setWidths(0, 1200)

        dispatchPointer(handle, 'pointerdown', 0, 100)
        dispatchPointer(handle, 'pointermove', 300, 200)
        dispatchPointer(handle, 'pointerup', 300, 300)
        await flushMotionFrame()
        expect(panelA).not.toHaveAttribute('data-collapsed')
        expect(Number.parseFloat(panelA.style.flexGrow)).toBeCloseTo(460, 1)
        expect(onResizeCommit).not.toHaveBeenCalled()
    })

    it('键盘从收起态走出：钉宽面板直接回到目标宽（未钉宽时维持上游走到下限）', async () => {
        const pinned = renderPair({ restoreTab: true }, { defaultCollapsed: true, pinWidth: 320 })
        const handle = screen.getByRole('separator', { name: '侧边栏' })
        pinned.rects.setWidths(0, 1200)
        fireEvent.keyDown(handle, { key: 'ArrowRight' })
        await flushMotionFrame()
        expect(Number.parseFloat(pinned.panelA.style.flexGrow)).toBeCloseTo(320, 1)
        cleanup()

        const unpinned = renderPair({ restoreTab: true }, { defaultCollapsed: true })
        const plainHandle = screen.getByRole('separator', { name: '侧边栏' })
        unpinned.rects.setWidths(0, 1200)
        fireEvent.keyDown(plainHandle, { key: 'ArrowRight' })
        await flushMotionFrame()
        expect(Number.parseFloat(unpinned.panelA.style.flexGrow)).toBeCloseTo(200, 1)
    })

    it('静止态屏幕宽度与内部尺寸脱节（窗口缩放让位）时，按下分隔线以屏幕为准，拖拽不跳变', async () => {
        const onResizeCommit = vi.fn()
        const { panelA, rects } = renderPair({ onResizeCommit }, { pinWidth: 460 })
        // 屏幕已是让位后的 419 / 360；刻意不触发 ResizeObserver，模拟「布局已变、回调未到」
        rects.setWidths(419, 360)
        const handle = screen.getByRole('separator', { name: '侧边栏' })

        // 向左拖 10px：以屏幕 419 为起点得 409；若仍信任内部尺寸 240 则会跳到 230
        dispatchPointer(handle, 'pointerdown', 419, 100)
        dispatchPointer(handle, 'pointermove', 409, 200)
        await flushMotionFrame()
        expect(Number.parseFloat(panelA.style.flexGrow)).toBeCloseTo(409, 1)
    })

    it('窗口缩放后分隔线的 aria 读数以屏幕为准', async () => {
        const { rects } = renderPair({}, { pinWidth: 240 })
        const handle = screen.getByRole('separator', { name: '侧边栏' })
        expect(handle).toHaveAttribute('aria-valuenow', '20')

        // 窗口缩到总宽 779：钉宽 240 不变，占比 240 / 779 ≈ 31%
        rects.setWidths(240, 539)
        observer.fire()
        expect(handle).toHaveAttribute('aria-valuenow', '31')
    })

    it('面板 hidden（如移动端断点切换）：与相邻分隔线一起标记隐藏、分隔线退出无障碍树；隐藏 / 恢复后 aria 读数以屏幕为准', () => {
        const { rerenderPair, rects, panelA } = renderPair({}, { pinWidth: 240 })
        // 分隔线是侧边栏面板的下一个兄弟节点（隐藏后不再带 separator 角色，按节点取）
        const handle = () => panelA.nextElementSibling as HTMLElement
        expect(handle()).toHaveAttribute('aria-valuenow', '20')

        // 侧边栏整块隐藏：屏幕上只剩内容区，面板与分隔线同步隐藏并退出无障碍树
        rects.setWidths(0, 1200)
        rerenderPair({ pinWidth: 240, hidden: true })
        expect(panelA).toHaveAttribute('data-hidden', 'true')
        expect(handle()).toHaveAttribute('data-hidden', 'true')
        expect(handle()).toHaveAttribute('aria-hidden', 'true')
        expect(handle()).toHaveAttribute('tabindex', '-1')
        expect(screen.queryByRole('separator')).toBeNull()

        // 恢复显示且屏幕宽度已变化（刻意不触发 ResizeObserver）：layoutKey 驱动重测屏幕，aria 读数立刻同步
        rects.setWidths(360, 839)
        rerenderPair({ pinWidth: 240 })
        expect(panelA).not.toHaveAttribute('data-hidden')
        expect(handle()).not.toHaveAttribute('data-hidden')
        expect(screen.getByRole('separator', { name: '侧边栏' })).toHaveAttribute('aria-valuenow', '30')
    })

    it('restoreTab=false 时收起态不渲染恢复小标签、点击不展开且分隔线不可聚焦；restoreTab=true 保持上游默认恢复', () => {
        const onCollapsedChange = vi.fn()
        const { container, panelA } = renderPair(
            { restoreTab: false, onCollapsedChange },
            { defaultCollapsed: true },
        )
        // 收起态不再作为可聚焦 separator 暴露
        expect(screen.queryByRole('separator')).toBeNull()
        const disabledHandle = container.querySelector('[data-restore-disabled]') as HTMLElement
        expect(disabledHandle).toBeTruthy()
        expect(disabledHandle).toHaveAttribute('tabindex', '-1')
        expect(disabledHandle).toHaveAttribute('aria-hidden', 'true')
        expect(disabledHandle.querySelector('svg')).toBeNull()

        // 点击左缘不触发恢复
        dispatchPointer(disabledHandle, 'pointerdown', 5, 100)
        dispatchPointer(disabledHandle, 'pointerup', 5, 120)
        expect(panelA).toHaveAttribute('data-collapsed', 'true')
        expect(onCollapsedChange).not.toHaveBeenCalled()

        cleanup()

        // restoreTab=true（默认）：收起态可点击恢复且显示小标签图标
        const onCollapsedTrue = vi.fn()
        const second = renderPair({ restoreTab: true, onCollapsedChange: onCollapsedTrue }, { defaultCollapsed: true })
        const handleTrue = screen.getByRole('separator', { name: '侧边栏' })
        expect(handleTrue.querySelector('svg')).toBeTruthy()
        dispatchPointer(handleTrue, 'pointerdown', 5, 100)
        dispatchPointer(handleTrue, 'pointerup', 5, 120)
        expect(onCollapsedTrue).toHaveBeenCalledWith([false, false])
        expect(second.panelA).not.toHaveAttribute('data-collapsed')
    })

    it('restoreTab=false 下键盘收起：焦点从退出无障碍树的分隔线移到留存面板，不留在一个 aria-hidden 元素上', () => {
        const { panelB } = renderPair({ restoreTab: false })
        const handle = screen.getByRole('separator', { name: '侧边栏' })
        handle.focus()
        expect(document.activeElement).toBe(handle)

        fireEvent.keyDown(handle, { key: 'Enter' })
        // 收起态分隔线不再是 separator（aria-hidden、tabIndex -1）——焦点必须跟着让位
        expect(handle).toHaveAttribute('aria-hidden', 'true')
        expect(document.activeElement).toBe(panelB)
        expect(panelB).toHaveAttribute('tabindex', '-1')

        // 焦点环画在面板内侧，不被 overflow: hidden 裁掉
        const { localMods } = readStylesheet()
        expect(declared(localMods, only('.panel:focus-visible'), 'outline-offset')).toEqual(['-2px'])

        // restoreTab=true 时收起态分隔线仍是可聚焦的恢复入口（separator）：焦点留在原处
        cleanup()
        const restorable = renderPair({ restoreTab: true }, { defaultCollapsed: false })
        const restorableHandle = screen.getByRole('separator', { name: '侧边栏' })
        restorableHandle.focus()
        fireEvent.keyDown(restorableHandle, { key: 'Enter' })
        expect(restorableHandle).toHaveAttribute('role', 'separator')
        expect(document.activeElement).toBe(restorableHandle)
    })

    it('键盘支持方向键（16px / Shift 64px）、Home/End、Enter 收起，以及双击调用自定义 onReset', async () => {
        const onResizeCommit = vi.fn()
        const onCollapsedChange = vi.fn()
        const onReset = vi.fn(() => [240, null] as (number | null)[])
        const { panelA } = renderPair({ onResizeCommit, onCollapsedChange, onReset }, { anchor: 'start' })
        const handle = screen.getByRole('separator', { name: '侧边栏' })

        expect(panelA).toHaveAttribute('data-anchor', 'start')

        fireEvent.keyDown(handle, { key: 'ArrowRight' })
        await flushMotionFrame()
        expect(Number.parseFloat(panelA.style.flexGrow)).toBeCloseTo(256, 1)
        expect(onResizeCommit).toHaveBeenLastCalledWith([256, 944])

        fireEvent.keyDown(handle, { key: 'ArrowRight', shiftKey: true })
        await flushMotionFrame()
        expect(Number.parseFloat(panelA.style.flexGrow)).toBeCloseTo(320, 1)

        fireEvent.keyDown(handle, { key: 'End' })
        await flushMotionFrame()
        expect(Number.parseFloat(panelA.style.flexGrow)).toBeCloseTo(480, 1)

        fireEvent.keyDown(handle, { key: 'Home' })
        await flushMotionFrame()
        expect(Number.parseFloat(panelA.style.flexGrow)).toBeCloseTo(200, 1)

        // 双击通过自定义 onReset 回到 240px
        fireEvent.doubleClick(handle)
        await flushMotionFrame()
        expect(onReset).toHaveBeenCalledOnce()
        expect(Number.parseFloat(panelA.style.flexGrow)).toBeCloseTo(240, 1)
        expect(onResizeCommit).toHaveBeenLastCalledWith([240, 960])

        // Enter 收起
        fireEvent.keyDown(handle, { key: 'Enter' })
        expect(onCollapsedChange).toHaveBeenCalledWith([true, false])
        expect(panelA).toHaveAttribute('data-collapsed', 'true')
    })

    it('抓手命中区偏置是分栏组自己的属性：写到各组根节点的 CSS 变量上（默认左右各 6px），嵌套的分栏互不继承', () => {
        // 侧栏把命中区向内容区偏置（1px / 10px）以放行滚动条滑块。偏置若设在祖先上会沿 DOM 继承，嵌套在内容区的
        // 分栏会被一起带走——所以由每组自己声明；样式表里的变量兜底仍是上游对称的 6px
        const { container } = render(
            <ResizablePanels label="外层" handleHitArea={{ before: 1, after: 10 }}>
                <ResizablePanel id="outer-a" label="外甲" defaultSize={400} minSize={200}>
                    <ResizablePanels label="内层">
                        <ResizablePanel id="inner-a" label="内甲" defaultSize={200} minSize={80}>
                            <div>内甲</div>
                        </ResizablePanel>
                        <ResizablePanel id="inner-b" label="内乙" defaultSize={200} minSize={80}>
                            <div>内乙</div>
                        </ResizablePanel>
                    </ResizablePanels>
                </ResizablePanel>
                <ResizablePanel id="outer-b" label="外乙" defaultSize={600} minSize={360}>
                    <div>外乙</div>
                </ResizablePanel>
            </ResizablePanels>,
        )
        const hitArea = (root: HTMLElement) => [
            root.style.getPropertyValue('--handle-hit-before'),
            root.style.getPropertyValue('--handle-hit-after'),
        ]
        expect(hitArea(container.firstElementChild as HTMLElement)).toEqual(['1px', '10px'])
        expect(hitArea(screen.getByRole('group', { name: '内层' }))).toEqual(['6px', '6px'])

        // 样式表兜底：分隔线抓手的命中区读这两个变量，缺省回落上游对称 6px
        const { localMods } = readStylesheet()
        expect(declared(localMods, (rule) => rule.selectors.includes('.handle:not([data-collapsed])::before'), 'inset')).toEqual([
            '0 calc(-1 * var(--handle-hit-after, 6px)) 0 calc(-1 * var(--handle-hit-before, 6px))',
        ])
    })

    it('分隔线本体在各档位 × 各状态下的层叠结果：恒显档保留上游的悬停 / 拖拽高亮，另两档交互时都不给线本体着色', () => {
        // 「规则存在」测不出层叠失效：压制订规则的特异性一低，上游的悬停 / 拖拽高亮就会漏出来。所以这里按
        // 「特异性高者胜、同特异性后声明者胜」把上游 + 本地覆盖的规则真裁一遍，断言最终生效的 background
        const { all } = readStylesheet()
        /** 展开态的分隔线；attrs 追加 data-active / data-collapsed 等状态属性 */
        const handle = (
            visibility: string,
            attrs: Record<string, string> = {},
            state: Partial<Pick<ElementState, 'hover' | 'focusVisible'>> = {},
        ): ElementState => ({ classes: ['handle'], attrs: { 'data-visibility': visibility, ...attrs }, ...state })
        const states: [string, (visibility: string) => ElementState][] = [
            ['静止', (visibility) => handle(visibility)],
            ['悬停', (visibility) => handle(visibility, {}, { hover: true })],
            ['拖拽', (visibility) => handle(visibility, { 'data-active': 'true' })],
            ['拖拽且悬停', (visibility) => handle(visibility, { 'data-active': 'true' }, { hover: true })],
            ['键盘聚焦', (visibility) => handle(visibility, {}, { focusVisible: true })],
        ]
        const expectations: [string, string[]][] = [
            ['always', ['var(--border)', 'var(--border-strong)', 'var(--border-strong)', 'var(--border-strong)', 'var(--border)']],
            // 交互显现：两栏之间另有描边分界，分隔线任何状态下都不画（否则叠成 2px）
            ['interactive', ['transparent', 'transparent', 'transparent', 'transparent', 'transparent']],
            // 细线档：两栏自身没有分界，靠这条常驻细线分开——交互态的指示全在握把与短线上，线本体不变色
            ['subtle', ['var(--border)', 'var(--border)', 'var(--border)', 'var(--border)', 'var(--border)']],
        ]
        expectations.forEach(([visibility, expected]) =>
            states.forEach(([state, make], index) =>
                expect(cascade(all, make(visibility), 'background'), `${visibility} · ${state}`).toBe(expected[index]),
            ),
        )

        // 收起态不画线（三档相同）；触屏没有悬停态，恒显档保持静止色
        for (const visibility of ['always', 'interactive', 'subtle']) {
            expect(cascade(all, handle(visibility, { 'data-collapsed': 'after' }), 'background'), `${visibility} · 收起态`).toBe('transparent')
        }
        expect(cascade(all, handle('always', {}, { hover: true }), 'background', { hoverCapable: false })).toBe('var(--border)')
    })

    it('握把短线的规则同时覆盖交互显现与细线两档：静止收起，hover / 拖拽 / 键盘聚焦从握把两端伸出，减少动态无过渡', () => {
        // 悬停时整条高亮竖线过重（2026-12-05 用户反馈）：不画整条高亮线的两档（interactive / subtle），可拖拽指示
        // 都收在握把两端的渐隐短线上；短线的显现条件与上游握把一一对应
        const { localMods: rules } = readStylesheet()
        /** 带短线的两档用 :not([data-visibility="always"]) 表达，不含恒显档（恒显档保持上游：整条高亮 + 握把） */
        const tailModes = (suffix: string) => `.handle:not([data-visibility="always"])${suffix}`
        const expanded = tailModes(':not([data-collapsed])')
        const gripRules = rules.filter((rule) => rule.selectors.some((selector) => selector.includes('.grip::')))
        expect(new Set(gripRules.flatMap((rule) => rule.selectors.map((selector) => /^\.handle(:not\([^)]*\))/.exec(selector)?.[1])))).toEqual(
            new Set([':not([data-visibility="always"])']),
        )

        // 短线挂在握把两端：静止收起为 0，时长缓动同握把；握把显现的三态同步伸出到全长
        for (const pseudo of ['::before', '::after']) {
            const isTail = (rule: Rule) => rule.media === '' && rule.selectors.includes(`${expanded} .grip${pseudo}`)
            expect(declared(rules, isTail, 'transform'), pseudo).toEqual(['scaleY(0)'])
            expect(declared(rules, isTail, 'transition'), pseudo).toEqual(['transform var(--duration-spring) var(--ease-spring)'])
            for (const state of [':hover', '[data-active]', ':focus-visible']) {
                const extendsTail = (rule: Rule) =>
                    rule.selectors.some(
                        (selector) => selector.startsWith(tailModes('')) && selector.includes(`.grip${pseudo}`) && selector.includes(state),
                    )
                expect(declared(rules, extendsTail, 'transform'), `${pseudo} ${state}`).toEqual(['scaleY(1)'])
                // 悬停态只在支持悬停的指针环境下伸出（触屏不留悬停残影），与上游握把过同一道闸
                if (state === ':hover') {
                    expect(rules.filter(extendsTail).map((rule) => rule.media)).toEqual(['@media (hover: hover) and (pointer: fine)'])
                }
            }
        }
        // 渐隐方向：握把上方一段向上淡出、下方一段向下淡出
        expect(declared(rules, only(`${expanded} .grip::before`), 'background')).toEqual(['linear-gradient(to top, var(--border-strong), transparent)'])
        expect(declared(rules, only(`${expanded} .grip::after`), 'background')).toEqual(['linear-gradient(to bottom, var(--border-strong), transparent)'])

        // 减少动态：短线不过渡（上游的 reduced-motion 规则只覆盖 .handle / .grip / .restore，不含伪元素）。
        // 该规则的选择器必须与短线基础规则完全一致：特异性低了会被基础规则的 transition 压住，写了等于没关
        //（E2E 实锤过：少一个 :not([data-collapsed]) 时短线照常过渡 0.2s，而只看「规则存在」的断言放行了它）
        const tailSelectors = [`${expanded} .grip::before`, `${expanded} .grip::after`]
        const baseTail = rules.find((rule) => rule.media === '' && rule.selectors.join() === tailSelectors.join())
        const reduced = rules.filter((rule) => rule.media.includes('prefers-reduced-motion: reduce'))
        expect(reduced.map((rule) => rule.selectors)).toEqual([baseTail?.selectors])
        expect(declared(reduced, () => true, 'transition')).toEqual(['none'])
    })

    it('拖拽中途指针捕获丢失（lostpointercapture）或 setPointerCapture 抛错：立刻复位 data-resizing 不锁死页面', async () => {
        const onResizeCommit = vi.fn()
        const { container, panelA } = renderPair({ onResizeCommit })
        const handle = screen.getByRole('separator', { name: '侧边栏' })

        dispatchPointer(handle, 'pointerdown', 240, 100)
        dispatchPointer(handle, 'pointermove', 310, 200)
        expect(container.querySelector('[data-resizing="true"]')).not.toBeNull()

        // 模拟隐藏 / 窗口失焦触发 lostpointercapture（无 pointerup/pointercancel）
        dispatchPointer(handle, 'lostpointercapture', 310, 260)
        await flushMotionFrame()
        expect(container.querySelector('[data-resizing="true"]')).toBeNull()
        expect(onResizeCommit).not.toHaveBeenCalled()
        // 后续键盘调节仍可用（未锁死）
        fireEvent.keyDown(handle, { key: 'ArrowRight' })
        await flushMotionFrame()
        expect(Number.parseFloat(panelA.style.flexGrow)).toBeCloseTo(256, 1)

        // setPointerCapture 抛错时不残留 data-resizing，也不阻断后续交互
        Object.defineProperty(handle, 'setPointerCapture', {
            configurable: true,
            value: () => {
                throw new DOMException('Invalid pointer', 'NotFoundError')
            },
        })
        expect(() => dispatchPointer(handle, 'pointerdown', 256, 400)).not.toThrow()
        expect(container.querySelector('[data-resizing="true"]')).toBeNull()
        fireEvent.keyDown(handle, { key: 'ArrowRight' })
        await flushMotionFrame()
        expect(Number.parseFloat(panelA.style.flexGrow)).toBeCloseTo(272, 1)
    })

    it('右侧（after）面板声明 pinWidth 时，从收起态拖回与键盘 ArrowLeft 展开都精确回到右侧目标宽', async () => {
        const onResizeCommit = vi.fn()
        const renderRightPinned = () => {
            const result = render(
                <ResizablePanels label="右钉宽分栏" restoreTab onResizeCommit={onResizeCommit}>
                    <ResizablePanel id="left" label="主区" defaultSize={900} minSize={360}>
                        <div>主区</div>
                    </ResizablePanel>
                    <ResizablePanel
                        id="right"
                        label="辅助栏"
                        defaultSize={300}
                        minSize={200}
                        maxSize={480}
                        collapsible
                        defaultCollapsed
                        pinWidth={300}
                    >
                        <div>辅助栏</div>
                    </ResizablePanel>
                </ResizablePanels>,
            )
            const left = result.container.querySelector('#left') as HTMLElement
            const right = result.container.querySelector('#right') as HTMLElement
            mockPanelRects(left, right, 1200, 0)
            observer.fire()
            return { ...result, left, right }
        }

        // 键盘 ArrowLeft 走出收起态：左侧 900、右侧 300
        const byKey = renderRightPinned()
        const keyHandle = screen.getByRole('separator', { name: '主区' })
        fireEvent.keyDown(keyHandle, { key: 'ArrowLeft' })
        await flushMotionFrame()
        expect(Number.parseFloat(byKey.left.style.flexGrow)).toBeCloseTo(900, 1)
        expect(Number.parseFloat(byKey.right.style.flexGrow)).toBeCloseTo(300, 1)
        expect(onResizeCommit).not.toHaveBeenCalled()
        cleanup()

        // 从收起态向左拖回松手：同样回到右侧 pinWidth=300（左侧 900），不是停在松手处
        const byDrag = renderRightPinned()
        const dragHandle = screen.getByRole('separator', { name: '主区' })
        dispatchPointer(dragHandle, 'pointerdown', 1200, 100)
        dispatchPointer(dragHandle, 'pointermove', 800, 200)
        dispatchPointer(dragHandle, 'pointerup', 800, 300)
        await flushMotionFrame()
        expect(Number.parseFloat(byDrag.left.style.flexGrow)).toBeCloseTo(900, 1)
        expect(Number.parseFloat(byDrag.right.style.flexGrow)).toBeCloseTo(300, 1)
        expect(onResizeCommit).not.toHaveBeenCalled()
    })

    it('自定义 onReset：双击同步解除收起态、窄容器不挤破相邻面板 minSize，且收起态 restoreTab=false 时拦截双击', async () => {
        // 场景一：收起态（restoreTab=true）双击 → 解除 collapsed 并同步回调
        const onCollapsedChange = vi.fn()
        const onReset = vi.fn(() => [240, null] as (number | null)[])
        const first = renderPair({ restoreTab: true, onCollapsedChange, onReset }, { defaultCollapsed: true, pinWidth: 240 })
        const handle1 = screen.getByRole('separator', { name: '侧边栏' })
        fireEvent.doubleClick(handle1)
        await flushMotionFrame()
        expect(first.panelA).not.toHaveAttribute('data-collapsed')
        expect(first.panelA).toHaveAttribute('data-pinned', 'true')
        expect(onCollapsedChange).toHaveBeenCalledWith([false, false])
        cleanup()

        // 场景二：窄容器（总宽 700、面板 B minSize=360）+ onReset=[400, null] → 面板 B 保底 360、面板 A 让位至 340
        const onResizeCommit = vi.fn()
        const second = renderPair({ onResizeCommit, onReset: () => [400, null] })
        second.rects.setWidths(240, 460)
        observer.fire()
        const handle2 = screen.getByRole('separator', { name: '侧边栏' })
        fireEvent.doubleClick(handle2)
        await flushMotionFrame()
        expect(Number.parseFloat(second.panelB.style.flexGrow)).toBeCloseTo(360, 1)
        expect(Number.parseFloat(second.panelA.style.flexGrow)).toBeCloseTo(340, 1)
        // 上报的是重置意图 400（目标宽度），不是窄容器里的让位宽 340——让位不得覆盖目标宽度
        expect(onResizeCommit).toHaveBeenCalledWith([400, 360])
        cleanup()

        // 场景二点五：不收起的固定槽拿到 0 / 负宽时按自身下限占位，它的下限同样要为后面的槽预留——
        // 三栏总宽 1000，onReset=[0, 5000, null]：a 占下限 100、c（弹性槽）保底 100，b 最多拿 800
        const sparse = render(
            <ResizablePanels label="三栏重置" onResizeCommit={onResizeCommit} onReset={() => [0, 5000, null]}>
                <ResizablePanel id="a" label="甲" defaultSize={240} minSize={100}>
                    <div>甲</div>
                </ResizablePanel>
                <ResizablePanel id="b" label="乙" defaultSize={500} minSize={100}>
                    <div>乙</div>
                </ResizablePanel>
                <ResizablePanel id="c" label="丙" defaultSize={260} minSize={100}>
                    <div>丙</div>
                </ResizablePanel>
            </ResizablePanels>,
        )
        const widths = () => (['a', 'b', 'c'] as const).map(id => Number.parseFloat((sparse.container.querySelector(`#${id}`) as HTMLElement).style.flexGrow))
        fireEvent.doubleClick(screen.getByRole('separator', { name: '甲' }))
        await flushMotionFrame()
        expect(widths()[0]).toBeCloseTo(100, 1)
        expect(widths()[2]).toBeCloseTo(100, 1)
        expect(widths()[1]).toBeCloseTo(800, 1)
        cleanup()

        // 场景三：restoreTab=false 收起态双击被守卫拦截
        const onResetGuarded = vi.fn(() => [240, null] as (number | null)[])
        const third = renderPair({ restoreTab: false, onReset: onResetGuarded }, { defaultCollapsed: true })
        const disabledHandle = third.container.querySelector('[data-restore-disabled]') as HTMLElement
        fireEvent.doubleClick(disabledHandle)
        expect(onResetGuarded).not.toHaveBeenCalled()
        expect(third.panelA).toHaveAttribute('data-collapsed', 'true')
    })

    it('仅声明 pinWidth 而省略 maxSize 时 CSS 钉宽仍用合法长度上限；3 栏中已收起或 hidden 的面板不计入 --panel-pin-rest', () => {
        const css = readFileSync(
            join(__dirname, '../../../src/ui/shadcn/resizable-panels/resizable-panels.module.css'),
            'utf8',
        )
        // clamp 第三参必须使用钉宽专用上限变量（默认 100%），绝不能拼接 --panel-max（无上限时为 none 导致整条声明作废）
        expect(css).not.toMatch(/\.panel\[data-pinned\][\s\S]*?clamp\([^)]*var\(--panel-max\)/)
        // hidden 由组件自有样式承担，消费方不必再用 !important 穿透
        expect(css).toMatch(/\.panel\[data-hidden\],\s*\.handle\[data-hidden\]\s*\{[^}]*display:\s*none/)
        // 拖拽期锁宽由 JS 首次移动释放，CSS 不再保留冗余的 .group[data-resizing] 覆盖规则
        expect(css).not.toMatch(/\.group\[data-resizing\] \.panel\[data-free\]/)

        const tree = (mainHidden: boolean) => (
            <ResizablePanels label="三栏分栏">
                <ResizablePanel id="nav" label="导航" defaultSize={240} minSize={180} pinWidth={300}>
                    <div>导航</div>
                </ResizablePanel>
                <ResizablePanel id="main" label="正文" defaultSize={600} minSize={360} hidden={mainHidden}>
                    <div>正文</div>
                </ResizablePanel>
                <ResizablePanel id="extra" label="附栏" defaultSize={240} minSize={200} collapsible defaultCollapsed>
                    <div>附栏</div>
                </ResizablePanel>
            </ResizablePanels>
        )
        const { container, rerender } = render(tree(false))
        const nav = container.querySelector('#nav') as HTMLElement
        const main = container.querySelector('#main') as HTMLElement
        expect(nav).toHaveAttribute('data-pinned', 'true')
        expect(nav.style.getPropertyValue('--panel-max')).toBe('none')
        expect(nav.style.getPropertyValue('--panel-pin-max')).toBe('100%')
        // 已收起的 extra（min=200）不应计入 nav 的让位保留空间：只保留 main(360) + 2 条分隔线 = 362px
        expect(nav.style.getPropertyValue('--panel-pin-rest')).toBe('362px')

        // 中间的 main 被隐藏：它与相邻的两条分隔线一并隐藏、不再计入保留空间（0px）且不可聚焦
        rerender(tree(true))
        expect(main).toHaveAttribute('data-hidden', 'true')
        expect(nav.style.getPropertyValue('--panel-pin-rest')).toBe('0px')
        const [navMain, mainExtra] = [nav.nextElementSibling, main.nextElementSibling] as HTMLElement[]
        expect(navMain).toHaveAttribute('data-hidden', 'true')
        expect(mainExtra).toHaveAttribute('data-hidden', 'true')
        expect(screen.queryAllByRole('separator')).toHaveLength(0)
        expect(navMain).toHaveAttribute('tabindex', '-1')
    })

    it('窄窗临时让位时按 ArrowRight/End 或向右拖入阻力区松手不覆盖目标宽；显式拖窄仍正常上报', async () => {
        const onResizeCommit = vi.fn()
        // 目标宽 480，但在总宽 767 容器中让位至 407（767 - 360 = 407）
        const { rects } = renderPair({ onResizeCommit }, { pinWidth: 480 })
        rects.setWidths(407, 360)
        observer.fire()
        const handle = screen.getByRole('separator', { name: '侧边栏' })

        // 按 ArrowRight / End 尝试加宽（实际被窄窗上限 407 钳死，零位移）→ 不覆盖 480
        fireEvent.keyDown(handle, { key: 'ArrowRight' })
        fireEvent.keyDown(handle, { key: 'End' })
        await flushMotionFrame()
        expect(onResizeCommit).not.toHaveBeenCalled()

        // 向右拖入阻力区（407 → 520）再松手弹回 407 → 不覆盖 480
        dispatchPointer(handle, 'pointerdown', 407, 100)
        dispatchPointer(handle, 'pointermove', 520, 200)
        dispatchPointer(handle, 'pointerup', 520, 300)
        await flushMotionFrame()
        expect(onResizeCommit).not.toHaveBeenCalled()

        // 显式向左拖窄（407 → 300）→ 是一次真实调窄，正常上报 300
        dispatchPointer(handle, 'pointerdown', 407, 400)
        dispatchPointer(handle, 'pointermove', 300, 500)
        dispatchPointer(handle, 'pointerup', 300, 600)
        await flushMotionFrame()
        expect(onResizeCommit).toHaveBeenCalledTimes(1)
        expect(onResizeCommit.mock.calls[0]?.[0]?.[0]).toBeCloseTo(300, 1)
    })

    /** 自记目标宽度（pinWidth="auto"）：目标宽即面板上的 --panel-pin-width，未钉住（未记、收起、单栏占满）时为空 */
    describe('自记目标宽度（pinWidth="auto"）', () => {
        const pinVar = (pane: HTMLElement) => pane.style.getPropertyValue('--panel-pin-width')
        const dragTo = (handle: HTMLElement, chatWidth: number) => {
            dispatchPointer(handle, 'pointerdown', 600, 100)
            dispatchPointer(handle, 'pointermove', chatWidth, 200)
            dispatchPointer(handle, 'pointerup', chatWidth, 300)
        }
        /** 检查器调到 500 后的分栏（聊天 700 / 检查器 500，两栏总宽 1200），分隔线按「聊天面板的下一个兄弟」定位（收起态没有 role） */
        const dragged = (props: Partial<ResizablePanelsProps> = {}) => {
            const pair = renderBothCollapsible(props, { pinWidth: 'auto' })
            dragTo(pair.chat.nextElementSibling as HTMLElement, 700)
            // 屏幕几何同步为落定后的 (700, 500)：之后的交互按屏幕重读尺寸
            pair.rects.setWidths(700, 500)
            return { ...pair, handle: pair.chat.nextElementSibling as HTMLElement }
        }

        it('挂载即展开：首次量到尺寸后钉在量到的宽', () => {
            const { panelA } = renderPair({}, { pinWidth: 'auto' })
            expect(panelA).toHaveAttribute('data-pinned')
            expect(pinVar(panelA)).toBe('240px')
        })

        it('挂载即收起：收起期间不钉，展开落定后才记下落定的宽', async () => {
            const { ref, panelA, rects } = renderPair({}, { pinWidth: 'auto', defaultCollapsed: true })
            expect(panelA).not.toHaveAttribute('data-pinned')
            expect(pinVar(panelA)).toBe('')

            // 展开落定后的屏幕几何 (240, 960)：落定那一刻组件按屏幕量宽
            rects.setWidths(240, 960)
            act(() => {
                ref.current?.restore(0)
            })
            await flushMotionFrame()
            expect(panelA).toHaveAttribute('data-pinned')
            expect(pinVar(panelA)).toBe('240px')
        })

        it('整组量到 0 宽（容器不可见）时不记，量到正宽后才记', () => {
            const { inspector, rects } = renderBothCollapsible({}, { pinWidth: 'auto' }, [0, 0])
            expect(pinVar(inspector)).toBe('')

            rects.setWidths(600, 600)
            observer.fire()
            expect(pinVar(inspector)).toBe('600px')
        })

        it('只在显式调宽时更新：拖拽落定、方向键、Home / End', async () => {
            const onResizeCommit = vi.fn()
            const { handle, inspector, widths } = dragged({ onResizeCommit })
            await flushMotionFrame()
            expect(widths()).toEqual([expect.closeTo(700, 1), expect.closeTo(500, 1)])
            expect(pinVar(inspector)).toBe('500px')

            fireEvent.keyDown(handle, { key: 'ArrowRight' })
            await flushMotionFrame()
            expect(pinVar(inspector)).toBe('484px')

            fireEvent.keyDown(handle, { key: 'End' })
            await flushMotionFrame()
            expect(pinVar(inspector)).toBe('240px')

            fireEvent.keyDown(handle, { key: 'Home' })
            await flushMotionFrame()
            expect(pinVar(inspector)).toBe('840px')

            // 每次显式调宽都回报一次
            expect(onResizeCommit).toHaveBeenCalledTimes(4)
        })

        it('显式调宽只更新本次参与调宽的面板：未触碰的定宽栏（因窄窗让位而变窄）保持自己的目标宽', async () => {
            const utils = render(
                <ResizablePanels label="三栏">
                    <ResizablePanel id="alpha" label="甲栏" defaultSize={600} minSize={200} collapsible anchor="start"><div>甲</div></ResizablePanel>
                    <ResizablePanel id="beta" label="乙栏" defaultSize={300} minSize={200} collapsible><div>乙</div></ResizablePanel>
                    <ResizablePanel id="gamma" label="丙栏" defaultSize={300} minSize={200} collapsible pinWidth="auto"><div>丙</div></ResizablePanel>
                </ResizablePanels>,
            )
            const alpha = utils.container.querySelector('#alpha') as HTMLElement
            const beta = utils.container.querySelector('#beta') as HTMLElement
            const gamma = utils.container.querySelector('#gamma') as HTMLElement
            const widths = { alpha: 600, beta: 300, gamma: 300 }
            for (const [name, pane] of Object.entries({ alpha, beta, gamma })) {
                vi.spyOn(pane, 'getBoundingClientRect').mockImplementation(() => ({ width: widths[name as keyof typeof widths] } as DOMRect))
            }
            observer.fire()
            expect(gamma.style.getPropertyValue('--panel-pin-width')).toBe('300px')

            // 容器变化：丙栏因空间不足让位到 200，目标宽仍是 300（容器缩放不改目标宽）
            widths.alpha = 700
            widths.gamma = 200
            observer.fire()
            expect(gamma.style.getPropertyValue('--panel-pin-width')).toBe('300px')

            // 拖甲 | 乙的分隔线：丙栏没有参与这次调宽，不得把让位后的 200 写回目标宽
            const handle = screen.getByRole('separator', { name: '甲栏' })
            dispatchPointer(handle, 'pointerdown', 700, 100)
            dispatchPointer(handle, 'pointermove', 650, 200)
            dispatchPointer(handle, 'pointerup', 650, 300)
            await flushMotionFrame()
            expect(gamma.style.getPropertyValue('--panel-pin-width')).toBe('300px')
        })

        it('双击复位成为新的目标宽度：自定义 onReset 回到对半', async () => {
            const onReset = vi.fn((available: number) => [available / 2, null] as (number | null)[])
            const { handle, inspector } = dragged({ onReset })
            await flushMotionFrame()
            expect(pinVar(inspector)).toBe('500px')

            fireEvent.doubleClick(handle)
            await flushMotionFrame()
            expect(pinVar(inspector)).toBe('600px')
        })

        it('双击复位成为新的目标宽度：默认份额', async () => {
            const { handle, inspector } = dragged()
            await flushMotionFrame()
            expect(pinVar(inspector)).toBe('500px')

            fireEvent.doubleClick(handle)
            await flushMotionFrame()
            expect(pinVar(inspector)).toBe('600px')
        })

        it('容器缩放、窄窗让位后拉宽、收起恢复往返、换边占满都不改目标宽', async () => {
            const { ref, chat, inspector, rects } = dragged()
            await flushMotionFrame()

            // 容器变宽（两栏总宽 1200）：检查器仍是 500，多出来的给聊天
            rects.setWidths(800, 500)
            observer.fire()
            expect(pinVar(inspector)).toBe('500px')

            // 窄窗让位（两栏总宽 700，聊天保住 360）：检查器临时收窄到 340；拉宽后回到 500
            rects.setWidths(360, 340)
            observer.fire()
            expect(pinVar(inspector)).toBe('500px')
            rects.setWidths(700, 500)
            observer.fire()
            expect(pinVar(inspector)).toBe('500px')

            // 收起 → 展开恢复
            act(() => {
                ref.current?.collapse(1)
            })
            await flushMotionFrame()
            act(() => {
                ref.current?.restore(1)
            })
            await flushMotionFrame()
            expect(pinVar(inspector)).toBe('500px')

            // 换边占满：收起聊天（检查器占满）→ 再收起检查器即换边（聊天占满）→ 恢复检查器
            act(() => {
                ref.current?.collapse(0)
            })
            await flushMotionFrame()
            expect(widthsOf(chat, inspector)).toEqual([expect.closeTo(0, 1), expect.closeTo(1200, 1)])
            act(() => {
                ref.current?.collapse(1)
            })
            await flushMotionFrame()
            expect(widthsOf(chat, inspector)).toEqual([expect.closeTo(1200, 1), expect.closeTo(0, 1)])
            act(() => {
                ref.current?.restore(1)
            })
            await flushMotionFrame()
            expect(widthsOf(chat, inspector)).toEqual([expect.closeTo(700, 1), expect.closeTo(500, 1)])
            expect(pinVar(inspector)).toBe('500px')
        })

        it('让位态下想加宽而定宽栏顶在临时上限（拖入阻力区后落回、按 Home）不算主动调宽：目标宽不变、不回报', async () => {
            const onResizeCommit = vi.fn()
            const { handle, chat, inspector, rects } = dragged({ onResizeCommit })
            await flushMotionFrame()
            onResizeCommit.mockClear()
            // 窄窗：两栏总宽 700，检查器让位到 340（上限），低于目标宽 500
            rects.setWidths(360, 340)
            observer.fire()

            // 往左拖想把检查器拖回 500：顶在临时上限 340，松手落回上限
            dispatchPointer(handle, 'pointerdown', 360, 100)
            dispatchPointer(handle, 'pointermove', 200, 200)
            dispatchPointer(handle, 'pointerup', 200, 300)
            await flushMotionFrame()
            expect(widthsOf(chat, inspector)).toEqual([expect.closeTo(360, 1), expect.closeTo(340, 1)])
            expect(pinVar(inspector)).toBe('500px')

            // 显式拖窄检查器到 300 属于主动调宽，正常回报并记下（既有口径）
            dispatchPointer(handle, 'pointerdown', 360, 400)
            dispatchPointer(handle, 'pointermove', 400, 500)
            dispatchPointer(handle, 'pointerup', 400, 600)
            await flushMotionFrame()
            expect(pinVar(inspector)).toBe('300px')
            rects.setWidths(400, 300)
            onResizeCommit.mockClear()

            // 按 Home（聊天到下限，想把检查器加宽到 340）：目标宽已是 300、上限 340 放得下，是一次正常加宽
            fireEvent.keyDown(handle, { key: 'Home' })
            await flushMotionFrame()
            expect(pinVar(inspector)).toBe('340px')
            expect(onResizeCommit).toHaveBeenCalledTimes(1)
        })

        it('单栏占满时不钉；对栏重新展开后恢复钉住、目标宽未变', async () => {
            const { ref, chat, inspector, rects } = dragged()
            await flushMotionFrame()
            rects.setWidths(700, 500)
            observer.fire()

            act(() => {
                ref.current?.collapse(0)
            })
            await flushMotionFrame()
            expect(inspector).not.toHaveAttribute('data-pinned')
            expect(widthsOf(chat, inspector)[1]).toBeCloseTo(1200, 1)
            expect(pinVar(inspector)).toBe('500px')

            act(() => {
                ref.current?.restore(0)
            })
            await flushMotionFrame()
            expect(inspector).toHaveAttribute('data-pinned')
            expect(widthsOf(chat, inspector)).toEqual([expect.closeTo(700, 1), expect.closeTo(500, 1)])
            expect(pinVar(inspector)).toBe('500px')
        })

        /** 四条恢复路径：按钮展开、Enter、从收起态拖回、键盘走出收起态 */
        const restorePaths = [
            ['按钮 restore', (ref: RefObject<ResizablePanelsHandle | null>) => ref.current?.restore(1)],
            ['Enter', (_ref: unknown, handle: HTMLElement) => fireEvent.keyDown(handle, { key: 'Enter' })],
            ['从收起态拖回', (_ref: unknown, handle: HTMLElement) => {
                dispatchPointer(handle, 'pointerdown', 1200, 100)
                dispatchPointer(handle, 'pointermove', 700, 200)
                dispatchPointer(handle, 'pointerup', 700, 300)
            }],
            ['键盘 ArrowLeft 走出', (_ref: unknown, handle: HTMLElement) => fireEvent.keyDown(handle, { key: 'ArrowLeft' })],
        ] as const

        it.each(restorePaths)('恢复落点（%s）：本栏定宽，回到本栏的目标宽', async (_name, restoreIt) => {
            const { ref, handle, widths, rects } = dragged()
            await flushMotionFrame()
            act(() => {
                ref.current?.collapse(1)
            })
            await flushMotionFrame()
            expect(widths()[1]).toBeCloseTo(0, 1)
            // 屏幕几何同步为收起后的 (1200, 0)：聊天占满、分隔线在最右
            rects.setWidths(1200, 0)

            restoreIt(ref, handle)
            await flushMotionFrame()
            expect(widths()).toEqual([expect.closeTo(700, 1), expect.closeTo(500, 1)])
        })

        it.each([
            ['按钮 restore', (ref: RefObject<ResizablePanelsHandle | null>) => ref.current?.restore(0)],
            ['Enter', (_ref: unknown, handle: HTMLElement) => fireEvent.keyDown(handle, { key: 'Enter' })],
            ['从收起态拖回', (_ref: unknown, handle: HTMLElement) => {
                dispatchPointer(handle, 'pointerdown', 0, 100)
                dispatchPointer(handle, 'pointermove', 700, 200)
                dispatchPointer(handle, 'pointerup', 700, 300)
            }],
            ['键盘 ArrowRight 走出', (_ref: unknown, handle: HTMLElement) => fireEvent.keyDown(handle, { key: 'ArrowRight' })],
        ] as const)('恢复落点（%s）：对栏定宽，对栏回到目标宽、被恢复的一栏吃剩余', async (_name, restoreIt) => {
            const { ref, handle, widths, rects } = dragged()
            await flushMotionFrame()
            act(() => {
                ref.current?.collapse(0)
            })
            await flushMotionFrame()
            expect(widths()).toEqual([expect.closeTo(0, 1), expect.closeTo(1200, 1)])
            // 屏幕几何同步为收起后的 (0, 1200)：检查器占满、分隔线在最左
            rects.setWidths(0, 1200)

            restoreIt(ref, handle)
            await flushMotionFrame()
            expect(widths()).toEqual([expect.closeTo(700, 1), expect.closeTo(500, 1)])
        })
    })

    it('从单栏占满恢复：落点按两栏都展开时的总宽算（收起态分隔线不占宽，占满那栏多出的 1px 不算）', async () => {
        // 两栏都展开时总宽 1200（检查器目标宽 600）；聊天收起后分隔线不占宽，屏幕上检查器占满 1201
        const { ref, chat, inspector, widths, rects } = renderBothCollapsible({ restoreTab: false }, { pinWidth: 600 })
        act(() => {
            ref.current?.collapse(0)
        })
        await flushMotionFrame()
        rects.setWidths(0, 1201)

        act(() => {
            ref.current?.restore(0)
        })
        await flushMotionFrame()
        // 聊天吃掉展开态总宽的剩余：1200 − 600。按占满态总宽算会多出 1px，落定那一下内容要跳
        expect(widths()).toEqual([expect.closeTo(600, 1), expect.closeTo(600, 1)])
        expect(chat).not.toHaveAttribute('data-collapsed')
        expect(inspector).toHaveAttribute('data-pinned', 'true')

        // 反向同理：检查器占满（屏幕 1201）后恢复检查器收起态的布局再恢复检查器
        act(() => {
            ref.current?.collapse(1)
        })
        await flushMotionFrame()
        rects.setWidths(1201, 0)
        act(() => {
            ref.current?.restore(1)
        })
        await flushMotionFrame()
        expect(widths()).toEqual([expect.closeTo(600, 1), expect.closeTo(600, 1)])
    })
})

function widthsOf(...panes: HTMLElement[]) {
    return panes.map((pane) => Number.parseFloat(pane.style.flexGrow))
}
