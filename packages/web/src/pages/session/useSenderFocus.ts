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
    const focusedTarget = useRef<Element | null>(null)
    const insidePress = useRef<number | null>(null)
    const focusObserver = useRef<MutationObserver | null>(null)
    const frame = useRef(0)

    const reconcile = useCallback(() => {
        if (!enabled) return
        cancelAnimationFrame(frame.current)
        frame.current = requestAnimationFrame(() => {
            // Safari 点按钮不一定交出焦点：需要保住触发器直到松手后的 click 已派发。
            if (insidePress.current !== null) return
            const stillFocused = document.activeElement === focusedTarget.current
            if (!stillFocused) {
                focusObserver.current?.disconnect()
                focusedTarget.current = null
            }
            setFocused(stillFocused)
        })
    }, [enabled])

    useEffect(() => {
        if (!enabled) return
        const startPress = (event: globalThis.PointerEvent) => {
            if (event.isPrimary === false) return
            // 先复位上一轮；Sender 的 React capture 会给本次栏内按压（含 portal）认领。
            insidePress.current = null
            reconcile()
        }
        const endPress = (event: globalThis.PointerEvent) => {
            if (insidePress.current !== event.pointerId) return
            insidePress.current = null
            reconcile()
        }
        const abandonPress = () => {
            insidePress.current = null
            reconcile()
        }
        document.addEventListener('pointerdown', startPress, true)
        window.addEventListener('pointerup', endPress, true)
        window.addEventListener('pointercancel', endPress, true)
        window.addEventListener('blur', abandonPress)
        return () => {
            document.removeEventListener('pointerdown', startPress, true)
            window.removeEventListener('pointerup', endPress, true)
            window.removeEventListener('pointercancel', endPress, true)
            window.removeEventListener('blur', abandonPress)
            cancelAnimationFrame(frame.current)
            insidePress.current = null
            focusObserver.current?.disconnect()
        }
    }, [enabled, reconcile])

    return {
        focused: enabled && focused,
        reconcile,
        focusHandlers: enabled ? {
            onFocusCapture: (event: FocusEvent) => {
                const target = event.target
                focusedTarget.current = target
                setFocused(true)
                focusObserver.current?.disconnect()
                // 卸载焦点节点（如发送切为停止）不一定派发 blur。只观察该节点的祖先链，
                // 不订阅整个聊天树的流式变更；portal 内的焦点也按自己的祖先链跟踪。
                const observer = new MutationObserver(() => {
                    if (document.activeElement !== target) reconcile()
                })
                for (let parent = target.parentNode; parent; parent = parent.parentNode) {
                    observer.observe(parent, { childList: true })
                }
                focusObserver.current = observer
            },
            onBlurCapture: reconcile,
            onPointerDownCapture: (event: PointerEvent) => {
                if (event.isPrimary !== false) insidePress.current = event.pointerId
            },
        } : undefined,
    }
}
