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

import { useState, useCallback, useMemo, useRef, useEffect, useLayoutEffect, useImperativeHandle, lazy, Suspense, type Ref } from 'react'
import styled from '@emotion/styled'
import { theme } from 'antd'
import { usePageFeedback } from '@/core/feedback/usePageFeedback'
import { InboxOutlined } from '@ant-design/icons'
import { ChatInput, type ChatInputHandle } from '@/ui/base/interactive/chat-input'
import { useTranslation } from 'react-i18next'
import type { AgentState, ContextUsage, EffortLevel, FastModeState, GoalStatus, PermissionMode, Session, StopKind } from '@mobi/shared'
import { DEFAULT_EFFORT, getPermissionModeOptionsForFlavor } from '@mobi/shared'
import {
    isSegmentEmpty,
    QUOTE_MAX_COUNT,
    type ComposerQuoteRef,
    type ComposerSegments,
    type PendingQuoteRef,
    withQuoteUid,
    withQuoteUids,
} from '@/domain/chat/composerSegments'
import { fileRefToPlaceholderAttachment } from '@/core/lib/fileAttachments'
import { fileRefContext } from '@/core/utils/fileUrl'
import { AttachmentList } from '@/features/composer/attachmentItem'
import { AttachPanel } from '@/features/composer/AttachPanel'
import { COMPOSER_CARD_HEADER_INSET, composerCard, composerRail } from '@/features/composer/composerSurface.styles'
import { COMPOSER_EXTRA_EXTENSIONS } from '@/features/composer/slashCommandNode'
import { LocalModeCover } from '@/features/composer/LocalModeCover'
import { QuoteChipBar } from '@/features/composer/QuoteChipBar'
import { ComposerInfoPanel } from '@/pages/session/ComposerInfoPanel'
import { resolveCopyShortcut } from '@/features/composer/copyShortcut'
import { resolveComposerPanelKeyDown } from '@/features/composer/composerPanelKeys'
import { resolveComposerSubmit } from '@/features/composer/resolveComposerSubmit'
import { ModelSettingsSelect } from '@/features/composer/ModelSettingsSelect'
import { GoalRow } from '@/ui/shared/GoalRow'
import type { SessionMetadataSummary } from '@/core/data/api/types'
import { useMobiApi } from '@/core/data/api/client'
import { consumeDraftText } from '@/core/lib/draftText'
import { locateQuotedMessage } from '@/core/lib/quoteLocate'
import { quoteKey, extractQuotesFromEditorStateJSON, mergeDraftText, getDraft } from '@/core/lib/composerDrafts'
import { useComposerDraft } from '@/features/composer/useComposerDraft'
import { useComposerScaffold } from '@/features/composer/useComposerScaffold'
import type { CapabilityTarget } from '@/core/data/hooks/queries/useDirectoryCapabilities'
import { useSDKMetadata } from '@/core/data/hooks/queries/useSDKMetadata'
import { MentionDropdown } from '@/features/composer/MentionDropdown'
import { SlashCommandDropdown } from '@/features/composer/SlashCommandDropdown'
import { CommandHintBar } from '@/features/composer/CommandHintBar'
import { ResponsiveActionBar, type ActionItem } from '@/features/composer/ResponsiveActionBar'
import { ToolStrip } from '@/features/composer/ToolStrip'
import { ActivateCover } from '@/ui/shared/ActivateCover'
import { buildPermissionModeHoverOptions } from '@/features/composer/permissionModeOption'
import { CompactHoverSelect } from '@/features/composer/CompactHoverSelect'
import { OutputStyleSwitch } from '@/features/composer/OutputStyleSwitch'
import { SubmitButton } from '@/features/composer/SubmitButton'
import { ContextRing } from '@/ui/shared/ContextRing'
import { resolveSubmitButtonState } from '@/features/composer/submitButtonState'
import { resolveSenderDisabled } from '@/features/composer/senderDisabled'
import { useHasFinePointer, useIsMobile } from '@/core/data/hooks/useMediaQuery'
import type { ClearRuntimeStateField } from '@/ui/base/interactive/ClearStateButton'
import { usePromptSuggestion, usePromptSuggestionStore } from '@/core/data/stores/promptSuggestionStore'
import { SuggestionChip } from '@/features/composer/SuggestionChip'
import { useSketchSession } from '@/features/composer/useSketchSession'
import { hasMeasuredKeyboard, subscribeKeyboardDismissal } from '@/features/chat/useKeyboardViewport'
import { RetainEditingFocusContext, useEditingToolScope } from '@/ui/base/interactive/retainEditingFocus'
import { useSenderFocus } from './useSenderFocus'

// 画板载体懒加载：excalidraw 重依赖只进画板异步 chunk，不进主 bundle
const SketchDrawer = lazy(() => import('@/features/sketchpad/SketchDrawer').then(m => ({ default: m.SketchDrawer })))

/** 载体（气泡编辑入口等父组件）可命令式调用的 composer 手柄（React 19 ref-as-prop） */
export interface ChatComposerHandle {
    /** 打开画板：空白画布新建（完成后产物落回 composer 附件，spec D4） */
    openSketch: () => void
    /** 气泡草图重编辑：经服务端 path 异步取数回填画板（取数/失败语义在 useSketchSession） */
    openBubbleSketch: (path: string) => void
    /** composer 当前引用条数（选区判定器的环境状态；事件时读，无需响应式） */
    getQuoteCount: () => number
    /**
     * 灌入一条引用（消息列表选区动作 → composer），返回落位的条目（uid 供评论浮层寻址、
     * comment 供续编辑回填）；同片段重复添加返回已有条目；达上限返回 null（防御，
     * 判定器 limitReached 一般先拦）
     */
    addQuote: (quote: PendingQuoteRef) => ComposerQuoteRef | null
    /** 补充/清空某条引用的评论（「添加到对话」即落条目，评论只是后续补充） */
    updateQuoteComment: (uid: string, comment: string | undefined) => void
    /** 一键清空全部引用（QuoteChipBar 胶囊旁 ×） */
    clearQuotes: () => void
    /**
     * 焦点归还入口：临时输入目标（引用评论浮层等）借走焦点后，关闭时把光标交还输入区。
     * 触屏也可用——调用前提是键盘已为那个临时目标开着，交还只是给已弹出的键盘补回输入目标，
     * 不属于「主动弹键盘」（发送后触屏刻意不恢复焦点的取舍另见 handleSubmit）
     */
    focusComposer: (options?: { preventScroll?: boolean }) => void
}


