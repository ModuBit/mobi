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

import { useLayoutEffect, useRef } from 'react'
import { dedupeQuotes, extractQuotesFromEditorStateJSON, getDraft, saveDraft } from '@/core/lib/composerDrafts'
import type { FileAttachment } from '@/core/lib/fileAttachments'
import { bucketCompletedAttachments, fileRefToPlaceholderAttachment } from '@/core/lib/fileAttachments'
import { QUOTE_MAX_COUNT, type ComposerQuoteRef, type PendingQuoteRef } from '@/domain/chat/composerSegments'

interface UseComposerDraftState {
    text: string
    attachments: FileAttachment[]
    /** 当前引用条目（保存进 quotes 桶；ComposerQuoteRef 结构兼容 PendingQuoteRef 直存） */
    quotes: ComposerQuoteRef[]
    /** 结构化草稿读出（卸载保存时调）：返回 TipTap EditorState JSON，空/未就绪返回 null 则只存 text 单路 */
    getEditorState?: () => string | null
}

interface UseComposerDraftSetters {
    setText: (text: string) => void
    setAttachments: (attachments: FileAttachment[]) => void
    setQuotes: (quotes: PendingQuoteRef[]) => void
    /** 结构化草稿回填：解析失败由实现方静默 no-op（此时 setText 的文本兜底已生效） */
    applyEditorState?: (json: string) => void
}

/**
 * 管理 composer 草稿的保存/恢复生命周期（P5 分段持久化：text + 附件双桶 + 引用；
 * 结构化双路：editorState JSON 优先、纯文本兜底）。
 *
 * - 挂载 / sessionId 变化：延迟一帧从草稿库恢复 text + 文件/图片/引用分段；
 *   文件引用还原为占位附件（不再上传），随后由会话页渲染层按扩展名兜底重新分桶
 *   （isImageFileAttachment），与保存时的投影语义自洽
 * - 结构化双路：draft.editorState 存在时先 setText（文本兜底）再 applyEditorState
 *   （成功即覆盖前者结果，无需探测成败——顺序保证终态正确；解析失败由实现方 no-op）
 * - 卸载 / sessionId 切走：把当前分段经 bucketCompletedAttachments 投影后存入旧 sessionId 草稿；
 *   同时经 getEditorState 读出结构化快照（正文富文本），一并持久化
 * - 刷新/关闭页面：React 清理不执行，保存还挂在 pagehide（及 visibilitychange-hidden）上
 * - draftReady 守卫：恢复完成前不保存，避免初始空态覆盖真实草稿
 *
 * @param sessionId 当前会话 id；undefined 时跳过读写
 */
export function useComposerDraft(
    sessionId: string | undefined,
    state: UseComposerDraftState,
    setters: UseComposerDraftSetters,
    restoreBeforePaint = false,
): void {
    // 用 ref 镜像最新值，使卸载时的清理函数能读到最新 text/attachments（避免闭包陈旧）
    const textRef = useRef(state.text)
    textRef.current = state.text
    const attachmentsRef = useRef(state.attachments)
    attachmentsRef.current = state.attachments
    const quotesRef = useRef(state.quotes)
    quotesRef.current = state.quotes
    const getEditorStateRef = useRef(state.getEditorState)
    getEditorStateRef.current = state.getEditorState

    // 恢复完成守卫：rAF 内恢复完成后置 true；未完成即卸载则跳过保存
    const draftReadyRef = useRef(false)

    // setters 解构进 deps：当前各 setter 为稳定引用（useState setter），
    // effect 实际仅在 sessionId 变化时重跑；显式声明依赖避免未来 setter 变为不稳定时静默用过期闭包
    const { setText, setAttachments, setQuotes, applyEditorState } = setters

    // 只在进入新会话时选恢复时机；调节窗口绝不能重灌正在编辑的草稿。
    const restoreBeforePaintRef = useRef(restoreBeforePaint)
    restoreBeforePaintRef.current = restoreBeforePaint
    useLayoutEffect(() => {
        if (!sessionId) return
        const currentSessionId = sessionId

        const restore = () => {
            const draft = getDraft(currentSessionId)
            if (draft) {
                if (draft.text) setText(draft.text)
                // 结构化优先：text 已写入兜底，结构化恢复成功后覆盖（顺序即正确性）
                if (draft.editorState) applyEditorState?.(draft.editorState.json)
                // 双桶合一还原为占位附件数组；分桶语义由渲染层派生时按扩展名兜底重建
                const refs = [...draft.files, ...draft.images]
                if (refs.length > 0) {
                    setAttachments(refs.map(fileRefToPlaceholderAttachment))
                }
                // 引用恢复：quotes 桶为主；引用 chip 时代（已退役）的旧草稿把引用存在
                // editorState 快照里而桶为空——从快照摘出合并（按同键判重），引用不丢
                const carried = draft.editorState ? extractQuotesFromEditorStateJSON(draft.editorState.json) : []
                const merged = dedupeQuotes([...draft.quotes, ...carried])
                if (merged.length > 0) setQuotes(merged.slice(0, QUOTE_MAX_COUNT))
            }
        }
        // 手机首帧即按恢复后的草稿决定形态；仍等一帧再允许存盘，避免 StrictMode
        // 紧接着模拟卸载时把尚未提交的初始空状态写回草稿库。
        const beforePaint = restoreBeforePaintRef.current
        if (beforePaint) restore()
        const frame = requestAnimationFrame(() => {
            if (!beforePaint) restore()
            draftReadyRef.current = true
        })

        // 恢复完成守卫置位后，保存动作可供三条路径复用：
        // 卸载/切会话（React 清理）、页面卸载（pagehide——刷新/关闭时 React 清理不执行）、
        // 页面隐藏（visibilitychange，移动端切后台可能不派发 pagehide）
        const persist = () => {
            if (!draftReadyRef.current) return
            const editorStateJson = getEditorStateRef.current?.() ?? null
            saveDraft(currentSessionId, {
                text: textRef.current,
                ...bucketCompletedAttachments(attachmentsRef.current),
                quotes: quotesRef.current,
                ...(editorStateJson ? { editorState: { v: 1 as const, json: editorStateJson } } : {}),
            })
        }
        const onPageHide = () => persist()
        const onVisibilityChange = () => {
            if (document.visibilityState === 'hidden') persist()
        }
        window.addEventListener('pagehide', onPageHide)
        document.addEventListener('visibilitychange', onVisibilityChange)

        return () => {
            cancelAnimationFrame(frame)
            window.removeEventListener('pagehide', onPageHide)
            document.removeEventListener('visibilitychange', onVisibilityChange)
            // 仅在恢复已完成时保存，避免挂载即卸载的空态覆盖真实草稿。
            // 存储形态为完整分段：text + 完成附件双桶投影 + 引用 + 结构化快照（可选）
            persist()
            draftReadyRef.current = false
        }
    }, [sessionId, setText, setAttachments, setQuotes, applyEditorState])
}
