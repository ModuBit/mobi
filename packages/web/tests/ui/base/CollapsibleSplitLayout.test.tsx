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
 * CollapsibleSplitLayout：「左侧主栏 | 右侧可收起的副栏」分栏壳。
 * jsdom 下验证面板配置、收起 / 恢复的落点与重渲范围；阻力区手感、弹簧动画与分隔线观感由真机 E2E 验收
 */

import { useState, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { CollapsibleSplitLayout } from '@/ui/base/layout/CollapsibleSplitLayout'
import { dispatchPointer, flushMotionFrame, mockPanelRects, stubResizableObserver } from '../../helpers/resizablePanels'

// jsdom 不驱动真实弹簧帧循环；强制 reduced-motion 让落定状态同步可读，动画手感由真机 E2E 验收
vi.mock('motion/react', async (importOriginal) => {
    const actual = await importOriginal<typeof import('motion/react')>()
    return {
        ...actual,
        useReducedMotion: () => true,
    }
})

// 回 key 并带上插值：断言封装把两侧名称如实拼进组名
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, options?: Record<string, unknown>) =>
            options ? `${key}|${String(options.left)}×${String(options.right)}` : key,
    }),
}))

const observer = stubResizableObserver()

type Renders = { parent: number; left: number; right: number }

/** 记录渲染次数的内容探针 */
function Probe({ name, renders, children }: { name: 'left' | 'right'; renders: Renders; children: ReactNode }) {
    renders[name] += 1
    return <div data-testid={`${name}-body`}>{children}</div>
}

type ViewProps = { initialExpanded?: boolean; adopt?: boolean; onExpandedChange: (expanded: boolean) => void; renders: Renders }

/** 消费方：右栏展开态由 expanded 受控，分栏组的回报经 onExpandedChange 写回（adopt=false 时不写回） */
function View({ initialExpanded = true, adopt = true, onExpandedChange, renders }: ViewProps) {
    const [expanded, setExpanded] = useState(initialExpanded)
    renders.parent += 1
    const handleExpandedChange = (next: boolean) => {
        onExpandedChange(next)
        if (adopt) setExpanded(next)
    }
    return (
        <>
            <button onClick={() => setExpanded((value) => !value)}>toggle</button>
            <CollapsibleSplitLayout
                expanded={expanded}
                onExpandedChange={handleExpandedChange}
                left={<Probe name="left" renders={renders}>左栏</Probe>}
                right={<Probe name="right" renders={renders}>右栏</Probe>}
                leftLabel="文件内容"
                rightLabel="文件树"
            />
        </>
    )
}

/** 渲染并把几何替身摆成「两栏总宽 1200，右栏展开时 240px」 */
function renderView({ initialExpanded = true, adopt = true }: { initialExpanded?: boolean; adopt?: boolean } = {}) {
    const renders: Renders = { parent: 0, left: 0, right: 0 }
    const onExpandedChange = vi.fn()
    const utils = render(<View initialExpanded={initialExpanded} adopt={adopt} onExpandedChange={onExpandedChange} renders={renders} />)
    const group = screen.getByRole('group')
    const left = group.firstElementChild as HTMLElement
    const right = group.lastElementChild as HTMLElement
    // 副栏收起时分隔线不占宽：主栏占满，比两栏都展开时的总宽多 1px（真实浏览器就是这样）
    const rects = mockPanelRects(left, right, initialExpanded ? 960 : 1201, initialExpanded ? 240 : 0)
    observer.fire()
    /** 落定并把几何替身同步成当前的宽：定宽分栏在交互开始时按屏幕重读尺寸，替身停在旧宽度会让下一次交互从错的尺寸起算 */
    const settle = async () => {
        await flushMotionFrame()
        rects.setWidths(right.hasAttribute('data-collapsed') ? 1201 : widthOf(left), right.hasAttribute('data-collapsed') ? 0 : widthOf(right))
    }
    return { ...utils, settle, renders, onExpandedChange, group, left, right, rects, divider: left.nextElementSibling as HTMLElement }
}

const widthOf = (pane: HTMLElement) => Number.parseFloat(pane.style.flexGrow)

afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
})