interface ChatComposerProps {
    sessionId: string
    disabled?: boolean
    sending?: boolean
    permissionMode?: PermissionMode
    model?: string | null
    active?: boolean
    allowSendWhenInactive?: boolean
    running?: boolean
    /** /clear 进行中：output style 切换器禁用（切换同为 /clear 语义，避免并发清空） */
    clearInProgress?: boolean
    /** 当前 output style（runtimeState.outputStyle keep-alive 为权威，sdkMetadata 仅老会话兜底；undefined → default） */
    outputStyle?: string | null
    /** init 上报的可选 style 名（sdkMetadata.availableOutputStyles），透传 OutputStyleSwitch 追加非内置下拉项 */
    availableOutputStyles?: string[]
    agentState?: AgentState | null
    /** 原生文件审批到来时由输入区播报，既不聚焦审批也不重复播报聊天尾泡。 */
    fileApprovalPending?: boolean
    metadata?: SessionMetadataSummary | null
    agentFlavor?: string | null
    mode?: Session['mode']
    workingDir?: string
    /** 输入卡外、与输入卡同宽的页面提示；不参与 Dock 内容层判定。 */
    noticeAbove?: React.ReactNode
    extraLeftButtons?: React.ReactNode
    extraItems?: ActionItem[]
    effort?: EffortLevel
    onEffortChange?: (effort: EffortLevel) => void
    /** 快速模式开关（运行时切换走会话配置 RPC） */
    fastMode?: boolean
    /** 快速模式运行态（会话元数据 fastModeState）：cooldown 时面板如实显示冷却 */
    fastModeState?: FastModeState | null
    onFastModeChange?: (enabled: boolean) => void
    onPermissionModeChange?: (mode: PermissionMode) => void
    onModelChange?: (model: string | null) => void
    /** 每次真实编辑正文时通知调用方；不传正文，也不含程序化回填。 */
    onUserEdit?: () => void
    /** 发送回调：入参为当前输入的完整分段（文本 + 附件双桶 + 引用），wire 格式由 useSendMessage 序列化 */
    onSend: (segments: ComposerSegments) => void
    /** 引用条目点击定位（跳转前停贴底跟随的收口在 ChatContainer；缺省直连 locateQuotedMessage） */
    onQuoteLocate?: (messageId: string) => void
    /** 中止会话：入参为停止档位（键盘快捷键路径固定 'turn'；按钮长短按见 SubmitButton） */
    onAbort?: (stopKind: StopKind) => void
    abortPending?: boolean
    onActivate?: () => void
    activatePending?: boolean
    /** 上下文用量（来自 session.runtimeState.contextUsage）；无值时不渲染水位圆环 */
    contextUsage?: ContextUsage | null
    /** 水位圆环 Popover 内的「立即压缩」（仅 ≥60% 有效上限时展示） */
    onCompact?: () => void
    /** 会话运行中：压缩按钮置灰 */
    compactDisabled?: boolean
    /** goal 状态（来自 session.runtimeState.goalStatus；无值时状态行不渲染） */
    goal?: GoalStatus | null
    /**
     * 外部结构化回填请求（rewind 收尾把锚点批分段灌回 sender 并聚焦；
     * 排队消息编辑经 composerBackfillStore 信箱由 ChatContainer 消费后也走此通道）：
     * nonce 单调递增触发应用，同 nonce 不重复；segments 全空时忽略
     */
    draftRequest?: { segments: ComposerSegments; nonce: number }
    /** React 19：气泡编辑入口经此打开画板（重编辑路径），见 ChatComposerHandle */
    ref?: Ref<ChatComposerHandle>
    /** PC 端画板浮层挂载层（聊天内容区全宽节点）：停靠/全屏共用，浮层 absolute 定位相对它；缺省挂 body 全屏兜底 */
    sketchLayerEl?: HTMLElement | null
    /** PC 端画板停靠几何（px，相对挂载层，见 SketchDrawerProps.dockMetrics） */
    sketchDockMetrics?: { top: number; bottom: number; left: number; right: number } | null
}

// Dock 灰底从白卡左右各退 8px，白卡与上方独立提示共用外层的 16px 轨道。
const COMPOSER_DOCK_INSET = 8

const ComposerNotice = styled.div`
    &:empty { display: none; }
    margin-bottom: 8px;
    pointer-events: auto;
`

const SuggestionPlaceholder = styled.span`
    display: flex;
    align-items: center;
    gap: 8px;

    & > span:first-of-type {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    & kbd {
        flex: none;
        padding-inline: 5px;
        border: 1px solid var(--border-subtle);
        border-radius: var(--radius-control-sm);
        font: inherit;
        font-size: var(--text-xs);
        line-height: 18px;
    }
`

// Dock 容器：包裹整个 Composer 区域，和 BubbleList 形成视觉分隔。
// 白卡与圆钮样式来自 composerSurface.styles 共享片段（与新会话页 InputCard 同一套）
const ComposerDock = styled.div`
    margin-inline: ${COMPOSER_DOCK_INSET}px;
    pointer-events: auto;

    /* 内容轨侧衬变量（桌面 20px / 移动端 16px）：白卡内各行与灰层 SubBar 共享 */
    ${composerRail}

    /* 白卡越过 Dock 的边缘，回到外层轨道；有内容层时还要抵消 Dock 的内衬。 */
    ${composerCard}

    && .composer-card {
        margin: 0 ${-COMPOSER_DOCK_INSET}px;
    }

    /* 背后有内容层（InfoPanel / GoalRow 渲染了非 null，⟺ 直接子元素不止 wrapper
       一个）才现身，且灰底只铺上方——内容层都在白卡上方（各管各的：上没内容上不铺，
       下方永远没有内容层，所以永不铺），白卡下缘直接落在页面底色上。对齐手绘稿：
       灰卡装着内容行、白卡悬挑在中间；空态时 Dock 若仍上灰底，只剩上下两条空圆角带
       ——比没有 Dock 更难看，此时白卡直接落在页面底色上，分层只靠底色差 + 圆角 */
    &&:not(:has(> :only-child)) {
        background: var(--ant-color-fill-quaternary);
        border-radius: var(--radius-panel) var(--radius-panel) 0 0;
        /* 下方不留内衬：有白卡 margin 8px + padding 8px 叠出的灰带会悬在卡片底下 */
        padding: 8px ${COMPOSER_DOCK_INSET}px 0;
    }

    &&:not(:has(> :only-child)) .composer-card {
        margin: 8px ${-2 * COMPOSER_DOCK_INSET}px 0;
    }

    /* SubBar 与白卡内容同轨：容器镜像白卡的水平悬挂量，再把 var(--composer-rail)
       内衬让给输入区/参数条那条内容轨（白卡外缘 ≠ 内容轨，按钮盒要落在内容轨上）。
       没有内容层时白卡只悬 8px，有内容层时 Dock 内衬 8 + 白卡 -16，两种几何
       分别镜像；不镜像的话参数条会随 InfoPanel/GoalRow 的出现横跳 8px。 */
    && .composer-subbar {
        margin-inline: ${-COMPOSER_DOCK_INSET}px;
        padding: 6px var(--composer-rail, 20px) 4px;
    }

    &&:not(:has(> :only-child)) .composer-subbar {
        margin-inline: ${-2 * COMPOSER_DOCK_INSET}px;
    }

    /* 底下一排为共同锚点：简版只把同一个编辑区移入该行，不移动两端动作。 */
    && .composer-card[data-sender] {
        --sender-controls-height: 48px;
        --sender-controls-bottom: 12px;
        --sender-compact-height: max(56px, var(--sender-controls-height));
        /* 两态共用动作轨，缩放视口只移动整张卡，动作相对卡底不参与形变。 */
        --sender-controls-top: calc((var(--sender-controls-height) + var(--sender-controls-bottom) - var(--sender-compact-height)) / 2);
        --sender-motion: var(--duration-standard) var(--ease-enter);
        /* 给编辑行让位后才淡入；收起时先淡到看不见，避免与回到同一排的文字叠读。 */
        --sender-tool-enter-delay: 90ms;
        --sender-tool-exit: 50ms;
        transition: border-radius var(--sender-motion);
    }

    /* 毛玻璃只在输入卡后方；浅色手机卡面保持实底和细描边，正文不能透进编辑区。 */
    html[data-theme='light'] & .composer-card[data-sender] {
        background: var(--surface-raised);
        outline: 1px solid var(--border-subtle);
        outline-offset: -1px;
    }

    && .composer-card[data-sender] .chat-input {
        /* 让上下限与占位一起连续变化；收起时若 max-height 先跳会把编辑器瞬间压扁。 */
        transition: margin var(--sender-motion), padding var(--sender-motion),
            min-height var(--sender-motion), max-height var(--sender-motion);
    }

    && .composer-card[data-sender] .sender-controls {
        min-height: 48px;
    }

    && .composer-card[data-sender='compact'] {
        border-radius: var(--radius-pill);
    }

    && .composer-card[data-sender='compact'] .chat-input {
        min-height: var(--sender-compact-height);
        max-height: var(--sender-compact-height);
        /* 两态用同一个行盒画光标与占位；简版只把这行居中，不临时换一种定位方式。 */
        padding-block: calc((var(--sender-compact-height) - 1lh) / 2);
        padding-inline: 0;
        margin-inline: var(--sender-leading, 0px) var(--sender-trailing, 0px);
        margin-block-end: calc(-1 * var(--sender-controls-height));
    }

    && .composer-card[data-sender] .ProseMirror > p.is-editor-empty:first-of-type::before {
        position: absolute;
        inset: 0 0 auto;
        float: none;
        height: auto;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    && .composer-card[data-sender] .ProseMirror {
        position: relative;
    }

    && .composer-card[data-sender='compact'] .sender-controls {
        position: relative;
        pointer-events: none;
        /* 保持两端动作可点；中间的空轨不盖住编辑区。 */
        & button { pointer-events: auto; }
    }

    @media (prefers-reduced-motion: reduce) {
        && .composer-card[data-sender],
        && .composer-card[data-sender] :is(.chat-input, .sender-controls) { transition: none; }
    }

    /* bash 模式：橙色发光边框（输入 ! 空格 触发 wrapper 的 .bash-mode）。
       box-shadow 的 spread 模拟实色边框、blur 模拟外发光，不动 border-width 避免布局
       抖动；ChatInput 无内置 box-shadow，无需再打 !important 反向覆盖 */
    && .bash-mode .composer-card {
        box-shadow: 0 0 0 2px rgba(232, 112, 58, 0.6),
                    0 0 16px rgba(232, 112, 58, 0.25);
    }
`

