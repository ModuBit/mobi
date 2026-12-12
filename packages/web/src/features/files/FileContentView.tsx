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

import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Spin, Empty } from 'antd'
import { usePageFeedback } from '@/core/feedback/usePageFeedback'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { Copy, FileCode, Eye, RefreshCw, WrapText } from 'lucide-react'
import { queryKeys } from '@/core/lib/queryKeys'
import type { DropdownItem } from '@/ui/base/interactive/dropdown-menu/DropdownMenu'
import { copyTextToClipboard } from '@/core/utils/clipboard'
import FileDownloadPrompt from '@/features/files/FileDownloadPrompt'
import HtmlPreviewView from '@/features/files/HtmlPreviewView'
import ImageContentView from '@/features/files/ImageContentView'
import PdfContentView from '@/features/files/PdfContentView'
import MediaContentView from '@/features/files/MediaContentView'
import FileContentViewHeader from '@/features/files/FileContentViewHeader'
import FileTreeView from '@/features/files/FileTreeView'
import { CollapsibleSplitLayout } from '@/ui/base/layout/CollapsibleSplitLayout'
import { useIsMobile } from '@/core/data/hooks/useMediaQuery'
import { useFileRenderState, type ReadyRenderState } from '@/features/files/useFileRenderState'
import { useFileEditor, type FileEditorState } from '@/features/files/useFileEditor'
import { SaveConflictDialog } from '@/features/files/SaveConflictDialog'
import { registerEditor, unregisterEditor } from '@/features/files/editorRegistry'
import { useWorkspaceStore } from '@/core/data/stores/workspaceStore'

// 懒加载编辑器（Tiptap/CodeMirror 体积大，首次进入编辑态才加载 bundle）
const CodeEditorView = lazy(() => import('@/features/files/CodeEditorView').then(m => ({ default: m.CodeEditorView })))
const MarkdownEditorView = lazy(() => import('@/features/files/MarkdownEditorView').then(m => ({ default: m.MarkdownEditorView })))

interface FileContentViewProps {
    sessionId: string
    /** 当前 tab id：Folders 选文件后调 openFileInTab 用 */
    tabId: string
    filePath: string
}

