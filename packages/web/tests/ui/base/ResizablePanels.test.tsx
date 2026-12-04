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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import {
    ResizablePanel,
    ResizablePanels,
    type ResizablePanelsHandle,
    type ResizablePanelsProps,
} from '@/ui/shadcn/resizable-panels/resizable-panels'

// jsdom 不驱动真实弹簧帧循环；强制 reduced-motion 让落定状态同步可读，动画手感由真机 E2E 验收
vi.mock('motion/react', async (importOriginal) => {
    const actual = await importOriginal<typeof import('motion/react')>()
    return {
        ...actual,
        useReducedMotion: () => true,
    }
})

let resizeCallback: ResizeObserverCallback | null = null
class ResizeObserverStub {
    constructor(cb: ResizeObserverCallback) {
        resizeCallback = cb
    }
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
}

/** 模拟面板几何测量：按各自当前 style.flexGrow 或外部给定宽度返回 DOMRect */
function mockPanelRects(
    panelA: HTMLElement,
    panelB: HTMLElement,
    initialA = 240,
    initialB = 960,
) {
    let fixedWidths: [number, number] | null = [initialA, initialB]
    const makeRect = (w: number): DOMRect => ({
        width: w,
        height: 600,
        top: 0,
        left: 0,
        bottom: 600,
        right: w,
        x: 0,
        y: 0,
        toJSON: () => ({}),
    })
    vi.spyOn(panelA, 'getBoundingClientRect').mockImplementation(() => {
        if (fixedWidths) return makeRect(fixedWidths[0])
        return makeRect(Number.parseFloat(panelA.style.flexGrow || '0') || 0)
    })
    vi.spyOn(panelB, 'getBoundingClientRect').mockImplementation(() => {
        if (fixedWidths) return makeRect(fixedWidths[1])
        return makeRect(Number.parseFloat(panelB.style.flexGrow || '0') || 0)
    })
    return {
        setWidths(a: number, b: number) {
            fixedWidths = [a, b]
        },
        useLiveFlex() {
            fixedWidths = null
        },
    }
}

/** 等待 motion 的 rAF 帧管线把 MotionValue 变更刷写到 DOM style */
async function flushMotionFrame() {
    await act(async () => {
        await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    })
}

/** 派发带显式 timeStamp 的 PointerEvent（用于速度甩动测试） */
function dispatchPointer(
    target: HTMLElement,
    type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
    clientX: number,
    timeStamp: number,
    pointerId = 1,
) {
    const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, button: 0 })
    Object.defineProperty(ev, 'pointerId', { value: pointerId })
    Object.defineProperty(ev, 'pointerType', { value: 'mouse' })
    Object.defineProperty(ev, 'timeStamp', { value: timeStamp })
    fireEvent(target, ev)
}

function renderPair(
    props: Partial<ResizablePanelsProps> = {},
    panelAProps: { defaultCollapsed?: boolean; anchor?: 'start' | 'end'; pinWidth?: number } = {},
) {
    const ref = createRef<ResizablePanelsHandle>()
    const result = render(
        <ResizablePanels ref={ref} label="主分栏" {...props}>
            <ResizablePanel
                id="sidebar"
                label="侧边栏"
                defaultSize={240}
                minSize={200}
                maxSize={480}
                collapsible
                defaultCollapsed={panelAProps.defaultCollapsed}
                anchor={panelAProps.anchor}
                pinWidth={panelAProps.pinWidth}
            >
                <div data-testid="sidebar-body">侧栏内容</div>
            </ResizablePanel>
            <ResizablePanel id="content" label="内容区" defaultSize={960} minSize={360}>
                <div data-testid="content-body">正文内容</div>
            </ResizablePanel>
        </ResizablePanels>,
    )
    const panelA = result.container.querySelector('#sidebar') as HTMLElement
    const panelB = result.container.querySelector('#content') as HTMLElement
    const rects = mockPanelRects(
        panelA,
        panelB,
        panelAProps.defaultCollapsed ? 0 : 240,
        panelAProps.defaultCollapsed ? 1200 : 960,
    )
    // 触发一次 ResizeObserver，使组件拿到 available=1200
    act(() => {
        resizeCallback?.([], {} as ResizeObserver)
    })
    return { ...result, ref, panelA, panelB, rects }
}

beforeEach(() => {
    resizeCallback = null
    vi.stubGlobal('ResizeObserver', ResizeObserverStub)
})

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
        rects.useLiveFlex()
        // 让组件把尺寸同步到「收起态」的真实测量值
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
        act(() => {
            resizeCallback?.([], {} as ResizeObserver)
        })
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
        rects.useLiveFlex()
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
        pinned.rects.useLiveFlex()
        pinned.rects.setWidths(0, 1200)
        fireEvent.keyDown(handle, { key: 'ArrowRight' })
        await flushMotionFrame()
        expect(Number.parseFloat(pinned.panelA.style.flexGrow)).toBeCloseTo(320, 1)
        cleanup()

        const unpinned = renderPair({ restoreTab: true }, { defaultCollapsed: true })
        const plainHandle = screen.getByRole('separator', { name: '侧边栏' })
        unpinned.rects.useLiveFlex()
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
        act(() => {
            resizeCallback?.([], {} as ResizeObserver)
        })
        expect(handle).toHaveAttribute('aria-valuenow', '31')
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
})
