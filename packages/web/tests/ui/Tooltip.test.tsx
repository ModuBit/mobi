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
 * 自管 Tooltip 的受控契约（真实 Radix，不 mock）：打开只认 `open` 入参，Radix Trigger 由 hover / 焦点
 * 发起的打开请求一律忽略，关闭请求转交消费方。
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { Tooltip } from '@/ui/base/interactive/tooltip/Tooltip'

// vitest 未开 globals：渲染型测试必须显式 cleanup
afterEach(cleanup)

describe('Tooltip × Radix 内建的打开请求', () => {
    beforeEach(() => {
        vi.useFakeTimers()
    })

    afterEach(() => {
        vi.useRealTimers()
    })

    it('消费方已经打开之后 Radix 的打开请求才晚到：不得变成一次关闭请求', () => {
        const onOpenChange = vi.fn()
        const ui = (open: boolean) => (
            <Tooltip content="tip" open={open} onOpenChange={onOpenChange}>
                <button type="button">btn</button>
            </Tooltip>
        )
        const { rerender } = render(ui(false))

        // 指针挪动：Radix Trigger 内建的「延迟打开」上膛，闭包里的 open 还是 false
        fireEvent.pointerMove(screen.getByRole('button'), { pointerType: 'mouse' })
        // 消费方自己把提示打开了（AppTooltip 的 hover 计时器先响并提交）
        rerender(ui(true))
        expect(document.querySelector('[role="tooltip"]')).toBeInTheDocument()

        // Radix 那一枚这时才响
        act(() => { vi.advanceTimersByTime(10) })

        expect(onOpenChange).not.toHaveBeenCalledWith(false)
        expect(document.querySelector('[role="tooltip"]')).toBeInTheDocument()
    })

    it('别的提示打开时的互斥广播，照常转交为关闭请求', async () => {
        const onCloseA = vi.fn()
        render(
            <>
                <Tooltip content="tip-a" open onOpenChange={onCloseA}>
                    <button type="button">a</button>
                </Tooltip>
                <Tooltip content="tip-b" open={false}>
                    <button type="button">b</button>
                </Tooltip>
            </>,
        )

        // 键盘焦点落到 b 上：Radix 自己报一次打开（被忽略）并广播互斥
        fireEvent.focusIn(screen.getByRole('button', { name: 'b' }))
        await act(async () => {})

        expect(onCloseA).toHaveBeenCalledWith(false)
    })
})
