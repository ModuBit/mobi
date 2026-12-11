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
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { StrictMode, createRef, useEffect, useMemo, useSyncExternalStore } from 'react'
import { BubbleListChat, type BubbleListChatHandle, type ChatBubbleItem, type SavedChatReadingPosition } from '@/features/chat/BubbleListChat'
import { clearMessageWindow, fetchLatestMessages, fetchOlderMessages, getMessageWindowState, setHistoryReading, subscribeMessageWindow } from '@/core/data/stores/messageWindowStore'
import type { MobiApi } from '@/core/data/api/client'
import type { DecryptedMessage } from '@/core/data/api/types'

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
    cleanup()
    vi.useRealTimers()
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
    it('旧滑动窗口的底部不等于最新消息，也不会清除阅读锚点', () => {
        vi.useFakeTimers()
        const restore = mockLayout({ scrollHeight: 5000, clientHeight: 400 })
        const rect = Element.prototype.getBoundingClientRect
        Element.prototype.getBoundingClientRect = function (this: HTMLElement) {
            return this.dataset?.bubbleKey ? new DOMRect(0, 0, 300, 100) : rect.call(this)
        }
        try {
            const onReadingChange = vi.fn()
            const onLeavePosition = vi.fn()
            const { container, unmount } = render(<BubbleListChat
                items={Array.from({ length: 1000 }, (_, i) => item(`k${i}`))}
                initialPosition={{ anchors: [{ key: 'k139', offset: 0 }], oldestSeq: 1 }}
                hasNextPage={false}
                isFetchingNextPage={false}
                onLoadMore={() => {}}
                onReadingChange={onReadingChange}
                onLeavePosition={onLeavePosition}
            />)
            const box = container.querySelector('.ant-bubble-list-scroll-box')!
            act(() => {
                box.scrollTop = 4600
                box.dispatchEvent(new Event('scroll'))
                vi.advanceTimersByTime(200)
            })
            expect(onReadingChange).toHaveBeenLastCalledWith(true)
            expect(container.querySelector('[data-bubble-key="k999"]')).toBeNull()
            unmount()
            expect(onLeavePosition).toHaveBeenCalledWith(expect.any(Array))
        } finally {
            restore()
            Element.prototype.getBoundingClientRect = rect
        }
    })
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
            const second = render(<BubbleListChat {...props} initialPosition={{ anchors: onLeavePosition.mock.lastCall?.[0], oldestSeq: null }} />)
            const anchor = second.container.querySelector('[data-bubble-key="k5"]')!
            expect(anchor.getBoundingClientRect().top).toBe(-60)
            expect(onReadingChange).toHaveBeenLastCalledWith(true)
            second.unmount()
        } finally {
            restore()
            Element.prototype.getBoundingClientRect = rect
        }
    })

    it('切回时锚点已被裁剪，补拉期间离开不会覆盖原锚点', () => {
        const restore = mockLayout({ scrollHeight: 5000, clientHeight: 400 })
        try {
            const onLoadMore = vi.fn<(signal?: AbortSignal) => Promise<void>>(() => new Promise(() => {}))
            const onLeavePosition = vi.fn()
            const { container, unmount } = render(<BubbleListChat
                items={[item('k1501')]}
                initialPosition={{ anchors: [{ key: 'k1499', offset: 0 }], oldestSeq: 1499 }}
                oldestSeq={1501}
                hasNextPage
                isFetchingNextPage={false}
                onLoadMore={onLoadMore}
                onLeavePosition={onLeavePosition}
            />)
            expect(container.querySelector('.ant-bubble-list-scroll-box')?.scrollTop).toBe(0)
            expect(container.querySelector('[data-bubble-key="k1501"]')).toBeNull()
            expect(onLoadMore).toHaveBeenCalledTimes(1)
            unmount()
            expect(onLoadMore.mock.lastCall?.[0]?.aborted).toBe(true)
            expect(onLeavePosition).not.toHaveBeenCalled()
        } finally {
            restore()
        }
    })

    it('真实数据窗口超过 1500 行且历史未拉完：离场裁剪，返回按连续游标补拉到原锚点', async () => {
        const sessionId = 'restore-after-trim'
        const rows: DecryptedMessage[] = Array.from({ length: 1800 }, (_, i) => ({
            id: `k${i + 1}`,
            seq: i + 1,
            positionAt: i + 1,
            createdAt: i + 1,
            localId: null,
            lifecycle: null,
            lifecycleAt: null,
            snapshot: false,
            content: { role: 'user', content: [{ type: 'text', text: 'test' }] },
        }))
        const completedCursors: number[] = []
        const list = vi.fn(async (
            _id: string, { beforeSeq = 1801 }: { beforeSeq?: number } = {}, { signal }: { signal?: AbortSignal } = {},
        ) => {
            // 传输取消异步落定；紧接着发起的恢复不能被已取消的请求占住分页锁。
            await Promise.resolve()
            signal?.throwIfAborted()
            if (signal) completedCursors.push(beforeSeq)
            const messages = rows.slice(Math.max(0, beforeSeq - 101), beforeSeq - 1)
            const nextBeforeSeq = messages[0]?.seq ?? null
            return { data: { messages, page: { hasMore: (nextBeforeSeq ?? 0) > 1, nextBeforeSeq } } }
        })
        const api = { messages: { list } } as unknown as MobiApi
        const rowHeight = 25
        const restore = mockLayout({ scrollHeight: 800 * rowHeight, clientHeight: 400 })
        const originalRect = Element.prototype.getBoundingClientRect
        Element.prototype.getBoundingClientRect = function (this: HTMLElement) {
            const box = this.closest('.ant-bubble-list-scroll-box')
            if (!box) return originalRect.call(this)
            if (!this.dataset?.bubbleKey) return new DOMRect(0, 0, 300, 400)
            const index = Array.from(box.querySelectorAll('[data-bubble-key]')).indexOf(this)
            return new DOMRect(0, index * rowHeight - box.scrollTop, 300, rowHeight)
        }
        let saved: SavedChatReadingPosition | undefined = { anchors: [{ key: 'k299', offset: -11 }], oldestSeq: 101 }
        const markReading = (reading: boolean) => setHistoryReading(sessionId, reading)
        const rememberPosition = (anchors: SavedChatReadingPosition['anchors'] | null) => {
            saved = anchors ? { anchors, oldestSeq: getMessageWindowState(sessionId).oldestSeq } : undefined
        }
        function StoredChat() {
            const state = useSyncExternalStore(
                listener => subscribeMessageWindow(sessionId, listener),
                () => getMessageWindowState(sessionId),
            )
            useEffect(() => () => markReading(false), [])
            const items = useMemo(() => state.messages.map(row => item(row.id)), [state.messages])
            return <BubbleListChat
                items={items}
                hasNextPage={state.hasMore}
                isFetchingNextPage={state.isLoadingMore}
                oldestSeq={state.oldestSeq}
                onLoadMore={signal => fetchOlderMessages(api, sessionId, signal)}
                initialPosition={saved}
                onReadingChange={markReading}
                onLeavePosition={rememberPosition}
            />
        }
        try {
            setHistoryReading(sessionId, true)
            await fetchLatestMessages(api, sessionId)
            while ((getMessageWindowState(sessionId).oldestSeq ?? 0) > 101) await fetchOlderMessages(api, sessionId)
            expect(getMessageWindowState(sessionId).messages).toHaveLength(1700)
            const first = render(<StoredChat />)
            first.unmount()
            expect(saved?.anchors[0]).toEqual({ key: 'k299', offset: -11 })
            // 下一页先找回次选项 k301；不能在 k299 有机会找回时提前停。
            expect(saved?.anchors).toContainEqual({ key: 'k301', offset: 39 })
            expect(getMessageWindowState(sessionId).messages.some(message => message.id === 'k299')).toBe(false)
            expect(getMessageWindowState(sessionId).hasMore).toBe(true)

            completedCursors.length = 0
            const second = render(<StrictMode><StoredChat /></StrictMode>)
            expect(second.queryByRole('status')).not.toBeNull()
            expect(second.container.querySelector('[data-bubble-key="k1800"]')).toBeNull()
            await waitFor(() => {
                const anchor = second.container.querySelector('[data-bubble-key="k299"]')
                expect(anchor?.getBoundingClientRect().top).toBe(-11)
            })
            expect(completedCursors).toEqual([801, 701, 601, 501, 401, 301])
            expect(second.container.querySelectorAll('[data-bubble-key]').length).toBeLessThanOrEqual(800)
            second.unmount()
        } finally {
            clearMessageWindow(sessionId)
            restore()
            Element.prototype.getBoundingClientRect = originalRect
        }
    })

    it('主动回到最新消息后离开，不保留旧历史锚点', () => {
        const restore = mockLayout({ scrollHeight: 5000, clientHeight: 400 })
        try {
            const ref = createRef<BubbleListChatHandle>()
            const onLeavePosition = vi.fn()
            const { container, unmount } = render(<BubbleListChat
                ref={ref}
                items={Array.from({ length: 1000 }, (_, i) => item(`k${i}`))}
                initialPosition={{ anchors: [{ key: 'k139', offset: 0 }], oldestSeq: 1 }}
                hasNextPage={false}
                isFetchingNextPage={false}
                onLoadMore={() => {}}
                onLeavePosition={onLeavePosition}
            />)
            act(() => ref.current?.scrollToBottom('smooth'))
            expect(container.querySelector('[data-bubble-key="k139"]')).toBeNull()
            expect(container.querySelector('[data-bubble-key="k999"]')).not.toBeNull()
            expect(container.querySelector('.ant-bubble-list-scroll-box')?.scrollTop).toBe(4600)
            unmount()
            expect(onLeavePosition).toHaveBeenCalledWith(null)
        } finally {
            restore()
        }
    })

    it.each([
        { oldestSeq: 200, calls: 0, name: '当时看过的历史已在窗口但锚点已删除' },
        { oldestSeq: 300, calls: 1, name: '补拉失败或游标没有推进' },
    ])('$name时结束恢复、不循环请求', async ({ oldestSeq, calls }) => {
        const restore = mockLayout({ scrollHeight: 5000, clientHeight: 400 })
        try {
            const onLoadMore = vi.fn(async () => {})
            const { container, unmount } = render(<BubbleListChat
                items={[item('k500')]}
                initialPosition={{ anchors: [{ key: 'deleted', offset: 0 }], oldestSeq: 200 }}
                oldestSeq={oldestSeq}
                hasNextPage
                isFetchingNextPage={false}
                onLoadMore={onLoadMore}
            />)
            await waitFor(() => expect(container.querySelector('.ant-bubble-list-scroll-box')?.scrollTop).toBe(4600))
            expect(onLoadMore).toHaveBeenCalledTimes(calls)
            unmount()
        } finally {
            restore()
        }
    })

    it('请求悬挂时到期显示最新内容，不再等待或补拉', () => {
        vi.useFakeTimers()
        const restore = mockLayout({ scrollHeight: 5000, clientHeight: 400 })
        try {
            const onLoadMore = vi.fn<(signal?: AbortSignal) => Promise<void>>(() => new Promise(() => {}))
            const { container, unmount } = render(<BubbleListChat
                items={[item('k500')]}
                initialPosition={{ anchors: [{ key: 'k199', offset: 0 }], oldestSeq: 100 }}
                oldestSeq={300}
                hasNextPage
                isFetchingNextPage={false}
                onLoadMore={onLoadMore}
            />)
            expect(container.querySelector('[data-bubble-key="k500"]')).toBeNull()
            act(() => vi.advanceTimersByTime(10_000))
            expect(container.querySelector('[data-bubble-key="k500"]')).not.toBeNull()
            expect(container.querySelector('.ant-bubble-list-scroll-box')?.scrollTop).toBe(4600)
            expect(onLoadMore).toHaveBeenCalledTimes(1)
            expect(onLoadMore.mock.lastCall?.[0]?.aborted).toBe(true)
            unmount()
        } finally {
            restore()
        }
    })

    it('已缓存的旧消息不在末尾窗口时，恢复仍将它纳入有限渲染窗口', () => {
        const restore = mockLayout({ scrollHeight: 50000, clientHeight: 400 })
        try {
            const { container, unmount } = render(<BubbleListChat
                items={Array.from({ length: 1000 }, (_, i) => item(`k${i}`))}
                initialPosition={{ anchors: [{ key: 'k139', offset: 0 }], oldestSeq: 1 }}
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

describe('BubbleListChat 栏侧留白滚动', () => {
    it('留白向上滚离贴底，列表和编辑控件不被重复滚动', () => {
        const restoreLayout = mockLayout({ scrollHeight: 1000, clientHeight: 500 })
        const surface = document.body.appendChild(document.createElement('div'))
        const onReadingChange = vi.fn()
        try {
            const { container } = render(
                <>
                    <BubbleListChat
                        items={[item('k0')]}
                        hasNextPage={false}
                        isFetchingNextPage={false}
                        onLoadMore={() => {}}
                        onReadingChange={onReadingChange}
                        wheelBackground={surface}
                    />
                    <textarea />
                </>,
                { container: surface },
            )
            const box = container.querySelector<HTMLElement>('.ant-bubble-list-scroll-box')!
            expect(box.scrollTop).toBe(500)
            const wheel = (target: Element, init: WheelEventInit = {}) => fireEvent.wheel(target, { deltaY: -100, ...init })
            expect(wheel(surface, { ctrlKey: true })).toBe(true)
            expect(wheel(surface, { deltaX: 200 })).toBe(true)
            expect(wheel(container.querySelector('textarea')!)).toBe(true)
            expect(box.scrollTop).toBe(500)
            expect(onReadingChange).toHaveBeenLastCalledWith(false)
            expect(wheel(surface)).toBe(false)
            expect(box.scrollTop).toBe(400)
            expect(onReadingChange).toHaveBeenLastCalledWith(true)
            expect(wheel(box)).toBe(true) // jsdom 无默认滚动；断言桥接没有再次操作列表。
            expect(box.scrollTop).toBe(400)
            expect(wheel(surface, { deltaY: 1, deltaMode: 2 })).toBe(false)
            expect(box.scrollTop).toBe(500)
            expect(wheel(surface, { deltaY: 100 })).toBe(true) // 已触底，没消费手势。
        } finally {
            cleanup()
            surface.remove()
            restoreLayout()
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
