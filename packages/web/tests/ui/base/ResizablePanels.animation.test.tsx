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
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MotionGlobalConfig, processFrame } from 'motion/react'
import {
    ResizablePanel,
    ResizablePanels,
    type ResizablePanelsHandle,
} from '@/ui/shadcn/resizable-panels/resizable-panels'

/**
 * 动画期契约（不 mock reduced-motion）：验证真实弹簧动画进行中，锁宽确实让内容「贴左不挤窄」。
 * jsdom 没有帧循环，这里用 motion 官方的手动泵帧入口（useManualTiming + processFrame）逐帧推进时间。
 */

let resizeCallback: ResizeObserverCallback | null = null
class ResizeObserverStub {
    constructor(cb: ResizeObserverCallback) {
        resizeCallback = cb
    }
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
}

function makeRect(w: number): DOMRect {
    return { width: w, height: 600, top: 0, left: 0, bottom: 600, right: w, x: 0, y: 0, toJSON: () => ({}) }
}

/** 渲染并把面板几何替身设为「按 flexGrow 实时换算」（容器 1200 宽） */
function renderAnimated() {
    const ref = createRef<ResizablePanelsHandle>()
    const result = render(
        <ResizablePanels ref={ref} label="主分栏">
            <ResizablePanel
                id="sidebar"
                label="侧边栏"
                defaultSize={400}
                minSize={200}
                maxSize={480}
                collapsible
                anchor="start"
                pinWidth={400}
            >
                <div data-testid="sidebar-body">侧栏内容</div>
            </ResizablePanel>
            <ResizablePanel id="content" label="内容区" defaultSize={800} minSize={360}>
                <div data-testid="content-body">正文内容</div>
            </ResizablePanel>
        </ResizablePanels>,
    )
    const panelA = result.container.querySelector('#sidebar') as HTMLElement
    const panelB = result.container.querySelector('#content') as HTMLElement
    const widthOf = (el: HTMLElement) => Number.parseFloat(el.style.flexGrow || '0')
    vi.spyOn(panelA, 'getBoundingClientRect').mockImplementation(() => makeRect(widthOf(panelA)))
    vi.spyOn(panelB, 'getBoundingClientRect').mockImplementation(() => makeRect(widthOf(panelB)))
    act(() => {
        resizeCallback?.([], {} as ResizeObserver)
    })
    return { ...result, ref, panelA, panelB }
}

let clock = 0

/** 逐帧推进 motion 帧管线：每帧 16ms，可累积推进 count 帧 */
async function pumpFrames(count: number, deltaMs = 1000 / 60) {
    for (let i = 0; i < count; i++) {
        clock += deltaMs
        await act(async () => {
            processFrame(clock)
        })
    }
}

/** 条件等待：逐帧推进直到 done() 为真（上限内不成立即失败，避免赌固定帧数） */
async function pumpUntil(done: () => boolean, maxFrames = 600) {
    for (let i = 0; !done() && i < maxFrames; i++) {
        await pumpFrames(1)
    }
    expect(done()).toBe(true)
}

beforeEach(() => {
    resizeCallback = null
    clock = 0
    MotionGlobalConfig.useManualTiming = true
    vi.stubGlobal('ResizeObserver', ResizeObserverStub)
})

afterAll(() => {
    MotionGlobalConfig.useManualTiming = false
})

afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
})

describe('ResizablePanels 动画期内容锁宽（贴左不挤窄）', () => {
    it('命令式收起：动画进行中内容锁在收起前宽度（400px），面板收窄只裁剪不挤压，内容随收窄淡出', async () => {
        const { ref, panelA } = renderAnimated()
        const lockWidth = () => panelA.style.getPropertyValue('--panel-lock-width')
        const content = panelA.firstElementChild as HTMLElement
        expect(lockWidth()).toBe('')

        act(() => {
            ref.current?.collapse(0)
        })
        // 动画刚启动：锁宽为收起前的 400px，钉宽让位给动画
        expect(lockWidth()).toBe('400px')
        expect(panelA).not.toHaveAttribute('data-pinned')

        await pumpFrames(3)
        // 动画进行中：面板正在收窄（< 400 但 > 0），锁宽仍在
        const midWidth = Number.parseFloat(panelA.style.flexGrow)
        expect(midWidth).toBeGreaterThan(0)
        expect(midWidth).toBeLessThan(400)
        expect(lockWidth()).toBe('400px')

        // 面板收到下限（200）以下后内容淡出，而不是继续被挤窄
        await pumpUntil(() => Number.parseFloat(panelA.style.flexGrow) < 180)
        const opacity = Number.parseFloat(content.style.opacity)
        expect(opacity).toBeGreaterThan(0)
        expect(opacity).toBeLessThan(1)
        expect(lockWidth()).toBe('400px')
    })

    it('命令式展开：动画进行中内容锁在目标宽度，落定后锁释放且面板回到钉宽', async () => {
        const { ref, panelA } = renderAnimated()
        const lockWidth = () => panelA.style.getPropertyValue('--panel-lock-width')
        const widthOf = () => Number.parseFloat(panelA.style.flexGrow)

        act(() => {
            ref.current?.collapse(0)
        })
        await pumpUntil(() => lockWidth() === '')
        expect(panelA).toHaveAttribute('data-collapsed', 'true')
        expect(widthOf()).toBeCloseTo(0, 1)

        act(() => {
            ref.current?.restore(0)
        })
        expect(lockWidth()).toBe('400px')
        expect(panelA).not.toHaveAttribute('data-pinned')

        await pumpFrames(3)
        const midWidth = widthOf()
        expect(midWidth).toBeGreaterThan(0)
        expect(midWidth).toBeLessThan(400)
        expect(lockWidth()).toBe('400px')

        // 泵到落定：锁释放，面板到达目标宽并恢复钉宽
        await pumpUntil(() => lockWidth() === '')
        expect(widthOf()).toBeCloseTo(400, 1)
        expect(panelA).toHaveAttribute('data-pinned', 'true')
    })

    it('拖拽调宽全程不锁宽：内容必须跟手排版', async () => {
        const { panelA } = renderAnimated()
        const handle = screen.getByRole('separator', { name: '侧边栏' })

        // 带显式 timeStamp 的指针事件：jsdom 里连续派发的事件时间戳几乎相同，会被甩动判定当成「0 毫秒甩出 100px」
        const pointer = (type: string, clientX: number, timeStamp: number) => {
            const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, button: 0 })
            Object.defineProperty(ev, 'pointerId', { value: 1 })
            Object.defineProperty(ev, 'pointerType', { value: 'mouse' })
            Object.defineProperty(ev, 'timeStamp', { value: timeStamp })
            fireEvent(handle, ev)
        }

        // 400 → 300，用时 200ms（500px/s，远低于收起所需的甩动速度）
        pointer('pointerdown', 400, 100)
        pointer('pointermove', 300, 300)
        await pumpFrames(2)
        expect(Number.parseFloat(panelA.style.flexGrow)).toBeCloseTo(300, 1)
        expect(panelA.style.getPropertyValue('--panel-lock-width')).toBe('')
        expect(document.querySelector('[data-resizing="true"]')).not.toBeNull()

        pointer('pointerup', 300, 400)
        await pumpFrames(2)
        // 松手落定同样不锁：此刻面板就停在拖后的宽度，锁到拖前宽度会让内容横跳
        expect(panelA.style.getPropertyValue('--panel-lock-width')).toBe('')
        expect(panelA).toHaveAttribute('data-pinned', 'true')
    })
})
