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

import type { Transition } from 'motion/react'

/**
 * 全局 spring 动效预设——唯一来源，数值与 packages/web/DESIGN.md frontmatter 一一对应。
 * 禁止在组件里手写 bounce/duration 字面量；调气质只改这里。
 *
 * 用 motion 的 duration-based spring 参数化 (type: spring, duration, bounce)：
 * duration 为到达目标的感知时长（越短越跟手），bounce 0~1 控制过冲弹性。
 *
 * bounce 统一为 0（无 overshoot，临界阻尼感）：真机体感 overshoot 容易动效过头
 * （产品决策 2026-08-21 去除）。动画可打断：打断后从当前值重新起跑。
 *
 * ⚠️ 用 duration / bounce / visualDuration 定义的弹簧**不继承速度**——motion 的既定行为，
 * 打断或改目标都按零速重新起跑。从静止到固定落点的开合不受影响；但要「追着移动目标跑」或
 * 「带着当前速度继续走」（拖拽越线后的预览收起、拖回弹开、追赶途中松手），零速重启会越拖越慢、
 * 松手瞬间顿一下——这类场景用 spring.uiFollow（spring.ui 的跟手形态，本文件唯一用物理参数定义的档位）。
 *
 * ⚠️ 不要传 damping/stiffness：motion 里 damping 是**绝对阻尼系数**（正常值 ~20+，
 * 与 Apple 的 damping ratio 阻尼比不是一个东西），且只要出现就会覆盖 duration/bounce
 * ——曾误传 damping: 0.8（几乎无阻尼）导致所有 spring 动画多周期长震荡。
 */
export const spring = {
    /** 状态切换、开关、面板开合（默认档） */
    ui: { type: 'spring', duration: 0.35, bounce: 0 } satisfies Transition,
    /**
     * spring.ui 的跟手形态：同一条临界阻尼弹簧，改用物理参数定义，换来速度衔接。
     * 用于追赶移动目标（拖拽越过收起线后的预览收起、拖回的弹开）与追赶途中的松手落定——
     * 零速起跳的轨迹与 spring.ui 逐帧相同，到位时限也一致（presets.test 守着这层等价）。
     * 数值由来：时长档的临界阻尼弹簧，motion 取 ω = u* / duration（u* ≈ 9.233 是 (1 + u)·e^(−u) = 0.001 的解，
     * 即「到 duration 这一刻剩 0.1%」），stiffness = ω²、damping = 2ω；0.35 秒对应 ω ≈ 26.381。
     * 停稳判据「离终点 0.5px 内且速度不超过 12px/s」：零速起跳走到 0.5px 处速度约 11~12px/s，
     * 与 spring.ui「到点即停」只差不到一帧。spring.ui 改时长时这里要同步改
     */
    uiFollow: { type: 'spring', stiffness: 695.9667, damping: 52.7624, restDelta: 0.5, restSpeed: 12 } satisfies Transition,
    /** 拖拽释放后的沉降（Drawer、甩动）——velocity 由调用方透传 */
    momentum: { type: 'spring', duration: 0.3, bounce: 0 } satisfies Transition,
    /** 大面积元素（Modal 级）位移 */
    gentle: { type: 'spring', duration: 0.5, bounce: 0 } satisfies Transition,
    /**
     * 滑移高亮（列表 / 树 / 菜单的统一手感）。
     * 数值即 uiarc `motionTokens.spring.snappy`，按 DESIGN.md「registry 组件动效纪律」
     * 升格到本文件（与 frontmatter 同步、受 presets-consistency 守卫）；这是唯一
     * bounce 非 0 的档位——uiarc 真机调过的滑移手感，不要拿它去套其他场景。
     */
    glide: { type: 'spring', visualDuration: 0.26, bounce: 0.12 } satisfies Transition,
} as const