describe('CollapsibleSplitLayout', () => {
    it('面板配置：左栏不可收起、右栏随 expanded 初始收起、不带恢复小标签、分隔线用细线档；名称由消费方给定并拼成组名', async () => {
        const { group, left, right, divider, onExpandedChange , settle } = renderView({ initialExpanded: false })
        expect(group).toHaveAccessibleName('common.paneSplit|文件内容×文件树')
        expect(divider).toHaveAttribute('data-visibility', 'subtle')
        expect(divider).toHaveAttribute('data-restore-disabled')
        // 收起态：摘掉无障碍角色、退出 Tab 序
        expect(divider).not.toHaveAttribute('role')
        expect(divider).toHaveAttribute('tabindex', '-1')
        expect(right).toHaveAttribute('data-collapsed', 'true')

        fireEvent.click(screen.getByRole('button', { name: 'toggle' }))
        await settle()
        expect(screen.getByRole('separator', { name: '文件内容' })).toBe(divider)
        expect(divider).toHaveAttribute('aria-controls', left.id)
        expect(right).not.toHaveAttribute('data-collapsed')

        // 左栏不可收起：Home 走到下限后再按 ←，停在 320px，右栏照常展开
        fireEvent.keyDown(divider, { key: 'Home' })
        await settle()
        fireEvent.keyDown(divider, { key: 'ArrowLeft' })
        await settle()
        expect(widthOf(left)).toBeCloseTo(320, 1)
        expect(widthOf(right)).toBeCloseTo(880, 1)
        expect(right).not.toHaveAttribute('data-collapsed')
        expect(onExpandedChange).not.toHaveBeenCalled()
    })

    it('副栏的目标宽度由分栏组自记：展开落定后钉在量到的宽（默认份额 240px）；主栏不定宽', async () => {
        const { left, right } = renderView()
        expect(right).toHaveAttribute('data-pinned')
        expect(right.style.getPropertyValue('--panel-pin-width')).toBe('240px')
        expect(left).not.toHaveAttribute('data-pinned')
        expect(left.style.getPropertyValue('--panel-pin-width')).toBe('')
    })

    it('首次展开落在默认份额（两栏总宽的两成），而不是被压在最小宽度；窄组里默认份额不足时抬在最小宽度', async () => {
        const wide = renderView({ initialExpanded: false })
        fireEvent.click(screen.getByRole('button', { name: 'toggle' }))
        await flushMotionFrame()
        expect(widthOf(wide.right)).toBeCloseTo(240, 1)
        expect(widthOf(wide.left)).toBeCloseTo(960, 1)
        cleanup()

        // 窄组（总宽 600）：默认份额只有 120px
        const narrow = renderView({ initialExpanded: false })
        narrow.rects.setWidths(601, 0)
        observer.fire()
        fireEvent.click(screen.getByRole('button', { name: 'toggle' }))
        await flushMotionFrame()
        expect(widthOf(narrow.right)).toBeCloseTo(200, 1)
        expect(widthOf(narrow.left)).toBeCloseTo(400, 1)
    })

    it('右栏可收起：→ 在限值处再按一次、Enter 都收起右栏并回报；收起期间右栏内容不卸载、退出交互', async () => {
        const { divider, right, onExpandedChange , settle } = renderView()
        const rightBody = screen.getByTestId('right-body')

        // End 走到限值（右栏 200px）→ 再按一次 → 收起
        fireEvent.keyDown(divider, { key: 'End' })
        await settle()
        expect(widthOf(right)).toBeCloseTo(200, 1)
        expect(onExpandedChange).not.toHaveBeenCalled()
        fireEvent.keyDown(divider, { key: 'ArrowRight' })
        await settle()
        expect(onExpandedChange).toHaveBeenCalledTimes(1)
        expect(onExpandedChange).toHaveBeenCalledWith(false)
        expect(right).toHaveAttribute('data-collapsed', 'true')
        // 收起期间内容节点原样保留，只是整块 inert（不可聚焦、不可点击）
        expect(screen.getByTestId('right-body')).toBe(rightBody)
        expect(rightBody.parentElement).toHaveAttribute('inert')

        // 消费方重新展开：同一节点回到可交互
        fireEvent.click(screen.getByRole('button', { name: 'toggle' }))
        await settle()
        expect(right).not.toHaveAttribute('data-collapsed')
        expect(rightBody.parentElement).not.toHaveAttribute('inert')
        expect(screen.getByTestId('right-body')).toBe(rightBody)

        // Enter 同样收起右栏
        fireEvent.keyDown(divider, { key: 'Enter' })
        await settle()
        expect(onExpandedChange).toHaveBeenLastCalledWith(false)
        expect(right).toHaveAttribute('data-collapsed', 'true')
    })

    it('双击分隔线回到默认份额 80 / 20——右栏是从收起态打开的也一样；收起态分隔线不响应双击', async () => {
        const { divider, left, right, onExpandedChange , settle } = renderView({ initialExpanded: false })
        fireEvent.click(screen.getByRole('button', { name: 'toggle' }))
        await settle()
        expect(screen.getByRole('separator', { name: '文件内容' })).toBe(divider)

        // 先把右栏拖宽到 500px，再双击复位：回到 240px，仍是展开态
        dispatchPointer(divider, 'pointerdown', 960, 100)
        dispatchPointer(divider, 'pointermove', 700, 200)
        dispatchPointer(divider, 'pointerup', 700, 300)
        await settle()
        expect(widthOf(right)).toBeCloseTo(500, 1)

        fireEvent.doubleClick(divider)
        await settle()
        expect(widthOf(right)).toBeCloseTo(240, 1)
        expect(widthOf(left)).toBeCloseTo(960, 1)
        expect(right).not.toHaveAttribute('data-collapsed')
        expect(onExpandedChange).not.toHaveBeenCalled()

        // 收起后双击落在失活的分隔线上：不重置、不回报
        fireEvent.keyDown(divider, { key: 'Enter' })
        await settle()
        fireEvent.doubleClick(divider)
        await settle()
        expect(right).toHaveAttribute('data-collapsed', 'true')
        expect(onExpandedChange).toHaveBeenCalledTimes(1)
    })

    it('拖拽期间与落定后两栏内容、外层父组件都不重渲；收起落定只让父组件因状态翻转重渲一次', async () => {
        const { divider, right, renders } = renderView()
        const before = { ...renders }

        // 不收起的拖拽：右栏 240 → 400
        dispatchPointer(divider, 'pointerdown', 960, 100)
        dispatchPointer(divider, 'pointermove', 860, 200)
        await flushMotionFrame()
        expect(renders).toEqual(before)
        dispatchPointer(divider, 'pointerup', 800, 300)
        await flushMotionFrame()
        expect(widthOf(right)).toBeCloseTo(400, 1)
        expect(renders).toEqual(before)

        // 拖过收起线的拖拽：落定收起，只有「消费方写回展开态」带来的那一次重渲
        dispatchPointer(divider, 'pointerdown', 800, 400)
        dispatchPointer(divider, 'pointermove', 1000, 500)
        await flushMotionFrame()
        expect(renders).toEqual(before)
        dispatchPointer(divider, 'pointermove', 1160, 600)
        await flushMotionFrame()
        expect(renders).toEqual(before)
        dispatchPointer(divider, 'pointerup', 1160, 700)
        await flushMotionFrame()
        expect(right).toHaveAttribute('data-collapsed', 'true')
        expect(renders).toEqual({ parent: before.parent + 1, left: before.left + 1, right: before.right + 1 })
    })

    it('同页多组分栏的面板 id 互不相同', () => {
        render(
            <>
                <CollapsibleSplitLayout expanded onExpandedChange={() => {}} left={<div>甲</div>} right={<div>乙</div>} leftLabel="甲" rightLabel="乙" />
                <CollapsibleSplitLayout expanded onExpandedChange={() => {}} left={<div>丙</div>} right={<div>丁</div>} leftLabel="丙" rightLabel="丁" />
            </>,
        )
        const [first, second] = screen.getAllByRole('separator')
        const firstId = first.getAttribute('aria-controls')
        expect(firstId).toBeTruthy()
        expect(second.getAttribute('aria-controls')).not.toBe(firstId)
        expect(document.querySelectorAll(`[id="${firstId}"]`)).toHaveLength(1)
    })
})
