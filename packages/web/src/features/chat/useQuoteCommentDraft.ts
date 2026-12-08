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

import { useCallback, useRef, useState } from 'react'

/** 评论浮层的待办草稿：uid 寻址 composer 条目，rects = 捕获时冻结的选区行盒（SelectionGhost 用） */
export interface QuoteCommentDraft {
    uid: string
    initialComment?: string
    rect: DOMRect
    rects: DOMRect[]
}

export interface UseQuoteCommentDraftOptions {
    /** 焦点归还目标：composer 的聚焦入口（浮层关闭时焦点交还给它） */
    returnFocusTo: () => void
}

/** 评论浮层身份标记：与 QuoteCommentInput 的浮层根节点、调用方的浮层外点击判定同一属性 */
const COMMENT_LAYER_SELECTOR = '[data-quote-layer="comment"]'

/**
 * 引用评论浮层的草稿状态与关闭编排（「焦点归还」单源）。
 *
 * 评论浮层靠 autoFocus 借走输入框的焦点来输入评论。关闭时若任由持有焦点的浮层直接
 * 卸载，焦点会落回 body——桌面只是光标没了，Android 上虚拟键盘不跟随收起，留下
 * 「键盘在、无光标、无法输入」（2026-12-09 真机报告「选中文本 → 添加到对话后输入不了」；
 * 与 2026-11-10 瞬态禁用没收焦点同一类问题）。
 *
 * 所以显式关闭（✓ 保存 / × 关闭 / Esc / 滚动取消）一律**先把焦点交还输入框，再卸载
 * 浮层**：焦点在两个可编辑元素之间直接转移，全程不落 body。移交必须在卸载前同步做——
 * 卸载后再补聚焦，焦点已经过 body 一跳，Android 输入法在那一跳之后留不留键盘不可控。
 *
 * 点浮层外关闭（dismiss）刻意不归还：用户正在点别的东西，焦点归宿交给浏览器对这次
 * 按下的默认行为（点输入框自己会聚焦，点其它可聚焦元素会落到它上面）。此处抢先把
 * 焦点交给输入框，反而会在「点到不可聚焦区域」时留下焦点在输入框、选区在别处的错位。
 */
export function useQuoteCommentDraft({ returnFocusTo }: UseQuoteCommentDraftOptions) {
    const [draft, setDraft] = useState<QuoteCommentDraft | null>(null)
    // 回调经 ref 透传：调用方通常传 inline 闭包，不因引用变化让 close 换身份
    const returnFocusToRef = useRef(returnFocusTo)
    returnFocusToRef.current = returnFocusTo

    /** 显式关闭：浮层仍持有焦点时先交还输入框，再卸载 */
    const close = useCallback(() => {
        const active = document.activeElement
        // 浮层不持有焦点 = 用户已把焦点移到别处，关闭只是收尾，不抢回来
        if (active instanceof Element && active.closest(COMMENT_LAYER_SELECTOR)) {
            returnFocusToRef.current()
        }
        setDraft(null)
    }, [])

    /** 点浮层外关闭：不动焦点（见 doc） */
    const dismiss = useCallback(() => setDraft(null), [])

    return { draft, setDraft, close, dismiss }
}
