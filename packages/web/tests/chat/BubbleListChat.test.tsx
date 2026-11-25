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

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act, render } from '@testing-library/react'
import { BubbleListChat, type ChatBubbleItem } from '@/features/chat/BubbleListChat'

// jsdom 无 ResizeObserver / IntersectionObserver，Bubble.List 与 useStickToBottom 依赖它们
const origRO = globalThis.ResizeObserver
const origIO = globalThis.IntersectionObserver
class FakeRO {
    observe() {}
    unobserve() {}
    disconnect() {}
}
class FakeIO {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() { return [] }
}
beforeEach(() => {
    globalThis.ResizeObserver = FakeRO as unknown as typeof ResizeObserver
    globalThis.IntersectionObserver = FakeIO as unknown as typeof IntersectionObserver
})
afterEach(() => {
    globalThis.ResizeObserver = origRO
    globalThis.IntersectionObserver = origIO
})

function item(key: string): ChatBubbleItem {
    // 模拟上游 reconcileBubbleItems 输出：已挂 data-bubble-key（供 restore offsetTop 测量 + 调试定位）
    return {
        key,
        role: 'user',
        content: key,
        block: { kind: 'user-text', id: key, localId: null, createdAt: 0, blocks: [{ type: 'text', text: key }] } as never,
        'data-bubble-key': key,
    } as ChatBubbleItem
}

describe('BubbleListChat window', () => {
    it('items <= VISIBLE_WINDOW 时全量渲染', () => {
        const items = Array.from({ length: 100 }, (_, i) => item(`k${i}`))
        const { container } = render(
            <BubbleListChat
                items={items}
                hasNextPage={false}
                isFetchingNextPage={false}
                onLoadMore={() => {}}
            />,
        )
        // 100 item 全渲染（无 window slice）
        expect(container.querySelectorAll('[data-bubble-key]').length).toBe(100)
    })

    it('following=true（默认贴底）+ items > 400 时只渲染最新 400', () => {
        const items = Array.from({ length: 500 }, (_, i) => item(`k${i}`))
        const { container } = render(
            <BubbleListChat
                items={items}
                hasNextPage={false}
                isFetchingNextPage={false}
                onLoadMore={() => {}}
            />,
        )
        expect(container.querySelectorAll('[data-bubble-key]').length).toBe(400)
        // 旧的 k0..k99 被裁掉
        expect(container.querySelector('[data-bubble-key="k99"]')).toBeNull()
        // k100 是窗口最新侧的最老一条
        expect(container.querySelector('[data-bubble-key="k100"]')).not.toBeNull()
    })
})

describe('BubbleListChat 首页历史加载行', () => {
    it('historyLoading=true：列表顶部渲染历史加载行，已有内容照常渲染', () => {
        const items = [item('k0'), item('k1')]
        const { container } = render(
            <BubbleListChat
                items={items}
                hasNextPage={false}
                isFetchingNextPage={false}
                historyLoading
                onLoadMore={() => {}}
            />,
        )
        // 加载行 = role=status 的品牌动效 + 文案（文案随语言变化，按角色断言）
        expect(container.querySelector('[role="status"]')).not.toBeNull()
        expect(container.querySelectorAll('[data-bubble-key]').length).toBe(2)
    })

    it('isFetchingNextPage 时首页历史行与「滚到顶加载」行并存，互不吞并', () => {
        const items = [item('k0')]
        const { container } = render(
            <BubbleListChat
                items={items}
                hasNextPage
                isFetchingNextPage
                historyLoading
                onLoadMore={() => {}}
            />,
        )
        // 历史行 + 滚到顶行（同款 logo+文案）+ 真实 item = 3 个 bubble、2 个加载行
        const statuses = Array.from(container.querySelectorAll('[role="status"]'))
        expect(statuses.length).toBe(2)
        // 两行都带文案（不是只有 logo 的裸动效）
        expect(statuses.every(s => (s.textContent || '').length > 0)).toBe(true)
        expect(container.querySelectorAll('.ant-bubble').length).toBe(3)
    })

    it('historyLoading 翻回 false 后加载行消失（不残留）', () => {
        const items = [item('k0')]
        const renderProps = {
            items,
            hasNextPage: false,
            isFetchingNextPage: false,
            onLoadMore: () => {},
        }
        const { container, rerender } = render(<BubbleListChat {...renderProps} historyLoading />)
        expect(container.querySelector('[role="status"]')).not.toBeNull()
        rerender(<BubbleListChat {...renderProps} historyLoading={false} />)
        expect(container.querySelector('[role="status"]')).toBeNull()
    })
})

// ──────────────────────────────────────────────────────────────
// fill 级联语义：fill 是几何概念——内容未撑满视口时才补拉（注释「初始加载内容未溢出时连续拉页」）。
// jsdom 元素无布局，scrollHeight/clientHeight 恒 0，用原型 getter 覆写模拟几何。
// ──────────────────────────────────────────────────────────────

