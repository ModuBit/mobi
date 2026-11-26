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

import { afterEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Switch } from '@/ui/shadcn/switch/switch'

afterEach(cleanup)

// 拇指尺寸、行程与勾号可见性由浏览器验证；这里仅锁定开关行为和可访问状态。
describe('Switch', () => {
    it('受控开关请求切换，只有传入值更新才改变状态，且可访问名保持不变', () => {
        const onCheckedChange = vi.fn()
        const { rerender } = render(<Switch label="通知" checked={false} onCheckedChange={onCheckedChange} />)
        const control = screen.getByRole('switch', { name: '通知' })
        fireEvent.click(control)
        expect(onCheckedChange.mock.calls).toEqual([[true]])
        expect(control).not.toBeChecked()

        rerender(<Switch label="通知" checked onCheckedChange={onCheckedChange} />)
        expect(control).toBeChecked()
        expect(control).toHaveAccessibleName('通知')

        fireEvent.click(control)
        expect(onCheckedChange.mock.calls).toEqual([[true], [false]])
        rerender(<Switch label="通知" checked={false} onCheckedChange={onCheckedChange} />)
        expect(control).not.toBeChecked()
    })

    it('未受控开关每次切换只上报一次新状态，disabled 不上报', () => {
        const onCheckedChange = vi.fn()
        const { rerender } = render(<Switch label="通知" onCheckedChange={onCheckedChange} />)
        const control = screen.getByRole('switch', { name: '通知' })
        fireEvent.click(control)
        expect(onCheckedChange.mock.calls).toEqual([[true]])
        expect(control).toBeChecked()

        rerender(<Switch label="通知" disabled onCheckedChange={onCheckedChange} />)
        fireEvent.click(control)
        expect(onCheckedChange).toHaveBeenCalledOnce()
        expect(control).toBeChecked()
    })
})
