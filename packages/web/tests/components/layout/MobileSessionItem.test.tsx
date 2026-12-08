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
 * 移动端会话项的长按手势（触屏上长按一行弹操作菜单）。
 * 容差、吞 click 之类的判定归 useLongPress，这里锁的是会话项把触摸事件接全了：
 * 按住微抖照样算长按、滑出去（在滚动列表）不算、系统接管触摸时撤掉、长按后松手不导航。
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { MobileSessionItem } from '@/features/layout/MobileSessionItem'
import type { Session } from '@/core/data/api/types'

// 震动是浏览器能力，jsdom 没有
vi.mock('@/core/notifications/haptics', () => ({ hapticGesture: vi.fn() }))

beforeEach(() => {
    vi.useFakeTimers()
})
afterEach(() => {
    cleanup()
    vi.useRealTimers()
})

function makeSession(overrides: Partial<Session> = {}): Session {
    return {
        id: 's-1',
        namespace: 'ns',
        seq: 1,
        createdAt: 1,
        updatedAt: 1,
        active: true,
        activeAt: 1,
        metadata: { path: '/tmp/p', host: 'h', name: '会话一' },
        metadataVersion: 1,
        agentState: null,
        agentStateVersion: 1,
        running: false,
        runningAt: 1,
        ...overrides,
    } as Session
}

// jsdom 没有 TouchEvent：造个普通 Event 把 touches 挂上去——React 按属性名从原生事件上取值
const touch = (type: string, el: HTMLElement, x: number) => {
    const event = new Event(type, { bubbles: true, cancelable: true })
    Object.assign(event, { touches: type === 'touchend' || type === 'touchcancel' ? [] : [{ clientX: x, clientY: 100 }] })
    act(() => { el.dispatchEvent(event) })
}

function renderItem() {
    const onLongPress = vi.fn()
    const onClick = vi.fn()
    render(<MobileSessionItem session={makeSession()} active onClick={onClick} onLongPress={onLongPress} />)
    const item = screen.getByText('会话一').closest('[data-glide-row]') as HTMLElement
    return { item, onLongPress, onClick }
}

describe('MobileSessionItem 长按', () => {
    it('按住时手指微抖：照样算长按，弹出操作菜单；松手那一下点击不导航', () => {
        const { item, onLongPress, onClick } = renderItem()

        touch('touchstart', item, 10)
        touch('touchmove', item, 13)
        act(() => { vi.advanceTimersByTime(500) })
        expect(onLongPress).toHaveBeenCalledTimes(1)

        touch('touchend', item, 13)
        fireEvent.click(item)
        expect(onClick).not.toHaveBeenCalled()
    })

    it('滑出去是在滚动列表，不算长按', () => {
        const { item, onLongPress } = renderItem()

        touch('touchstart', item, 10)
        touch('touchmove', item, 40)
        act(() => { vi.advanceTimersByTime(1000) })
        expect(onLongPress).not.toHaveBeenCalled()
    })

    it('系统接管这次触摸（不再有 touchend）：撤掉长按', () => {
        const { item, onLongPress } = renderItem()

        touch('touchstart', item, 10)
        touch('touchcancel', item, 10)
        act(() => { vi.advanceTimersByTime(1000) })
        expect(onLongPress).not.toHaveBeenCalled()
    })
})
