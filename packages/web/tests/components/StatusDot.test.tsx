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

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { render } from '@testing-library/react'
import { StatusStateIcon, StatusToolIcon, statusIconStyle } from '@/ui/base/display/toolIcons'
import { STATUS_DOT_COLORS, toStatusDotState } from '@/core/utils/statusColor'
import type { AgentStatus } from '@/ui/pixel-avatar/types'

/** jsdom 把 inline color 规范化为 rgb()，断言时对齐 */
function rgb(hex: string): string {
    const r = parseInt(hex.slice(1, 3), 16)
    const g = parseInt(hex.slice(3, 5), 16)
    const b = parseInt(hex.slice(5, 7), 16)
    return `rgb(${r}, ${g}, ${b})`
}

describe('STATUS_DOT_COLORS', () => {
    it('包含 5 个状态色', () => {
        expect(STATUS_DOT_COLORS.running).toBe('#4dabf7')
        expect(STATUS_DOT_COLORS.awaiting_auth).toBe('#ffa726')
        expect(STATUS_DOT_COLORS.idle).toBe('#66bb6a')
        expect(STATUS_DOT_COLORS.inactive).toBe('#d9d9d9')
        expect(STATUS_DOT_COLORS.error).toBe('#ef5350')
    })
})

describe('toStatusDotState', () => {
    it('映射 session 侧 AgentStatus', () => {
        const cases: [AgentStatus, string][] = [
            ['outputting', 'running'],
            ['awaiting_auth', 'awaiting_auth'],
            ['idle', 'idle'],
            ['inactive', 'inactive'],
        ]
        for (const [input, expected] of cases) {
            expect(toStatusDotState(input)).toBe(expected)
        }
    })

    it('映射工具侧 ToolCallState', () => {
        expect(toStatusDotState('running')).toBe('running')
        expect(toStatusDotState('pending')).toBe('pending')
        expect(toStatusDotState('completed')).toBe('completed')
        expect(toStatusDotState('error')).toBe('error')
    })
})

describe('StatusStateIcon', () => {
    it('running 渲染旋转弧（形状承载，无染色），动画由 CSS 类承载', () => {
        const { container } = render(<StatusStateIcon state="running" />)
        const dot = container.firstChild as HTMLElement
        expect(dot.className).toBe('status-dot-arc')
        expect(dot.style.background).toBe('')
        expect(dot.style.animation).toBe('')
    })

    it('awaiting_auth 渲染橙色 + 微光（无动画，静态橙点醒目即可）', () => {
        const { container } = render(<StatusStateIcon state="awaiting_auth" />)
        const dot = container.firstChild as HTMLElement
        expect(dot.style.background).toBe(rgb('#ffa726'))
        expect(dot.style.animation).toBe('')
        const expected = document.createElement('span').style
        expected.boxShadow = `0 0 6px ${STATUS_DOT_COLORS.awaiting_auth}8c`
        expect(dot.style.boxShadow).toBe(expected.boxShadow)
    })

    it('idle 渲染 sonar 点（默认色实心 + CSS 类承载扩散环）', () => {
        const { container } = render(<StatusStateIcon state="idle" />)
        const dot = container.firstChild as HTMLElement
        expect(dot.className).toBe('status-dot-sonar')
        expect(dot.style.background).toBe('currentcolor')
        expect(dot.style.animation).toBe('')
    })

    it('inactive 灰色 + 无动画', () => {
        const { container } = render(<StatusStateIcon state="inactive" />)
        const dot = container.firstChild as HTMLElement
        expect(dot.style.background).toBe(rgb('#d9d9d9'))
        expect(dot.style.animation).toBe('')
    })

    it('error 红色 + 无动画', () => {
        const { container } = render(<StatusStateIcon state="error" />)
        const dot = container.firstChild as HTMLElement
        expect(dot.style.background).toBe(rgb('#ef5350'))
        expect(dot.style.animation).toBe('')
    })

    it('completed 绿色 + 静态（工具执行成功）', () => {
        const { container } = render(<StatusStateIcon state="completed" />)
        const dot = container.firstChild as HTMLElement
        expect(dot.style.background).toBe(rgb('#66bb6a'))
        expect(dot.style.animation).toBe('')
    })

    it('接受 AgentStatus（outputting 等同 running，同样渲染弧）', () => {
        const { container } = render(<StatusStateIcon state="outputting" />)
        const dot = container.firstChild as HTMLElement
        expect(dot.className).toBe('status-dot-arc')
        expect(dot.style.background).toBe('')
    })
})

describe('statusIconStyle', () => {
    it('running 去色呼吸：无颜色覆盖，仅 icon 呼吸动画', () => {
        const style = statusIconStyle('running')
        expect(style.color).toBeUndefined()
        expect(style.animation).toContain('status-icon-breathe')
    })

    it('静态状态无动画（completed/error）', () => {
        expect(statusIconStyle('completed').animation).toBeUndefined()
        expect(statusIconStyle('error').animation).toBeUndefined()
    })

    it('running 呼吸与文字扫光同源（同一个 --pulse-period，否则拍频）', () => {
        // 图标呼吸与相邻标题的扫光各写死时长（曾 1.1s vs 1.4s）会拍频：明暗节奏一会儿合
        // 一会儿错。三个消费点——变量定义、扫光、呼吸——必须都读同一个变量
        expect(statusIconStyle('running').animation).toContain('var(--pulse-period')

        // 源码是文件路径读法：vitest 下 import.meta.url 是 http 的（vite 服务），只能按包根相对取
        // （web 的测试脚本恒在 packages/web 下跑）
        const variables = readFileSync(join(process.cwd(), 'src/styles/variables.css'), 'utf8')
        const base = readFileSync(join(process.cwd(), 'src/styles/base.css'), 'utf8')
        // 变量有定义：没有定义时 var() 各自回落到字面值，拍频会悄悄回来
        expect(variables).toMatch(/--pulse-period:\s*\d/)
        expect(base).toMatch(/\.shimmer-text \{[\s\S]*?shimmer-sweep var\(--pulse-period/)
    })
})

describe('StatusToolIcon', () => {
    it('running 去色呼吸（默认色 + 动画，蓝色退出主题）：无独立圆点', () => {
        const { container } = render(<StatusToolIcon name="Bash" state="running" />)
        const wrapper = container.firstChild as HTMLElement
        expect(wrapper.style.color).toBe('')
        expect(wrapper.style.animation).toContain('status-icon-breathe')
        // 内部是工具图标（anticon），不再渲染圆点
        expect(wrapper.querySelector('.anticon')).not.toBeNull()
    })

    it('completed 不染色（继承默认色）+ 静态，error 仍红色静态', () => {
        const completed = render(<StatusToolIcon name="Bash" state="completed" />)
        const completedWrapper = completed.container.firstChild as HTMLElement
        expect(completedWrapper.style.color).toBe('')
        expect(completedWrapper.style.animation).toBe('')

        const error = render(<StatusToolIcon name="Bash" state="error" />)
        const errorWrapper = error.container.firstChild as HTMLElement
        expect(errorWrapper.style.color).toBe(rgb('#ef5350'))
        expect(errorWrapper.style.animation).toBe('')
    })
})
