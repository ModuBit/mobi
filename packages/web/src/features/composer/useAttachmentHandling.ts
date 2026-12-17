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

import { useState, useCallback, useRef, useEffect } from 'react'
import { usePageFeedback } from '@/core/feedback/usePageFeedback'
import type { DirectoryCapabilities } from '@/core/data/hooks/queries/useDirectoryCapabilities'
import type { FileAttachment } from '@/core/lib/fileAttachments'
import { createFileAttachment, validateFile, getAcceptExtensions } from '@/core/lib/fileAttachments'
import { extractApiError, isNetworkError } from '@/core/data/api/client'
import { useIsMobile } from '@/core/data/hooks/useMediaQuery'
import type { UploadFileResponse } from '@/core/data/api/types'
import type { SketchMark } from '@mobi/shared'

// 粘贴图片 MIME → 扩展名
const MIME_TO_EXT: Record<string, string> = {
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/gif': '.gif',
    'image/webp': '.webp',
    'image/svg+xml': '.svg',
    'image/bmp': '.bmp',
}

/** 超过此字符数的纯文本粘贴自动转为 .txt 附件 */
const PASTE_TEXT_ATTACHMENT_THRESHOLD = 1000

// 粘贴非图片 MIME → 扩展名
const NON_IMAGE_MIME_TO_EXT: Record<string, string> = {
    'application/pdf': '.pdf',
    'text/plain': '.txt',
    'text/csv': '.csv',
    'text/html': '.html',
    'text/markdown': '.md',
    'application/json': '.json',
    'application/zip': '.zip',
    'application/xml': '.xml',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
    'application/msword': '.doc',
    'application/vnd.ms-excel': '.xls',
    'application/vnd.ms-powerpoint': '.ppt',
}

/** 从图片 MIME 类型推断文件扩展名，未知类型回退到 .png */
function imageExtFromMime(mimeType: string): string {
    return MIME_TO_EXT[mimeType] ?? '.png'
}

/**
 * 统一的附件管理 hook
 *
 * 封装上传、删除、粘贴、拖拽等附件操作，
 * 供 ChatComposer 和 NewSessionPage 共享
 *
 * @param sessionId 当前会话 id；NewSessionPage（创建前）传 undefined。
 *                  同实例下 sessionId 变化（TanStack Router 复用组件切换会话）时，
 *                  会中止进行中的上传并清空附件，避免孤儿文件与跨 session 污染。
 */