/** 覆写 HTMLElement 原型布局属性（scrollHeight/clientHeight），返回还原函数 */
function mockLayout({ scrollHeight, clientHeight }: { scrollHeight: number; clientHeight: number }): () => void {
    // jsdom 把布局属性定义在 Element.prototype 上；还原时无描述符则直接删除
    const proto = Element.prototype as HTMLElement
    const sh = Object.getOwnPropertyDescriptor(proto, 'scrollHeight')
    const ch = Object.getOwnPropertyDescriptor(proto, 'clientHeight')
    Object.defineProperty(proto, 'scrollHeight', { configurable: true, get: () => scrollHeight })
    Object.defineProperty(proto, 'clientHeight', { configurable: true, get: () => clientHeight })
    return () => {
        if (sh) Object.defineProperty(proto, 'scrollHeight', sh)
        else delete (proto as unknown as Record<string, unknown>).scrollHeight
        if (ch) Object.defineProperty(proto, 'clientHeight', ch)
        else delete (proto as unknown as Record<string, unknown>).clientHeight
    }
}

describe('BubbleListChat 返回会话', () => {
    it('恢复同一条消息与视口顶边的偏移，不复用另一种布局的 scrollTop', () => {
        const restore = mockLayout({ scrollHeight: 2500, clientHeight: 400 })
        const rect = Element.prototype.getBoundingClientRect
        let rowHeight = 100
        Element.prototype.getBoundingClientRect = function (this: HTMLElement) {
            const box = this.closest('.ant-bubble-list-scroll-box')
            const key = this.dataset?.bubbleKey
            if (!box) return rect.call(this)
            const y = key ? Number(key.slice(1)) * rowHeight - box.scrollTop : 0
            return new DOMRect(0, y, 300, key ? rowHeight : 400)
        }
        try {
            const onLeavePosition = vi.fn()
            const onReadingChange = vi.fn()
            const props = { items: Array.from({ length: 20 }, (_, i) => item(`k${i}`)), hasNextPage: false,
                isFetchingNextPage: false, onLoadMore: () => {}, onLeavePosition, onReadingChange }
            const first = render(<BubbleListChat {...props} />)
            const box = first.container.querySelector<HTMLElement>('.ant-bubble-list-scroll-box')!
            act(() => {
                box.dispatchEvent(new WheelEvent('wheel', { deltaY: -1 }))
                box.scrollTop = 560
            })
            first.unmount()
            expect(onLeavePosition).toHaveBeenCalledWith(expect.arrayContaining([{ key: 'k5', offset: -60 }]))

            rowHeight = 125
            const second = render(<BubbleListChat {...props} initialPosition={onLeavePosition.mock.lastCall?.[0]} />)
            expect(second.container.querySelector<HTMLElement>('.ant-bubble-list-scroll-box')?.scrollTop).toBe(685)
            const anchor = second.container.querySelector('[data-bubble-key="k5"]')!
            expect(anchor.getBoundingClientRect().top).toBe(-60)
            expect(onReadingChange).toHaveBeenLastCalledWith(true)
            second.unmount()
        } finally {
            restore()
            Element.prototype.getBoundingClientRect = rect
        }
    })

    it('已缓存的旧消息不在末尾窗口时，恢复仍将它纳入有限渲染窗口', () => {
        const restore = mockLayout({ scrollHeight: 50000, clientHeight: 400 })
        try {
            const { container, unmount } = render(<BubbleListChat
                items={Array.from({ length: 1000 }, (_, i) => item(`k${i}`))}
                initialPosition={[{ key: 'k139', offset: 0 }]}
                hasNextPage={false}
                isFetchingNextPage={false}
                onLoadMore={() => {}}
            />)
            expect(container.querySelector('[data-bubble-key="k139"]')).not.toBeNull()
            expect(container.querySelectorAll('[data-bubble-key]').length).toBeLessThanOrEqual(800)
            unmount()
        } finally {
            restore()
        }
    })
})