export default function FileContentView({ sessionId, tabId, filePath }: FileContentViewProps) {
    const feedback = usePageFeedback()
    const { t } = useTranslation()
    const queryClient = useQueryClient()
    const state = useFileRenderState(sessionId, filePath)

    // 文件树开合：桌面驱动 header 右侧分栏，移动驱动 header 的 Popover 弹层（与审查视图同款交互）
    const isMobile = useIsMobile()
    const [treeOpen, setTreeOpen] = useState(false)
    /** 树是否开过：桌面右栏「收起仅折叠不销毁」（保树的展开/滚动位置），但首开前不挂载——
     *  FileTreeView 挂载即订阅根目录列表（staleTime 0），用户不开树就不该每 tab 付一次目录 RPC */
    const [treeEverOpened, setTreeEverOpened] = useState(false)
    const openTree = useCallback((open: boolean) => {
        if (open) setTreeEverOpened(true)
        setTreeOpen(open)
    }, [])
    const openFileInTab = useWorkspaceStore((s) => s.openFileInTab)
    /** 树选文件 → 当前 tab 转该文件（store 去重：同文件不响应/别 tab 已开则激活）。桌面分栏不收起，移动弹层由 header 收 */
    const handleTreeOpenFile = useCallback((fp: string, fn: string) => {
        openFileInTab(sessionId, tabId, fp, fn)
    }, [openFileInTab, sessionId, tabId])

    // 行号定位（mobi:// file/open 带 line / ui-command 透传）：读本 tab 的待定位行，
    // 揭示完成后 consume-once（重开不带 line 不重跳）
    const pendingLine = useWorkspaceStore((s) => {
        const tab = s.sessions.get(sessionId)?.tabs.find((t) => t.id === tabId)
        return tab?.mode === 'file' ? tab.pendingLine : undefined
    })
    const consumeFileTabPendingLine = useWorkspaceStore((s) => s.consumeFileTabPendingLine)
    const handleLineRevealed = useCallback(() => {
        consumeFileTabPendingLine(sessionId, tabId)
    }, [consumeFileTabPendingLine, sessionId, tabId])

    // 编辑器状态机：ready+editable 时启用；非 ready 传占位（hooks 无条件调用，内部 draft=null 短路）
    const isReady = state.status === 'ready'
    const editor = useFileEditor(
        sessionId, filePath,
        isReady ? { text: state.text, etag: state.etag } : { text: '', etag: '' },
    )
    // 仅 ready + editable 时挂编辑器 / 监听快捷键
    const editableNow = isReady && state.editable

    // editorRef：注册到 EditorRegistry 供关 tab 时 flush（持有最新 editor 避免闭包 stale）
    const editorRef = useRef(editor)
    editorRef.current = editor
    useEffect(() => {
        registerEditor(tabId, {
            saveNow: () => editorRef.current.saveNow(),
            isDirty: () => editorRef.current.dirty,
        })
        return () => unregisterEditor(tabId)
    }, [tabId])

    // Ctrl/Cmd+S 手动保存
    useEffect(() => {
        if (!editableNow) return
        const onKey = (e: KeyboardEvent) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 's') {
                e.preventDefault()
                void editor.saveNow()
            }
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    }, [editableNow, editor])

    // markdown 菜单：kind 在 content-loading / ready 均携带，故 content 拉取期间菜单也常驻，
    // 不会因加载完成而闪退闪现；view/toggleView 在这两个状态均可用，加载期间可预切源码。
    const onCodePath = state.status === 'content-loading' || state.status === 'ready'
    const isMarkdown = onCodePath && state.kind.kind === 'markdown'
    const isHtml = onCodePath && state.kind.kind === 'html'
    const view = onCodePath ? state.view : 'render'
    const toggleView = onCodePath ? state.toggleView : undefined
    // 源码视图（text 文件，或 markdown / html source 模式）才显示「自动换行」切换
    const isCodeView = onCodePath && (state.kind.kind === 'text' || ((isMarkdown || isHtml) && view === 'source'))
    const wrap = onCodePath ? state.wrap : true
    const toggleWrap = onCodePath ? state.toggleWrap : undefined

    const copyPath = async () => {
        if (await copyTextToClipboard(filePath)) feedback.success(t('files.pathCopied'))
    }

    const moreMenuItems: DropdownItem[] = [
        // 刷新：只 invalidate meta → meta refetch 拿新 etag → useFileContent queryKey 含 etag 变化 → content 自动 refetch
        { key: 'refresh', icon: <RefreshCw size={14} />, label: t('files.refresh'), onSelect: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.sessionFileMeta(sessionId, filePath) })
        } },
        { key: 'copyPath', icon: <Copy size={14} />, label: t('files.copyPath'), onSelect: copyPath },
    ]
    // .md / .html 文件：渲染/源码切换（图标随当前 view 变化）；isMarkdown || isHtml 隐含 toggleView 已定义
    // - markdown: render→source 用 viewSource；source→render 用 viewRender
    // - html: render(预览,默认)→source 用 viewSource；source→render(预览) 用 viewPreview
    if (isMarkdown || isHtml) {
        const inRenderMode = view === 'render'
        // 切换目标文案：render 态下要切去 source（viewSource）；source 态下要切去 渲染/预览
        // markdown 用 viewRender，html 用 viewPreview
        const switchLabel = inRenderMode
            ? t('files.viewSource')
            : (isHtml ? t('files.viewPreview') : t('files.viewRender'))
        moreMenuItems.push({
            key: 'toggleView',
            icon: inRenderMode ? <FileCode size={14} /> : <Eye size={14} />,
            label: switchLabel,
            onSelect: () => toggleView?.(),
        })
    }
    // 源码视图：自动换行切换（label 显示切换后的目标状态）
    if (isCodeView) {
        moreMenuItems.push({
            key: 'toggleWrap',
            icon: <WrapText size={14} />,
            label: wrap ? t('files.noWrap') : t('files.wordWrap'),
            onSelect: () => toggleWrap?.(),
        })
    }

    // OCC 冲突「重新加载」：丢弃本地编辑 + invalidate meta → refetch 拿磁盘最新 →
    // useFileEditor 在 draft=null 时自动跟随 baseText 回填
    const handleConflictReload = () => {
        editor.reload()
        queryClient.invalidateQueries({ queryKey: queryKeys.sessionFileMeta(sessionId, filePath) })
    }

    // 保存状态指示（仅 editable 时显示）
    const saveStatus: 'saved' | 'saving' | 'dirty' | 'conflict' | undefined =
        !editableNow ? undefined
            : editor.conflict ? 'conflict'
                : editor.saving ? 'saving'
                    : editor.dirty ? 'dirty' : 'saved'

    // 内容体：移动/桌面两支渲染同一份（桌面仅多包一层分栏左 pane）
    const body = renderBody(state, sessionId, tabId, filePath, t, editor, pendingLine, handleLineRevealed)

    return (
        <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
            {/* header：左侧完整路径可横滚，右侧固定保留更多菜单与文件树入口 */}
            <FileContentViewHeader
                sessionId={sessionId}
                filePath={filePath}
                extraMenuItems={moreMenuItems}
                saveStatus={saveStatus}
                treeOpen={treeOpen}
                onTreeOpenChange={openTree}
                onTreeOpenFile={handleTreeOpenFile}
            />
            {/* content：移动 = 满宽直渲染（树在 header Popover）；桌面 = 内容↔树可拖拽分栏
                （比例由分栏内部管理、拖拽不重渲内容；treeOpen 切展开态，收起仅折叠不销毁——
                树的展开/滚动位置在开合往返间保留。向右拖过收起线、键盘收起经 onExpandedChange 回写到 treeOpen） */}
            {isMobile ? (
                <div style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>{body}</div>
            ) : (
                <CollapsibleSplitLayout
                    expanded={treeOpen}
                    onExpandedChange={openTree}
                    leftLabel={t('files.fileContent')}
                    rightLabel={t('files.fileTree')}
                    left={
                        <div style={{ height: '100%', minHeight: 0, overflow: 'auto' }}>{body}</div>
                    }
                    right={
                        <div data-testid="file-tree-holder" aria-hidden={!treeOpen} style={{ height: '100%', overflow: 'hidden' }}>
                            {/* treeEverOpened：首开前不挂载，躲开 FileTreeView 挂载即订阅目录列表的每次 tab RPC */}
                            {treeEverOpened && (
                                <FileTreeView
                                    sessionId={sessionId}
                                    active={treeOpen}
                                    revealPath={filePath}
                                    onOpenFile={handleTreeOpenFile}
                                />
                            )}
                        </div>
                    }
                />
            )}
            {/* OCC 冲突 Drawer（编辑态且检测到冲突时） */}
            {editableNow && editor.conflict && (
                <SaveConflictDialog
                    open
                    onReload={handleConflictReload}
                    onForceOverwrite={editor.forceOverwrite}
                />
            )}
        </div>
    )
}

