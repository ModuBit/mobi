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

import { useCallback, useEffect, useRef, useState, type FocusEvent, type PointerEvent } from 'react'

/** 用 React 事件归属识别 Sender 的焦点，包含其 portal；不拿键盘是否显示做代理。 */
export function useSenderFocus(enabled: boolean) {
    const [focused, setFocused] = useState(false)
    const focusedTarget = useRef<EventTarget | null>(null)
    const lastInsidePointer = useRef<Event | null>(null)
    const frame = useRef(0)

    const reconcile = useCallback(() => {
        if (!enabled) return
        cancelAnimationFrame(frame.current)
        // 面板可能在 blur 之后归还焦点，等本次交互落定再判。
        frame.current = requestAnimationFrame(() => setFocused(document.activeElement === focusedTarget.current))
    }, [enabled])

    useEffect(() => {
        if (!enabled) return
        // 点在不可聚焦的页面区域时，浏览器不保证再发 focusin；在 React capture
        // 标记事件后再判，不能用 DOM contains 把 portal 中的点击误作外部点击。
        const onPointerDown = (event: globalThis.PointerEvent) => {
            cancelAnimationFrame(frame.current)
            frame.current = requestAnimationFrame(() => {
                if (lastInsidePointer.current !== event) {
                    setFocused(document.activeElement === focusedTarget.current)
                }
            })
        }
        document.addEventListener('pointerdown', onPointerDown, true)
        return () => {
            document.removeEventListener('pointerdown', onPointerDown, true)
            cancelAnimationFrame(frame.current)
        }
    }, [enabled])

    return {
        focused: enabled && focused,
        reconcile,
        focusHandlers: enabled ? {
            onFocusCapture: (event: FocusEvent) => {
                focusedTarget.current = event.target
                setFocused(true)
            },
            onBlurCapture: reconcile,
            onPointerDownCapture: (event: PointerEvent) => { lastInsidePointer.current = event.nativeEvent },
        } : undefined,
    }
}
