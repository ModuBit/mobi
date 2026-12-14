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
 * morph-select 本地修改的行为契约（registry.json localMods 对应）：direction 向上档、
 * description 双行槽（渲染 + 搜索匹配）、iconOnly 收起态、基础开合与选择。
 * jsdom 测不出的（真机验收项，见 .scratch/morph-select-migration/spec.md）：
 * 生长/飞行动效观感、双档主题显色、触屏 tap 直选。
 */

import { describe, it, expect, vi, afterEach } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { render, cleanup, fireEvent, screen } from '@testing-library/react'
import { useState } from 'react'
import { MorphSelect, type MorphSelectItem } from '@/ui/base/interactive/morph-select/MorphSelect'

/** jsdom 无 matchMedia：reduced 恒 false；animate 打桩成立即达（尺寸 spring 不必真跑） */
vi.mock('motion/react', async (importOriginal) => {
    const { motionReactStub } = await import('../../helpers/motionReactStub')
    return motionReactStub(importOriginal)
})

vi.mock('react-i18next', async () => {
    const { i18nKeyStub } = await import('../../helpers/i18nStub')
    return i18nKeyStub()
})

const ITEMS: MorphSelectItem[] = [
    { value: 'default', label: '默认', description: '跟随 CC 设置' },
    { value: 'explanatory', label: '讲解模式', description: '边写边讲' },
    { value: 'concise', label: '简洁模式' },
]

function Harness({ props }: { props?: Partial<Parameters<typeof MorphSelect>[0]> }) {
    const [value, setValue] = useState<string | null>('default')
    return <MorphSelect
        label="输出风格"
        items={ITEMS}
        value={value}
        onValueChange={(v) => setValue(v)}
        {...props}
    />
}

describe('morph-select 基础开合', () => {
    afterEach(cleanup)

    it('收起态渲染选中项 label，点击展开列表', () => {
        render(<Harness />)
        expect(screen.getByRole('combobox')).toHaveTextContent('默认')
        fireEvent.click(screen.getByRole('combobox'))
        expect(screen.getByRole('listbox')).toBeInTheDocument()
        expect(screen.getByRole('option', { name: /简洁模式/ })).toBeInTheDocument()
    })

    it('默认显示展开箭头，可隐藏且不影响键盘开合', () => {
        const { container, rerender } = render(<Harness />)
        const chevron = () => container.querySelector('.lucide-chevron-down')
        expect(chevron()).toBeInTheDocument()

        rerender(<Harness props={{ showChevron: false }} />)
        const trigger = screen.getByRole('combobox', { name: '输出风格' })
        expect(chevron()).not.toBeInTheDocument()
        fireEvent.keyDown(trigger, { key: 'ArrowDown' })
        expect(trigger).toHaveAttribute('aria-expanded', 'true')
        expect(screen.getByRole('listbox')).toBeInTheDocument()
        expect(chevron()).not.toBeInTheDocument()
        fireEvent.keyDown(trigger, { key: 'Escape' })
        expect(trigger).toHaveAttribute('aria-expanded', 'false')
    })

    it('隐藏箭头时，展开的搜索行仍可用关闭按钮收起', () => {
        render(<Harness props={{ showChevron: false, searchable: true }} />)
        const trigger = screen.getByRole('combobox', { name: '输出风格' })
        fireEvent.click(trigger)
        const close = screen.getByRole('button', { name: /common.closeField/ })
        expect(close.querySelector('svg')).toBeInTheDocument()
        fireEvent.click(close)
        expect(trigger).toHaveAttribute('aria-expanded', 'false')
        expect(trigger).toHaveFocus()
    })

    it('点击选项回调 onValueChange 并收起', () => {
        const onValueChange = vi.fn()
        render(<MorphSelect label="输出风格" items={ITEMS} value="default" onValueChange={onValueChange} />)
        fireEvent.click(screen.getByRole('combobox'))
        fireEvent.click(screen.getByRole('option', { name: /讲解模式/ }))
        expect(onValueChange).toHaveBeenCalledWith('explanatory', expect.objectContaining({ value: 'explanatory' }))
        expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    })

    it('Escape 关闭且不改变选中', () => {
        const onValueChange = vi.fn()
        render(<MorphSelect label="输出风格" items={ITEMS} value="default" onValueChange={onValueChange} />)
        fireEvent.click(screen.getByRole('combobox'))
        fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' })
        expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
        expect(onValueChange).not.toHaveBeenCalled()
    })
})

