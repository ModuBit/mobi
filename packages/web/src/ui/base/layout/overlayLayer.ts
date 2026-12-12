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

import { useLayoutEffect, useRef } from 'react'
import { Z_OVERLAY } from '@/core/config/theme/cssVars'

/**
 * 弹层层号：**后领的更大 = 后打开的压在先打开的上面**（不分桌面 / 移动、组件来源）。
 *
 * antd 弹层 z 从 1000 起、shadcn 系弹层整体高过它（基线 = cssVars.ts 的 --mobi-z-overlay
 * 1080，D6）。但各用固定层号会互相盖：移动端操作菜单（antd Drawer，1000）压在父菜单
 * （BottomSheet，1080）下面；桌面上旧对话框的面板（1081）也会压在新对话框的遮罩（1080）上面。
 * 可能叠开的浮层从这里领号：谁后打开谁在上，与来源无关。
 *
 * **号在打开时领，不在挂载时领**：常驻挂载、按 `open` 开合的 antd Drawer / Modal 若在挂载时
 * 领号，关掉再开会继续用旧号，被后打开的浮层压住（真机：菜单关掉再开，里面的操作菜单又跑到
 * 后面）。BottomSheet 的 Sheet 只在 open 时挂载，天然是「打开时领号」。
 *
 * 导航 sheet 是例外：它的锚定菜单和对话框都在其上，不与一般弹层争号。Toast 和审批保留
 * 通知优先级，由主题变量在当前最高主体之上表达。同一普通弹层占两个号（背板 / 主体）。
 */

/** 一个浮层占两个号：基准 = 背板，基准 + 1 = 主体（见 BottomSheet 的 --sheet-z / --sheet-z-top） */
const STEP = 2
/** 与 --mobi-z-overlay 同源（shadcn 弹层整体高于 antd 的 1000 起）——同一个数只能有一处字面量 */
const LAYER_BASE = Z_OVERLAY

let seq = 0
/** 当前**开着**的浮层数：归零后进入静默期才把号收回（见 IDLE_RESET_MS） */
let live = 0
/** 最后一个浮层释放的时刻（当前一层都没开时的计时起点）；此刻新领号就作废归零 */
let idleSince: number | null = null

/**
 * 归零前的静默期（ms）：**关掉的浮层还在播离场动画时不许归零**——antd 侧按 `open` 释放
 * （组件不卸载，只是不可见），此刻归零会让紧接着打开的浮层领到与它相同的号，而它自己的
 * z 是基准 + 1（主体），于是「正在滑出的旧浮层」压在新浮层之上。等一段无人领号的静默期
 * 再归零：离场动画最长也就几百毫秒，用户真停手了才收号。
 */
const IDLE_RESET_MS = 600

/** 领弹层的基准号，主体用基准 + 1；整轮关闭并静默后才复用号段。 */
export function nextOverlayLayer(): number {
    if (idleSince !== null && Date.now() - idleSince >= IDLE_RESET_MS) seq = 0
    idleSince = null
    return LAYER_BASE + ++seq * STEP
}

/**
 * 记一个「开着的浮层」直到关闭 / 卸载，返回释放函数。
 *
 * **全部关掉后层号归零**：号只用来排序「此刻还在屏幕上的这几层」，不必长期累加。
 * 只在提交时向 CSS 投影本轮最高的主体层号；离场期间不降级、下一轮领号重算。
 *
 * 计数挂在 **effect** 上而不是渲染期：StrictMode 会把 effect 跑两遍（挂载→清理→挂载），
 * 以 effect 为准才数得准；渲染期领号、effect 期计数，两侧各自幂等。离场窗口内不归零
 * （见 IDLE_RESET_MS），StrictMode 那对「挂载→清理→挂载」也就不会把号收回去重发。
 */
export function retainOverlayLayer(): () => void {
    live += 1
    idleSince = null
    // 在布局 effect 中、首帧绘制前同步；关闭动画仍用旧层号，保留到下一轮。
    document.documentElement.style.setProperty('--mobi-z-overlay-top', String(LAYER_BASE + seq * STEP + 1))
    return () => {
        live = Math.max(0, live - 1)
        if (live === 0) idleSince = Date.now()
    }
}

/**
 * 按 `open` 领号的弹层基准 z：双层结构以此为遮罩层号，面板用基准 + 1。
 *
 * 关闭期间返回 undefined；每次打开重新领——见文件头「号在打开时领」。用 ref 在渲染期赋值
 * 而不是 useEffect：`open` 翻转的那一帧就得带上正确层号，晚一帧会在底下的浮层后面闪一下。
 */
export function useOpenOverlayLayer(open: boolean): number | undefined {
    const layer = useRef<number | undefined>(undefined)
    const wasOpen = useRef(false)
    if (open && !wasOpen.current) {
        wasOpen.current = true
        layer.current = nextOverlayLayer()
    } else if (!open && wasOpen.current) {
        wasOpen.current = false
    }
    useLayoutEffect(() => (open ? retainOverlayLayer() : undefined), [open])
    return open ? layer.current : undefined
}

/** @internal 测试专用：重置模块级发号状态（生产代码不要调用） */
export function __resetOverlayLayerForTest(): void {
    seq = 0
    live = 0
    idleSince = null
    document.documentElement.style.removeProperty('--mobi-z-overlay-top')
}
