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

import { useCallback, useEffect, useRef, useState } from 'react'
import { usePageFeedback } from '@/core/feedback/usePageFeedback'
import { useSaveFile } from '@/core/data/hooks/mutations/useSaveFile'
import { AUTOSAVE_DEBOUNCE_MS } from '@/core/config/editConfig'

export interface FileEditorState {
    /** 当前编辑内容（draft 为 null 时回退到 baseText，即磁盘原文） */
    draft: string
    dirty: boolean
    saving: boolean
    /** OCC 冲突（保存返回 409）；null 表示无冲突 */
    conflict: { currentEtag: string } | null
    /** 更新草稿（编辑器 onChange），触发 debounce 自动保存 */
    update: (text: string) => void
    /** 立即保存（手动 Ctrl/Cmd+S / 关 tab flush）。返回是否成功（无冲突） */
    saveNow: () => Promise<{ ok: boolean }>
    /** 强制覆盖（冲突后用户选「强制覆盖」），跳过 OCC */
    forceOverwrite: () => Promise<void>
    /** 丢弃本地修改（冲突后用户选「重新加载」，配合外部按 currentEtag 重拉 content） */
    reload: () => void
}

/**
 * 文件编辑状态机：draft 跟踪 + debounce 3s 自动保存 + etag OCC 冲突处理。
 *
 * **闭包陷阱规避**：draft/baseEtag 同时用 ref 持有，doSave 从 ref 读最新值。
 * 否则 `update` 里 setTimeout 回调捕获的 doSave 闭包会持有 stale draft
 * （setDraft 异步 re-render，update 调用那一刻的 draft 是旧值），
 * 导致 debounce 自动保存读到"倒数第二次输入"甚至不保存。
 */
export function useFileEditor(
    sessionId: string,
    filePath: string,
    initial: { text: string; etag: string },
): FileEditorState {
    const feedback = usePageFeedback()
    const [baseText, setBaseText] = useState(initial.text)
    const [draft, setDraft] = useState<string | null>(null)
    const [conflict, setConflict] = useState<{ currentEtag: string } | null>(null)
    const [saving, setSaving] = useState(false)

    // refs：让 setTimeout / useCallback 闭包读到最新值，规避闭包陷阱
    const draftRef = useRef<string | null>(null)
    const baseEtagRef = useRef(initial.etag)

    const { mutateAsync: saveAsync } = useSaveFile(sessionId)
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

    // 同步 draft state + ref
    const setDraftSync = useCallback((v: string | null) => {
        draftRef.current = v
        setDraft(v)
    }, [])

    // 文件切换（filePath 变）：无条件清本地编辑 + 冲突态（新文件新基线由下方 auto-sync 设）
    useEffect(() => {
        setDraftSync(null)
        setConflict(null)
    }, [filePath, setDraftSync])

    // 基线跟随磁盘版本：draft===null（无本地编辑）时，把 baseText/baseEtag 同步到 initial。
    // draft≠null（用户在编辑）时跳过，保护编辑——由保存时 OCC（baseEtag 不符→conflict）兜底。
    // 这样 OCC reload（setDraft(null) + invalidate meta）后，refetch 拿到磁盘最新自动回填。
    useEffect(() => {
        if (draftRef.current === null) {
            baseEtagRef.current = initial.etag
            setBaseText(initial.text)
        }
    }, [filePath, initial.text, initial.etag])

    const dirty = draft !== null && draft !== baseText

    const doSave = useCallback(async (force: boolean): Promise<{ ok: boolean }> => {
        const curDraft = draftRef.current
        if (curDraft === null) return { ok: true }
        setSaving(true)
        setConflict(null)
        try {
            const r = await saveAsync({
                path: filePath,
                content: new TextEncoder().encode(curDraft),
                baseEtag: baseEtagRef.current,
                force,
            })
            if (r.conflict) {
                setConflict({ currentEtag: r.currentEtag ?? '' })
                return { ok: false }
            }
            if (r.error) {
                // 业务错误（CLI rpcError 经 daemon 包成 500，或断网）→ 提示用户，避免静默失败。
                // 旧逻辑此处静默返回 ok:false，UI 无任何反馈，用户误以为已保存。
                feedback.error(r.error)
                return { ok: false }
            }
            // 成功：推进 baseEtag/baseText，清 draft
            if (r.etag) baseEtagRef.current = r.etag
            setBaseText(curDraft)
            setDraftSync(null)
            // 不 invalidate meta/content：编辑器已自管 baseEtag/baseText/draft，
            // invalidate 会触发 meta refetch → etag 变 → content refetch → text 中间态
            // 回灌编辑器 → 闪屏/光标丢失/dispatch→onChange 循环。
            // Claude 改文件由下次保存的 OCC（baseEtagRef 对比 cli currentEtag）兜底。
            return { ok: true }
        } finally {
            setSaving(false)
        }
    }, [saveAsync, filePath, sessionId, setDraftSync, feedback])

    const update = useCallback((text: string) => {
        setConflict(null)
        // 同值/无变更短路（纵深防御）：编辑器噪音（挂载、程序性事务回灌）或「撤销回
        // 原文」都不算编辑——清 draft、取消待保存，杜绝「打开文件即自动保存」。
        // 注意 markdown 编辑器的 round-trip 归一化产物 ≠ 原文，此短路挡不住它，
        // 根治靠编辑器侧的 emitUpdate:false / setEditable 守卫（见 MarkdownEditorView）
        if (text === baseText) {
            if (timer.current) { clearTimeout(timer.current); timer.current = null }
            setDraftSync(null)
            return
        }
        // 重复同值 onChange：待保存 timer 已在跑，不重设（避免无限顺延）
        if (text === draftRef.current) return
        setDraftSync(text)
        if (timer.current) clearTimeout(timer.current)
        timer.current = setTimeout(() => { void doSave(false) }, AUTOSAVE_DEBOUNCE_MS)
    }, [doSave, setDraftSync, baseText])

    const saveNow = useCallback(() => {
        if (timer.current) { clearTimeout(timer.current); timer.current = null }
        return doSave(false)
    }, [doSave])

    const forceOverwrite = useCallback(async () => {
        if (timer.current) { clearTimeout(timer.current); timer.current = null }
        await doSave(true)
    }, [doSave])

    const reload = useCallback(() => {
        setDraftSync(null)
        setConflict(null)
    }, [setDraftSync])

    // 卸载清定时器
    useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])

    return {
        draft: draft ?? baseText,
        dirty,
        saving,
        conflict,
        update,
        saveNow,
        forceOverwrite,
        reload,
    }
}