/** 按 RenderState exhaustive switch 渲染内容区（含 ready 态按 FileKind 二级 switch） */
function renderBody(
    state: ReturnType<typeof useFileRenderState>,
    sessionId: string,
    tabId: string,
    filePath: string,
    t: TFunction,
    editor: FileEditorState,
    pendingLine: number | undefined,
    onLineRevealed: () => void,
) {
    switch (state.status) {
        case 'meta-loading':
            return <div style={{ textAlign: 'center', padding: 40 }}><Spin /></div>
        case 'meta-error':
            return <Empty description={state.error instanceof Error ? state.error.message : t('files.loadFailed')} style={{ marginTop: 40 }} />
        case 'too-large':
            return <FileDownloadPrompt sessionId={sessionId} filePath={filePath} reason={t('files.tooLarge')} />
        case 'content-loading':
            return <div style={{ textAlign: 'center', padding: 40 }}><Spin /></div>
        case 'content-error':
            return <Empty description={state.error instanceof Error ? state.error.message : t('files.loadFailed')} style={{ marginTop: 40 }} />
        case 'empty':
            // content 拉回但 file 为空（如 304 无 body），非「未选文件」
            return <Empty description={t('files.fileEmpty')} style={{ marginTop: 40 }} />
        case 'ready':
            return renderReady(state, sessionId, tabId, filePath, t, editor, pendingLine, onLineRevealed)
    }
}

