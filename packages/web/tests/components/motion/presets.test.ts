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

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { MotionGlobalConfig, animate, motionValue, processFrame } from 'motion/react'
import { spring } from '@/ui/base/motion/presets'

/**
 * 弹簧轨迹对照用手动泵帧（motion 官方入口 useManualTiming + processFrame）：每帧 16ms。
 * 时钟单调递增——motion 帧管线全局记着上一帧时间戳，跨用例归零会让新动画起跑异常
 */
beforeAll(() => {
    MotionGlobalConfig.useManualTiming = true
})
afterAll(() => {
    MotionGlobalConfig.useManualTiming = false
})
let clock = 0
/** 推进一帧（16ms），返回推进后的帧时间戳 */
function step() {
    clock += 16
    processFrame(clock)
    return clock
}

describe('motion spring 预设', () => {
    it('spring.ui：状态切换默认档，无 overshoot', () => {
        expect(spring.ui).toEqual({ type: 'spring', duration: 0.35, bounce: 0 })
    })
    it('spring.momentum：拖拽释放沉降档', () => {
        expect(spring.momentum).toEqual({ type: 'spring', duration: 0.3, bounce: 0 })
    })
    it('spring.gentle：大面积元素档', () => {
        expect(spring.gentle).toEqual({ type: 'spring', duration: 0.5, bounce: 0 })
    })
    it('时长定义的预设不得携带 damping/stiffness/mass——会覆盖 duration/bounce 并引入绝对阻尼系数陷阱', () => {
        for (const [name, preset] of Object.entries(spring)) {
            // uiFollow 是唯一的例外：它就是要用物理参数定义（见下一组用例）
            if (name === 'uiFollow') continue
            const p = preset as Record<string, unknown>
            expect(p.damping).toBeUndefined()
            expect(p.stiffness).toBeUndefined()
            expect(p.mass).toBeUndefined()
        }
    })
})

/**
 * spring.uiFollow = spring.ui 的「跟手形态」。motion 里用 duration / bounce / visualDuration 定义的弹簧
 * 一律不继承速度（被打断或改目标就零速重新起跑）；追赶移动目标要每个指针事件改一次目标，
 * 零速重启会越拖越慢。跟手形态改用物理参数定义同一条弹簧，换来速度衔接
 */
describe('spring.uiFollow（spring.ui 的跟手形态）', () => {
    it('临界阻尼、只用物理参数定义（不带时长类字段），带停稳判据', () => {
        const follow = spring.uiFollow
        expect(follow.type).toBe('spring')
        expect(follow.duration).toBeUndefined()
        expect(follow.bounce).toBeUndefined()
        expect(follow.visualDuration).toBeUndefined()
        // damping = 2·√stiffness 即临界阻尼（无 overshoot，与 spring.ui 的 bounce 0 同一种手感）
        expect(follow.damping / (2 * Math.sqrt(follow.stiffness))).toBeCloseTo(1, 5)
        expect(follow.restDelta).toBe(0.5)
        expect(follow.restSpeed).toBe(12)
    })

    it.each([200, 400, 678])('零速起跳时与 spring.ui 逐帧同轨迹（位移 %ipx），到位时限相差不超过 1 帧', (distance) => {
        const byUi = motionValue(0)
        const byFollow = motionValue(0)
        let doneUi = 0
        let doneFollow = 0
        animate(byUi, distance, { ...spring.ui, onComplete: () => { doneUi = clock } })
        animate(byFollow, distance, { ...spring.uiFollow, onComplete: () => { doneFollow = clock } })

        // 40 帧 ≈ 0.67 秒，两个动画都早已到位
        for (let frame = 0; frame < 40; frame++) {
            step()
            // spring.ui 到点（0.35 秒）直接落到终点，最后不到 1px 的尾巴不算轨迹差异
            expect(Math.abs(byUi.get() - byFollow.get())).toBeLessThan(0.75)
        }
        expect(byUi.get()).toBe(distance)
        expect(byFollow.get()).toBe(distance)
        expect(Math.abs(doneFollow - doneUi)).toBeLessThanOrEqual(16)
    })

    it('带着当前速度继续走；spring.ui 则无视速度零速起跑', () => {
        // 面板正以约 1900px/s 冲向 0（位移 30px / 16ms）
        const moving = (transition: object) => {
            const value = motionValue(300)
            value.setWithVelocity(330, 300, 16)
            animate(value, 0, transition)
            step()
            return 300 - value.get()
        }
        // 临界阻尼弹簧带初速度的闭式解：x(t) = 终点 − e^(−ωt)·(距离 + (ω·距离 − 速度)·t)，ω 取每毫秒 0.026381
        const OMEGA = 26.381181 / 1000
        const firstFrame = (speed: number) => 300 - Math.exp(-OMEGA * 16) * (300 + (OMEGA * 300 - speed) * 16)
        // 跟手形态：第一帧就吃进速度，约为零速起跳的两倍
        expect(moving(spring.uiFollow)).toBeCloseTo(firstFrame(1.875), 1)
        // 时长定义的 spring.ui：速度被丢弃，仍是零速起跳的第一帧
        expect(moving(spring.ui)).toBeCloseTo(firstFrame(0), 1)
    })
})
