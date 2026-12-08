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
 * useQuoteCommentDraft（引用评论浮层草稿 + 关闭时的焦点归还）行为测试。
 *
 * 回归背景（2026-12-09 真机）：评论浮层 autoFocus 借走输入框焦点，关闭时浮层卸载、
 * 焦点落回 body——Android 虚拟键盘不跟随收起，留下「键盘在、无光标、无法输入」。
 * 这里锁定的契约：浮层持有焦点时关闭，必须**先**把焦点交还输入框**再**卸载浮层。
 */

import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, act, cleanup } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { useQuoteCommentDraft, type QuoteCommentDraft } from '@/features/chat/useQuoteCommentDraft'

afterEach(cleanup)

const draft: QuoteCommentDraft = { uid: 'q1', rect: new DOMRect(10, 100, 200, 20), rects: [] }

/** 测试控制器：由宿主组件在渲染时交出 hook 的三个入口 */
interface Controls {
    setDraft: (d: QuoteCommentDraft) => void
    close: () => void
    dismiss: () => void
}
let controls: Controls

interface HarnessProps {
    returnFocusTo: () => void
}

/** 宿主：输入框（归还目标）+ 由 draft 驱动的评论浮层（autoFocus 输入框，同真实浮层形态） */
function Harness({ returnFocusTo }: HarnessProps) {
    const { draft: current, setDraft, close, dismiss } = useQuoteCommentDraft({ returnFocusTo })
    controls = { setDraft, close, dismiss }
    return (
        <>
            <div data-testid="composer" contentEditable tabIndex={0} />
            {current && (
                <div data-quote-layer="comment">
                    <textarea autoFocus data-testid="comment" />
                </div>
            )}
        </>
    )
}

function renderHarness(returnFocusTo: () => void = () => {
    screen.getByTestId('composer').focus()
}) {
    return render(<Harness returnFocusTo={returnFocusTo} />)
}

/** 打开评论浮层（等价「添加到对话」）：autoFocus 让浮层内输入框拿到焦点 */
function openCommentLayer() {
    act(() => controls.setDraft(draft))
    const comment = screen.getByTestId('comment')
    comment.focus()
    expect(document.activeElement).toBe(comment)
    return comment
}

const activeId = () => (document.activeElement as HTMLElement | null)?.getAttribute('data-testid') ?? document.activeElement?.tagName

describe('useQuoteCommentDraft（评论浮层关闭时的焦点归还）', () => {
    it('浮层持有焦点时关闭：先交还输入框再卸载浮层（焦点不经 body）', () => {
        const focusOrder: string[] = []
        renderHarness(() => {
            // 移交瞬间浮层必须仍在文档里：焦点从浮层直接转给输入框，而不是「卸载 → 落 body」
            focusOrder.push(`layerMounted=${!!document.querySelector('[data-quote-layer="comment"]')}`)
            screen.getByTestId('composer').focus()
        })
        openCommentLayer()

        act(() => controls.close())

        expect(screen.queryByTestId('comment')).toBeNull()
        expect(focusOrder).toEqual(['layerMounted=true'])
        expect(activeId()).toBe('composer')
    })

    it('焦点已不在浮层内时不抢焦点（用户已移焦别处，关闭只是收尾）', () => {
        const returnFocusTo = vi.fn()
        renderHarness(returnFocusTo)
        openCommentLayer()
        screen.getByTestId('composer').focus()

        act(() => controls.close())

        expect(screen.queryByTestId('comment')).toBeNull()
        expect(returnFocusTo).not.toHaveBeenCalled()
        expect(activeId()).toBe('composer')
    })

    it('点浮层外关闭：不移交焦点（归宿交给浏览器对这次点击的默认行为）', () => {
        const returnFocusTo = vi.fn()
        renderHarness(returnFocusTo)
        openCommentLayer()

        act(() => controls.dismiss())

        expect(screen.queryByTestId('comment')).toBeNull()
        expect(returnFocusTo).not.toHaveBeenCalled()
    })

    it('归还目标无法聚焦（输入区被遮罩盖住）：浮层照常关闭，不抛错', () => {
        renderHarness(() => {})
        openCommentLayer()

        expect(() => act(() => controls.close())).not.toThrow()
        expect(screen.queryByTestId('comment')).toBeNull()
    })
})
