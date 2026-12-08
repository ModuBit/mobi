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

import { useRef, useCallback, useEffect, type MouseEvent, type TouchEvent } from 'react'
import { hapticGesture } from '@/core/notifications/haptics'

/** 默认长按延迟（ms） */
const DEFAULT_DELAY = 500

/**
 * 缺省位移容差（px）：手指按住时难免微抖，位移没超过它不算「在滑」，长按照样成立。
 * 与原生触摸的滑移阈值同量级——手指滑到能让列表 / 页签条滚起来时，必然已经超过它
 */
export const DEFAULT_LONG_PRESS_SLOP = 8

/** 长按判定的可调参数 */
export interface LongPressOptions {
    /** 触摸持续多久算长按（ms），缺省 500 */
    delay?: number
    /**
     * 位移容差（px）：手指按住时难免微抖，位移没超过它不算「在滑」，长按照样成立。
     * 缺省 DEFAULT_LONG_PRESS_SLOP；传 0 = 一动就取消
     */
    slop?: number
}

/**
 * 长按手势 hook
 *
 * 触摸指定时长后触发回调；手指滑出容差或抬起时取消（移动是否算数见 `slop`）。
 * 长按触发后自动拦截紧随的 click，防止误触（如导航）；长按呼出的是带焦点的浮层（菜单）时，
 * 还要挂上 `onMouseDown`——否则一松手焦点就被挪回按着的元素，浮层因焦点移出而关闭。
 *
 * @example
 * const longPress = useLongPress(() => openMenu(id))
 * <div
 *   onTouchStart={longPress.onTouchStart}
 *   onTouchEnd={longPress.onTouchEnd}
 *   onTouchMove={longPress.onTouchMove}
 *   onTouchCancel={longPress.onTouchCancel}
 *   onMouseDown={longPress.onMouseDown}
 *   onClick={longPress.withClickGuard(() => navigate(id))}
 * />
 */
export function useLongPress(onLongPress: () => void, { delay = DEFAULT_DELAY, slop = DEFAULT_LONG_PRESS_SLOP }: LongPressOptions = {}) {
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    // 长按已触发标记：用于拦截松手后合成的 click
    const triggeredRef = useRef(false)
    // 按下点：判定位移是否仍在容差内
    const originRef = useRef({ x: 0, y: 0 })

    // 卸载时清理定时器，避免内存泄漏
    useEffect(() => () => {
        if (timerRef.current) clearTimeout(timerRef.current)
    }, [])

    const cancel = useCallback(() => {
        if (timerRef.current) {
            clearTimeout(timerRef.current)
            timerRef.current = null
        }
    }, [])

    const onTouchStart = useCallback((event: TouchEvent<HTMLElement>) => {
        triggeredRef.current = false
        cancel()
        const touch = event.touches[0]
        originRef.current = { x: touch?.clientX ?? 0, y: touch?.clientY ?? 0 }
        timerRef.current = setTimeout(() => {
            timerRef.current = null
            triggeredRef.current = true
            // 长按是隐藏手势，屏幕无视觉预兆——震动是「长按已生效」的唯一确认通道
            hapticGesture()
            onLongPress()
        }, delay)
    }, [cancel, delay, onLongPress])

    const onTouchMove = useCallback((event: TouchEvent<HTMLElement>) => {
        if (slop <= 0) {
            cancel()
            return
        }
        const touch = event.touches[0]
        if (!touch || Math.hypot(touch.clientX - originRef.current.x, touch.clientY - originRef.current.y) > slop) cancel()
    }, [cancel, slop])

    /**
     * 包装点击 handler：若长按刚触发，吞掉此次 click
     * 移动端长按松手后浏览器会合成 click，不拦截会导致既弹菜单又触发导航
     */
    const withClickGuard = useCallback((onClick: () => void) => {
        return () => {
            if (triggeredRef.current) {
                triggeredRef.current = false
                return
            }
            onClick()
        }
    }, [])

    /**
     * 长按刚触发时，不让 mousedown 改焦点。
     * 松手后浏览器补发的那串鼠标事件是同一次手势的尾巴（与上面被吞的 click 同源）：其中 mousedown 会让焦点
     * 落到手指按着的元素上（`tabIndex=-1` 也挡不住鼠标聚焦）。长按呼出的是菜单时焦点本来在菜单里，
     * 这一挪出去，菜单就关了——表现为「长按出菜单，一松手菜单没了」。
     * 没有长按生效时原样放行，不影响普通的鼠标交互。
     */
    const onMouseDown = useCallback((event: MouseEvent<HTMLElement>) => {
        if (triggeredRef.current) event.preventDefault()
    }, [])

    return {
        onTouchStart,
        onTouchEnd: cancel,
        onTouchMove,
        // 浏览器接管这次触摸（原生滚动起步等）时不再有 touchend：同样要撤掉长按
        onTouchCancel: cancel,
        onMouseDown,
        withClickGuard,
    }
}