// 紧凑 Select 与 dropdown 样式注入统一在 CompactHoverSelect.tsx（composer / output style 切换器共用）

// 预配置的紧凑 Select 已抽出为共享的 CompactHoverSelect.tsx（composer / output style 切换器共用）
// 模型设置面板（ModelSettingsSelect）在 features/composer/ModelSettingsSelect.tsx

/**
 * 聊天输入组件
 * 基于 ChatInput（TipTap 封装，ui/base/interactive/chat-input）+ mention/slash 桥接
 * （useChatInputBridge），支持多行输入、附件上传、@文件引用、/斜杠命令
 */
export function ChatComposer(props: ChatComposerProps) {
    const feedback = usePageFeedback()
    const { t } = useTranslation()
    const { token } = theme.useToken()
    const api = useMobiApi()
    const hasFinePointer = useHasFinePointer()
    const isMobile = useIsMobile()

    // goal 清理回调：供 GoalRow 行尾的 ClearStateButton 使用
    const handleClearGoal = useCallback(
        async (sid: string, fields: ClearRuntimeStateField[]) => {
            await api.sessions.clearRuntimeStateFields(sid, fields)
        },
        [api],
    )

    const {
        sessionId,
        disabled = false,
        sending = false,
        permissionMode = 'default',
        model = null,
        active = true,
        allowSendWhenInactive = false,
        running = false,
        clearInProgress = false,
        outputStyle = null,
        availableOutputStyles,
        agentState,
        fileApprovalPending = false,
        metadata,
        agentFlavor,
        mode,
        workingDir,
        effort = DEFAULT_EFFORT,
        onEffortChange,
        fastMode,
        fastModeState,
        onFastModeChange,
        extraLeftButtons,
        extraItems,
        onPermissionModeChange,
        onModelChange,
        onUserEdit,
        onSend,
        onQuoteLocate,
        onAbort,
        abortPending = false,
        onActivate,
        activatePending = false,
        contextUsage,
        onCompact,
        compactDisabled = false,
        goal,
        draftRequest,
        ref,
        sketchLayerEl = null,
        sketchDockMetrics = null,
    } = props

    const [text, setText] = useState('')
    // 当前输入值快照（归一判定/提交取值/编辑器就绪对账的闭包需要最新值，state 直读会 stale）
    const textRef = useRef(text)
    textRef.current = text
    // shellRef：ChatInput 命令式通道（非受控编辑器是 source of truth，text state 只是镜像）
    const shellRef = useRef<ChatInputHandle | null>(null)
    const wrapperRef = useRef<HTMLDivElement>(null)

    // 待发送引用：React state 持有（QuoteChipBar 展示在输入卡上方的 header 内容行）。
    // 约束：持有条数恒 ≤ QUOTE_MAX_COUNT（3）——上限为引用入口时的前置契约：
    // 置入超出时拒绝；serialize 侧 slice(0, QUOTE_MAX_COUNT) 为底线
    const [quotes, setQuotesState] = useState<ComposerQuoteRef[]>([])
    // 事件内同步判定（去重/上限/返回值）走 ref：setState updater 到 render 才执行，返回值取不到。
    // 引用桶的唯一写入口 = commitQuotes（ref 与 state 同步推进）——所有变更路径共用它，
    // 不再有「部分 handler 记得先改 ref」的分裂协议
    const quotesRef = useRef<ComposerQuoteRef[]>([])
    const commitQuotes = useCallback((next: ComposerQuoteRef[]) => {
        quotesRef.current = next
        setQuotesState(next)
    }, [])
    // 编辑器 JSON 快照镜像（每次 onUpdate 刷新）：草稿保存发生在组件卸载清理阶段，
    // 此时 shellRef 已被 React 置 null，不能再回调句柄取快照
    const editorStateJsonRef = useRef<string | null>(null)

    const [attachMenuOpen, setAttachMenuOpen] = useState(false)
    const [toolPanelPresent, setToolPanelPresent] = useState(false)
    const [styleConfirmationOpen, setStyleConfirmationOpen] = useState(false)
    const getEditorElement = useCallback(() => {
        const editor = shellRef.current?.getEditor()
        return editor?.isEditable ? editor.view.dom : undefined
    }, [])
    const { focused: senderEditing, endEditing, retainsEditingFocus, focusHandlers } = useSenderFocus(isMobile, getEditorElement)
    const editingTools = useEditingToolScope(retainsEditingFocus)
    const pickerEditing = useRef<{ editor: HTMLElement; cancelReturn?: () => void } | null>(null)
    const [pickerReturning, setPickerReturning] = useState(false)
    const releasePickerEditing = useCallback(() => {
        const editing = pickerEditing.current
        pickerEditing.current = null
        if (!editing?.cancelReturn) return
        editing.cancelReturn()
        setPickerReturning(false)
    }, [])
    useLayoutEffect(() => releasePickerEditing, [isMobile, sessionId, releasePickerEditing])
    useEffect(() => {
        if (!isMobile) return
        return subscribeKeyboardDismissal(target => {
            const editor = getEditorElement()
            // 系统选择器盖住键盘不是退出编辑；其返回或用户下一次交互才结束接管。
            if (editor && target === editor && pickerEditing.current?.editor !== editor && retainsEditingFocus()) {
                endEditing()
            }
        })
    }, [isMobile, getEditorElement, retainsEditingFocus, endEditing])

    // 结构化草稿同理：恢复的 rAF 早于编辑器就绪时先存这里，onReady 对账时再写入
    // （否则 setEditorStateJSON 因 shellRef 为 null 静默丢弃，只剩 text 降级文本）
    const pendingEditorStateRef = useRef<string | null>(null)
    // wire（Markdown）回填同理：编辑器未就绪时排队，onReady 后按 Markdown 解析写入——
    // 若退回 setText 纯文本通道，格式会变成字面 `**x**` 并在重发时被二次转义
    const pendingMarkdownRef = useRef<string | null>(null)

    // 编辑器就绪对账：就绪前镜像可能已恢复草稿/跨页草稿——就绪后一次性写入编辑器
    // （就绪后才发生的恢复走各写入点的双写，不经此）。
    // 结构化快照须在 setText 前取：setText 的 onUpdate 会把镜像刷成纯文本文档；
    // 快照同时是 dev StrictMode 二次挂载（新 editor 实例）重建富文本的来源
    const handleShellReady = useCallback(() => {
        const snapshot = pendingEditorStateRef.current ?? editorStateJsonRef.current
        const pendingMarkdown = pendingMarkdownRef.current
        pendingMarkdownRef.current = null
        // 待回填的 Markdown 优先按富文本解析；纯文本镜像只作最后兜底
        if (pendingMarkdown != null) shellRef.current?.setMarkdown(pendingMarkdown)
        else if (textRef.current) shellRef.current?.setText(textRef.current)
        if (snapshot) shellRef.current?.setEditorStateJSON(snapshot)
        pendingEditorStateRef.current = null
    }, [])

    // 镜像 + 编辑器双写单源：编辑器未就绪时写入为 no-op，由 onReady 对账兜底
    const setTextWithEditor = useCallback((v: string) => {
        setText(v)
        shellRef.current?.setText(v)
    }, [])
    // wire（Markdown）回填：未就绪时排队到 onReady；镜像同步跟进（canSend/草稿保存派生源）
    const setMarkdownWithEditor = useCallback((v: string) => {
        setText(v)
        const shell = shellRef.current
        if (shell?.isReady()) shell.setMarkdown(v)
        else pendingMarkdownRef.current = v
    }, [])
    // 草稿/回填读出的引用桶无 uid（持久化不存条目身份）→ 统一补 uid 后落桶
    const setQuotesWithUids = useCallback((qs: PendingQuoteRef[]) => commitQuotes(withQuoteUids(qs)), [commitQuotes])

    // 设置草稿并聚焦：suggestion 采纳共用此实现
    const setDraft = useCallback((draftText: string) => {
        setTextWithEditor(draftText)
        shellRef.current?.focus()
    }, [setTextWithEditor])

    // rewind 收尾结构化回填请求体：经 ref 读最新值，下方 effect 只依赖 nonce——
    // 避免 draftRequest 对象引用变化重复触发（effect 与 applySegments 定义在同处，见 segmentBuckets 之后）
    const draftRequestRef = useRef(draftRequest)
    draftRequestRef.current = draftRequest

    // 跨页草稿（NewSessionPage 创建会话后发送失败时暂存）优先级最高：取出后落入当前 session 草稿，
    // 随后 useComposerDraft 的 rAF 恢复会从草稿库读到它 —— 天然一致，无需标志位协调 (#2)
    useEffect(() => {
        if (!sessionId) return
        const crossPageDraft = consumeDraftText()
        if (crossPageDraft) {
            // 跨页草稿存的是 wire（Markdown）：按富文本回填，不能走 setText 纯文本通道
            setMarkdownWithEditor(crossPageDraft)
            // 仅更新文本，保留该 session 既有的附件/引用草稿（避免空分段覆盖）。
            // 结构化快照随正文作废，但其中的 chip 先摘出来转入 quotes 桶——
            // 否则快照一删，引用与评论就彻底丢了
            const existing = getDraft(sessionId)
            const carriedQuotes = existing?.editorState
                ? extractQuotesFromEditorStateJSON(existing.editorState.json)
                : []
            mergeDraftText(sessionId, crossPageDraft, carriedQuotes)
        }
    }, [sessionId, setMarkdownWithEditor])

    // 构建目录能力目标，useMemo 保证引用稳定，避免下游 useEffect 无限循环
    const capTarget = useMemo<CapabilityTarget | null>(
        () => sessionId ? { kind: 'session', sessionId } : null,
        [sessionId],
    )

    // 失活覆盖谓词：会话失活/被归档（允许发送时除外）。单一命名，Sender 遮罩与
    // 控件禁用（controlsDisabled）共引——失活判据加条件只改这里
    const inactiveCover = !active && !allowSendWhenInactive
    // 本地只读谓词：存量 local 会话（历史模式，已不再产生新会话）盖只读遮罩
    const showLocalModeCover = active && mode === 'local'
    // 控件禁用单一闸：失活/禁用/本地只读共用一道闸——拖拽、粘贴、发送与参数条按钮全部
    // 同闸。此前拖拽/发送只挂失活、参数条按钮另挂本地只读（chromeDisabled），两道闸不一致：
    // 遮罩盖住输入区但 drop 冒泡到 wrapper 仍真实上传（附件卡可增删、发不出去、卸载留孤儿
    // 文件），canSend 也与「发送钮已卸载」自相矛盾——统一后 chromeDisabled 冗余，收敛删除
    const controlsDisabled = disabled || inactiveCover || showLocalModeCover

    // 瞬态窗编辑哨兵：输入区不再被瞬态闸 DOM-disable（焦点修复），rewind/压缩/
    // 清空进行中用户仍可键入——这段主动输入优先于完成回填（整体跳过 applySegments，
    // 保留窗口期的 text/引用/附件状态），否则会被回退后的分段静默覆写
    const pausedEditRef = useRef(false)
    const markUserEdit = useCallback(() => {
        if (disabled) pausedEditRef.current = true
        onUserEdit?.()
    }, [disabled, onUserEdit])

    // 装配骨架（与新会话页共用单源）：能力探测 / 目录命令 / 附件 / 面板 /
    // 编辑器桥接 / 粘贴桥 / 光标恢复 / 点外关闭 / 建议列表 ARIA / placeholder
    const {
        attachments: attachmentHandling,
        mention,
        slash,
        bridge,
        selectMention,
        handlePasteNative,
        placeholder,
        showGhostHint,
    } = useComposerScaffold({
        capTarget,
        workingDir,
        text,
        wrapperRef,
        shellRef,
        onTextChange: setText,
        onUserEdit: markUserEdit,
        attachmentsDisabled: controlsDisabled,
        attachmentSessionId: sessionId,
    })
    const {
        attachments,
        isPickingFile,
        setAttachments,
        isDragOver,
        handleAttach, handleRemoveAttachment,
        addSketchFile,
        handleDragEnter, handleDragOver, handleDragLeave, handleDrop,
        resetAttachments,
    } = attachmentHandling

    const openAttachmentPicker = (source: 'file' | 'photo' | 'video' = 'file') => {
        releasePickerEditing()
        const editor = getEditorElement()
        if (!editor || !retainsEditingFocus() || !hasMeasuredKeyboard(editor)) {
            handleAttach(source)
            return
        }
        const editing: NonNullable<typeof pickerEditing.current> = { editor }
        pickerEditing.current = editing
        handleAttach(source, returned => {
            if (pickerEditing.current !== editing) return
            if (!returned) {
                releasePickerEditing()
                return
            }
            // cancel/change 或窗口 focus 可以先于键盘 resize。等这一轮视口结算后再交还，
            // 期间同一选取器引起的归零不算退出编辑；若用户已点走或切会话，就不再归还。
            setPickerReturning(true)
            const interaction = new AbortController()
            const frame = requestAnimationFrame(() => {
                releasePickerEditing()
                if (!document.hidden && getEditorElement() === editor && document.activeElement === document.body) {
                    editor.focus({ preventScroll: true })
                }
            })
            editing.cancelReturn = () => {
                cancelAnimationFrame(frame)
                interaction.abort()
            }
            const options = { capture: true, signal: interaction.signal }
            document.addEventListener('pointerdown', releasePickerEditing, options)
            document.addEventListener('keydown', releasePickerEditing, options)
        })
    }

    // ── 画板（入口按钮 / 附件卡重编辑 / 气泡重编辑落回，spec D3/D4/D5）──
    // 会话状态机（everOpened 门控 / 完成语义 / 回源守卫）收在 useSketchSession
    const resolveContext = useMemo(
        () => fileRefContext(sessionId, metadata),
        [sessionId, metadata?.path],
    )
    const sketchSession = useSketchSession({
        addSketchFile,
        removeAttachment: handleRemoveAttachment,
        notifyLoadFailed: () => feedback.warning(t('sketch.loadFailed')),
        resolveContext,
    })
    const { session: sketch, everOpened: sketchEverOpened, openNew: handleOpenSketch, openForAttachment: handleSketchEditAttachment, complete: handleSketchComplete, cancel: handleSketchCancel } = sketchSession

    // 气泡重编辑入口：完成后产物同样落回 composer 附件（历史不可变）。
    // getQuoteCount/addQuote/updateQuoteComment/clearQuotes：消息列表选区引用动作的手柄通道
    //（引用是即时动作，「添加到对话」即落条目，后续评论只是补充，无需信箱防重放）。
    // 同步判定读 quotesRef（单一写入口 commitQuotes 保证它恒为最新）
    const addQuote = useCallback((quote: PendingQuoteRef): ComposerQuoteRef | null => {
        // 同一片段（同消息同文本）去重：返回已有条目（评论浮层续编辑）。
        // 同消息的**不同**片段允许多条并存（QUOTE_MAX_COUNT 的本意）；
        // uid 条目级身份在置入时生成（chip key/删除/评论编辑都以 uid 寻址）
        const existing = quotesRef.current.find(q => quoteKey(q) === quoteKey(quote))
        if (existing) return existing
        if (quotesRef.current.length >= QUOTE_MAX_COUNT) return null
        const entry = withQuoteUid(quote)
        commitQuotes([...quotesRef.current, entry])
        return entry
    }, [commitQuotes])
    // 评论补充入口（「添加到对话」即落条目，评论浮层保存/清空都走这里；undefined = 清空）
    const updateQuoteComment = useCallback((uid: string, comment: string | undefined) => {
        commitQuotes(quotesRef.current.map(q => {
            if (q.uid !== uid) return q
            if (comment !== undefined) return { ...q, comment }
            // 清评论 = 剔除 comment 字段本身（wire 契约：无评论不落键）；rest 解构避免
            // 手写 PendingQuoteRef 字段白名单——新增字段时这里不会悄悄剥掉
            const { comment: _dropped, ...base } = q
            return base
        }))
    }, [commitQuotes])
    // 一键清空全部引用（QuoteChipBar 胶囊旁 ×）
    const clearQuotes = useCallback(() => {
        commitQuotes([])
    }, [commitQuotes])
    // 删除单条引用（条目级 uid 寻址；同消息可挂多个不同片段，messageId 不唯一）
    const removeQuote = useCallback((uid: string) => {
        commitQuotes(quotesRef.current.filter(q => q.uid !== uid))
    }, [commitQuotes])
    useImperativeHandle(ref, () => ({
        openSketch: handleOpenSketch,
        openBubbleSketch: sketchSession.openFromBubble,
        getQuoteCount: () => quotesRef.current.length,
        addQuote,
        updateQuoteComment,
        clearQuotes,
        focusComposer: (options) => shellRef.current?.focus(options),
    }), [handleOpenSketch, sketchSession.openFromBubble, addQuote, updateQuoteComment, clearQuotes])

    // 结构化回填（排队消息编辑 / rewind 收尾共用）：text + 附件双桶（占位附件还原，
    // 不再上传，MIME 由扩展名兜底重 derive）+ 引用一并恢复并聚焦。
    // 回填数据无 uid——setQuotesWithUids 统一补
    const applySegments = useCallback((segments: ComposerSegments) => {
        const refs = [...segments.files, ...segments.images]
        // segments.text 是发送时的 wire（Markdown）：按 Markdown 回填才能无损 round-trip
        setMarkdownWithEditor(segments.text)
        setAttachments(refs.map(fileRefToPlaceholderAttachment))
        setQuotesWithUids(segments.quotes.slice(0, QUOTE_MAX_COUNT))
        shellRef.current?.focus()
    }, [setAttachments, setMarkdownWithEditor, setQuotesWithUids])

    // 回填应用门控：nonce 单调递增触发一次；空分段静默跳过
    // （数据异常无从还原时不清空用户当前草稿）
    const draftNonce = draftRequest?.nonce
    useEffect(() => {
        if (draftNonce == null) return
        const req = draftRequestRef.current
        if (req && !isSegmentEmpty(req.segments) && !pausedEditRef.current) applySegments(req.segments)
        pausedEditRef.current = false
    }, [draftNonce, applySegments])

    // per-session 草稿生命周期：挂载恢复、切走保存（依赖上面的 text/attachments/quotes/setters）
    // 引用桶是引用条目的持久化载体（条目级 uid 不持久化，恢复时由 setQuotesWithUids 补）；
    // 旧格式草稿把引用存在 editorState 快照里（chip 节点）——useComposerDraft 内部摘出合并
    // 草稿保存时的结构化快照（正文富文本）：空态返回 null——isPersistedEmpty 以
    // 「editorState 存在」判定结构化内容非空（纯空态不落空文档）
    const getEditorState = useCallback(() => {
        // 纯空白（空格/换行）不算内容：否则空草稿也会带出 editorState，绕开
        // isPersistedEmpty 的清理并挤占 MAX_DRAFTS 名额；引用-only 草稿靠 quotes 桶存活
        if (!textRef.current.trim() && quotesRef.current.length === 0) return null
        return editorStateJsonRef.current
    }, [])
    // 结构化恢复：编辑器程序化写入（解析失败静默 no-op，此前 setText 的文本兜底已生效）；
    // 编辑器就绪前（shellRef 已挂但 editor 实例未创建，immediateRender:false）先排队到 onReady
    const applyEditorState = useCallback((json: string) => {
        const shell = shellRef.current
        if (shell?.isReady()) shell.setEditorStateJSON(json)
        else pendingEditorStateRef.current = json
    }, [])
    useComposerDraft(
        sessionId,
        { text, attachments, quotes, getEditorState },
        { setText: setTextWithEditor, setAttachments, setQuotes: setQuotesWithUids, applyEditorState },
        isMobile,
    )

    // SDK 元数据（模型列表等）
    const { data: sdkMetadata } = useSDKMetadata(sessionId ?? null)

    const trimmed = text.trim()
    const hasText = trimmed.length > 0
    const hasAttachments = attachments.length > 0
    const hasQuotes = quotes.length > 0
    const hasDraft = hasText || hasAttachments || hasQuotes
    const isUsingTool = attachMenuOpen || toolPanelPresent || styleConfirmationOpen || isPickingFile || pickerReturning
        || sketch !== null || mention.isOpen || slash.isOpen
    // 工具只能延续展开（包括面板退场期的锚点），不能让原本收起的输入栏展开。
    const wasFull = useRef(false)
    const compactSender = isMobile && !hasDraft && !senderEditing && !(isUsingTool && wasFull.current)
    useLayoutEffect(() => { wasFull.current = isMobile && !compactSender }, [isMobile, compactSender])
    // 有 pending 权限请求时禁用发送
    const hasPendingPermission = Boolean(agentState?.requests && Object.keys(agentState.requests).length > 0)
    // 注意：running 时不禁用发送——运行中发送的消息会进入排队悬浮条（queued），
    // 等当前 turn 结束由 gated pump 喂给 agent。abort 走独立按钮/Ctrl+C，与此独立。
    // 空判定同时看 text / 附件 / 引用，对齐 daemon「message requires text or attachments」语义
    const canSend = hasDraft && !controlsDisabled && !sending && !hasPendingPermission
    // 合并按钮状态：canSend 时展示发送（含 running 中有内容的特殊情况），否则 running/sending 中展示停止
    const submitButtonState = resolveSubmitButtonState({
        canSend,
        running,
        sending,
        abortPending,
    })
    const hasSubBar = !!extraItems?.length || !!(extraLeftButtons && !extraItems)

    const permissionModeOptions = useMemo(
        () => getPermissionModeOptionsForFlavor(agentFlavor),
        [agentFlavor]
    )
    const showSettingsButton = Boolean(onPermissionModeChange && permissionModeOptions.length > 0)
    const controlsRef = useRef<HTMLDivElement>(null)
    useLayoutEffect(() => {
        const row = controlsRef.current
        const card = row?.parentElement
        const strip = row?.querySelector<HTMLElement>('[data-composer-tools]')
        if (!isMobile || !row || !card || !strip) return
        const submit = row.querySelector<HTMLElement>('[data-sender-submit]')
        const sync = () => {
            const bounds = row.getBoundingClientRect()
            const tools = strip.getBoundingClientRect()
            const end = submit?.getBoundingClientRect()
            const rtl = getComputedStyle(row).direction === 'rtl'
            // 工具轨的开始位置就是附件动作之后；简版不再给隐藏的权限控件预留宽度。
            const leading = rtl ? bounds.right - tools.right : tools.left - bounds.left
            const trailing = end ? (rtl ? end.right - bounds.left : bounds.right - end.left) : 0
            card.style.setProperty('--sender-leading', `${leading + 8}px`)
            card.style.setProperty('--sender-trailing', `${trailing + 8}px`)
            card.style.setProperty('--sender-controls-height', `${row.offsetHeight || 48}px`)
        }
        sync()
        const observer = new ResizeObserver(sync)
        for (const node of [row, strip, submit]) if (node) observer.observe(node)
        return () => observer.disconnect()
    }, [isMobile, showLocalModeCover])

    // 权限模式选项：名称 + 描述双行（morph description 槽），tone 色随选项图标；
    // 触发器 iconOnly（收起态仅当前模式图标），色不再依赖容器 tint
    const permissionModeIconOptions = useMemo(
        () => buildPermissionModeHoverOptions(t, token),
        [t, token],
    )

    const suggestion = usePromptSuggestion(sessionId)
    const dismissSuggestion = useCallback(() => usePromptSuggestionStore.getState().clearSession(sessionId), [sessionId])
    const acceptSuggestion = useCallback(() => {
        if (!suggestion) return
        setDraft(suggestion)
        dismissSuggestion()
    }, [suggestion, setDraft, dismissSuggestion])
    // 页面只决定何时有建议；显示与采纳共用 ChatInput 的文档结构判据。
    const desktopSuggestion = !isMobile && !controlsDisabled && !mention.isOpen && !slash.isOpen
        ? suggestion : undefined

    // 键盘导航（ChatInput 转发原生 KeyboardEvent；返回 true = 已消费，拦下内置 Enter 提交判定）
    const handleKeyDown = useCallback((e: KeyboardEvent): boolean => {
        // 工具没接走编辑器焦点时也要先关最上层，不能把它的 Escape 误当作停止本轮。
        if (e.key === 'Escape' && editingTools.dismissTop()) {
            e.preventDefault()
            e.stopPropagation()
            return true
        }
        // Ctrl+C：只拦 Ctrl 不拦 Cmd（Mac 上 Cmd+C 走原生复制）。
        // 有选中文本 → 放行复制；无选中 + 有内容 → 清空；无选中 + 无内容 + running → abort
        if (e.key === 'c' && e.ctrlKey) {
            const selection = window.getSelection()
            const hasSelection = !!selection && selection.toString().length > 0
            const action = resolveCopyShortcut({
                hasSelection,
                text: textRef.current,
                running,
                canAbort: !!onAbort,
                abortPending: !!abortPending,
            })
            if (action === 'copy') return false
            if (action === 'clear') {
                e.preventDefault()
                shellRef.current?.clear()
                // 引用桶与正文同属一条草稿：只清正文会让旧引用混进下一条消息
                clearQuotes()
                mention.close()
                slash.reset()
                return true
            } else if (action === 'abort') {
                e.preventDefault()
                onAbort?.('turn')
                return true
            }
            return false
        }

        // 面板键位（Tab/Enter 选择、Escape/Arrow 委托）：与 NewSessionPage 共用单源
        if (resolveComposerPanelKeyDown(e, { text: textRef.current, slash, mention, applySelection: bridge.applySelection })) {
            return true
        }

        // Escape：面板都未消费 → running 时 abort
        if (e.key === 'Escape' && running && onAbort && !abortPending) {
            e.preventDefault()
            onAbort('turn')
            return true
        }
        return false
    }, [running, onAbort, abortPending, mention, slash, bridge, clearQuotes, editingTools])

    const handleSubmit = useCallback(() => {
        // 正文用 getWireText（Markdown 序列化；纯段落文档退化为纯文本）；
        // 引用从 state 取（QuoteChipBar 条目即数据）
        const shell = shellRef.current
        const ready = shell?.isReady() === true
        const resolution = resolveComposerSubmit({
            text: ready ? shell!.getWireText() : textRef.current,
            quotes,
            attachments,
            panelOpen: mention.isOpen || slash.isOpen,
            enabled: canSend,
        })
        if (!resolution.ok) {
            // 上传中附件没有 path，进不了分段会被静默丢弃，故阻止发送并提示
            if (resolution.blocked === 'uploading') feedback.warning(t('composer.uploadPendingWarning'))
            return
        }

        // 键盘提交不会触发外点关闭；先收束操作，再由工具退场状态释放布局锚点。
        editingTools.dismissForSubmit()
        releasePickerEditing()
        onSend(resolution.segments)
        // 清空走编辑器程序化通道（onUpdate programmatic 回写镜像归零）；引用清桶
        shellRef.current?.clear()
        resetAttachments()
        clearQuotes()
        // 发新消息即消失: 清空当前建议(生命周期"每轮结束显示, 发送后消失")
        usePromptSuggestionStore.getState().clearSession(sessionId)
        // 指针能力决定提交后的焦点；窄窗鼠标仍可连续输入，宽度只决定形态。
        if (hasFinePointer) shellRef.current?.focus()
        else if (isMobile) endEditing()
    }, [canSend, onSend, mention.isOpen, slash.isOpen, attachments, quotes, t, feedback, resetAttachments, clearQuotes, sessionId, hasFinePointer, isMobile, endEditing, editingTools, releasePickerEditing])

    const isBashMode = text.startsWith('! ')

    // Sender header 区域内容（可组合，多条可共存）
    const headerNodes = [
        <CommandHintBar
            key="hint"
            visible={!!(showGhostHint && slash.activeCommand)}
            hint={slash.activeCommand?.hint}
            description={slash.activeCommand?.description}
        />,
        hasQuotes && (
            <div key="quotes" style={{ padding: COMPOSER_CARD_HEADER_INSET }}>
                <QuoteChipBar
                    quotes={quotes}
                    onRemove={removeQuote}
                    onUpdateComment={updateQuoteComment}
                    onClearAll={clearQuotes}
                    onLocate={onQuoteLocate ?? locateQuotedMessage}
                />
            </div>
        ),
        hasAttachments && (
            <AttachmentList
                key="attachments"
                attachments={attachments}
                onRemove={handleRemoveAttachment}
                onEditSketch={handleSketchEditAttachment}
                refCtx={resolveContext}
            />
        ),
    ].filter(Boolean)

    return (
        // 提示条与白卡共用外层的 16px 侧边距；Dock 灰底单独向内收，聊天列变窄时仍不贴屏边。
        // 底衬 = safe-area 减去键盘 inset：键盘弹出（overlay 模式）时 inset 覆盖了 home
        // 指示条区域，safe-area 若照常生效会与 MainLayout 的 --kb-inset 叠出双缝——白卡
        // 直接落在键盘上沿，只保 12px 最小呼吸。无键盘时 inset=0，回落原值。
        // transition 只列 padding-bottom：--kb-inset 终值一跳后由浏览器插值
        // （时长/曲线取自 --kb-anim），JS 不逐帧
        // data-perf-region：dev-only layout-shift 归因观测器；位于 chat 区域内部，
        // 归因时内层标注优先（composer 内位移源归 composer 不归 chat）
        <div style={{
            padding: '0 16px max(12px, calc(env(safe-area-inset-bottom, 0px) - var(--kb-inset, 0px)))',
            transition: 'padding-bottom var(--kb-anim)',
        }} data-perf-region="composer">
            <span className="sr-only" aria-live="polite" aria-atomic="true">
                {fileApprovalPending ? t('common.awaitingConfirm') : ''}
            </span>
            {props.noticeAbove && <ComposerNotice>{props.noticeAbove}</ComposerNotice>}
            {/* Dock 的进退场（ComposerDock 的 :has(> :only-child)）依赖此处的结构契约：
                InfoPanel 与 goal 行空态必须渲染 null——直接子元素只剩 wrapper 一个时
                Dock 背后无内容层，整体退场；多出任何一个非 null 孩子即现身 */}
            <ComposerDock>
            {/* 信息面板：工具交互请求、任务列表等 */}
            <ComposerInfoPanel
                sessionId={sessionId}
                agentState={agentState}
                metadata={metadata ?? null}
                api={api}
                disabled={disabled || sending}
                onRequestDone={() => {
                    // 请求交互完成后，session 会通过 SSE 更新
                }}
            />

            {goal ? (
                <GoalRow
                    goal={goal}
                    sessionId={sessionId}
                    onClear={handleClearGoal}
                />
            ) : null}

            <RetainEditingFocusContext value={editingTools}>
            <div
                ref={wrapperRef}
                {...focusHandlers}
                className={isBashMode ? 'bash-mode' : undefined}
                style={{ position: 'relative' }}
                onDragEnter={controlsDisabled ? undefined : handleDragEnter}
                onDragOver={controlsDisabled ? undefined : handleDragOver}
                onDragLeave={controlsDisabled ? undefined : handleDragLeave}
                onDrop={controlsDisabled ? undefined : handleDrop}
            >
                {/* ChatInput + Dropdowns：position: relative 使下拉定位于输入卡上方 */}
                <div style={{ position: 'relative' }}>
                {/* 手机建议仍在输入卡上方，不改变胶囊的几何。 */}
                {isMobile && suggestion && (
                    <SuggestionChip text={suggestion} hidden={hasText} onAccept={acceptSuggestion} onDismiss={dismissSuggestion} />
                )}
                {/* 白卡容器：header 内容行 + 输入区 + 参数条共居同一白底圆角卡
                    （原 antd Sender 的 header/content/footer 白卡结构的平移） */}
                <div
                    className="composer-card"
                    data-sender={isMobile ? (compactSender ? 'compact' : 'full') : undefined}
                    style={hasSubBar ? { position: 'relative', zIndex: 1 } : undefined}
                >
                {/* 原 Sender header：可组合内容行（提示条/引用条/附件列表） */}
                {headerNodes.length > 0 && headerNodes}

                <ChatInput
                    ref={shellRef}
                    // slash 命令原子节点：业务语义由 features 注入，ChatInput 零感知
                    extraExtensions={COMPOSER_EXTRA_EXTENSIONS}
                    placeholder={isBashMode ? t('composer.bashPlaceholder') : placeholder}
                    emptyHint={desktopSuggestion ? (
                        <SuggestionPlaceholder>
                            <span>{desktopSuggestion}</span>
                            <kbd aria-hidden="true">Tab</kbd>
                            <kbd aria-hidden="true">→</kbd>
                            <span className="sr-only">{t('composer.acceptSuggestionKeys')}</span>
                        </SuggestionPlaceholder>
                    ) : undefined}
                    onAcceptEmptyHint={acceptSuggestion}
                    submitKey={hasFinePointer ? 'enter' : 'shiftEnter'}
                    disabled={resolveSenderDisabled({ inactiveCover, localModeCover: showLocalModeCover })}
                    onUpdate={(ctx) => {
                        // 结构化快照镜像（草稿保存用）+ 桥接（归一/面板检测）
                        editorStateJsonRef.current = ctx.editorStateJSON
                        bridge.onTextInput(ctx)
                    }}
                    onKeyDown={handleKeyDown}
                    onPaste={handlePasteNative}
                    onSubmit={() => handleSubmit()}
                    onReady={handleShellReady}
                    aria-label={t('composer.inputLabel', '消息输入框')}
                />

                {/* 原 Sender footer → 参数条：+（附件）与 send 两端固定，中间可横向拖动滚动
                   （ResponsiveActionBar 的溢出收纳在参数条上退役，见 ToolStrip 组件注释）
                   顶衬 0：与编辑器的隔缝由输入区 12px 底衬独供（曾 4px 叠成 16px，
                   白卡内组间距统一 12px 节奏，见 composerSurface.styles） */}
                <div ref={controlsRef} className="sender-controls" style={{
                    display: 'flex', alignItems: 'center', gap: 4,
                    paddingInline: 'var(--composer-rail, 20px)',
                    paddingBlockStart: 'var(--sender-controls-top, 0px)',
                    paddingBlockEnd: 'calc(var(--sender-controls-bottom, 12px) - var(--sender-controls-top, 0px))',
                }}>
                    {/* 附件面板：文件/拍照（移动端）/画板聚合入口（Codex 风格富面板）——左端固定锚 */}
                    <AttachPanel
                        disabled={controlsDisabled || hasPendingPermission}
                        onAttach={openAttachmentPicker}
                        onSketch={() => handleOpenSketch()}
                        onOpenChange={isMobile ? setAttachMenuOpen : undefined}
                    />
                    <ToolStrip
                        compact={compactSender}
                        onPanelPresenceChange={isMobile ? setToolPanelPresent : undefined}
                        style={{ flex: 1, minWidth: 0 }}
                        items={[
                        // permissionmode
                        ...(showSettingsButton ? [{
                            key: 'permission',
                            fullOnly: true,
                            content: (
                                <CompactHoverSelect
                                    label={t('composer.permissionMode')}
                                    iconOnly
                                    showChevron={false}
                                    value={permissionMode ?? 'default'}
                                    onChange={v => onPermissionModeChange?.(v as PermissionMode)}
                                    disabled={controlsDisabled}
                                    options={permissionModeIconOptions}
                                />
                            ),
                        }] : []),
                        // 模型设置（模型 + 推理档位，面板形态同创建页）
                        ...(onModelChange ? [{
                            key: 'model',
                            fullOnly: true,
                            content: (
                                <ModelSettingsSelect
                                    label={t('composer.model')}
                                    showChevron={false}
                                    model={model ?? 'auto'}
                                    effort={effort ?? DEFAULT_EFFORT}
                                    models={sdkMetadata?.models}
                                    fastMode={fastMode}
                                    fastModeState={fastModeState ?? null}
                                    onModelChange={v => onModelChange(v)}
                                    onEffortChange={onEffortChange ? e => onEffortChange(e) : undefined}
                                    onFastModeChange={onFastModeChange}
                                    disabled={controlsDisabled}
                                />
                            ),
                        }] : []),
                        // output style 切换器（/clear 语义，运行中 / clear 进行中禁用）；排模型之后
                        {
                            key: 'outputStyle',
                            fullOnly: true,
                            content: (
                                <OutputStyleSwitch
                                    sessionId={sessionId}
                                    onConfirmationOpenChange={isMobile ? setStyleConfirmationOpen : undefined}
                                    showChevron={false}
                                    outputStyle={outputStyle}
                                    availableStyles={availableOutputStyles}
                                    running={running}
                                    clearInProgress={clearInProgress}
                                    disabled={controlsDisabled}
                                />
                            ),
                        },
                        // 上下文水位圆环（仅 PC；移动端挂 ChatPane header，避免挤占底部空间）
                        ...(!isMobile && contextUsage ? [{
                            key: 'contextRing',
                            content: <ContextRing usage={contextUsage} onCompact={onCompact} compactDisabled={compactDisabled} />,
                        }] : []),
                    ]}
                    />
                    {showLocalModeCover ? null : (
                        <span data-sender-submit style={{ display: 'inline-flex', flex: 'none' }}>
                            <SubmitButton state={submitButtonState} onSubmit={handleSubmit} onAbort={onAbort} />
                        </span>
                    )}
                </div>
                </div>

                {/* Sub Bar：Sender 下方次要操作，宽度不够时自动收起 */}
                {hasSubBar && (
                    <div
                        className="composer-subbar"
                        style={{ position: 'relative', zIndex: 0 }}
                    >
                        <ResponsiveActionBar
                            items={[
                                // file terminal
                                ...(extraItems ?? []),
                                // 已废弃：extraLeftButtons 回退
                                ...(extraLeftButtons && !extraItems ? [{
                                    key: 'extra',
                                    render: () => extraLeftButtons,
                                }] : []),
                            ]}
                            gap={4}
                        />
                    </div>
                )}

                {/* @ 文件引用下拉 */}
                {mention.isOpen && (
                    <MentionDropdown
                        items={mention.items}
                        loading={mention.isLoading}
                        activeIndex={mention.activeIndex}
                        query={mention.query}
                        onSelect={selectMention}
                        onHover={mention.setActiveIndex}
                    />
                )}

                {/* slash command 下拉 */}
                {slash.isOpen && (
                    <SlashCommandDropdown
                        items={slash.items}
                        loading={slash.isLoading}
                        activeIndex={slash.activeIndex}
                        query={slash.filter}
                        onSelect={(item) => bridge.applySelection(slash.selectItem(item, text))}
                        onHover={slash.setActiveIndex}
                    />
                )}
                </div>

                {/* 未激活覆盖层 */}
                {inactiveCover && (
                    <ActivateCover
                        className="activate-cover-mask"
                        loading={activatePending}
                        onActivate={onActivate!}
                        borderRadius="var(--radius-panel)"
                    />
                )}

                {/* 本地模式覆盖层：历史 local 会话只读（该模式已不再产生新会话） */}
                {showLocalModeCover && <LocalModeCover message={t('composer.localModeReadonly')} />}

                {/* 拖拽上传覆盖层 */}
                {isDragOver && (
                    <div
                        style={{
                            position: 'absolute',
                            inset: 0,
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: 8,
                            borderRadius: 'var(--radius-panel)',
                            zIndex: 20,
                            background: `color-mix(in srgb, ${token.colorBgContainer} 85%, transparent)`,
                            backdropFilter: 'blur(2px)',
                            border: `2px dashed ${token.colorPrimary}`,
                            pointerEvents: 'none',
                        }}
                    >
                        <InboxOutlined style={{ fontSize: 28, color: token.colorPrimary }} />
                        <span style={{ color: token.colorTextSecondary, fontSize: 13 }}>
                            {t('composer.dropToUpload')}
                        </span>
                    </div>
                )}
            </div>
            </RetainEditingFocusContext>
            </ComposerDock>

            {/* 画板载体：停靠/全屏共用单实例浮层（挂内容区全宽层）；sketchEverOpened 门控——
                React.lazy 首 render 即拉 excalidraw chunk，未开过画板不挂载 */}
            {sketchEverOpened && (
                <Suspense fallback={null}>
                    <SketchDrawer
                        open={sketch !== null}
                        onClose={handleSketchCancel}
                        onComplete={handleSketchComplete}
                        initialSketch={sketch?.initialSketch ?? null}
                        layerEl={sketchLayerEl}
                        dockMetrics={sketchDockMetrics}
                    />
                </Suspense>
            )}
        </div>
    )
}
