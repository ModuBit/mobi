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

import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'
import en from '@/core/config/i18n/locales/en.json'
import { AWAITING_AUTH_LOADER } from '@/core/utils/sessionStatus'
import { AgentLoadingBubble } from '@/ui/shared/AgentLoadingBubble'

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string) => {
            const labels: Record<string, string> = {
                'chat.runStatus.starting': en.chat.runStatus.starting,
                'chat.runStatus.responding': en.chat.runStatus.responding,
                'chat.runStatus.usingTool': en.chat.runStatus.usingTool,
                'chat.runStatus.stillWaiting': en.chat.runStatus.stillWaiting,
                'chat.tool.waitingForApproval': en.chat.tool.waitingForApproval,
            }
            return labels[key] ?? key
        },
    }),
}))

afterEach(() => {
    cleanup()
    vi.useRealTimers()
})

describe('AgentLoadingBubble', () => {
    it('启动、回复和待确认各有可读状态，审批继承列表的状态色', () => {
        const { container, getByRole, rerender } = render(<AgentLoadingBubble status="inactive" />)
        expect(getByRole('status').textContent).toBe('Starting session…')
        expect(container.querySelector('.pixel-loader')).toBeNull()

        rerender(<AgentLoadingBubble status="outputting" />)
        expect(getByRole('status').textContent).toBe('Responding…')
        expect(container.querySelector('.pixel-loader:not(.pixel-loader-orbit)')).not.toBeNull()

        rerender(<AgentLoadingBubble status="awaiting_auth" lastActivityAt={Date.now() - 130_000} />)
        expect(getByRole('status').textContent).toBe('Needs your confirmation')
        const colorSample = document.createElement('span')
        colorSample.style.color = AWAITING_AUTH_LOADER.color
        const orbit = container.querySelector('.pixel-loader-orbit')!
        expect(orbit).not.toBeNull()
        expect(getComputedStyle(orbit).color).toBe(colorSample.style.color)
    })

    it('计时前进但朗读区域的回复状态不变；无活动来源时不误报', () => {
        vi.useFakeTimers()
        const { getByRole, getByText } = render(
            <AgentLoadingBubble status="outputting" startedAt={Date.now() - 5000} />,
        )
        expect(getByText('5s').getAttribute('aria-hidden')).toBe('true')
        act(() => { vi.advanceTimersByTime(1_000) })
        expect(getByText('6s').getAttribute('aria-hidden')).toBe('true')
        act(() => { vi.advanceTimersByTime(130_000) })
        expect(getByRole('status').textContent).toBe('Responding…')
    })

    it('静默超阈值时提示仍在等待；新活动恢复正常状态', () => {
        vi.useFakeTimers()
        const lastActivityAt = Date.now() - 119_000
        const { container, getByRole, rerender } = render(
            <AgentLoadingBubble status="outputting" lastActivityAt={lastActivityAt} />,
        )
        expect(getByRole('status').textContent).toBe('Responding…')
        act(() => { vi.advanceTimersByTime(1_000) })
        expect(getByRole('status').textContent).toBe('Still waiting for a response…')
        expect(container.querySelector('.pixel-loader-orbit')).not.toBeNull()

        rerender(<AgentLoadingBubble status="outputting" lastActivityAt={Date.now()} />)
        expect(getByRole('status').textContent).toBe('Responding…')
        expect(container.querySelector('.pixel-loader-orbit')).toBeNull()
    })

    it('使用已观测到的工具动作，交接审批时不再显示旧动作', () => {
        const { getByRole, rerender } = render(
            <AgentLoadingBubble status="outputting" toolRunning toolActivity="Reading package.json" />,
        )
        expect(getByRole('status').textContent).toBe('Reading package.json')
        rerender(<AgentLoadingBubble status="awaiting_auth" toolRunning toolActivity="Reading package.json" />)
        expect(getByRole('status').textContent).toBe('Needs your confirmation')
    })

    it('工具执行中的静默不算模型无响应', () => {
        const { container, getByRole } = render(
            <AgentLoadingBubble status="outputting" lastActivityAt={Date.now() - 200_000} toolRunning />,
        )
        expect(getByRole('status').textContent).toBe('Running a tool…')
        expect(container.querySelector('.pixel-loader-orbit')).toBeNull()
    })
})