describe('direction 方向档（mobi 本地槽位）', () => {
    afterEach(cleanup)

    it('默认 auto（jsdom 视口空间充足 → down）；显式 up 强制', () => {
        const { container, rerender } = render(<Harness />)
        expect(container.firstElementChild).toHaveAttribute('data-direction', 'down')
        rerender(<Harness props={{ direction: 'up' }} />)
        expect(container.firstElementChild).toHaveAttribute('data-direction', 'up')
    })

    it('auto：贴底时翻转为 up（open 前同步定锚）', () => {
        // stub 全部元素 rect 贴视口底：downSpace 为负、upSpace 充足
        const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            return { top: 760, bottom: 796, left: 100, right: 240, width: 140, height: 36, x: 100, y: 760, toJSON: () => {} } as DOMRect
        })
        try {
            const { container } = render(<Harness />)
            fireEvent.click(screen.getByRole('combobox'))
            expect(container.firstElementChild).toHaveAttribute('data-direction', 'up')
        } finally {
            spy.mockRestore()
        }
    })

    it('up 档展开后列表仍在文档流内且行为不变（点击可选）', () => {
        const onValueChange = vi.fn()
        render(<MorphSelect label="输出风格" items={ITEMS} value="default" onValueChange={onValueChange} direction="up" />)
        fireEvent.click(screen.getByRole('combobox'))
        fireEvent.click(screen.getByRole('option', { name: /简洁模式/ }))
        expect(onValueChange).toHaveBeenCalledWith('concise', expect.objectContaining({ value: 'concise' }))
    })
})

describe('stretch 撑满容器（mobi 本地槽位）', () => {
    afterEach(cleanup)

    it('默认不撑满；stretch 时 root 打标记（宽度交给 CSS）', () => {
        const { container, rerender } = render(<Harness />)
        expect(container.firstElementChild).not.toHaveAttribute('data-stretch')
        rerender(<Harness props={{ stretch: true }} />)
        expect(container.firstElementChild).toHaveAttribute('data-stretch')
    })
})

describe('description 双行槽（mobi 本地槽位）', () => {
    afterEach(cleanup)

    it('展开后渲染描述行', () => {
        render(<Harness />)
        fireEvent.click(screen.getByRole('combobox'))
        expect(screen.getByRole('option', { name: /默认/ })).toHaveTextContent('跟随 CC 设置')
        // 无 description 的项不渲染描述
        expect(screen.getByRole('option', { name: /简洁模式/ })).not.toHaveTextContent('跟随')
    })

    it('搜索按 description 匹配', () => {
        render(<Harness props={{ searchable: true }} />)
        // searchable 时 trigger(button) 与搜索框(input) 都是 role=combobox，按标签名区分
        const roleBy = (tag: string) => screen.getAllByRole('combobox').find(el => el.tagName === tag)!
        fireEvent.click(roleBy('BUTTON'))
        fireEvent.change(roleBy('INPUT'), { target: { value: '边写边讲' } })
        expect(screen.getByRole('option', { name: /讲解模式/ })).toBeInTheDocument()
        expect(screen.queryByRole('option', { name: /默认/ })).not.toBeInTheDocument()
    })
})

describe('iconOnly 收起态（mobi 本地槽位）', () => {
    afterEach(cleanup)

    it('lid 不渲染 label 文本，label 转 srOnly，列表项仍完整', () => {
        render(<Harness props={{ iconOnly: true }} />)
        const trigger = screen.getByRole('combobox')
        expect(trigger).not.toHaveTextContent('默认')
        fireEvent.click(trigger)
        // 列表恒完整渲染 label + description
        expect(screen.getByRole('option', { name: /默认/ })).toHaveTextContent('跟随 CC 设置')
    })
})

describe('收起 pill 的占位宽（单源）', () => {
    afterEach(cleanup)

    it('测量落地后宽度由 --ms-trigger-w 供给，anchor 不挂内联 width', () => {
        // 此前 anchor 的宽走一个 motion value（内联 style），CSS 的 .listFace 又拿
        // --ms-trigger-w 当宽度下限——同一条 pill 宽有两个来源。现在只剩变量一条路径。
        const { container } = render(<Harness />)
        const root = container.firstElementChild as HTMLElement
        // 子序：label(span) → anchor(div) → [hidden input] → status(span)
        const anchor = root.children[1] as HTMLElement
        expect(root).toHaveAttribute('data-ready')
        expect(root.style.getPropertyValue('--ms-trigger-w')).toMatch(/px$/)
        expect(anchor.style.width).toBe('')
    })
})
