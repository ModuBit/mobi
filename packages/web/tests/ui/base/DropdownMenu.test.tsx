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
 * uiarc dropdown-menu 的 mobi 本地修改守卫（试点：会话行 kebab）：
 * - Root 走 modal={false}——Radix 默认 modal 会把 body 置 pointer-events:none，
 *   开着一个菜单时整页指针事件失效，与 antd Dropdown（非模态、点别的触发器即切换）不一致；
 * - 多个实例互斥：开第二个会关掉第一个（外点关闭链路）。
 */

import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest'
import { useState } from 'react'
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { DropdownMenu, type DropdownMenuAnchor } from '@/ui/base/interactive/dropdown-menu/DropdownMenu'

// jsdom 无 ResizeObserver（组件内 TriggerLabel 依赖）
beforeAll(() => {
    vi.stubGlobal('ResizeObserver', class {
        observe() {}
        unobserve() {}
        disconnect() {}
    })
})

// vitest 未开 globals：渲染型测试必须显式 cleanup，否则 DOM 累积致 getBy* 多元素报错
afterEach(cleanup)

const items = [{ label: '移至最近' }, { label: '删除', destructive: true }]

/** 两个独立实例，模拟侧边栏里两行各自的 kebab */
function renderTwo() {
    render(
        <div>
            <DropdownMenu trigger={<button type="button">甲行</button>} items={items} />
            <DropdownMenu trigger={<button type="button">乙行</button>} items={items} />
        </div>
    )
    return { first: screen.getByText('甲行'), second: screen.getByText('乙行') }
}

/** Radix 在 pointerdown 上展开，非 click */
const openMenu = (el: HTMLElement) => fireEvent.pointerDown(el, { button: 0 })

describe('DropdownMenu 的 mobi 本地修改', () => {
    it('非模态：展开菜单不会把 body 置为 pointer-events:none', () => {
        const { first } = renderTwo()
        openMenu(first)

        expect(screen.getAllByRole('menuitem')).toHaveLength(2)
        // modal={true} 时 Radix 会写 body.style.pointerEvents='none'，整页点不动
        expect(document.body.style.pointerEvents).not.toBe('none')
    })

    it('开第二个菜单会关掉第一个（不并存）', () => {
        const { first, second } = renderTwo()

        openMenu(first)
        expect(first).toHaveAttribute('data-state', 'open')
        expect(screen.getAllByRole('menu')).toHaveLength(1)

        openMenu(second)
        expect(second).toHaveAttribute('data-state', 'open')
        expect(first).toHaveAttribute('data-state', 'closed')
        expect(screen.getAllByRole('menu')).toHaveLength(1)
    })
})

/**
 * 弹层内容结构重写（本地修改 2）：items 从「扁平字符串」扩到递归树 + 非菜单项内容。
 * 这些能力是迁移 antd Dropdown 站点（审查范围档的提交子菜单、提交列表滚动哨兵）的前提。
 */