export function useAttachmentHandling(
    sessionId: string | undefined,
    capabilities: DirectoryCapabilities,
    controlsDisabled = false,
) {
    const feedback = usePageFeedback()
    const isMobile = useIsMobile()
    const [attachments, setAttachments] = useState<FileAttachment[]>([])
    const [isPickingFile, setIsPickingFile] = useState(false)
    const pickerRef = useRef<{ dispose: () => void } | null>(null)
    const abortControllersRef = useRef<Map<string, AbortController>>(new Map())

    // 拖拽状态（计数器解决子元素间 dragenter/dragleave 频繁触发问题）
    const [isDragOver, setIsDragOver] = useState(false)
    const dragCounterRef = useRef(0)

    // sessionId 变化或组件卸载：中止所有进行中的上传 + 清空附件
    // （同实例切换会话时 useAttachmentHandling 不随 sessionId 自然重置，需显式清理，
    // 否则上个 session 的上传完成回调会污染下个 session 的附件列表，并产生孤儿服务器文件）
    useEffect(() => {
        // 首次挂载：abortControllersRef 与 attachments 都已是初始空态，无需操作
        return () => {
            pickerRef.current?.dispose()
            pickerRef.current = null
            setIsPickingFile(false)
            abortControllersRef.current.forEach(c => c.abort())
            abortControllersRef.current.clear()
            setAttachments([])
            dragCounterRef.current = 0
            setIsDragOver(false)
        }
    }, [sessionId])

    // 控件禁用（会话失活/归档/local 只读）时重置拖拽计数，防止 handler 卸载后计数残留导致覆盖层永久失效
    useEffect(() => {
        if (controlsDisabled) {
            dragCounterRef.current = 0
            setIsDragOver(false)
        }
    }, [controlsDisabled])

    // 上传附件到服务器（replacePath 非空 = 同 path 原子替换，附件 id/path/文件名不变）
    const uploadAttachment = useCallback(async (attachmentId: string, file: File, replacePath?: string) => {
        const controller = new AbortController()
        abortControllersRef.current.set(attachmentId, controller)
        try {
            // onProgress 节流：XHR 每 16-50ms 回调，直接 setAttachments 会高频 re-render AttachmentList
            // 仅每 5% 或每 100ms 或完成（p>=100）时更新，re-render 次数降 ~10-20x
            let lastPercent = 0
            let lastTime = 0
            const onProgress = (p: number) => {
                const now = Date.now()
                if (p - lastPercent >= 5 || now - lastTime >= 100 || p >= 100) {
                    lastPercent = p
                    lastTime = now
                    setAttachments(prev => prev.map(a =>
                        a.id === attachmentId ? { ...a, progress: p } : a
                    ))
                }
            }
            const response = replacePath !== undefined
                ? await capabilities.replaceUpload(replacePath, file, {
                    signal: controller.signal,
                    onProgress,
                })
                : await capabilities.uploadFile(file, {
                    signal: controller.signal,
                    onProgress,
                })
            const data = response.data as UploadFileResponse
            if (import.meta.env.DEV) console.log('[Upload] 响应', attachmentId, data)
            // 替换成功 path 不变（即 replacePath）；常规上传取服务端返回的新 path
            if (data.success && (replacePath !== undefined || data.path)) {
                setAttachments(prev => prev.map(a =>
                    a.id === attachmentId
                        ? { ...a, status: 'complete' as const, path: replacePath ?? data.path }
                        : a
                ))
            } else {
                setAttachments(prev => prev.map(a =>
                    a.id === attachmentId
                        ? { ...a, status: 'error' as const, error: data.error || '上传失败' }
                        : a
                ))
            }
        } catch (err) {
            if (import.meta.env.DEV) console.error('[Upload] 上传失败', attachmentId, err)
            if (controller.signal.aborted) return
            setAttachments(prev => prev.map(a =>
                a.id === attachmentId
                    ? {
                        ...a, status: 'error' as const,
                        // 断网时 message 是英文 "Network Error"，换中文提示；其余走
                        // 业务 detail 提取（core 原语，domain 的 describeActionError 需 t）
                        error: isNetworkError(err) ? '网络连接中断' : extractApiError(err),
                    }
                    : a
            ))
        } finally {
            abortControllersRef.current.delete(attachmentId)
        }
    }, [capabilities])

    // 校验并上传文件列表（粘贴 / 拖拽 / 选择文件共享）
    const processFiles = useCallback((files: File[]) => {
        if (import.meta.env.DEV) console.log('[Upload] processFiles', files.map(f => `${f.name}(${f.size})`))
        for (const file of files) {
            const error = validateFile(file)
            if (error) {
                feedback.warning(error)
                continue
            }
            const attachment = createFileAttachment(file)
            setAttachments(prev => [...prev, attachment])
            uploadAttachment(attachment.id, file)
        }
    }, [uploadAttachment, feedback])

    /**
     * 打开系统选择器（+ 面板分项入口）。
     * - file：文件选择器。PC 带 accept 白名单（桌面对话框类型过滤是便利）；移动端不带——
     *   iOS 见媒体 accept 会弹「拍照/录像/照片和视频」三选且无法进文件 App，不带 accept
     *   则 iOS 落文件 App（照片/云盘/本地全能选）；Android 对空/含媒体 accept 都会先弹
     *   系统 chooser（多来源选择是系统级 UX，无法绕过），chooser 内选「文件」即完整文件
     *   管理器。白名单校验仍由 processFiles 在代码层兜底（各端同一逻辑）
     * - photo/video：移动端专属。accept 必须单一类型，Android Chrome 才尊重 capture
     *   直开相机/摄像机（混合类型如 image/*,video/* 会忽略 capture 落到媒体选择器）
     */
    const handleAttach = useCallback((source: 'file' | 'photo' | 'video' = 'file', onPickerExit?: (returned: boolean) => void) => {
        const input = document.createElement('input')
        input.type = 'file'
        input.multiple = source === 'file'
        if (source === 'photo') {
            input.accept = 'image/*'
            input.capture = 'environment'
        } else if (source === 'video') {
            input.accept = 'video/*'
            input.capture = 'environment'
        } else if (!isMobile) {
            input.accept = getAcceptExtensions()
        }
        pickerRef.current?.dispose()
        const selection = new AbortController()
        const pageReturn = new AbortController()
        const transaction = { dispose: () => { selection.abort(); pageReturn.abort() } }
        pickerRef.current = transaction
        setIsPickingFile(true)

        // 有些宿主取消或拦截选择器时不派发 cancel。用户回到页面或开始下一次交互
        // 就解除界面保持；不取消同一个选择事务，稍后到达的 change 仍能提交文件。
        const releaseLayout = (returned: boolean) => {
            if (pageReturn.signal.aborted) return
            pageReturn.abort()
            onPickerExit?.(returned)
            setIsPickingFile(false)
        }
        let leftPage = false
        const onPageReturn = () => { if (leftPage && !document.hidden) releaseLayout(true) }
        const onNextInteraction = () => releaseLayout(false)
        const pageOptions = { capture: true, signal: pageReturn.signal }
        window.addEventListener('blur', () => { leftPage = true }, { signal: pageReturn.signal })
        window.addEventListener('focus', onPageReturn, { signal: pageReturn.signal })
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) leftPage = true
            else onPageReturn()
        }, pageOptions)
        document.addEventListener('pointerdown', onNextInteraction, pageOptions)
        document.addEventListener('keydown', onNextInteraction, pageOptions)

        const finish = (returned: boolean) => {
            if (pickerRef.current !== transaction) return false
            pickerRef.current = null
            releaseLayout(returned)
            transaction.dispose()
            return true
        }
        input.addEventListener('cancel', () => finish(true), { signal: selection.signal })
        input.addEventListener('change', () => {
            if (finish(true) && input.files) processFiles(Array.from(input.files))
        }, { signal: selection.signal })
        if (import.meta.env.DEV) console.log('[Upload] handleAttach → input.click()')
        try {
            input.click()
        } catch (err) {
            finish(false)
            throw err
        }
    }, [processFiles, isMobile])

    /**
     * 画板产物进附件（新建与重编辑共用的装配内核）：完成导出的内嵌 scene PNG 直接
     * 上传（不经文件选择器），携带 sketch 标记（重编辑入口判据）。
     * - 新建（replaceId 空）：新附件 + 常规上传。
     * - 重编辑（replaceId + replacePath 非空）：同 path 原子替换（服务端 replaceUpload），
     *   附件 id / path / 文件名全部不变，草稿与既有引用零改动，不产生孤儿文件。
     *   replacePath 缺失（旧附件未上传完成 / 上传失败 / 恢复态占位无 path）退化为
     *   移除旧 + 新传新文件——旧文件服务端不存在或无引用，无孤儿可言。
     * 上传失败 toast + 附件卡错误态，画板内容已由调用方保留（Drawer 未关闭路径）/
     * 可重新导出，无静默丢失。
     */
    const addSketchFile = useCallback((file: File, sketch: SketchMark, replaceId?: string, replacePath?: string) => {
        const error = validateFile(file)
        if (error) {
            feedback.warning(error)
            return
        }
        if (replaceId && replacePath) {
            setAttachments(prev => prev.map(a =>
                a.id === replaceId
                    ? { ...a, file, status: 'uploading' as const, progress: 0, sketch }
                    : a
            ))
            void uploadAttachment(replaceId, file, replacePath)
            return
        }
        const attachment: FileAttachment = { ...createFileAttachment(file), sketch }
        setAttachments(prev => [...prev.filter(a => a.id !== replaceId), attachment])
        void uploadAttachment(attachment.id, file)
    }, [uploadAttachment, feedback])

    const handleRemoveAttachment = useCallback((id: string) => {
        const controller = abortControllersRef.current.get(id)
        if (controller) {
            controller.abort()
            abortControllersRef.current.delete(id)
        }
        setAttachments(prev => {
            const attachment = prev.find(a => a.id === id)
            if (attachment?.status === 'complete' && attachment.path) {
                capabilities.deleteUpload(attachment.path).catch(() => {
                    // 删除失败静默处理
                })
            }
            return prev.filter(a => a.id !== id)
        })
    }, [capabilities])

    // 粘贴上传处理
    const handlePaste = useCallback((e: React.ClipboardEvent) => {
        const items = e.clipboardData?.items
        if (!items) return

        // 检测是否有文件项
        const fileItems = Array.from(items).filter(item => item.kind === 'file')
        if (fileItems.length === 0) {
            // 无文件项：进入纯文本粘贴判定
            // clipboardData.getData('text/plain') 同步返回文本，无需异步 getAsString
            const text = e.clipboardData.getData('text/plain')
            if (text.length > PASTE_TEXT_ATTACHMENT_THRESHOLD) {
                const file = new File([text], 'pasted-text.txt', { type: 'text/plain' })
                // 先校验：失败（如超 50MB）则不阻止默认插入，避免静默丢失粘贴内容
                const error = validateFile(file)
                if (error) {
                    feedback.warning(error)
                    return
                }
                // 超阈值且校验通过：阻止默认插入，转为 .txt 附件
                e.preventDefault()
                processFiles([file])
            }
            // 未超阈值：不干预，浏览器默认把文本插入 textarea
            return
        }

        // 阻止浏览器默认粘贴行为，避免文件名等文本被插入 textarea
        e.preventDefault()

        // 粘贴的文件可能缺少有效文件名，需修正后交给 processFiles
        const namedFiles: File[] = []
        for (const item of fileItems) {
            const file = item.getAsFile()
            if (!file) continue

            // 为粘贴的文件生成文件名
            // CLI 会在文件名后追加短 ID 保证唯一，这里只需提供语义化的基础名。
            const isImage = file.type.startsWith('image/')
            const originalName = file.name
            // 浏览器常见的粘贴图片占位名，不算有效文件名
            const isPlaceholder = !originalName
                || /^(image|screenshot|paste|clipboard|unknown)(\.\w+)?$/i.test(originalName)
                || originalName === 'file'
            let fileName: string
            if (isPlaceholder) {
                // 占位名：用简短语义名 + 扩展名，CLI 会追加唯一 ID
                const ext = isImage
                    ? imageExtFromMime(file.type)
                    : (NON_IMAGE_MIME_TO_EXT[file.type] ?? '')
                fileName = isImage ? `image${ext}` : `file${ext}`
            } else {
                // 浏览器提供了有效的原始文件名，直接使用
                fileName = originalName
            }

            namedFiles.push(new File([file], fileName, { type: file.type }))
        }

        processFiles(namedFiles)
    }, [processFiles, feedback])

    // 拖拽上传事件处理
    const handleDragEnter = useCallback((e: React.DragEvent) => {
        e.preventDefault()
        dragCounterRef.current++
        if (dragCounterRef.current === 1) {
            setIsDragOver(true)
        }
    }, [])

    const handleDragOver = useCallback((e: React.DragEvent) => {
        e.preventDefault()
    }, [])

    const handleDragLeave = useCallback((e: React.DragEvent) => {
        e.preventDefault()
        dragCounterRef.current--
        if (dragCounterRef.current === 0) {
            setIsDragOver(false)
        }
    }, [])

    const handleDrop = useCallback((e: React.DragEvent) => {
        e.preventDefault()
        dragCounterRef.current = 0
        setIsDragOver(false)

        const files = e.dataTransfer?.files
        if (!files || files.length === 0) return

        processFiles(Array.from(files))
    }, [processFiles])

    // 重置附件状态
    const resetAttachments = useCallback(() => {
        setAttachments([])
    }, [])

    return {
        isPickingFile,
        attachments,
        setAttachments,
        isDragOver,
        handleAttach,
        addSketchFile,
        handleRemoveAttachment,
        handlePaste,
        handleDragEnter,
        handleDragOver,
        handleDragLeave,
        handleDrop,
        resetAttachments,
    }
}
