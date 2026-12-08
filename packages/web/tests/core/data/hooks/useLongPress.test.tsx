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

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup, act } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { useLongPress } from '@/core/data/hooks/useLongPress'

// 震动是浏览器能力，jsdom 没有：只关心「长按生效时叫了一次」
const hapticGesture = vi.fn()
vi.mock('@/core/notifications/haptics', () => ({ hapticGesture: (...args: unknown[]) => hapticGesture(...args) }))

beforeEach(() => {
    vi.useFakeTimers()
    hapticGesture.mockClear()
})
afterEach(() => {
    cleanup()
    vi.useRealTimers()
})

// jsdom 没有 TouchEvent：造个普通 Event 把 touches 挂上去——React 按属性名从原生事件上取值
const touch = (type: string, el: HTMLElement, x: number) => {
    const event = new Event(type, { bubbles: true, cancelable: true })
    Object.assign(event, { touches: type === 'touchend' || type === 'touchcancel' ? [] : [{ clientX: x, clientY: 100 }] })
    act(() => { el.dispatchEvent(event) })
}

function Harness({ onLongPress, slop }: { onLongPress: () => void; slop?: number }) {
    const longPress = useLongPress(onLongPress, { slop })
    return (
        <div
            data-testid="target"
            onTouchStart={longPress.onTouchStart}
            onTouchEnd={longPress.onTouchEnd}
            onTouchMove={longPress.onTouchMove}
            onTouchCancel={longPress.onTouchCancel}
            onClick={longPress.withClickGuard(() => screen.getByTestId('log').setAttribute('data-clicked', ''))}
        >
            <span data-testid="log" />
        </div>
    )
}

describe('useLongPress', () => {
    it('按满时长才算长按：到期回调并震一下；没到期就抬起不触发', () => {
        const onLongPress = vi.fn()
        render(<Harness onLongPress={onLongPress} />)
        const target = screen.getByTestId('target')

        touch('touchstart', target, 10)
        act(() => { vi.advanceTimersByTime(499) })
        expect(onLongPress).not.toHaveBeenCalled()
        touch('touchend', target, 10)
        act(() => { vi.advanceTimersByTime(1) })
        expect(onLongPress).not.toHaveBeenCalled()

        touch('touchstart', target, 10)
        act(() => { vi.advanceTimersByTime(500) })
        expect(onLongPress).toHaveBeenCalledTimes(1)
        expect(hapticGesture).toHaveBeenCalledTimes(1)
    })

    it('长按命中后松手那一下 click 被吞掉，之后的点击照常', () => {
        const onLongPress = vi.fn()
        render(<Harness onLongPress={onLongPress} />)
        const target = screen.getByTestId('target')

        touch('touchstart', target, 10)
        act(() => { vi.advanceTimersByTime(500) })
        touch('touchend', target, 10)
        act(() => { target.click() })
        expect(screen.getByTestId('log')).not.toHaveAttribute('data-clicked')

        act(() => { target.click() })
        expect(screen.getByTestId('log')).toHaveAttribute('data-clicked')
    })

    it('缺省带位移容差：手指微抖不打断长按，滑出去才是在滑（那一下是在滚动）', () => {
        const onLongPress = vi.fn()
        render(<Harness onLongPress={onLongPress} />)
        const target = screen.getByTestId('target')

        touch('touchstart', target, 10)
        touch('touchmove', target, 13)
        act(() => { vi.advanceTimersByTime(500) })
        expect(onLongPress).toHaveBeenCalledTimes(1)

        // 长按后紧跟的那次 click 被吞：点一下把它消耗掉，免得带进下一段
        touch('touchend', target, 13)
        act(() => { target.click() })
        expect(screen.getByTestId('log')).not.toHaveAttribute('data-clicked')

        touch('touchstart', target, 10)
        touch('touchmove', target, 40)
        act(() => { vi.advanceTimersByTime(1000) })
        expect(onLongPress).toHaveBeenCalledTimes(1)
    })

    it('显式给 0：一动就取消', () => {
        const onLongPress = vi.fn()
        render(<Harness onLongPress={onLongPress} slop={0} />)
        const target = screen.getByTestId('target')

        touch('touchstart', target, 10)
        touch('touchmove', target, 11)
        act(() => { vi.advanceTimersByTime(1000) })
        expect(onLongPress).not.toHaveBeenCalled()
    })

    it('浏览器接管触摸（touchcancel）时撤掉长按', () => {
        const onLongPress = vi.fn()
        render(<Harness onLongPress={onLongPress} />)
        const target = screen.getByTestId('target')

        touch('touchstart', target, 10)
        touch('touchcancel', target, 10)
        act(() => { vi.advanceTimersByTime(1000) })
        expect(onLongPress).not.toHaveBeenCalled()
    })
})