describe('DropdownMenu 的 items 结构', () => {
    it('children 非空 → 子菜单：触发器带 aria-haspopup，展开后是第二个 role=menu', () => {
        render(
            <DropdownMenu
                trigger={<button type="button">触发</button>}
                items={[
                    { label: '甲' },
                    { label: '提交', children: [{ label: 'c1', onSelect: vi.fn() }, { label: 'c2' }] },
                ]}
            />
        )
        openMenu(screen.getByText('触发'))

        const subTrigger = screen.getByText('提交').closest('[role="menuitem"]')!
        expect(subTrigger).toHaveAttribute('aria-haspopup', 'menu')
        expect(screen.getAllByRole('menu')).toHaveLength(1)

        fireEvent.click(subTrigger)
        expect(screen.getAllByRole('menu')).toHaveLength(2)
        expect(screen.getByText('c1')).toBeInTheDocument()
    })

    it('content 项渲染但不占菜单项位（占位/哨兵不该进键盘漫游）', () => {
        render(
            <DropdownMenu
                trigger={<button type="button">触发</button>}
                items={[
                    { label: '甲' },
                    { content: <span data-testid="sentinel">…</span>, key: 'sentinel' },
                ]}
            />
        )
        openMenu(screen.getByText('触发'))

        expect(screen.getByTestId('sentinel')).toBeInTheDocument()
        expect(screen.getAllByRole('menuitem')).toHaveLength(1)
    })

    it('selected / title / disabled / separatorBefore 落到 DOM 契约上', () => {
        render(
            <DropdownMenu
                trigger={<button type="button">触发</button>}
                items={[
                    { label: '选中项', selected: true, title: '完整文案' },
                    { label: '分隔后', separatorBefore: true },
                    { label: '禁用项', disabled: true },
                ]}
            />
        )
        openMenu(screen.getByText('触发'))

        const selected = screen.getByText('选中项').closest('[role="menuitem"]')!
        expect(selected).toHaveAttribute('data-selected')
        expect(selected).toHaveAttribute('title', '完整文案')
        // 分隔线插在「分隔后」之前（线与其同属一个 Fragment，紧邻前一项之后）
        expect(selected.nextElementSibling).toHaveAttribute('role', 'separator')
        expect(screen.getByText('禁用项').closest('[role="menuitem"]')).toHaveAttribute('data-disabled')
    })

    it('子菜单项聚焦不让本级高亮跟着走（子菜单面板是本级的 DOM 后代，focusin 会冒上来）', () => {
        render(
            <DropdownMenu
                trigger={<button type="button">触发</button>}
                items={[
                    { label: '提交', children: [{ label: 'c1' }, { label: '删提交', destructive: true }] },
                ]}
            />
        )
        openMenu(screen.getByText('触发'))
        fireEvent.click(screen.getByText('提交').closest('[role="menuitem"]')!)

        // 危险色调只能落在子菜单那一级的高亮上（高亮是唯一带 data-tone 的 span；弹层 portal
        // 到 body，所以要查 document 而不是 render 容器）。本级若不按面板归属过滤，会把
        // 子菜单项的 offsetTop/tone 认成自己的——真机表现就是面板下方漂着第二个背景色。
        fireEvent.focusIn(screen.getByText('删提交').closest('[role="menuitem"]')!)

        expect(document.querySelectorAll('span[data-tone="danger"]')).toHaveLength(1)
    })

    it('side / align 透到弹层的 data-side / data-align（CSS 的入场位移与原点据此分档）', () => {
        render(
            <DropdownMenu
                trigger={<button type="button">触发</button>}
                items={[{ label: '甲' }]}
                side="top"
                align="start"
            />
        )
        openMenu(screen.getByText('触发'))

        const menu = screen.getByRole('menu')
        expect(menu).toHaveAttribute('data-side', 'top')
        expect(menu).toHaveAttribute('data-align', 'start')
    })

    it('onSelect 只在可选项上触发；点击项不回退到整行（Content 停冒泡）', () => {
        const onSelect = vi.fn()
        const onRowClick = vi.fn()
        render(
            <div onClick={onRowClick}>
                <DropdownMenu trigger={<button type="button">触发</button>} items={[{ label: '甲', onSelect }]} />
            </div>
        )
        openMenu(screen.getByText('触发'))

        fireEvent.click(screen.getByText('甲'))
        expect(onSelect).toHaveBeenCalledTimes(1)
        // 菜单挂在可点击的行内时，选中项不该连带触发行自身的 onClick
        expect(onRowClick).not.toHaveBeenCalled()
    })
})

/**
 * 面板贴边的两条不变量（2026-10-13 真机回归：审查范围「已提交」在 390px 屏上顶出右缘 150px、
 * 且列表滚动后上下贴边）。jsdom 无布局，故：
 * - 结构按其 DOM 契约断言（滚动容器 / 面板标记）；
 * - 贴边位移用桩矩形 + 桩 innerWidth，靠 window resize 触发重算——真机上首次重算由 ResizeObserver
 *   的首次回调（观察即回调）与 Radix 写定位时的 MutationObserver 触发，两者在 jsdom 里都不发信号。
 */
