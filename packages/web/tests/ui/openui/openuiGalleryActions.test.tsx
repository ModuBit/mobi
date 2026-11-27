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

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { afterEach, expect, it } from 'vitest'
import OpenUIGallery from '@/app/dev/OpenUIGallery'
import { useOpenUIActionStore } from '@/ui/openui/actionStore'

// 懒模块的首次转换不属于动作验收，预热后仍通过实际会话围栏挂载。
await import('@/ui/openui/OpenUIRenderer')

afterEach(() => {
    cleanup()
    useOpenUIActionStore.getState().clearAll()
})

const liveExample = () => within(screen.getByRole('region', { name: 'OpenUI 实际渲染' }))
const receipt = () => within(screen.getByRole('region', { name: '操作回执' }))

it('检阅台的普通操作可连续点击，不用手动结算', async () => {
    render(<OpenUIGallery />)
    const save = await liveExample().findByRole('button', { name: '保存' })
    fireEvent.click(save)
    expect(receipt().getByRole('status')).toHaveTextContent('保存配置')
    expect(receipt().queryByRole('button', { name: '模拟完成' })).not.toBeInTheDocument()
    fireEvent.click(liveExample().getByRole('button', { name: '预览' }))
    expect(receipt().getByRole('status')).toHaveTextContent('预览配置')
    fireEvent.click(save)
    expect(receipt().getByRole('status')).toHaveTextContent('保存配置')
})

it('切样例会结束未结算的模拟动作，切回来可以重试', async () => {
    render(<OpenUIGallery />)
    const complete = screen.getByRole('tab', { name: '完整消息' })
    fireEvent.click(complete)
    const name = await liveExample().findByRole('textbox')
    fireEvent.change(name, { target: { value: '测试配置' } })
    fireEvent.click(liveExample().getByRole('button', { name: '保存' }))
    expect(await liveExample().findByRole('button', { name: '保存中…' })).toBeInTheDocument()
    expect(receipt().getByRole('button', { name: '模拟完成' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: '表单与选择' }))
    expect(screen.queryByRole('region', { name: '操作回执' })).not.toBeInTheDocument()
    fireEvent.click(complete)
    const retry = await liveExample().findByRole('button', { name: '重试保存' })
    fireEvent.change(liveExample().getByRole('textbox'), { target: { value: '再次测试' } })
    fireEvent.click(retry)
    fireEvent.click(receipt().getByRole('button', { name: '模拟完成' }))
    expect(await liveExample().findByText('已保存 ✓')).toBeInTheDocument()
})
