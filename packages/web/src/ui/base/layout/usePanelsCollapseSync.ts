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
 * 把「外部受控的收起数组」接到分栏组上，返回值直接作为 ResizablePanels 的 onCollapsedChange。
 *
 * - 属性 collapsed 与分栏组当前呈现的收起态不一致时，只对不一致的下标发命令（收起 collapse(i) / 展开 restore(i)）。
 *   初始态由消费方经面板的 defaultCollapsed 表达，所以首次挂载不发命令。
 * - 分栏组自己落定的收起变化（拖拽越过收起线、键盘）经返回的回调报给消费方，同时记为分栏组的当前状态——
 *   消费方据此写回的属性与之相等，不会回声发命令。
 * - 相邻两栏一收一展同时翻转（换边占满）只发一条收起命令：分栏组收起一栏时对侧面板随之展开，
 *   再对它补一条展开命令反而会把整对都展开。
 * - 两栏全收起没有可呈现的布局：这样的属性变化被忽略，分栏停在原状态，直到给出有效的收起数组。
 */

import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import type { ResizablePanelsHandle } from '@/ui/shadcn/resizable-panels/resizable-panels'

const same = (a: boolean[], b: boolean[]) => a.length === b.length && a.every((value, index) => value === b[index])

export function usePanelsCollapseSync(
    handleRef: RefObject<ResizablePanelsHandle | null>,
    collapsed: boolean[],
    onCollapsedChange: (collapsed: boolean[]) => void,
): (collapsed: boolean[]) => void {
    /** 分栏组当前呈现的收起态：首挂即初始态；桥接发出的命令与分栏组的回报都会更新它 */
    const shown = useRef(collapsed)
    const callbackRef = useRef(onCollapsedChange)
    callbackRef.current = onCollapsedChange

    // 用 layout effect：子组件的命令式句柄先于父级 layout effect 挂好，点击当帧起播、不留一帧空档
    useLayoutEffect(() => {
        const previous = shown.current
        if (same(previous, collapsed) || collapsed.every(Boolean)) return
        shown.current = collapsed
        const handle = handleRef.current
        if (!handle) return
        collapsed.forEach((isCollapsed, index) => {
            if (isCollapsed === previous[index]) return
            // 与相邻面板换边：只收起新收起的那一栏，轮到被展开的那一栏时无事可做
            const swapped = [index - 1, index + 1].some(
                (neighbor) => neighbor >= 0 && neighbor < collapsed.length && collapsed[neighbor] !== previous[neighbor],
            )
            if (swapped && !isCollapsed) return
            if (isCollapsed) handle.collapse(index)
            else handle.restore(index)
        })
    }, [collapsed, handleRef])

    return useCallback(
        (next: boolean[]) => {
            shown.current = next
            callbackRef.current(next)
        },
        [],
    )
}
