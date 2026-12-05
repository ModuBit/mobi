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

import { createRef } from 'react'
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

type PanelAProps = { defaultCollapsed?: boolean; anchor?: 'start' | 'end'; pinWidth?: number; className?: string; hidden?: boolean }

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

afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
})

describe('ResizablePanels', () => {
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

    it('从静止态命令式收起/展开时，内容锁在收起前宽度只被裁剪；落定后锁释放，内容宽度回到面板宽度', async () => {
        const { ref, panelA } = renderPair()
        act(() => {
            ref.current?.collapse(0)
        })
        // reduced-motion 下 glide 同步落定，锁宽在 commit 时即释放——这里只验证最终态：
        // 收起完成，且不残留锁宽变量（否则下次展开动画会按旧宽度裁剪）
        expect(panelA).toHaveAttribute('data-collapsed', 'true')
        expect(panelA.style.getPropertyValue('--panel-lock-width')).toBe('')

        act(() => {
            ref.current?.restore(0, 400)
        })
        expect(panelA).not.toHaveAttribute('data-collapsed')
        expect(panelA.style.getPropertyValue('--panel-lock-width')).toBe('')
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

    it('抓手左右命中区支持消费方经 CSS 变量偏置（默认维持上游对称 6px）', () => {
        // 紧贴滚动条的场景（如桌面主侧栏）需要把抓手向另一侧偏置以免遮挡滑块与滚轮；
        // 默认缺省仍回落 6px，保持与 uiarc 官方 13px 居中抓手一致
        const css = readFileSync(
            join(__dirname, '../../../src/ui/shadcn/resizable-panels/resizable-panels.module.css'),
            'utf8',
        )
        const localMods = css.slice(css.lastIndexOf('本地覆盖（localMods）'))
        expect(localMods).toMatch(/\.handle:not\(\[data-collapsed\]\)::before\s*\{[^}]*--handle-hit-before,\s*6px[^}]*\}/)
        expect(localMods).toMatch(/\.handle:not\(\[data-collapsed\]\)::before\s*\{[^}]*--handle-hit-after,\s*6px[^}]*\}/)
    })

    it('交互显现分隔线：交互态不画整条高亮线，可拖拽指示收在握把两端的渐隐短线上', () => {
        // 悬停时整条高亮竖线过重（2026-12-05 用户反馈）：改为握把两端各一段渐隐短线。相邻面板（内容区取景框）
        // 自身的描边保持不动，所以分隔线在 hover / 拖拽 / 键盘聚焦下都必须保持透明；短线的显现条件与上游握把一一对应
        const css = readFileSync(
            join(__dirname, '../../../src/ui/shadcn/resizable-panels/resizable-panels.module.css'),
            'utf8',
        )
        const localMods = css.slice(css.lastIndexOf('本地覆盖（localMods）'))
        type Rule = { selectors: string[]; declarations: string; media: string }
        /** 把 css 片段拆成规则：去注释后逐字符数花括号——每条规则带选择器列表、声明块，以及所在的 @media 条件（顶层为空串） */
        const rulesOf = (source: string): Rule[] => {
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
                            selectors: prelude.split(',').map((selector) => selector.trim()),
                            declarations: buffer.trim(),
                            media: open[0] ?? '',
                        })
                    }
                    buffer = ''
                } else {
                    buffer += char
                }
            }
            return rules
        }
        /** 命中谓词的规则里，某属性的声明值列表 */
        const declared = (rules: Rule[], matches: (rule: Rule) => boolean, property: string) =>
            rules
                .filter(matches)
                .flatMap((rule) => [...rule.declarations.matchAll(new RegExp(`(?:^|[;\\s])${property}\\s*:\\s*([^;]+)`, 'g'))].map((match) => match[1].trim()))
        /** 只选中这一个选择器的顶层规则 */
        const only = (selector: string) => (rule: Rule) => rule.media === '' && rule.selectors.length === 1 && rule.selectors[0] === selector
        const rules = rulesOf(localMods)
        const interactive = '.handle[data-visibility="interactive"]'
        const expanded = `${interactive}:not([data-collapsed])`

        // 展开态分隔线恒透明：静止透明，hover / 拖拽 / 键盘聚焦都不再给它着色（带后代组合器的规则作用在握把上，不算）
        const ofHandleItself = (selector: string) => selector.startsWith(interactive) && !selector.includes(' ')
        expect(declared(rules, only(expanded), 'background')).toEqual(['transparent'])
        expect(declared(rules, (rule) => rule.selectors.some((selector) => ofHandleItself(selector) && selector !== expanded), 'background')).toEqual([])

        // 短线挂在握把两端：静止收起为 0，时长缓动同握把；握把显现的三态同步伸出到全长
        for (const pseudo of ['::before', '::after']) {
            const isTail = (rule: Rule) => rule.media === '' && rule.selectors.includes(`${expanded} .grip${pseudo}`)
            expect(declared(rules, isTail, 'transform'), pseudo).toEqual(['scaleY(0)'])
            expect(declared(rules, isTail, 'transition'), pseudo).toEqual(['transform var(--duration-spring) var(--ease-spring)'])
            for (const state of [':hover', '[data-active]', ':focus-visible']) {
                const extendsTail = (rule: Rule) =>
                    rule.selectors.some((selector) => selector.includes(interactive) && selector.includes(`.grip${pseudo}`) && selector.includes(state))
                expect(declared(rules, extendsTail, 'transform'), `${pseudo} ${state}`).toEqual(['scaleY(1)'])
                // 悬停态只在支持悬停的指针环境下伸出（触屏不留悬停残影），与上游握把过同一道闸
                if (state === ':hover') expect(rules.filter(extendsTail).map((rule) => rule.media)).toEqual(['@media (hover: hover) and (pointer: fine)'])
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
})
