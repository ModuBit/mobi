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

import { createContext, useContext, useLayoutEffect, useMemo, useRef } from 'react'

type ToolDismissReason = 'escape' | 'submit'
type DismissTool = (reason: ToolDismissReason) => void

/** 编辑器留在焦点上时，工具不会收到它的按键；由同一作用域按打开顺序收束。 */
export function useEditingToolScope(retainsFocus: () => boolean) {
    return useMemo(() => {
        const tools = new Set<DismissTool>()
        return {
            retainsFocus,
            register(dismiss: DismissTool) {
                tools.add(dismiss)
                return () => { tools.delete(dismiss) }
            },
            dismissTop() {
                const top = Array.from(tools).at(-1)
                top?.('escape')
                return top !== undefined
            },
            dismissForSubmit() {
                for (const dismiss of Array.from(tools).reverse()) dismiss('submit')
            },
        }
    }, [retainsFocus])
}

export const RetainEditingFocusContext = createContext<ReturnType<typeof useEditingToolScope> | null>(null)

/** 生命周期跟随实际开合，而不是 props 回调身份；重新渲染不能打乱父子浮层顺序。 */
export function useEditingTool(open: boolean, dismiss: DismissTool) {
    const scope = useContext(RetainEditingFocusContext)
    const latest = useRef(dismiss)
    useLayoutEffect(() => { latest.current = dismiss }, [dismiss])
    useLayoutEffect(() => {
        return open ? scope?.register(reason => latest.current(reason)) : undefined
    }, [open, scope])
    return scope?.retainsFocus
}
