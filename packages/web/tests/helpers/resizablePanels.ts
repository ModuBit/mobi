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
 * ResizablePanels 的 jsdom 驱动工具：jsdom 没有布局引擎，面板几何靠替身给；
 * motion 把值写进 DOM 要等一帧，读宽度前先刷帧。组件单测与消费它的集成测试共用。
 */

import { act, fireEvent } from '@testing-library/react'
import { vi } from 'vitest'

let resizeCallback: ResizeObserverCallback | null = null

/**
 * 换上可触发的 ResizeObserver 桩：observe 空转，回调由测试按需手动触发。
 * 返回的 fire() 等价于「容器尺寸变了，浏览器派发一次观察回调」（已包 act，状态更新同步落定）
 *
 * 必须在每个用例的 beforeEach 里重新调用：afterEach 的 vi.unstubAllGlobals() 会把全局桩还原成
 * setup.ts 的空实现桩，之后的用例若不重装，组件挂载时注册的是空实现——fire() 触发的是上一个
 * 实例留下的回调，「观察回调驱动了当前实例」的断言会假绿
 */
export function stubResizableObserver(): { fire: () => void } {
    class ResizeObserverStub {
        constructor(callback: ResizeObserverCallback) {
            resizeCallback = callback
        }
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
    }
    resizeCallback = null
    vi.stubGlobal('ResizeObserver', ResizeObserverStub)
    return {
        fire() {
            act(() => {
                resizeCallback?.([], {} as ResizeObserver)
            })
        },
    }
}

function makeRect(width: number): DOMRect {
    return {
        width,
        height: 600,
        top: 0,
        left: 0,
        bottom: 600,
        right: width,
        x: 0,
        y: 0,
        toJSON: () => ({}),
    }
}

/**
 * 面板几何替身：默认返回给定像素宽；useLiveFlex() 之后改为按各自当前 style.flexGrow 实时换算。
 * setWidths(a, b) 用来模拟「窗口尺寸变了」（不触发观察回调，可单独验证回调未到的时序）
 */
export function mockPanelRects(panelA: HTMLElement, panelB: HTMLElement, initialA = 240, initialB = 960) {
    let fixedWidths: [number, number] | null = [initialA, initialB]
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
export async function flushMotionFrame() {
    await act(async () => {
        await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    })
}

/**
 * 把面板几何替身同步成落定后的屏幕：收起的一栏宽 0；单栏占满的那一栏 = 两栏总宽 + 1px
 * （restoreTab=false 的收起态分隔线不占宽，真实浏览器就是这样——被 193a07f0 修过，两处测试共用这一条规则）
 */
export function syncSoloWidths(
    rects: { setWidths: (a: number, b: number) => void },
    panes: [HTMLElement, HTMLElement],
    total: number,
) {
    const [left, right] = panes
    const leftCollapsed = left.hasAttribute('data-collapsed')
    const rightCollapsed = right.hasAttribute('data-collapsed')
    const width = (pane: HTMLElement) => {
        const value = Number.parseFloat(pane.style.flexGrow)
        return Number.isFinite(value) ? value : 0
    }
    rects.setWidths(
        leftCollapsed ? 0 : rightCollapsed ? total + 1 : width(left),
        rightCollapsed ? 0 : leftCollapsed ? total + 1 : width(right),
    )
}

/** 派发带显式 timeStamp 的 PointerEvent。jsdom 的事件时间戳几乎相同，不显式给会被甩动判定当成瞬间猛甩 */
export function dispatchPointer(
    target: HTMLElement,
    type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel' | 'lostpointercapture',
    clientX: number,
    timeStamp: number,
    pointerId = 1,
) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, button: 0 })
    Object.defineProperty(event, 'pointerId', { value: pointerId })
    Object.defineProperty(event, 'pointerType', { value: 'mouse' })
    Object.defineProperty(event, 'timeStamp', { value: timeStamp })
    fireEvent(target, event)
}