describe('BubbleListChat fill 级联', () => {
    it('内容已溢出视口时挂载不触发 onLoadMore（不得按 bubble 数量补拉）', () => {
        const restore = mockLayout({ scrollHeight: 30419, clientHeight: 143 })
        try {
            const onLoadMore = vi.fn()
            const items = Array.from({ length: 100 }, (_, i) => item(`k${i}`))
            render(
                <BubbleListChat
                    items={items}
                    hasNextPage
                    isFetchingNextPage={false}
                    onLoadMore={onLoadMore}
                />,
            )
            // 内容溢出视口 200 倍：fill 语义（补足视口）不成立，一次都不该拉。
            // 回归背景：曾用 renderItems < VISIBLE_WINDOW(400) 数量条件，tool-heavy 会话
            // ~6 消息/bubble，循环拉取直到凑够 400 bubble（实测 28 请求 / 82% 会话历史）
            expect(onLoadMore).not.toHaveBeenCalled()
        } finally {
            restore()
        }
    })

    it('内容未撑满视口且 items 变化时主动补拉（rewind 截断后 fill 重启路径）', () => {
        const restore = mockLayout({ scrollHeight: 50, clientHeight: 143 })
        try {
            const onLoadMore = vi.fn()
            const items = Array.from({ length: 100 }, (_, i) => item(`k${i}`))
            const utils = render(
                <BubbleListChat
                    items={items}
                    hasNextPage={false}
                    isFetchingNextPage={false}
                    onLoadMore={onLoadMore}
                />,
            )
            expect(onLoadMore).not.toHaveBeenCalled()
            // rewind 截断后：内容不足视口 + 变得还有历史 → effect 重启分支应主动补拉
            utils.rerender(
                <BubbleListChat
                    items={items.slice(0, 40)}
                    hasNextPage
                    isFetchingNextPage={false}
                    onLoadMore={onLoadMore}
                />,
            )
            expect(onLoadMore).toHaveBeenCalled()
        } finally {
            restore()
        }
    })

    it('fill 拉满视口后停止补拉，且不把正在看的内容钉到底', () => {
        // 可变几何：先不足视口（触发 fill），再改为已溢出（停 fill）
        const state = { scrollHeight: 50, clientHeight: 143 }
        const proto = Element.prototype as HTMLElement
        const shDesc = Object.getOwnPropertyDescriptor(proto, 'scrollHeight')
        const chDesc = Object.getOwnPropertyDescriptor(proto, 'clientHeight')
        Object.defineProperty(proto, 'scrollHeight', { configurable: true, get: () => state.scrollHeight })
        Object.defineProperty(proto, 'clientHeight', { configurable: true, get: () => state.clientHeight })
        // 模拟 Chrome（有原生 scroll anchoring）：不让 reconcile 走无 anchoring 的高度差兜底
        const origSupports = CSS.supports
        CSS.supports = () => true
        try {
            const onLoadMore = vi.fn()
            const items = Array.from({ length: 100 }, (_, i) => item(`k${i}`))
            const utils = render(
                <BubbleListChat
                    items={items}
                    hasNextPage
                    isFetchingNextPage={false}
                    onLoadMore={onLoadMore}
                />,
            )
            expect(onLoadMore).toHaveBeenCalled() // fill 启动
            const box = utils.container.querySelector('.ant-bubble-list-scroll-box') as HTMLElement
            expect(box).not.toBeNull()
            // 内容溢出 + 用户上滚到某处：停 fill 时不得改写 scrollTop
            // （旧实现会 scrollTop = scrollHeight 钉底，把正在看的内容瞬移走）
            state.scrollHeight = 5000
            box.scrollTop = 123
            utils.rerender(
                <BubbleListChat
                    items={items.slice(0, 40)}
                    hasNextPage
                    isFetchingNextPage={false}
                    onLoadMore={onLoadMore}
                />,
            )
            expect(box.scrollTop).toBe(123)
        } finally {
            CSS.supports = origSupports
            if (shDesc) Object.defineProperty(proto, 'scrollHeight', shDesc)
            if (chDesc) Object.defineProperty(proto, 'clientHeight', chDesc)
        }
    })
})

describe('BubbleListChat prepend 锚点补偿', () => {
    it('前插更旧内容后按锚点位移补偿 scrollTop，用户视线不动', () => {
        const restoreLayout = mockLayout({ scrollHeight: 1000, clientHeight: 500 })
        const origRect = Element.prototype.getBoundingClientRect
        const origSupports = CSS.supports
        CSS.supports = () => true
        // 假布局：每项 100px 高，按 key 查表——模拟「前插后原项整体下移」
        const tops = new Map<string, number>()
        Element.prototype.getBoundingClientRect = function (this: HTMLElement) {
            const key = this.dataset?.bubbleKey
            const top = key ? (tops.get(key) ?? 0) : 0
            return { top, bottom: top + 100, left: 0, right: 600, width: 600, height: 100, x: 0, y: top, toJSON: () => ({}) } as DOMRect
        }
        try {
            const items = Array.from({ length: 20 }, (_, i) => item(`k${i}`))
            items.forEach((it, i) => tops.set(it.key, i * 100))
            const props = { hasNextPage: false, isFetchingNextPage: false, onLoadMore: () => {} }
            const utils = render(<BubbleListChat items={items} {...props} />)
            const box = utils.container.querySelector('.ant-bubble-list-scroll-box') as HTMLElement
            expect(box).not.toBeNull()
            // 用户滚到顶部（jsdom 不派发原生 scroll，快照内锚点保持视口内有效）
            box.scrollTop = 0
            // 前插 3 条更旧内容：原 k0 下移 300px
            const older = Array.from({ length: 3 }, (_, i) => item(`older${i}`))
            older.forEach((it, i) => tops.set(it.key, i * 100))
            items.forEach((it, i) => tops.set(it.key, (i + 3) * 100))
            utils.rerender(<BubbleListChat items={[...older, ...items]} {...props} />)
            // 锚点（k0）从 0 移到 300：scrollTop 补 300，用户看到的 k0 位置不变
            expect(box.scrollTop).toBe(300)
        } finally {
            Element.prototype.getBoundingClientRect = origRect
            CSS.supports = origSupports
            restoreLayout()
        }
    })
})