/** ready 态按 FileKind exhaustive switch 路由到各 ContentView */
function renderReady(
    state: ReadyRenderState,
    sessionId: string,
    tabId: string,
    filePath: string,
    t: TFunction,
    editor: FileEditorState,
    pendingLine: number | undefined,
    onLineRevealed: () => void,
) {
    switch (state.kind.kind) {
        case 'pdf':
            // PDF 走 react-pdf：file=url 让 pdfjs HTTP Range 按需加载
            return <PdfContentView sessionId={sessionId} tabId={tabId} filePath={filePath} etag={state.etag} />
        case 'image':
            // 图片 src 直连端点（cookie 带 + 浏览器原生缓存）；etag 入 src 才能感知内容变化
            return <ImageContentView sessionId={sessionId} filePath={filePath} etag={state.etag} />
        case 'media-native':
            // 原生格式 src 直连（cookie 带 + Range 流式）
            return <MediaContentView sessionId={sessionId} filePath={filePath} isAudio={state.kind.isAudio} etag={state.etag} />
        case 'media-download':
            // 非原生音视频走下载
            return <FileDownloadPrompt sessionId={sessionId} filePath={filePath} reason={t('files.mediaDownload')} />
        case 'binary':
            // 不可直显二进制，提示下载
            return <FileDownloadPrompt sessionId={sessionId} filePath={filePath} reason={t('files.binaryDownload')} />
        case 'markdown':
            // text/markdown 一律挂编辑器（Q9-A 裁决：编辑与只读渲染效果必须一致）：
            // - view=source → 源码编辑器（CodeMirror，所见即 md 源码）
            // - view=render（默认）→ tiptap WYSIWYG
            // readOnly = !editable（离线或无写权限）；两视图共用同一份 draft，切换不丢内容
            // 行定位只在 source 分支（WYSIWYG 无法映射源码行号）；pendingLine 未消费则
            // 留在 tab 上，用户切到 source 视图时揭示
            if (state.view === 'source') {
                return (
                    <Suspense fallback={<div style={{ textAlign: 'center', padding: 40 }}><Spin /></div>}>
                        <CodeEditorView text={editor.draft} filePath={filePath} wrap={state.wrap} readOnly={!state.editable} onChange={editor.update} revealLine={pendingLine} onLineRevealed={onLineRevealed} />
                    </Suspense>
                )
            }
            return (
                <Suspense fallback={<div style={{ textAlign: 'center', padding: 40 }}><Spin /></div>}>
                    <MarkdownEditorView text={editor.draft} readOnly={!state.editable} onChange={editor.update} />
                </Suspense>
            )
        case 'html':
            return <HtmlPreviewView sessionId={sessionId} filePath={filePath} view={state.view} text={state.text} wrap={state.wrap} />
        case 'text':
            // 一律 CodeMirror：只读（!editable）与编辑态同一渲染器，效果一致
            return (
                <Suspense fallback={<div style={{ textAlign: 'center', padding: 40 }}><Spin /></div>}>
                    <CodeEditorView text={editor.draft} filePath={filePath} wrap={state.wrap} readOnly={!state.editable} onChange={editor.update} revealLine={pendingLine} onLineRevealed={onLineRevealed} />
                </Suspense>
            )
    }
}