describe('面板的窄屏贴边与滚动留白', () => {
    const INITIAL_INNER_WIDTH = window.innerWidth

    afterEach(() => {
        vi.restoreAllMocks()
        Object.defineProperty(window, 'innerWidth', { value: INITIAL_INNER_WIDTH, writable: true, configurable: true })
    })

    /** 打开二级子菜单，返回子菜单面板（面板 = 带 data-dropdown-panel 的 role=menu） */
    function openSubmenu(): HTMLElement {
        render(
            <DropdownMenu
                trigger={<button type="button">触发</button>}
                items={[{ label: '提交', children: [{ label: 'c1' }, { label: 'c2' }] }]}
            />
        )
        openMenu(screen.getByText('触发'))
        fireEvent.click(screen.getByText('提交').closest('[role="menuitem"]')!)

        const panels = [...document.querySelectorAll<HTMLElement>('[data-dropdown-panel]')]
        expect(panels).toHaveLength(2)
        return panels[1]!
    }

    /** 只桩目标面板的定位层（面板的父元素）：别的元素保持 jsdom 的零矩形，免得干扰 Radix 自己的定位 */
    function stubWrapperRect(panel: HTMLElement, rect: { x: number; right: number; width: number }) {
        vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
            const box = this === panel.parentElement
                ? { left: rect.x, right: rect.right, width: rect.width }
                : { left: 0, right: 0, width: 0 }
            return { ...box, top: 0, bottom: 0, height: 0, x: box.left, y: 0, toJSON: () => ({}) } as DOMRect
        })
    }

    it('条目收在自带滚动标记的容器里，面板另带层级标记（两标记各司其职）', () => {
        const sub = openSubmenu()

        // 面板标记：判焦点是否从子菜单冒上来（子菜单面板是本级的 DOM 后代）
        expect(sub).toHaveAttribute('data-dropdown-panel')
        // 滚动标记：面板的直接子元素才是滚动容器（子项里的哨兵拿它当 IO root），条目都在它下面
        const container = sub.querySelector<HTMLElement>(':scope > [data-dropdown-scroll-root]')
        expect(container).not.toBeNull()
        expect(container!.querySelectorAll('[role="menuitem"]')).toHaveLength(2)
        // 包装层只是布局用的，不该插进 role=menu → role=menuitem 的归属链
        expect(container).toHaveAttribute('role', 'none')
        // 面板自身不再挂滚动标记：否则哨兵会把不滚动的面板当 root，翻页判定失效
        expect(sub).not.toHaveAttribute('data-dropdown-scroll-root')
    })

    it('子菜单右缘越屏时整体左移贴回屏内（Radix 的 shift 挪不动横向）', () => {
        const sub = openSubmenu()
        Object.defineProperty(window, 'innerWidth', { value: 390, writable: true, configurable: true })
        // 390px 屏里的实测值：面板 340 宽、落在 x=200，右缘 540
        stubWrapperRect(sub, { x: 200, right: 540, width: 340 })

        window.dispatchEvent(new Event('resize'))

        // 右缘收到 390 - 12（边缘留白），即左移 540 - 378 = 162
        expect(sub.style.getPropertyValue('--panel-shift-x')).toBe('-162px')
    })

    it('一级菜单指名 side=left/right 时同样贴边（横向挪不动不是子菜单独有的毛病）', () => {
        render(
            <DropdownMenu
                trigger={<button type="button">触发</button>}
                items={[{ label: '甲' }]}
                side="right"
                align="start"
            />
        )
        openMenu(screen.getByText('触发'))
        const root = document.querySelector<HTMLElement>('[data-dropdown-panel]')!

        Object.defineProperty(window, 'innerWidth', { value: 390, writable: true, configurable: true })
        stubWrapperRect(root, { x: 300, right: 600, width: 300 })
        window.dispatchEvent(new Event('resize'))

        expect(root.style.getPropertyValue('--panel-shift-x')).toBe('-222px')
    })

    it('装得下时不补位移（宽屏右翻或右侧有余量，都不该被推走）', () => {
        const sub = openSubmenu()
        Object.defineProperty(window, 'innerWidth', { value: 1280, writable: true, configurable: true })
        stubWrapperRect(sub, { x: 900, right: 1240, width: 340 })

        window.dispatchEvent(new Event('resize'))

        // 归零时删变量而非写 0px：CSS 靠「未设 ⇒ translate:none」避免面板成为 fixed 后代的包含块
        expect(sub.style.getPropertyValue('--panel-shift-x')).toBe('')
    })
})

/**
 * 外部锚点：右键 / 长按 / 键盘呼出的菜单没有触发器，锚点由调用方给。
 * - 不渲染触发器，开合完全受控；菜单的无障碍名称取 label（没有触发器可供 aria-labelledby）
 * - 关闭后焦点回到锚点元素；外点关闭不抢焦点；锚点元素已不在页面里时交给 onElementGone
 * - 长按形态（pressAndHold）：压暗层盖住其余内容、只给锚点元素留洞，行高放宽（data-density）
 */
