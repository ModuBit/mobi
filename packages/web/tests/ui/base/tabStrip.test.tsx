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
 * TabStrip 行为契约（自建件，无上游）：
 * - 受控 + 键盘（Arrow/Home/End，自动激活）+ a11y 串联（tab ↔ tabpanel）
 * - 关闭语义：关闭非活动 tab 不改选中；关闭活动 tab 焦点落到顶上的那一项
 * - 面板挂载：默认切走即卸载；keepMounted 首次激活后常驻且非活动 display:none
 * - extra 槽在 tablist 外侧（不在任何 role="tab" 内）——dropdown 触发器落 tab 内会当场关菜单
 * - 页签菜单（menu）：PC 右键贴鼠标落点、触屏长按贴页签并压暗其余内容、键盘 ContextMenu 键贴页签；
 *   都不改选中，菜单不在 role=tab 内，长按后松手那一下 click 不切页签
 */

import { describe, it, expect, vi, afterEach, beforeAll, afterAll } from 'vitest'
import { useState } from 'react'
import { render, screen, fireEvent, cleanup, act, within, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { TabStrip, TabStripList, TabStripTab, TabStripPanel } from '@/ui/base/interactive/tabStrip'

// 震动是浏览器能力（长按生效时叫一次），jsdom 没有
vi.mock('@/core/notifications/haptics', () => ({ hapticGesture: vi.fn() }))

// vitest 未开 globals：渲染型测试必须显式 cleanup，否则 DOM 累积致 getBy* 多元素报错
afterEach(cleanup)

// tab 的可访问名称含标签文字，带关闭按钮时后者的 aria-label 也会算进去——只锚定开头
const tab = (label: string) => screen.getByRole('tab', { name: new RegExp(`^${label}`) })

/** 桩出页签条的横向尺寸：视口宽 + 页签列表的排版盒宽（溢出量 = 后者 − 前者；两者都是不带 transform 的排版度量） */
function giveExtent(viewport: HTMLElement, viewportWidth: number, listWidth: number) {
    Object.defineProperty(viewport, 'clientWidth', { configurable: true, get: () => viewportWidth })
    Object.defineProperty(viewport.querySelector('[role="tablist"]')!, 'offsetWidth', { configurable: true, get: () => listWidth })
}

describe('TabStrip 受控与键盘', () => {
    it('受控：点击只上报 onValueChange，选中态不自己改（无内部状态）', () => {
        const onChange = vi.fn()
        render(
            <TabStrip value="a" onValueChange={onChange}>
                <TabStripList ariaLabel="面板页签">
                    <TabStripTab value="a">A</TabStripTab>
                    <TabStripTab value="b">B</TabStripTab>
                </TabStripList>
            </TabStrip>,
        )

        fireEvent.click(tab('B'))
        expect(onChange).toHaveBeenCalledWith('b')
        expect(tab('A')).toHaveAttribute('aria-selected', 'true')
    })

    it('消费方回填 value 后选中态随之翻转', () => {
        function Harness() {
            const [value, setValue] = useState('a')
            return (
                <TabStrip value={value} onValueChange={setValue}>
                    <TabStripList ariaLabel="面板页签">
                        <TabStripTab value="a">A</TabStripTab>
                        <TabStripTab value="b">B</TabStripTab>
                    </TabStripList>
                </TabStrip>
            )
        }
        render(<Harness />)

        fireEvent.click(tab('B'))
        expect(tab('B')).toHaveAttribute('aria-selected', 'true')
        expect(tab('A')).toHaveAttribute('aria-selected', 'false')
    })

    it('ArrowRight 移动焦点与选中（自动激活）；端点不循环', () => {
        function Harness() {
            const [value, setValue] = useState('a')
            return (
                <TabStrip value={value} onValueChange={setValue}>
                    <TabStripList ariaLabel="面板页签">
                        <TabStripTab value="a">A</TabStripTab>
                        <TabStripTab value="b">B</TabStripTab>
                        <TabStripTab value="c">C</TabStripTab>
                    </TabStripList>
                </TabStrip>
            )
        }
        render(<Harness />)

        tab('A').focus()
        fireEvent.keyDown(tab('A'), { key: 'ArrowRight' })
        expect(document.activeElement).toBe(tab('B'))
        expect(tab('B')).toHaveAttribute('aria-selected', 'true')

        fireEvent.keyDown(tab('B'), { key: 'ArrowRight' })
        fireEvent.keyDown(tab('C'), { key: 'ArrowRight' })
        expect(document.activeElement).toBe(tab('C'))

        fireEvent.keyDown(tab('C'), { key: 'Home' })
        expect(document.activeElement).toBe(tab('A'))
    })

    it('滚动按钮到端点时不卸载当前键盘焦点，也不切换选中页签', () => {
        const onChange = vi.fn()
        const { container } = render(
            <TabStrip value="a" onValueChange={onChange}>
                <TabStripList ariaLabel="面板页签" overflowLabels={{ left: '向左滚动', right: '向右滚动' }}>
                    <TabStripTab value="a">A</TabStripTab>
                    <TabStripTab value="b">B</TabStripTab>
                </TabStripList>
            </TabStrip>,
        )
        const viewport = container.querySelector<HTMLElement>('[data-dragging]')!
        // jsdom 不做布局：桩成「列表 200 / 视口 100」（溢出量按列表的排版盒算，见 giveExtent）
        giveExtent(viewport, 100, 200)
        fireEvent.scroll(viewport)
        const right = screen.getByRole('button', { name: '向右滚动' })
        right.focus()
        viewport.scrollLeft = 100
        fireEvent.scroll(viewport)
        expect(right).toHaveFocus()
        expect(right).toHaveAttribute('aria-disabled', 'true')
        expect(screen.getByRole('button', { name: '向左滚动' })).toBeEnabled()
        expect(onChange).not.toHaveBeenCalled()
    })

    it('disabled 的 tab 被方向键跳过', () => {
        function Harness() {
            const [value, setValue] = useState('a')
            return (
                <TabStrip value={value} onValueChange={setValue}>
                    <TabStripList ariaLabel="面板页签">
                        <TabStripTab value="a">A</TabStripTab>
                        <TabStripTab value="b" disabled>B</TabStripTab>
                        <TabStripTab value="c">C</TabStripTab>
                    </TabStripList>
                </TabStrip>
            )
        }
        render(<Harness />)

        tab('A').focus()
        fireEvent.keyDown(tab('A'), { key: 'ArrowRight' })
        expect(document.activeElement).toBe(tab('C'))
        expect(tab('B')).toHaveAttribute('aria-disabled', 'true')
    })

    it('tab 与面板通过 aria-controls / aria-labelledby 串联', () => {
        render(
            <TabStrip value="a" onValueChange={() => {}}>
                <TabStripList ariaLabel="面板页签">
                    <TabStripTab value="a">A</TabStripTab>
                </TabStripList>
                <TabStripPanel value="a">内容 A</TabStripPanel>
            </TabStrip>,
        )

        const t = tab('A')
        const panel = screen.getByRole('tabpanel')
        expect(panel.id).toBeTruthy()
        expect(t).toHaveAttribute('aria-controls', panel.id)
        expect(panel).toHaveAttribute('aria-labelledby', t.id)
    })

    it('panelless（纯分段控件，内容在页签条外）：不渲染 aria-controls，也不留空壳面板', () => {
        render(
            <TabStrip value="a" onValueChange={() => {}}>
                <TabStripList ariaLabel="分段">
                    <TabStripTab value="a" panelless>A</TabStripTab>
                    <TabStripTab value="b" panelless>B</TabStripTab>
                </TabStripList>
            </TabStrip>,
        )

        // 不带 aria-controls 而非指向不存在的元素；页面里也不该有 tabpanel
        expect(tab('A')).not.toHaveAttribute('aria-controls')
        expect(screen.queryByRole('tabpanel')).toBeNull()
    })
})

describe('TabStrip 关闭语义', () => {
    it('关闭非活动 tab：不改选中（click 不冒泡到 tab）', () => {
        const onChange = vi.fn()
        const onClose = vi.fn()
        render(
            <TabStrip value="a" onValueChange={onChange}>
                <TabStripList ariaLabel="面板页签">
                    <TabStripTab value="a">A</TabStripTab>
                    <TabStripTab value="b" onClose={onClose} closeLabel="关闭 B">B</TabStripTab>
                </TabStripList>
            </TabStrip>,
        )

        fireEvent.click(screen.getByLabelText('关闭 B'))
        expect(onClose).toHaveBeenCalledTimes(1)
        expect(onChange).not.toHaveBeenCalled()
    })

    it('关闭活动 tab：消费方换选中后，焦点落到顶上的那一项', () => {
        function Harness() {
            const [value, setValue] = useState('a')
            const [values, setValues] = useState(['a', 'b', 'c'])
            return (
                <TabStrip value={value} onValueChange={setValue}>
                    <TabStripList ariaLabel="面板页签">
                        {values.map((v) => (
                            <TabStripTab
                                key={v}
                                value={v}
                                closeLabel={`关闭 ${v.toUpperCase()}`}
                                onClose={() => {
                                    setValues((prev) => prev.filter((x) => x !== v))
                                    if (value === v) {
                                        const i = values.indexOf(v)
                                        setValue(values[i + 1] ?? values[i - 1])
                                    }
                                }}
                            >
                                {v.toUpperCase()}
                            </TabStripTab>
                        ))}
                    </TabStripList>
                </TabStrip>
            )
        }
        render(<Harness />)

        fireEvent.click(screen.getByLabelText('关闭 A'))
        expect(document.activeElement).toBe(tab('B'))
    })

    it('消费方未改选中（value 指向已关的 tab）时，焦点按落点规则兜底', () => {
        function Harness() {
            const [values, setValues] = useState(['a', 'b', 'c'])
            return (
                <TabStrip value="a" onValueChange={() => {}}>
                    <TabStripList ariaLabel="面板页签">
                        {values.map((v) => (
                            <TabStripTab
                                key={v}
                                value={v}
                                closeLabel={`关闭 ${v.toUpperCase()}`}
                                onClose={() => setValues((prev) => prev.filter((x) => x !== v))}
                            >
                                {v.toUpperCase()}
                            </TabStripTab>
                        ))}
                    </TabStripList>
                </TabStrip>
            )
        }
        render(<Harness />)

        fireEvent.click(screen.getByLabelText('关闭 A'))
        expect(document.activeElement).toBe(tab('B'))
    })

    it('关闭被消费方拦下（tab 还在）时不抢焦点：待办就地作废', () => {
        // 未保存文件的确认框就长这样：点了 × 但页签没被删掉
        function Harness() {
            const [, setBump] = useState(0)
            return (
                <div>
                    <button type="button" data-testid="outside">
                        别处
                    </button>
                    <button type="button" data-testid="bump" onClick={() => setBump((n) => n + 1)}>
                        重渲染
                    </button>
                    <TabStrip value="a" onValueChange={() => {}}>
                        <TabStripList ariaLabel="面板页签">
                            <TabStripTab value="a" closeLabel="关闭 A" onClose={() => {}}>
                                A
                            </TabStripTab>
                        </TabStripList>
                    </TabStrip>
                </div>
            )
        }
        const { getByTestId } = render(<Harness />)
        getByTestId('outside').focus()
        fireEvent.click(screen.getByLabelText('关闭 A'))

        // 任何后续渲染都不该把焦点抢到页签上（消费方没删 tab = 这次关闭没成交）
        const before = document.activeElement
        fireEvent.click(getByTestId('bump'))
        expect(document.activeElement).toBe(before)
    })
})

describe('TabStrip 面板挂载', () => {
    const renderPanels = (keepMounted?: boolean) => {
        function Harness() {
            const [value, setValue] = useState('a')
            return (
                <TabStrip value={value} onValueChange={setValue}>
                    <TabStripList ariaLabel="面板页签">
                        <TabStripTab value="a">A</TabStripTab>
                        <TabStripTab value="b">B</TabStripTab>
                    </TabStripList>
                    <TabStripPanel value="a" keepMounted={keepMounted}>
                        <div data-testid="panel-a">A 内容</div>
                    </TabStripPanel>
                    <TabStripPanel value="b" keepMounted={keepMounted}>
                        <div data-testid="panel-b">B 内容</div>
                    </TabStripPanel>
                </TabStrip>
            )
        }
        return render(<Harness />)
    }

    it('默认：未激活的面板不在 DOM 里', () => {
        renderPanels()
        expect(screen.queryByTestId('panel-b')).toBeNull()
    })

    it.each([undefined, true])('每个页签的 aria-controls 都有落点（keepMounted=%s）', (keepMounted) => {
        // 面板懒挂载：未激活的那些必须仍渲染外壳，否则 aria-controls 指向不存在的 id
        // （axe 的 aria-valid-attr-value 会据此报错）
        renderPanels(keepMounted)
        for (const t of screen.getAllByRole('tab')) {
            const id = t.getAttribute('aria-controls')
            expect(id).toBeTruthy()
            expect(document.getElementById(id as string)).not.toBeNull()
        }
    })

    it('keepMounted：切走不卸载（同一 DOM 节点），且被 display:none 隐藏', () => {
        renderPanels(true)
        const node = screen.getByTestId('panel-a')
        expect(node.parentElement).not.toHaveStyle({ display: 'none' })

        fireEvent.click(tab('B'))
        expect(screen.getByTestId('panel-a')).toBe(node)
        expect(node.parentElement).toHaveStyle({ display: 'none' })
        expect(screen.getByTestId('panel-b').parentElement).not.toHaveStyle({ display: 'none' })

        fireEvent.click(tab('A'))
        expect(screen.getByTestId('panel-a')).toBe(node)
    })
})

describe('TabStrip 拖拽滚动', () => {
    // jsdom 没有 PointerEvent：造个普通 Event 把字段挂上去——React 是按属性名从原生事件上取值的
    const pointer = (type: string, props: Record<string, unknown>) => Object.assign(new Event(type, { bubbles: true, cancelable: true }), props)

    const renderStrip = (onChange = vi.fn()) => {
        const { container } = render(
            <TabStrip value="a" onValueChange={onChange}>
                <TabStripList ariaLabel="面板页签">
                    <TabStripTab value="a">A</TabStripTab>
                    <TabStripTab value="b">B</TabStripTab>
                </TabStripList>
            </TabStrip>,
        )
        return { container, onChange, viewport: container.querySelector('[data-dragging]') as HTMLElement }
    }
    const drag = (viewport: HTMLElement, from: number, to: number) => {
        viewport.dispatchEvent(pointer('pointerdown', { pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX: from }))
        viewport.dispatchEvent(pointer('pointermove', { pointerId: 1, pointerType: 'mouse', buttons: 1, clientX: to }))
        viewport.dispatchEvent(pointer('pointerup', { pointerId: 1, pointerType: 'mouse', button: 0, buttons: 0, clientX: to }))
    }

    it('拖过阈值：随后那一下 click 被吞掉（松手不切页签）', () => {
        const { viewport, onChange } = renderStrip()
        drag(viewport, 200, 140)

        fireEvent.click(tab('B'))
        expect(onChange).not.toHaveBeenCalled()
    })

    it('拖过阈值后，下一次正常的点击照常生效（吞噬只针对紧跟拖动的那一下）', () => {
        const { viewport, onChange } = renderStrip()
        drag(viewport, 200, 140)
        fireEvent.click(tab('B'))
        fireEvent.click(tab('B'))

        expect(onChange).toHaveBeenCalledTimes(1)
        expect(onChange).toHaveBeenCalledWith('b')
    })

    it('位移小于阈值当作点击（手抖不吞 click，也不进拖动态）', () => {
        const { viewport, onChange } = renderStrip()
        drag(viewport, 200, 198)

        expect(viewport).toHaveAttribute('data-dragging', 'false')
        fireEvent.click(tab('B'))
        expect(onChange).toHaveBeenCalledWith('b')
    })

    it('拖动期间打上 data-dragging（抓手光标由它命中），松手复位', () => {
        const { viewport } = renderStrip()
        // 裸 dispatchEvent 不进 act：拖动态是 React state，得手动冲一下才看得到 DOM 更新
        act(() => {
            viewport.dispatchEvent(pointer('pointerdown', { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 200 }))
            viewport.dispatchEvent(pointer('pointermove', { pointerId: 1, pointerType: 'mouse', clientX: 140 }))
        })
        expect(viewport).toHaveAttribute('data-dragging', 'true')

        act(() => {
            viewport.dispatchEvent(pointer('pointerup', { pointerId: 1, pointerType: 'mouse', clientX: 140 }))
        })
        expect(viewport).toHaveAttribute('data-dragging', 'false')
    })

    it('触摸不走自建拖拽（交给浏览器原生滚动），页面照常切页签', () => {
        const { viewport, onChange } = renderStrip()
        viewport.dispatchEvent(pointer('pointerdown', { pointerId: 2, pointerType: 'touch', button: 0, buttons: 1, clientX: 200 }))
        viewport.dispatchEvent(pointer('pointermove', { pointerId: 2, pointerType: 'touch', buttons: 1, clientX: 100 }))
        expect(viewport).toHaveAttribute('data-dragging', 'false')
        viewport.dispatchEvent(pointer('pointerup', { pointerId: 2, pointerType: 'touch', button: 0, buttons: 0, clientX: 100 }))

        fireEvent.click(tab('B'))
        expect(onChange).toHaveBeenCalledWith('b')
    })

    it('阈值内按下、在视口外松开后：无按键划过不会变成拖动（幽灵拖拽）', () => {
        const { viewport } = renderStrip()
        // 没超阈值就不抓指针 → 松手落在视口外时 pointerup 收不到，这条 drag 会留在 ref 里
        viewport.dispatchEvent(pointer('pointerdown', { pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX: 200 }))
        viewport.dispatchEvent(pointer('pointermove', { pointerId: 1, pointerType: 'mouse', buttons: 1, clientX: 202 }))
        document.body.dispatchEvent(pointer('pointerup', { pointerId: 1, pointerType: 'mouse', button: 0, buttons: 0, clientX: 400 }))

        // 之后只是把鼠标划过页签条（没有按键）——不该滚、也不该进拖动态
        act(() => {
            viewport.dispatchEvent(pointer('pointermove', { pointerId: 1, pointerType: 'mouse', buttons: 0, clientX: 320 }))
        })
        expect(viewport.scrollLeft).toBe(0)
        expect(viewport).toHaveAttribute('data-dragging', 'false')
    })
})

describe('TabStrip 结构契约', () => {
    it('短分段组的方向键自动激活，焦点移出后保留选中', () => {
        function Harness() {
            const [value, setValue] = useState('a')
            return (
                <TabStrip value={value} onValueChange={setValue}>
                    <TabStripList ariaLabel="分段" fill extra={<button type="button">关闭</button>}>
                        <TabStripTab value="a" panelless>A</TabStripTab>
                        <TabStripTab value="b" panelless>B</TabStripTab>
                        <TabStripTab value="c" panelless>C</TabStripTab>
                    </TabStripList>
                </TabStrip>
            )
        }
        render(<Harness />)
        expect(screen.getByRole('tablist', { name: '分段' })).toHaveAttribute('data-tab-appearance', 'segmented')
        tab('A').focus()
        fireEvent.keyDown(tab('A'), { key: 'ArrowRight' })
        expect(tab('B')).toHaveFocus()
        expect(tab('B')).toHaveAttribute('aria-selected', 'true')
        screen.getByRole('button', { name: '关闭' }).focus()
        expect(tab('B')).not.toHaveFocus()
        expect(tab('B')).toHaveAttribute('aria-selected', 'true')
        expect(tab('A')).toHaveAttribute('aria-selected', 'false')
    })

    it.each(['close', 'panel', 'long'] as const)('不是短分段组（%s）时保留原滑块和轨道', (variant) => {
        render(
            <TabStrip value="a" onValueChange={() => {}}>
                <TabStripList ariaLabel="页签">
                    <TabStripTab value="a" panelless>A</TabStripTab>
                    <TabStripTab value="b" panelless={variant !== 'panel'} onClose={variant === 'close' ? vi.fn() : undefined}>B</TabStripTab>
                    {variant === 'long' && [3, 4].map(value => <TabStripTab key={value} value={String(value)} panelless>{value}</TabStripTab>)}
                </TabStripList>
            </TabStrip>,
        )
        expect(screen.getByRole('tablist', { name: '页签' })).not.toHaveAttribute('data-tab-appearance', 'segmented')
        expect(tab('A').querySelector('[data-tab-selection]')).not.toBeNull()
    })

    it('extra 在 tablist 之外，不是任何 role="tab" 的后代', () => {
        render(
            <TabStrip value="a" onValueChange={() => {}}>
                <TabStripList ariaLabel="面板页签" extra={<button type="button">新建</button>}>
                    <TabStripTab value="a">A</TabStripTab>
                </TabStripList>
            </TabStrip>,
        )

        const list = screen.getByRole('tablist')
        const extra = screen.getByRole('button', { name: '新建' })
        // tablist 现在被 Viewport（滚动视口）包着，与 extra 不再直接相邻——找共同的那一行
        const row = list.closest('[data-tab-strip-row]')
        expect(row).not.toBeNull()
        expect(list.contains(extra)).toBe(false)
        expect(row?.contains(extra)).toBe(true)
        expect(tab('A').contains(extra)).toBe(false)
    })

    it('页签有可读下限（min-width 不为 0）：否则收缩压力传到底、tablist 永不溢出，横向滚动成死代码', () => {
        render(
            <TabStrip value="a" onValueChange={() => {}}>
                <TabStripList ariaLabel="面板页签">
                    <TabStripTab value="a">A</TabStripTab>
                </TabStripList>
            </TabStrip>,
        )

        const minWidth = parseFloat(getComputedStyle(tab('A')).minWidth)
        expect(minWidth).toBeGreaterThan(0)
    })

    it('fill：外壳吃满行内余量，页签本身不跟着变宽（缺省按内容宽）', () => {
        // 外壳 = 行的第一个孩子（flex 值落在它身上）
        const shellOf = (container: HTMLElement) => {
            const shell = container.querySelector('[data-tab-strip-row] > div') as HTMLElement
            expect(shell).not.toBeNull()
            return shell
        }
        // 与右端槽位（「+」那一簇）的间距属布局事实，jsdom 不做布局也解释不了 gap 简写——
        // 由 E2E 量外壳右缘与「+」左缘的差值为 8 来锁，这里只锁「撑满」这条
        const { container } = render(
            <TabStrip value="a" onValueChange={() => {}}>
                <TabStripList ariaLabel="面板页签" fill>
                    <TabStripTab value="a">A</TabStripTab>
                </TabStripList>
            </TabStrip>,
        )
        expect(getComputedStyle(shellOf(container)).flexGrow).toBe('1')
        cleanup()

        const { container: plain } = render(
            <TabStrip value="a" onValueChange={() => {}}>
                <TabStripList ariaLabel="面板页签">
                    <TabStripTab value="a">A</TabStripTab>
                </TabStripList>
            </TabStrip>,
        )
        expect(getComputedStyle(shellOf(plain)).flexGrow).toBe('0')
    })

    it('选中块是垫在文字下的一块浮起面，且全程只有一份（滑移动效的前提）', () => {
        function Harness() {
            const [value, setValue] = useState('a')
            return (
                <TabStrip value={value} onValueChange={setValue}>
                    <TabStripList ariaLabel="面板页签">
                        <TabStripTab value="a">A</TabStripTab>
                        <TabStripTab value="b">B</TabStripTab>
                    </TabStripList>
                </TabStrip>
            )
        }
        render(<Harness />)

        const selected = tab('A').querySelector('[data-tab-selection]') as HTMLElement
        expect(selected).not.toBeNull()
        // z-index:-1 + 绝对定位 = 垫在标签文字之下的一块独立面，而不是页签自己的底色
        expect(getComputedStyle(selected).zIndex).toBe('-1')
        expect(getComputedStyle(selected).position).toBe('absolute')

        fireEvent.click(tab('B'))
        expect(document.querySelectorAll('[data-tab-selection]')).toHaveLength(1)
        expect(tab('B').contains(document.querySelector('[data-tab-selection]'))).toBe(true)
    })

    it('两端渐隐由 data-left / data-right 驱动：溢出时右端标真、滚到最左时左端标假', () => {
        // jsdom 不做布局（clientWidth / 矩形恒 0），量不到溢出——桩成「列表 300 / 视口 100」再让视重量一次
        const { container } = render(
            <TabStrip value="a" onValueChange={() => {}}>
                <TabStripList ariaLabel="面板页签">
                    <TabStripTab value="a">A</TabStripTab>
                </TabStripList>
            </TabStrip>,
        )
        giveExtent(container.querySelector<HTMLElement>('[data-dragging]')!, 100, 300)
        fireEvent.scroll(screen.getByRole('tablist').parentElement!)
        const shell = container.querySelector('[data-tab-strip-row] > div') as HTMLElement
        expect(shell).toHaveAttribute('data-right', 'true')
        // scrollLeft 0：左边没有可回的内容，左端不该渐隐
        expect(shell).toHaveAttribute('data-left', 'false')
    })

    it('选中块飞位移把 scrollWidth 撑大的那一瞬不算溢出：右端不渐隐，带进视口也不白滚一趟', () => {
        // 关掉选中项左边的页签 → 选中块带着位移从老位置飞到新位置（FLIP）。滚动溢出区会把这段位移算进去，
        // scrollWidth 短暂变大；但页签列表的排版盒没变（这里桩成列表 100 / 视口 100 = 刚好装下，scrollWidth 虚高到 300）。
        // 页签菜单关掉页签后焦点回到选中项，带进视口的揭示正好撞在这段飞行里——真机上页签条往外滚 33px 再弹回
        const { container } = render(
            <TabStrip value="b" onValueChange={() => {}}>
                <TabStripList ariaLabel="面板页签">
                    <TabStripTab value="a">A</TabStripTab>
                    <TabStripTab value="b">B</TabStripTab>
                </TabStripList>
            </TabStrip>,
        )
        const viewport = container.querySelector<HTMLElement>('[data-dragging]')!
        giveExtent(viewport, 100, 100)
        Object.defineProperties(viewport, { scrollWidth: { value: 300, configurable: true } })
        const scrollBy = vi.fn()
        viewport.scrollBy = scrollBy

        fireEvent.scroll(screen.getByRole('tablist').parentElement!)
        expect(container.querySelector('[data-tab-strip-row] > div')).toHaveAttribute('data-right', 'false')

        tab('B').focus()
        expect(scrollBy).not.toHaveBeenCalled()
    })

    it('未溢出时两端都不渐隐（内容全在视口里，没有「那边还有」可暗示）', () => {
        const { container } = render(
            <TabStrip value="a" onValueChange={() => {}}>
                <TabStripList ariaLabel="面板页签">
                    <TabStripTab value="a">A</TabStripTab>
                </TabStripList>
            </TabStrip>,
        )
        const shell = container.querySelector('[data-tab-strip-row] > div') as HTMLElement
        expect(shell).toHaveAttribute('data-left', 'false')
        expect(shell).toHaveAttribute('data-right', 'false')
    })

    it('prefers-reduced-motion 下渲染不抛错', () => {
        const original = window.matchMedia
        window.matchMedia = ((query: string) => ({
            matches: query.includes('prefers-reduced-motion'),
            media: query,
            onchange: null,
            addEventListener: () => {},
            removeEventListener: () => {},
            addListener: () => {},
            removeListener: () => {},
            dispatchEvent: () => false,
        })) as unknown as typeof window.matchMedia

        try {
            render(
                <TabStrip value="a" onValueChange={() => {}}>
                    <TabStripList ariaLabel="面板页签">
                        <TabStripTab value="a">A</TabStripTab>
                    </TabStripList>
                    <TabStripPanel value="a">内容</TabStripPanel>
                </TabStrip>,
            )
            expect(screen.getByRole('tabpanel')).toBeInTheDocument()
        } finally {
            window.matchMedia = original
        }
    })
})

describe('TabStrip 页签菜单（右键 / 长按 / 键盘呼出）', () => {
    // 菜单走 dropdown-menu：jsdom 没有 ResizeObserver
    beforeAll(() => {
        vi.stubGlobal('ResizeObserver', class {
            observe() {}
            unobserve() {}
            disconnect() {}
        })
    })
    afterAll(() => { vi.unstubAllGlobals() })

    // jsdom 没有 TouchEvent：造个普通 Event 把 touches 挂上去——React 按属性名从原生事件上取值
    const touch = (type: string, el: HTMLElement, x: number) => {
        const event = new Event(type, { bubbles: true, cancelable: true })
        Object.assign(event, { touches: type === 'touchend' || type === 'touchcancel' ? [] : [{ clientX: x, clientY: 100 }] })
        act(() => { el.dispatchEvent(event) })
    }
    /** jsdom 不做布局：页签矩形给个真值，否则菜单的锚点死亡检测会把它当成「已塌掉」而立刻收起 */
    const giveRect = (el: HTMLElement) => {
        el.getBoundingClientRect = () =>
            ({ left: 100, top: 20, width: 80, height: 28, right: 180, bottom: 48, x: 100, y: 20, toJSON: () => ({}) }) as DOMRect
    }

    /** 两个页签，各带一份菜单；「关闭当前」真的把页签删掉 */
    function Harness() {
        const [value, setValue] = useState('a')
        const [values, setValues] = useState(['a', 'b'])
        return (
            <TabStrip value={values.includes(value) ? value : values[0]} onValueChange={setValue}>
                <TabStripList ariaLabel="面板页签">
                    {values.map((v) => (
                        <TabStripTab
                            key={v}
                            value={v}
                            menuLabel={`${v.toUpperCase()} 的菜单`}
                            menu={[
                                { key: 'close', label: '关闭当前', onSelect: () => setValues((prev) => prev.filter((x) => x !== v)) },
                                { key: 'others', label: '关闭其他' },
                            ]}
                        >
                            {v.toUpperCase()}
                        </TabStripTab>
                    ))}
                </TabStripList>
            </TabStrip>
        )
    }

    it('右键页签：呼出它的菜单，不改选中；浏览器自带的右键菜单不弹；菜单不在 role=tab 里', () => {
        render(<Harness />)
        giveRect(tab('B'))

        // 返回 false = defaultPrevented
        expect(fireEvent.contextMenu(tab('B'), { clientX: 120, clientY: 30 })).toBe(false)

        const menu = screen.getByRole('menu', { name: 'B 的菜单' })
        expect(within(menu).getByText('关闭当前')).toBeInTheDocument()
        expect(tab('A')).toHaveAttribute('aria-selected', 'true')
        expect(tab('B')).toHaveAttribute('aria-haspopup', 'menu')
        expect(tab('B').contains(menu)).toBe(false)
        expect(screen.getByRole('tablist').contains(menu)).toBe(false)
    })

    it('触屏长按：呼出长按形态（本页签保持明亮、其余压暗、行高放宽）；松手那一下 click 不切页签', () => {
        vi.useFakeTimers()
        try {
            render(<Harness />)
            giveRect(tab('B'))

            touch('touchstart', tab('B'), 120)
            act(() => { vi.advanceTimersByTime(499) })
            expect(screen.queryByRole('menu')).toBeNull()
            act(() => { vi.advanceTimersByTime(1) })

            expect(screen.getByRole('menu', { name: 'B 的菜单' })).toHaveAttribute('data-density', 'touch')
            expect(document.querySelector('[data-dropdown-backdrop]')).toBeInTheDocument()
            expect(tab('B')).toHaveAttribute('data-menu-open')
            expect(tab('A')).not.toHaveAttribute('data-menu-open')

            touch('touchend', tab('B'), 120)
            fireEvent.click(tab('B'))
            expect(tab('A')).toHaveAttribute('aria-selected', 'true')
            // 之后的点击照常切页签（只吞长按后紧跟的那一下）
            fireEvent.click(tab('B'))
            expect(tab('B')).toHaveAttribute('aria-selected', 'true')
        } finally {
            vi.useRealTimers()
        }
    })

    it('长按生效后松手：浏览器补发的那一下 mousedown 不改焦点（焦点一移出菜单，菜单就关了）', () => {
        vi.useFakeTimers()
        try {
            render(<Harness />)
            giveRect(tab('B'))

            touch('touchstart', tab('B'), 120)
            act(() => { vi.advanceTimersByTime(2000) })
            expect(screen.getByRole('menu', { name: 'B 的菜单' })).toBeInTheDocument()

            // 手指抬起后浏览器补发鼠标事件：mousedown 会让焦点落到页签上（tabIndex=-1 也挡不住鼠标聚焦）
            touch('touchend', tab('B'), 120)
            expect(fireEvent.mouseDown(tab('B'))).toBe(false)   // false = defaultPrevented
            // 没有长按生效的页签，mousedown 照常（不影响别处的鼠标交互）
            expect(fireEvent.mouseDown(tab('A'))).toBe(true)
        } finally {
            vi.useRealTimers()
        }
    })

    it('手指滑走不算长按（那是在横向滚动页签条）', () => {
        vi.useFakeTimers()
        try {
            render(<Harness />)
            touch('touchstart', tab('B'), 120)
            touch('touchmove', tab('B'), 150)
            act(() => { vi.advanceTimersByTime(2000) })
            expect(screen.queryByRole('menu')).toBeNull()
        } finally {
            vi.useRealTimers()
        }
    })

    it('键盘：聚焦页签按 ContextMenu 键呼出；Esc 收起后焦点回到页签', async () => {
        render(<Harness />)
        giveRect(tab('A'))

        tab('A').focus()
        fireEvent.keyDown(tab('A'), { key: 'ContextMenu' })
        expect(screen.getByRole('menu', { name: 'A 的菜单' })).toBeInTheDocument()
        expect(tab('A')).toHaveAttribute('aria-haspopup', 'menu')
        // 键盘呼出不是长按形态：不压暗
        expect(document.querySelector('[data-dropdown-backdrop]')).toBeNull()

        fireEvent.keyDown(screen.getByText('关闭其他'), { key: 'Escape' })
        await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
        await waitFor(() => expect(tab('A')).toHaveFocus())
    })

    it('菜单开着、焦点在菜单里时再按呼出键（ContextMenu / Shift+F10）：不漏给浏览器——漏了会在菜单上再盖一层自带的右键菜单', () => {
        render(<Harness />)
        giveRect(tab('A'))

        tab('A').focus()
        fireEvent.keyDown(tab('A'), { key: 'ContextMenu' })
        const item = screen.getByText('关闭其他')
        // fireEvent 返回 false = defaultPrevented
        expect(fireEvent.keyDown(item, { key: 'ContextMenu' })).toBe(false)
        expect(fireEvent.keyDown(item, { key: 'F10', shiftKey: true })).toBe(false)
        // 别的按键照旧放行
        expect(fireEvent.keyDown(item, { key: 'a' })).toBe(true)
        expect(screen.getByRole('menu', { name: 'A 的菜单' })).toBeInTheDocument()
    })

    it('菜单里的「关闭」把本页签自己关掉后：焦点落到当前选中的页签', async () => {
        render(<Harness />)
        giveRect(tab('A'))

        tab('A').focus()
        fireEvent.keyDown(tab('A'), { key: 'ContextMenu' })
        fireEvent.click(screen.getByText('关闭当前'))

        expect(screen.queryByRole('tab', { name: 'A' })).toBeNull()
        expect(tab('B')).toHaveAttribute('aria-selected', 'true')
        await waitFor(() => expect(tab('B')).toHaveFocus())
    })

    it('菜单里的「按住拖动再松手」照常选中菜单项：面板 portal 在 body 下，事件却沿 React 树冒泡回视口，不能被当成页签条拖拽', () => {
        render(<Harness />)
        giveRect(tab('B'))

        fireEvent.contextMenu(tab('B'), { clientX: 120, clientY: 30 })
        const item = within(screen.getByRole('menu', { name: 'B 的菜单' })).getByText('关闭当前')
        const pointer = (type: string, x: number) =>
            Object.assign(new Event(type, { bubbles: true, cancelable: true }), { pointerId: 1, pointerType: 'mouse', button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x })
        const viewport = screen.getByRole('tablist').parentElement as HTMLElement

        item.dispatchEvent(pointer('pointerdown', 20))
        act(() => { item.dispatchEvent(pointer('pointermove', 80)) })
        // 被当成拖拽的话：视口点亮拖动态、抓走指针 → 松手那一下 click 落不到菜单项上
        expect(viewport).not.toHaveAttribute('data-dragging', 'true')
        item.dispatchEvent(pointer('pointerup', 80))
        fireEvent.click(item)

        expect(screen.queryByRole('tab', { name: 'B' })).toBeNull()
    })

    it('没给 menu 的页签不受影响：不宣告 aria-haspopup，长按后点击照常切页签', () => {
        vi.useFakeTimers()
        try {
            const onChange = vi.fn()
            render(
                <TabStrip value="a" onValueChange={onChange}>
                    <TabStripList ariaLabel="面板页签">
                        <TabStripTab value="a">A</TabStripTab>
                        <TabStripTab value="b">B</TabStripTab>
                    </TabStripList>
                </TabStrip>,
            )
            expect(tab('B')).not.toHaveAttribute('aria-haspopup')

            touch('touchstart', tab('B'), 120)
            act(() => { vi.advanceTimersByTime(2000) })
            touch('touchend', tab('B'), 120)
            fireEvent.click(tab('B'))
            expect(onChange).toHaveBeenCalledWith('b')
        } finally {
            vi.useRealTimers()
        }
    })
})
