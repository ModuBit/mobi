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
import type { AnimationPlaybackControls, MotionValue } from 'motion/react'
import {
    ResizablePanel,
    ResizablePanels,
    type ResizablePanelsHandle,
    type ResizablePanelsProps,
} from '@/ui/shadcn/resizable-panels/resizable-panels'
import { dispatchPointer, mockPanelRects, stubResizableObserver } from '../../helpers/resizablePanels'

/**
 * 记录组件经 motion 公共 animate() 启动动画时传入的目标（MotionValue）。纯透传、不改动画行为——
 * 卸载用例需要拿到组件内部的 MotionValue，才能在其上挂保活监听
 */
const animatedTargets = vi.hoisted(() => [] as unknown[])
vi.mock('motion/react', async (importOriginal) => {
    const actual = await importOriginal<typeof import('motion/react')>()
    const start = actual.animate as unknown as (...args: unknown[]) => AnimationPlaybackControls
    return {
        ...actual,
        animate: (...args: unknown[]) => {
            animatedTargets.push(args[0])
            return start(...args)
        },
    }
})

/**
 * 动画期契约（不 mock reduced-motion）：验证真实弹簧动画进行中，锁宽确实让内容「贴左不挤窄」。
 * jsdom 没有帧循环，这里用 motion 官方的手动泵帧入口（useManualTiming + processFrame）逐帧推进时间。
 */

const observer = stubResizableObserver()