describe('DropdownMenu 外部锚点（没有触发器的呼出形态）', () => {
    const items = [{ label: '关闭当前' }, { label: '关闭其他' }]

    // 本 describe 造的锚点元素：用完逐个摘掉（别按 body 的子节点一锅端——那会抢在 RTL 的 cleanup 前拆它的容器）
    const anchors: HTMLElement[] = []

    /** 页签式的锚点元素：可聚焦（tabIndex=-1）。矩形缺省桩成 (100,20) 起的 80×28——jsdom 不做布局，
     *  零矩形会被组件的锚点死亡检测当成「已塌掉」而把菜单关掉 */
    function makeAnchor(rect: { left: number; top: number; width: number; height: number } = { left: 100, top: 20, width: 80, height: 28 }) {
        const anchor = document.createElement('div')
        anchor.tabIndex = -1
        document.body.append(anchor)
        anchors.push(anchor)
        const { left, top, width, height } = rect
        anchor.getBoundingClientRect = () =>
            ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect
        return anchor
    }

    function Harness({ anchor, pressAndHold, label, onClosed }: {
        anchor: DropdownMenuAnchor
        pressAndHold?: boolean
        label?: string
        onClosed?: () => void
    }) {
        const [open, setOpen] = useState(true)
        return (
            <>
                <button type="button" onClick={() => setOpen(false)}>收起</button>
                <DropdownMenu
                    anchor={anchor}
                    label={label}
                    onClosed={onClosed}
                    items={items}
                    align="start"
                    open={open}
                    onOpenChange={setOpen}
                    pressAndHold={pressAndHold}
                />
            </>
        )
    }

    afterEach(() => { anchors.splice(0).forEach((anchor) => anchor.remove()) })

    it('不渲染触发器；菜单的无障碍名称取 label', () => {
        render(<Harness anchor={{ element: makeAnchor() }} label="页签菜单" />)

        const menu = screen.getByRole('menu', { name: '页签菜单' })
        expect(menu).toHaveAttribute('aria-label', '页签菜单')
        expect(menu).not.toHaveAttribute('aria-labelledby')
        // 触发器的活交给一个隐形代理：不进无障碍树，所在那一层不吃指针事件（永远点不到）
        expect(document.querySelectorAll('[aria-haspopup="menu"]')).toHaveLength(1)
        const proxy = document.querySelector<HTMLElement>('[data-dropdown-anchor]')!
        expect(proxy).toHaveAttribute('aria-hidden', 'true')
        expect(proxy).toHaveAttribute('tabindex', '-1')
        expect(proxy).toBeDisabled()
        expect(proxy.parentElement).toHaveStyle({ position: 'fixed', 'pointer-events': 'none' })
        expect(screen.getAllByRole('menuitem')).toHaveLength(2)
    })

    it('给 point 时代理落在落点上（1×1，底边压在落点）：菜单贴着它弹 = 贴着鼠标落点弹', async () => {
        // 元素矩形与落点相去甚远：面板若仍贴元素，位移里不会出现落点坐标
        const anchor = makeAnchor({ left: 40, top: 300, width: 80, height: 28 })
        render(<Harness anchor={{ element: anchor, point: { x: 160, y: 48 } }} />)

        // jsdom 不做布局：代理按自己的内联样式报矩形，再让 Radix 重算一次定位
        const proxy = document.querySelector<HTMLElement>('[data-dropdown-anchor]')!
        expect(proxy.style.left).toBe('160px')
        expect(proxy.style.top).toBe('47px')
        const left = 160, top = 47
        proxy.getBoundingClientRect = () =>
            ({ left, top, width: 1, height: 1, right: left + 1, bottom: top + 1, x: left, y: top, toJSON: () => ({}) }) as DOMRect
        window.dispatchEvent(new Event('resize'))

        // 位移里出现的是落点的 x（160），不是锚点元素的 x（40）。y 不断言：jsdom 没有真实的裁切边界，
        // Radix 的上下翻转在这里不作数——落点的纵向位置留给真机走查
        const wrapper = screen.getByRole('menu').parentElement as HTMLElement
        await waitFor(() => expect(wrapper.style.transform).toContain('160px'))
    })

    it('不给 point 时代理铺满锚点元素：菜单贴着元素弹', () => {
        const anchor = makeAnchor({ left: 40, top: 300, width: 80, height: 28 })
        render(<Harness anchor={{ element: anchor }} />)

        const proxy = document.querySelector<HTMLElement>('[data-dropdown-anchor]')!
        expect(proxy.style).toMatchObject({ left: '40px', top: '300px', width: '80px', height: '28px' })
    })

    it('选了菜单项关闭后，焦点回到锚点元素', async () => {
        const anchor = makeAnchor()
        render(<Harness anchor={{ element: anchor }} />)

        fireEvent.click(screen.getByText('关闭当前'))
        await waitFor(() => expect(anchor).toHaveFocus())
    })

    it('点别处关闭时不抢焦点（焦点留在用户点到的地方）；面板关完同样通知 onClosed', async () => {
        const onClosed = vi.fn()
        const anchor = makeAnchor()
        render(
            <>
                <Harness anchor={{ element: anchor }} onClosed={onClosed} />
                <button type="button">别处</button>
            </>,
        )

        // Radix 的外点监听在面板挂载后的下一个宏任务才挂上，先让出这一拍
        await act(() => new Promise<void>((resolve) => { setTimeout(resolve, 0) }))
        fireEvent.pointerDown(screen.getByText('别处'), { button: 0 })
        await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
        expect(anchor).not.toHaveFocus()
        // 外点关闭是常态路径：不通知的话调用方（TabStripTab 的页签菜单）永远不卸载，隐形代理留在页面里
        await waitFor(() => expect(onClosed).toHaveBeenCalledTimes(1))
    })

    it('焦点移出菜单 → 关闭（与其它下拉一致）；关闭时不把焦点拽回来', async () => {
        const anchor = makeAnchor()
        render(
            <>
                <Harness anchor={{ element: anchor }} />
                <button type="button">别处</button>
            </>,
        )

        // Radix 的外点监听在面板挂载后的下一个宏任务才挂上，先让出这一拍
        await act(() => new Promise<void>((resolve) => { setTimeout(resolve, 0) }))
        // 真 focus：Radix 靠配对的 focusout / focusin（带 relatedTarget）判「焦点去了外面」，合成单个 focusin 不算
        screen.getByText('别处').focus()
        await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
        expect(screen.getByText('别处')).toHaveFocus()
    })

    it('锚点元素已不在页面里（如被菜单里的「关闭」关掉）：焦点交给 onElementGone 安置', async () => {
        const onElementGone = vi.fn()
        const anchor = makeAnchor()
        render(<Harness anchor={{ element: anchor, onElementGone }} />)

        anchor.remove()
        fireEvent.click(screen.getByText('收起'))
        await waitFor(() => expect(onElementGone).toHaveBeenCalledTimes(1))
    })

    it('面板关完（离场动画走完、已卸载）后通知 onClosed：调用方此刻卸载本组件才不会截断离场动画', async () => {
        const onClosed = vi.fn()
        render(<Harness anchor={{ element: makeAnchor() }} onClosed={onClosed} />)

        expect(onClosed).not.toHaveBeenCalled()
        fireEvent.click(screen.getByText('收起'))
        await waitFor(() => expect(onClosed).toHaveBeenCalledTimes(1))
    })

    it('长按形态：压暗层按锚点的可见矩形留洞，面板行高放宽；收起后移除', () => {
        const anchor = makeAnchor()
        const { rerender } = render(<Harness key="hold" anchor={{ element: anchor }} pressAndHold />)

        const menu = screen.getByRole('menu')
        expect(menu).toHaveAttribute('data-density', 'touch')
        const backdrop = document.querySelector<HTMLElement>('[data-dropdown-backdrop]')!
        expect(backdrop).toBeInTheDocument()
        // 整个视口挖掉锚点那块（圆角取不到时是直角）：洞的四个角 = 100,20 → 180,48
        const clip = backdrop.style.getPropertyValue('--anchor-hole')
        expect(clip).toContain(`M0 0H${window.innerWidth}V${window.innerHeight}H0Z`)
        expect(clip).toContain('M100 20V48H180V20Z')

        fireEvent.click(screen.getByText('收起'))
        expect(document.querySelector('[data-dropdown-backdrop]')).toBeNull()

        // 右键 / 键盘形态没有压暗层，行高也不放宽（换 key 重新挂载 = 重新打开一次）
        rerender(<Harness key="pointer" anchor={{ element: anchor }} />)
        expect(screen.getByRole('menu')).not.toHaveAttribute('data-density')
        expect(document.querySelector('[data-dropdown-backdrop]')).toBeNull()
    })

    it('caption 项：说明行不是菜单项，不参与键盘漫游', () => {
        render(
            <DropdownMenu anchor={{ element: makeAnchor() }} open onOpenChange={() => {}} align="start"
                items={[{ key: 'path', caption: 'packages/web/src/a.ts' }, { key: 'close', label: '关闭当前' }]} />,
        )

        const caption = screen.getByText('packages/web/src/a.ts')
        expect(caption.closest('[role="menuitem"]')).toBeNull()
        expect(caption).toHaveAttribute('title', 'packages/web/src/a.ts')
        expect(screen.getAllByRole('menuitem')).toHaveLength(1)
    })
})