/** 渲染并把面板几何替身设为「按 flexGrow 实时换算」（容器 1200 宽） */
function renderAnimated(props: Partial<ResizablePanelsProps> = {}) {
    const ref = createRef<ResizablePanelsHandle>()
    const result = render(
        <ResizablePanels ref={ref} label="主分栏" {...props}>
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
    mockPanelRects(panelA, panelB, 400, 800).useLiveFlex()
    observer.fire()
    return { ...result, ref, panelA, panelB }
}

// 单调递增时钟：motion 内部帧管线全局记录上次时间戳，跨用例重置回 0 会导致新动画 delta<=0 或延迟起跑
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
    MotionGlobalConfig.useManualTiming = true
    animatedTargets.length = 0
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

        // 400 → 300，用时 200ms（500px/s，远低于收起所需的甩动速度）
        dispatchPointer(handle, 'pointerdown', 400, 100)
        dispatchPointer(handle, 'pointermove', 300, 300)
        await pumpFrames(2)
        expect(Number.parseFloat(panelA.style.flexGrow)).toBeCloseTo(300, 1)
        expect(panelA.style.getPropertyValue('--panel-lock-width')).toBe('')
        expect(document.querySelector('[data-resizing="true"]')).not.toBeNull()

        dispatchPointer(handle, 'pointerup', 300, 400)
        await pumpFrames(2)
        // 松手落定同样不锁：此刻面板就停在拖后的宽度，锁到拖前宽度会让内容横跳
        expect(panelA.style.getPropertyValue('--panel-lock-width')).toBe('')
        expect(panelA).toHaveAttribute('data-pinned', 'true')
    })

    it('展开动画中途被按键 Home 打断：立刻清除旧动画遗留的 --panel-lock-width', async () => {
        const { ref, panelA } = renderAnimated()
        const lockWidth = () => panelA.style.getPropertyValue('--panel-lock-width')
        const handle = screen.getByRole('separator', { name: '侧边栏' })

        // 先完全收起
        act(() => {
            ref.current?.collapse(0)
        })
        await pumpUntil(() => lockWidth() === '')

        // 展开到 400px（中途锁宽 400px）
        act(() => {
            ref.current?.restore(0)
        })
        await pumpFrames(3)
        expect(lockWidth()).toBe('400px')

        // 动画中途按 Home 跳到 200px：不应残留上次展开的 400px 锁宽
        fireEvent.keyDown(handle, { key: 'Home' })
        expect(lockWidth()).toBe('')
        await pumpUntil(() => Math.abs(Number.parseFloat(panelA.style.flexGrow) - 200) < 0.5)
        expect(lockWidth()).toBe('')
    })

    /** 先收起再展开，停在展开动画后段（面板已过 300px、尚未到 400px，锁宽 400px）——太早截停的话向左一拖就越过收起线 */
    async function pauseMidRestore() {
        const { ref, panelA } = renderAnimated()
        const lockWidth = () => panelA.style.getPropertyValue('--panel-lock-width')
        const widthOf = () => Number.parseFloat(panelA.style.flexGrow)
        act(() => {
            ref.current?.collapse(0)
        })
        await pumpUntil(() => lockWidth() === '')
        act(() => {
            ref.current?.restore(0)
        })
        await pumpUntil(() => widthOf() > 300 && widthOf() < 400)
        expect(lockWidth()).toBe('400px')
        return { panelA, lockWidth, caught: widthOf() }
    }

    it('展开动画中途按住分隔线并拖动：拖动一开始（data-resizing 同刻）锁宽清除，面板从截停处跟手', async () => {
        const { panelA, lockWidth, caught } = await pauseMidRestore()
        const handle = screen.getByRole('separator', { name: '侧边栏' })

        // 按下未移动：动画被截停，锁宽保留
        dispatchPointer(handle, 'pointerdown', 400, 100)
        expect(lockWidth()).toBe('400px')

        // 首次移动：锁宽立刻清除，内容从此跟随面板宽，而不是等落定再突跳
        dispatchPointer(handle, 'pointermove', 340, 200)
        expect(lockWidth()).toBe('')
        expect(document.querySelector('[data-resizing="true"]')).not.toBeNull()
        await pumpFrames(2)
        expect(Number.parseFloat(panelA.style.flexGrow)).toBeCloseTo(caught - 60, 1)
        expect(lockWidth()).toBe('')
    })

    it('展开动画中途单击分隔线（按下即松开）：锁宽保留到落定才统一释放，不闪一帧挤窄的内容', async () => {
        const { panelA, lockWidth, caught } = await pauseMidRestore()
        const handle = screen.getByRole('separator', { name: '侧边栏' })

        dispatchPointer(handle, 'pointerdown', 400, 100)
        expect(lockWidth()).toBe('400px')
        dispatchPointer(handle, 'pointerup', 400, 150)
        // 松手即落定：锁宽释放、钉宽接管
        expect(lockWidth()).toBe('')
        expect(panelA).toHaveAttribute('data-pinned', 'true')
        expect(caught).toBeLessThan(400)
    })

    it('展开动画中途双击分隔线重置：旧动画的锁宽随新交互立即让位', async () => {
        const { lockWidth } = await pauseMidRestore()
        fireEvent.doubleClick(screen.getByRole('separator', { name: '侧边栏' }))
        expect(lockWidth()).toBe('')
    })

    it('弹簧动画进行中卸载组件：停止在途动画，不再触发已卸载后的 onLayoutChange', async () => {
        const onLayoutChange = vi.fn()
        const { ref, panelA, unmount } = renderAnimated({ onLayoutChange })
        await pumpFrames(2)

        act(() => {
            ref.current?.collapse(0)
        })
        await pumpFrames(3)
        const midWidth = Number.parseFloat(panelA.style.flexGrow)
        expect(midWidth).toBeGreaterThan(0)
        expect(midWidth).toBeLessThan(400)
        expect(onLayoutChange).not.toHaveBeenCalled()

        // 弹簧未落定时卸载。
        // motion-dom 的隐式行为：一个 MotionValue 的最后一个 change 监听退订后，下一帧自动停掉该值上的动画；组件自己的
        // 监听恰好随卸载退订——只靠它，动画「碰巧」停在卸载这一刻，组件漏收尾的缺陷会被掩盖。
        // 这里替测试保活一个监听来抵消隐式停动画，让「卸载后动画还跑不跑」只取决于组件自己的收尾
        const keepAlive = () => {}
        animatedTargets.forEach(target => (target as MotionValue).on('change', keepAlive))

        unmount()
        // 推进足够多帧：已停止的动画不应再触发 commit / onLayoutChange
        await pumpFrames(300)
        expect(onLayoutChange).not.toHaveBeenCalled()
    })

    it('拖拽触发追赶弹簧后，回到起点附近按 Escape：彻底停止追赶弹簧，面板停在起点不再漂移', async () => {
        const { panelA } = renderAnimated()
        const handle = screen.getByRole('separator', { name: '侧边栏' })

        dispatchPointer(handle, 'pointerdown', 400, 100)
        // 拖过 100px 收起线启动 moveBoundary 追赶弹簧（catching=true）
        dispatchPointer(handle, 'pointermove', 60, 200)
        // 立刻拖回起点 400（此时仍在追赶、且 a.get() 尚未偏离起点超过 0.01）
        dispatchPointer(handle, 'pointermove', 400, 210)
        // 再拖到 60 启动朝 0 运动的追赶弹簧，立即按 Escape（此时 a.get() 距起点 400 仍 < 0.01）
        dispatchPointer(handle, 'pointermove', 60, 215)
        fireEvent.keyDown(handle, { key: 'Escape' })

        // 推进多帧：若旧追赶弹簧未停，panelA 会被拉向 0；停止后恒保持 400
        await pumpFrames(20)
        expect(Number.parseFloat(panelA.style.flexGrow)).toBeCloseTo(400, 1)
    })

    it('拖拽触发追赶弹簧后被取消（pointercancel）：回位时追赶弹簧一并停止，面板停在起点不再漂移', async () => {
        const { panelA } = renderAnimated()
        const handle = screen.getByRole('separator', { name: '侧边栏' })

        dispatchPointer(handle, 'pointerdown', 400, 100)
        // 越过收起线启动追赶弹簧；弹簧尚未推进（面板仍为 400）时立即取消——此时回位无位移、同步落定
        dispatchPointer(handle, 'pointermove', 60, 200)
        dispatchPointer(handle, 'pointercancel', 60, 210)

        // 推进多帧：若追赶弹簧未随回位停下，面板会被拉向 0
        await pumpFrames(20)
        expect(Number.parseFloat(panelA.style.flexGrow)).toBeCloseTo(400, 1)
    })

    it('换边占满（对侧已收起时收起本栏）：两栏内容都锁在占满宽，动画期间只裁剪淡出 / 淡入、不随面板宽度重排', async () => {
        const ref = createRef<ResizablePanelsHandle>()
        render(
            <ResizablePanels ref={ref} label="换边分栏">
                <ResizablePanel id="left" label="左栏" defaultSize={600} minSize={360} collapsible anchor="start">
                    <div data-testid="left-body">左栏内容</div>
                </ResizablePanel>
                <ResizablePanel id="right" label="右栏" defaultSize={600} minSize={240} collapsible>
                    <div data-testid="right-body">右栏内容</div>
                </ResizablePanel>
            </ResizablePanels>,
        )
        const left = document.querySelector('#left') as HTMLElement
        const right = document.querySelector('#right') as HTMLElement
        mockPanelRects(left, right, 600, 600).useLiveFlex()
        observer.fire()
        const lockOf = (pane: HTMLElement) => pane.style.getPropertyValue('--panel-lock-width')
        const widthOf = (pane: HTMLElement) => Number.parseFloat(pane.style.flexGrow)

        // 先收起右栏：左栏占满 1200（收起动画落定的标志是右栏上的锁宽被释放）
        act(() => {
            ref.current?.collapse(1)
        })
        expect(lockOf(right)).toBe('600px')
        await pumpUntil(() => lockOf(right) === '')
        expect(widthOf(left)).toBeCloseTo(1200, 1)

        // 换边：收起左栏，右栏随之展开。右栏此刻是 0 宽，若不按占满宽上锁，内容会在变宽过程中逐帧重排
        act(() => {
            ref.current?.collapse(0)
        })
        expect(lockOf(left)).toBe('1200px')
        expect(lockOf(right)).toBe('1200px')

        await pumpFrames(3)
        expect(widthOf(left)).toBeGreaterThan(0)
        expect(widthOf(left)).toBeLessThan(1200)
        expect(widthOf(right)).toBeGreaterThan(0)
        expect(widthOf(right)).toBeLessThan(1200)
        expect(lockOf(left)).toBe('1200px')
        expect(lockOf(right)).toBe('1200px')

        await pumpUntil(() => lockOf(left) === '' && lockOf(right) === '')
        expect(widthOf(left)).toBeCloseTo(0, 1)
        expect(widthOf(right)).toBeCloseTo(1200, 1)
        expect(left).toHaveAttribute('data-collapsed', 'true')
        expect(right).not.toHaveAttribute('data-collapsed')
    })
})
