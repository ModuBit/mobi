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

import { useState, useCallback, useMemo, useRef, useEffect, type ReactNode } from 'react'
import { Spin, Segmented, theme as antTheme } from 'antd'
import { usePageFeedback } from '@/core/feedback/usePageFeedback'
import { Input } from '@/ui/base/interactive/input/Input'
import { Button } from '@/ui/base/interactive/button/Button'
import { ChatInput, type ChatInputHandle, type ChatInputUpdateContext } from '@/ui/base/interactive/chat-input'
import styled from '@emotion/styled'
import { AttachPanel } from '@/features/composer/AttachPanel'
import { composerCard, composerRail } from '@/features/composer/composerSurface.styles'
import { useComposerScaffold } from '@/features/composer/useComposerScaffold'
import { resolveComposerPanelKeyDown } from '@/features/composer/composerPanelKeys'
import { PlusOutlined, InboxOutlined, BranchesOutlined, SendOutlined } from '@ant-design/icons'
import { Cpu } from 'lucide-react'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import type { EffortLevel, PermissionMode } from '@mobi/shared'
import { DEFAULT_MODEL, OUTPUT_STYLE_FOLLOW_SETTING, reconcileModelChange } from '@mobi/shared'
import { useDaemonStatus } from '@/core/data/hooks/queries/useDaemonStatus'
import { useWorkspaces } from '@/core/data/hooks/queries/useWorkspaces'
import { useSpawnSession } from '@/core/data/hooks/mutations/useSpawnSession'
import { SessionCreating } from '@/pages/session/SessionCreating'
import { WorkspaceFormModal } from '@/ui/shared/WorkspaceFormModal'
import { type CapabilityTarget } from '@/core/data/hooks/queries/useDirectoryCapabilities'
import { MentionDropdown } from '@/features/composer/MentionDropdown'
import { SlashCommandDropdown } from '@/features/composer/SlashCommandDropdown'
import { COMPOSER_EXTRA_EXTENSIONS } from '@/features/composer/slashCommandNode'
import { CommandHintBar } from '@/features/composer/CommandHintBar'
import { AttachmentList } from '@/features/composer/attachmentItem'
import { ResponsiveActionBar, type ActionItem } from '@/features/composer/ResponsiveActionBar'
import { ToolStrip, type ToolStripItem } from '@/features/composer/ToolStrip'
import { ModelSettingsSelect } from '@/features/composer/ModelSettingsSelect'
import { EnvironmentBar, extractWorkspaceName } from '@/features/composer/EnvironmentBar'
import type { SpawnRequest, Workspace } from '@/core/data/api/types'
import { type AgentType, type SessionType, AGENT_OPTIONS } from '@/domain/session/types'
import { reconcileStoredModel } from '@/domain/session/modelSelectOptions'
import {
    loadPreferredAgent,
    savePreferredAgent,
    loadPreferredModel,
    savePreferredModel,
    loadPreferredEffort,
    savePreferredEffort,
    loadPreferredPermissionMode,
    savePreferredPermissionMode,
    loadPreferredOutputStyle,
    savePreferredOutputStyle,
    loadLastUsedWorkspaceId,
    saveLastUsedWorkspaceId,
} from '@/domain/session/preferences'
import { SidebarToggle } from '@/features/layout/SidebarToggle'
import { Logo } from '@/ui/base/brand/Logo'
import { enableVConsole } from '@/core/lib/vconsole'
import { unlockDebug, isDebugUnlocked } from '@/core/lib/debug'
import { MobileMenuButton } from '@/features/layout/mobileMenu'
import { useHasFinePointer } from '@/core/data/hooks/useMediaQuery'
import { normalizeDirectoryPath } from '@/core/utils/path'
import { resolveComposerSubmit } from '@/features/composer/resolveComposerSubmit'
import { consumeDraftText } from '@/core/lib/draftText'
import { uuid } from '@/core/lib/uuid'

import { serializeSegments, toMessagePayload } from '@/domain/chat/composerSegments'
import { describeActionError } from '@/domain/chat/actionError'
import { buildPermissionModeHoverOptions } from '@/features/composer/permissionModeOption'
// 紧凑 Select 与 dropdown 全局样式均收口在共享模块（与 ChatComposer 同源，不再本地复制）
import { CompactHoverSelect } from '@/features/composer/CompactHoverSelect'
import { buildOutputStyleSelectOptions, OutputStyleSelect } from '@/features/composer/outputStyleOption'

const { useToken } = antTheme

/* ========== 常量 ========== */

const SESSION_TYPE_OPTIONS: { value: SessionType; label: string }[] = [
    { value: 'simple', label: '普通' },
    { value: 'worktree', label: 'Worktree' },
]


/* ========== 样式组件 ========== */

const PageContainer = styled.div`
    display: flex;
    justify-content: center;
    width: 100%;
    height: 100%;
    position: relative;
    overflow-y: auto;
    /* 页面级滚动容器只纵滚，横向恒裁（clip 不建滚动容器，语义即「横向溢出不可达」，
       且与 overflow-y: auto 组合不发生 visible→auto 的隐式转化）。不裁的话，ToolStrip
       这类「视觉裁剪」组件（clip-path 只管画布、不参与滚动溢出计算）会把 Row 的布局
       溢出（pill 自然宽 > 条宽，窄屏必现）一路传到本容器，隐式 overflow-x: auto 让
       整页横向可滚（2026-10-31 移动端真机：出现横向滚动条、内容被滚出左缘） */
    overflow-x: clip;
`

const SidebarToggleWrapper = styled.div`
    position: absolute;
    /* 避让刘海/圆角；桌面 env=0 保持 12px */
    top: max(12px, env(safe-area-inset-top));
    left: max(12px, env(safe-area-inset-left));
    z-index: 10;
`

const ContentWrapper = styled.div`
    max-width: 720px;
    width: 100%;
    padding: 0 24px;
    /* 垂直居中用 flex auto-margin（而非容器 align-items: center）：内容溢出
       （worktree 输入展开/附件列表/键盘收缩 viewport）时 auto margin 归零退化为
       顶部对齐，配合容器 overflow-y: auto 保证顶部始终可滚动到达 */
    margin: auto 0;
`

const TitleBar = styled.div<{ $color: string }>`
    text-align: center;
    font-size: 20px;
    font-weight: 500;
    color: ${props => props.$color};
    line-height: 1.4;
    margin-bottom: 24px;
`

// 新会话页输入卡：与新会话 ComposerDock 同一套「灰底容器 + 白卡浮出」叠层，
// 白卡与圆钮样式来自 composerSurface.styles 共享片段（本页 Dock 背后恒有 SubBar
// chips 作内容层，垂直 8px 呼吸空隙由共享片段自带，无需 :has 进退场）
const InputCard = styled.div`
    /* 内容轨侧衬变量（桌面 20px / 移动端 16px）：本容器与白卡内所有行共享 */
    ${composerRail}

    background: var(--ant-color-fill-tertiary);
    border: 1px solid var(--ant-color-border-secondary);
    border-radius: var(--radius-panel);
    padding: 8px;

    /* 白卡（共享片段）：左右负 margin 吃掉容器内衬 8px 再真悬挑 8px
       （-16 = 8 内衬 + 8 悬挑），上下正 margin 与相邻层拉开呼吸空隙 */
    ${composerCard}

    && .composer-card {
        margin: 8px -16px;
    }

    /* SubBar 与白卡内容同轨：容器镜像白卡的水平悬挂量（-16），再让
       var(--composer-rail) 内衬，使 chips 盒缘落在输入区文字/参数条按钮那条内容轨上
       （同一规则见聊天页 ComposerDock；本页灰度固定，无需 :has 分支）。 */
    && .composer-subbar {
        margin: 0 -16px;
        padding: 6px var(--composer-rail, 20px) 4px;
    }
`

/* ========== 辅助组件 ========== */

/* ========== 页面组件 ========== */

/**
 * 新建会话页面
 *
 * 状态机：gate（未选目录） → create（空输入） → send（有内容）
 * 创建请求携带配置与可选首条消息，成功后再跳转。
 * 两行 Sender 布局：Row 1 = 环境选择 | Row 2 = 配置 + 操作
 */
export function NewSessionPage() {
    const feedback = usePageFeedback()
    const { t } = useTranslation()
    const { token } = useToken()
    const navigate = useNavigate()
    const { workspaceId: initialWorkspaceId } = useSearch({ strict: false }) as { workspaceId?: string }
    const hasFinePointer = useHasFinePointer()

    // 偏好配置（初始化从 localStorage 加载）
    const [agent, setAgent] = useState<AgentType>(() => loadPreferredAgent())
    // 只有一个可选 Agent 时默认选中并隐藏选择器（避免停留在不可选值上）
    const selectableAgents = useMemo(() => AGENT_OPTIONS.filter(a => !a.disabled), [])
    const showAgentSelect = selectableAgents.length > 1
    useEffect(() => {
        if (selectableAgents.length === 1 && agent !== selectableAgents[0].value) {
            setAgent(selectableAgents[0].value)
        }
    }, [selectableAgents, agent])
    const [model, setModel] = useState(() => loadPreferredModel())
    const [effort, setEffort] = useState<EffortLevel>(() => loadPreferredEffort())
    // 快速模式：会话级预设，不落偏好（与 max 档同理——不写给 settings，也不跨会话记忆）
    const [fastMode, setFastMode] = useState(false)
    const [permissionMode, setPermissionMode] = useState<PermissionMode>(() => loadPreferredPermissionMode())
    // output style：默认「跟随 CC 设置」（不携带字段，spawn 后由 CLI 读用户 settings 默认值），
    // 显式选中任一项才随 spawn 透传到 CLI（无偏好持久化，每次从跟随起）
    const [outputStyle, setOutputStyle] = useState<string>(() => loadPreferredOutputStyle())

    // 环境配置（工作区即环境：工作目录为所选工作区的派生快照，不再手动选择/输入）
    const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string | null>(null)
    const [selectedDirectory, setSelectedDirectory] = useState('')
    const [sessionType, setSessionType] = useState<SessionType>('simple')
    const [worktreeName, setWorktreeName] = useState('')
    const [inputText, setInputText] = useState('')
    const [isPending, setIsPending] = useState(false)
    // 新建工作区表单（下拉底部「+ 新建工作区」入口；完成创建后自动回填选中）
    const [workspaceModalOpen, setWorkspaceModalOpen] = useState(false)

    // 结果未确认时，重试必须重放整份请求。模型探针等自动校正只更新表单，不撤销已提交意图。
    const creationIntentRef = useRef<{ draftKey: string | undefined; request: SpawnRequest } | null>(null)
    const changeCreationConfig = useCallback(<T,>(setter: (value: T) => void, current: T, next: T) => {
        if (current === next) return
        creationIntentRef.current = null
        setter(next)
    }, [])

    // 确认的目录：只有在用户明确选定（blur / 点击标签 / 初始化恢复）时才更新，
    // 用于 metadata 请求，避免输入过程中每字符触发
    const [confirmedDirectory, setConfirmedDirectory] = useState('')

    // 数据
    // 宿主身份（homeDir/显示名）与就绪源走 daemon status（机器列表层已随 machine 概念移除）
    const { status: daemonStatus, isLoading: isLoadingDaemonStatus } = useDaemonStatus()
    const { spawnSession } = useSpawnSession()
    // 全量工作区（跨机器）：机器由所选工作区派生，不再单独选择
    const { data: allWorkspaces = [], isPending: isLoadingWorkspaces, isSuccess: workspacesReady } = useWorkspaces()
    const needsFirstWorkspace = workspacesReady && allWorkspaces.length === 0 && !selectedWorkspaceId
    const initialWorkspace = useMemo(
        () => (initialWorkspaceId ? allWorkspaces.find(p => p.id === initialWorkspaceId) : undefined),
        [allWorkspaces, initialWorkspaceId],
    )

    // 宿主 homeDir（单机：daemon 即宿主，直源 daemon status）
    const hostHomeDir = daemonStatus?.host?.homeDir
    // 过渡态回显：宿主显示名 + home 缩写为 ~ 的目录（仅展示用，非提交值）
    const hostLabel = daemonStatus?.host?.displayName ?? daemonStatus?.host?.hostname ?? ''
    const directoryLabel = useMemo(() => {
        if (!selectedDirectory) return ''
        if (hostHomeDir && selectedDirectory.startsWith(hostHomeDir)) {
            return '~' + selectedDirectory.slice(hostHomeDir.length)
        }
        return selectedDirectory
    }, [selectedDirectory, hostHomeDir])

    // 选定工作区 → 机器 + 工作目录（primary folder）一次性冻结进 state，并把所选同步回
    // URL param（replace 不产生历史条目）——param 是工作区选择的唯一驱动源：手动改选后
    // 再点侧边栏同一工作区的「+」时 param 必然变化，param effect 才能重新应用
    // （否则手动改选与 param 预选各持一份状态，会互相盖不住）。
    // selectedWorkspaceId 是冻结快照——工作区从缓存消失（被删）也不清空，spawn 仍透传由 daemon 报错。
    // 工作区 folders 在 daemon/cli 侧冻结进 session metadata（cwd/additionalDirectories），页面只做回显
    const applyWorkspace = useCallback((workspace: Workspace) => {
        setSelectedWorkspaceId(workspace.id)
        const primaryPath = workspace.folders.find(f => f.primary)?.path
        if (primaryPath) {
            setSelectedDirectory(primaryPath)
            setConfirmedDirectory(normalizeDirectoryPath(primaryPath))
        }
        // 记住最近使用的工作区：直接进入新建会话（无 param）时默认回选
        saveLastUsedWorkspaceId(workspace.id)
        navigate({ to: '/sessions/new', search: { workspaceId: workspace.id }, replace: true })
    }, [navigate])

    // 搜索参数携带工作区（workspaces 缓存异步就绪）：侧边栏工作区上的「+ 新建会话」进入时预选。
    // 记录已应用的 param id 而非布尔：从另一工作区的「+」再次进入时 param 已变，须重新应用
    // （布尔一次锁死会停留在首个工作区上，换工作区点击不再切换）
    const appliedParamRef = useRef<string | null>(null)
    useEffect(() => {
        if (!initialWorkspace || appliedParamRef.current === initialWorkspace.id) return
        appliedParamRef.current = initialWorkspace.id
        // 已有工作区时，侧栏「+」切到另一工作区是显式改选；首次预选或同步自己的 URL 不是。
        if (selectedWorkspaceId && selectedWorkspaceId !== initialWorkspace.id) creationIntentRef.current = null
        applyWorkspace(initialWorkspace)
    }, [initialWorkspace, selectedWorkspaceId, applyWorkspace])

    // 无 param 直接进入（顶栏「+ 新建会话」）：默认选中最近使用的工作区。
    // 工作区可能已被删，须在列表内命中才回选；命中失败保持未选（用户手动选择）
    const restoredLastUsedRef = useRef(false)
    useEffect(() => {
        if (restoredLastUsedRef.current || initialWorkspaceId || allWorkspaces.length === 0) return
        restoredLastUsedRef.current = true
        const lastUsedId = loadLastUsedWorkspaceId()
        const workspace = lastUsedId ? allWorkspaces.find(p => p.id === lastUsedId) : undefined
        if (workspace) applyWorkspace(workspace)
    }, [allWorkspaces, initialWorkspaceId, applyWorkspace])

    // 下拉改选与新建工作区完成后回填都来自用户；初始恢复则直接用 applyWorkspace。
    const selectWorkspace = useCallback((workspace: Workspace) => {
        const primaryPath = workspace.folders.find(f => f.primary)?.path
        if (workspace.id !== selectedWorkspaceId || (primaryPath && primaryPath !== selectedDirectory)) {
            creationIntentRef.current = null
        }
        applyWorkspace(workspace)
    }, [applyWorkspace, selectedWorkspaceId, selectedDirectory])

    const handleWorkspaceChange = useCallback((workspaceId: string) => {
        const workspace = allWorkspaces.find(p => p.id === workspaceId)
        if (workspace) selectWorkspace(workspace)
    }, [allWorkspaces, selectWorkspace])

    // 能力目标：用 confirmedDirectory 避免输入过程触发 metadata
    const capTarget = useMemo<CapabilityTarget | null>(() => {
        // host 通道单机即宿主，cwd 单参数
        return confirmedDirectory ? { kind: 'host', cwd: confirmedDirectory } : null
    }, [confirmedDirectory])

    const wrapperRef = useRef<HTMLDivElement>(null)
    // shellRef：ChatInput 命令式通道（非受控编辑器是 source of truth，inputText 只是镜像）
    const shellRef = useRef<ChatInputHandle | null>(null)

    // 装配骨架（与 ChatComposer 共用单源）：能力探测 / 目录命令 / 附件 / 面板 /
    // 编辑器桥接 / 粘贴桥 / 光标恢复 / 点外关闭 / 建议列表 ARIA / placeholder
    const {
        capabilities,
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
        workingDir: selectedDirectory || undefined,
        text: inputText,
        wrapperRef,
        shellRef,
        onTextChange: setInputText,
        attachmentSessionId: undefined,
        // 选定工作区（confirmedDirectory 就绪）即取宿主元数据：模型清单要在建会话前就可见。
        // confirmedDirectory 仅在工作区提交时变化，不会逐字符触发；capTarget 为空时 hook
        // 自身也不会发请求，故无需额外的「延迟到首次 '/'」开关
        capabilitiesOptions: { metadataEnabled: Boolean(confirmedDirectory) },
    })
    const {
        attachments,
        isDragOver,
        handleAttach, handleRemoveAttachment,
        handleDragEnter, handleDragOver, handleDragLeave, handleDrop,
    } = attachmentHandling

    // ref 持有最新值，避免 handleSubmit 因 attachments/inputText 变化而重建
    // （面板选中切分 selectCurrent(text) 与提交读取共用同一快照）
    const inputTextRef = useRef(inputText)
    inputTextRef.current = inputText
    // 编辑器结构化快照：isPending 分支卸载 ChatInput 后回挂时，纯文本镜像会丢格式，
    // 就绪时按快照恢复富文本（与 ChatComposer.handleShellReady 同序：文本兜底 → 快照覆盖）
    const composerStateRef = useRef('')
    const handleComposerUpdate = useCallback((ctx: ChatInputUpdateContext) => {
        composerStateRef.current = ctx.editorStateJSON
        bridge.onTextInput(ctx)
    }, [bridge.onTextInput])
    // isPending 分支会卸载 ChatInput（非受控编辑器实例随之销毁）；spawn 失败回挂的是
    // 全新空编辑器，而文本镜像还在——就绪时用镜像对账，避免「发送键亮着、原文却被清空」
    const handleShellReady = useCallback(() => {
        // 跨页草稿（一次性信箱）：skill 管理页对话式新建等入口的预填。setMarkdown
        // 带 emitUpdate，镜像与发送键经既有 onUpdate 流自动同步
        const crossPageDraft = consumeDraftText()
        if (crossPageDraft) {
            shellRef.current?.setMarkdown(crossPageDraft)
            return
        }
        // setText 会同步触发 onUpdate，覆盖 ref；先取快照才能恢复原有富文本。
        const editorState = composerStateRef.current
        if (inputTextRef.current) shellRef.current?.setText(inputTextRef.current)
        if (editorState) shellRef.current?.setEditorStateJSON(editorState)
    }, [])
    const attachmentsRef = useRef(attachments)
    attachmentsRef.current = attachments
    // 同步防重入标志（ref 即时生效，弥补 isPending setState 的异步窗口）(#13)
    const submittingRef = useRef(false)

    // Gate：是否已选好环境（单机：目录即全部——机器维度已随 machine 概念移除）
    const gatePassed = !!selectedDirectory
    const hasContent = inputText.trim().length > 0
    const hasAttachments = attachments.length > 0
    const inputDisabled = !gatePassed

    // 动态标题：只在目录确认后更新，避免输入过程中频繁闪动
    const confirmedWorkspaceName = confirmedDirectory ? extractWorkspaceName(confirmedDirectory) : null
    const title = useMemo(() => {
        const templates = confirmedWorkspaceName
            ? [
                (name: ReactNode) => <>我们想在 {name} 中构建什么？</>,
                (name: ReactNode) => <>来聊聊 {name} 吧</>,
                (name: ReactNode) => <>在 {name} 中开始新对话</>,
            ]
            : null
        if (!templates) {
            const fallbacks = ['你想做什么？', '有什么新想法？', '开始一段新对话']
            return fallbacks[Math.floor(Math.random() * fallbacks.length)]
        }
        const template = templates[Math.floor(Math.random() * templates.length)]
        return template(
            <span style={{
                textDecoration: 'underline',
                textDecorationColor: 'var(--ant-color-primary)',
                textUnderlineOffset: 4,
                textDecorationThickness: 2,
            }}>
                {confirmedWorkspaceName}
            </span>,
        )
    }, [confirmedWorkspaceName])

    // 连点品牌 Logo ≥5 次：开启移动端调试面板（vConsole）+ 解锁「设置页调试区块」（debug.ts）。
    // 这是移动端调试的统一隐蔽入口——以后所有调试能力都走「连点解锁 → 设置页操作」这条链路，
    // vConsole 本身逻辑不变（仍每次连点触发）。
    // 1.5s 内连续点击累计到 5 次即触发；超时重置计数
    const vconsoleTapRef = useRef({ count: 0, timer: null as ReturnType<typeof setTimeout> | null })
    const handleLogoTap = useCallback(() => {
        const state = vconsoleTapRef.current
        state.count += 1
        if (state.timer) clearTimeout(state.timer)
        if (state.count >= 5) {
            state.count = 0
            state.timer = null
            enableVConsole()
            // 首次解锁时轻提示；已解锁过则静默（vConsole 仍触发）
            if (!isDebugUnlocked()) {
                unlockDebug()
                feedback.success(t('debug.unlocked'))
            }
            return
        }
        state.timer = setTimeout(() => {
            state.count = 0
            state.timer = null
        }, 1500)
    }, [t, feedback])

    // 键盘导航（ChatInput 转发原生 KeyboardEvent；返回 true = 已消费，拦下内置 Enter 提交判定）
    // 面板键位与 ChatComposer 共用单源：Tab/Enter 选择、Escape/Arrow 委托
    const handleKeyDown = useCallback((e: KeyboardEvent): boolean => (
        resolveComposerPanelKeyDown(e, {
            text: inputTextRef.current,
            slash,
            mention,
            applySelection: bridge.applySelection,
        })
    ), [mention, slash, bridge])

    // ============ 提交处理 ============
    const handleSubmit = useCallback(async () => {
        if (!selectedDirectory || isPending || submittingRef.current) return

        // 守卫与分段组装与 ChatComposer 共用单源。上传中附件没有 path，会被静默丢弃；
        // empty 不是拦截——空内容仍要创建会话（按钮语义「创建会话」）
        // 正文用 getWireText（Markdown 序列化）：重挂恢复期间不能用纯文本镜像重试，
        // 否则未修改的富文本会被误判为新消息。
        const shell = shellRef.current
        const ready = shell?.isReady() === true
        if (!ready && composerStateRef.current) return
        const resolution = resolveComposerSubmit({
            text: ready ? shell.getWireText() : inputTextRef.current,
            attachments: attachmentsRef.current,
        })
        if (!resolution.ok && resolution.blocked === 'uploading') {
            feedback.warning(t('composer.uploadPendingWarning'))
            return
        }
        submittingRef.current = true
        setIsPending(true)

        try {
            const content = resolution.ok ? serializeSegments(resolution.segments) : undefined
            // 内容按实际消息块比较：恢复富文本与附件后仍是同一份草稿，不按表单引用判定。
            const draftKey = JSON.stringify(content)
            let intent = creationIntentRef.current
            if (!intent || intent.draftKey !== draftKey) {
                const creationId = uuid()
                const payload = content && toMessagePayload(content)
                const request: SpawnRequest = {
                    directory: selectedDirectory,
                    agent: agent === 'claude' ? agent : undefined,
                    model: model === DEFAULT_MODEL ? undefined : model,
                    effort,
                    fastMode: fastMode || undefined,
                    // 空串哨兵不发：跟随宿主设置，不用启动参数覆盖默认风格。
                    outputStyle: outputStyle || undefined,
                    permissionMode,
                    sessionType,
                    worktreeName: sessionType === 'worktree' ? (worktreeName.trim() || undefined) : undefined,
                    // 工作区被删则 daemon 报 404，不静默降级。
                    workspaceId: selectedWorkspaceId ?? undefined,
                    creationId,
                    ...(payload ? { firstMessage: { localId: payload.localId, content: payload.blocks } } : {}),
                }
                intent = { draftKey, request }
                creationIntentRef.current = intent
                savePreferredAgent(agent)
                savePreferredModel(model)
                savePreferredEffort(effort)
                savePreferredPermissionMode(permissionMode)
            }

            const result = await spawnSession(intent.request)

            if (result.type !== 'success' || !result.sessionId) {
                feedback.error(result.type === 'error' ? (result.message || '创建会话失败') : '创建会话失败')
                return
            }

            navigate({ to: '/sessions/$sessionId', params: { sessionId: result.sessionId } })
        } catch (e) {
            feedback.error(describeActionError(e, t, 'newSession.createFailed'))
        } finally {
            submittingRef.current = false
            setIsPending(false)
        }
    }, [
        selectedDirectory, isPending,
        agent, model, effort, fastMode, permissionMode, outputStyle, sessionType, worktreeName,
        selectedWorkspaceId, spawnSession, navigate, t, feedback,
    ])

    // ============ 按钮状态 ============
    const canSubmit = gatePassed && !isPending && attachments.every(a => a.status !== 'uploading')

    // ============ model + effort 合并选择 ============
    // 宿主探针清单（选定工作区即取数）直接交给模型设置面板：列表与档位能力同源，
    // 探针未就绪时面板内部回落兜底四项 / 四档
    const hostModels = capabilities.metadata?.models

    // 目录到位后校正过期偏好：老版本存的是 `opus` / `sonnet` 这类预设别名，宿主清单里没有
    // 对应 value——列表选不到，pill 只能把原值裸显出来。清单为空（探针未就绪）时不校正。
    useEffect(() => {
        const next = reconcileStoredModel(model, hostModels)
        if (next === model) return
        setModel(next)
        savePreferredModel(next)
    }, [hostModels, model])

    // 换模型时按目标模型能力收敛档位与快速模式：创建页没有 daemon 的配置下发环节，
    // 越界值会原样进 spawn 请求体，所以这里必须自己收一次（规则与 daemon 同一函数；
    // 查不到目标模型时它不收敛——auto 与预设别名在目录里必然查不到）
    const handleModelChange = useCallback((value: string) => {
        if (value === model) return
        const patch = reconcileModelChange(hostModels, value, { effort, fastMode })
        changeCreationConfig(setModel, model, value)
        if (patch.effort) setEffort(patch.effort)
        if (patch.fastMode !== undefined) setFastMode(patch.fastMode)
    }, [hostModels, model, effort, fastMode, changeCreationConfig])

    // permission mode 选项（带颜色 + 国际化，同 ChatComposer）：名称 + 描述双行，tone 色随选项图标
    const permissionSelectOptions = useMemo(
        () => buildPermissionModeHoverOptions(t, token),
        [t, token],
    )


    // output style 选项：头部「跟随 CC 设置」+ 内置五项（顺序对齐 CC /config 官方菜单序）
    const outputStyleOptions = useMemo(
        () => [
            {
                value: OUTPUT_STYLE_FOLLOW_SETTING,
                label: t('composer.outputStyleFollowSetting'),
                descriptionOverrideKey: 'composer.outputStyleFollowSettingDesc',
            },
            ...buildOutputStyleSelectOptions(),
        ],
        [t],
    )

    // ============ ToolStripItems ============

    // 参数条（ToolStrip）：permission + model + outputStyle。
    // attach 不进条——它固定在条外左端（见 footer 接线，同 ChatComposer）
    const toolStripItems: ToolStripItem[] = useMemo(() => [
        // 权限模式
        {
            key: 'permission',
            content: (
                <CompactHoverSelect
                    label={t('newSession.permissionMode')}
                    value={permissionMode}
                    onChange={v => changeCreationConfig(setPermissionMode, permissionMode, v as PermissionMode)}
                    disabled={inputDisabled}
                    options={permissionSelectOptions}
                />
            ),
        },
        // 模型设置（模型 + 推理档位；移动端面板满宽）
        {
            key: 'model',
            content: (
                <ModelSettingsSelect
                    label={t('newSession.model')}
                    model={model}
                    effort={effort}
                    models={hostModels}
                    fastMode={fastMode}
                    onModelChange={handleModelChange}
                    onEffortChange={v => changeCreationConfig(setEffort, effort, v)}
                    onFastModeChange={v => changeCreationConfig(setFastMode, fastMode, v)}
                    disabled={inputDisabled}
                />
            ),
        },
        // Output style（默认跟随 CC settings；显式选中才随 spawn 透传；无 /clear 语义故不做确认弹窗）；排模型之后
        {
            key: 'outputStyle',
            content: (
                <OutputStyleSelect
                    value={outputStyle}
                    onChange={v => {
                        const style = String(v)
                        changeCreationConfig(setOutputStyle, outputStyle, style)
                        savePreferredOutputStyle(style)
                    }}
                    disabled={inputDisabled}
                    options={outputStyleOptions}
                    title={t('composer.outputStyle')}
                />
            ),
        },
    ], [
        t, inputDisabled, effort, model, fastMode, permissionMode,
        permissionSelectOptions, hostModels,
        outputStyle, outputStyleOptions, changeCreationConfig, handleModelChange,
    ])

    // SubBar（Sender 下方抽屉）：次要配置项
    const subBarItems: ActionItem[] = useMemo(() => [
        // Agent 选择（仅当存在多个可选 Agent 时才展示）
        showAgentSelect && {
            key: 'agent',
            label: 'Agent',
            render: () => (
                <CompactHoverSelect
                    label="Agent"
                    prefix={<Cpu size={12} style={{ opacity: 0.55 }} />}
                    value={agent}
                    onChange={v => changeCreationConfig(setAgent, agent, v as AgentType)}
                    disabled={inputDisabled}
                    options={AGENT_OPTIONS.map(a => ({ value: a.value, label: a.label, disabled: a.disabled }))}
                />
            ),
        },
        // 会话类型：内联 Segmented
        {
            key: 'sessionType',
            label: t('newSession.sessionType'),
            render: () => (
                <Segmented
                    value={sessionType}
                    onChange={v => changeCreationConfig(setSessionType, sessionType, v as SessionType)}
                    options={SESSION_TYPE_OPTIONS.map(o => ({ value: o.value, label: o.label }))}
                    size="small"
                    disabled={inputDisabled}
                />
            ),
        },
    ].filter(Boolean) as ActionItem[], [t, inputDisabled, agent, sessionType, showAgentSelect, changeCreationConfig])

    // ============ Sender header ============
    const headerNodes = [
        <CommandHintBar
            key="hint"
            visible={!!(showGhostHint && slash.activeCommand)}
            hint={slash.activeCommand?.hint}
            description={slash.activeCommand?.description}
        />,
        hasAttachments && (
            <AttachmentList
                key="attachments"
                attachments={attachments}
                onRemove={handleRemoveAttachment}
            />
        ),
    ].filter(Boolean)

    // ============ 加载中 ============
    if (isLoadingDaemonStatus) {
        return (
            <PageContainer>
                <Spin size="large" />
            </PageContainer>
        )
    }

    return (
        <PageContainer>
            <SidebarToggleWrapper>
                <SidebarToggle />
                <MobileMenuButton />
            </SidebarToggleWrapper>
            <ContentWrapper>
                <TitleBar $color={token.colorTextSecondary}>
                    <span onClick={handleLogoTap} style={{ display: 'inline-flex', verticalAlign: 'middle', marginRight: 8 }}>
                        <Logo style={{ width: 24, height: 24 }} />
                    </span>
                    {title}
                </TitleBar>

                <InputCard>
                {isPending ? (
                    <SessionCreating hostLabel={hostLabel} directory={directoryLabel} />
                ) : (
                <div
                    ref={wrapperRef}
                    style={{ position: 'relative' }}
                    onDragEnter={inputDisabled ? undefined : handleDragEnter}
                    onDragOver={inputDisabled ? undefined : handleDragOver}
                    onDragLeave={inputDisabled ? undefined : handleDragLeave}
                    onDrop={inputDisabled ? undefined : handleDrop}
                >
                    <EnvironmentBar
                        workspaces={allWorkspaces}
                        selectedWorkspaceId={selectedWorkspaceId}
                        onWorkspaceChange={handleWorkspaceChange}
                        onCreateWorkspace={() => setWorkspaceModalOpen(true)}
                        hostLabel={hostLabel}
                        directoryLabel={directoryLabel}
                        firstWorkspace={needsFirstWorkspace}
                        disabled={isLoadingWorkspaces}
                    />
                    {/* 初次只给下一步；编辑器保持挂载以保留已经恢复的草稿。 */}
                    <div hidden={needsFirstWorkspace} style={{ position: 'relative' }}>
                    {/* 白卡容器：header 内容行 + 输入区 + 参数条共居同一白底圆角卡
                        （原 antd Sender 的 header/content/footer 白卡结构的平移） */}
                    <div className="composer-card" style={{ position: 'relative', zIndex: 1 }}>
                    {/* 原 Sender header：可组合内容行（命令提示条/附件列表） */}
                    {headerNodes.length > 0 && headerNodes}

                    <ChatInput
                        ref={shellRef}
                        // slash 命令原子节点：业务语义由 features 注入，ChatInput 零感知
                        extraExtensions={COMPOSER_EXTRA_EXTENSIONS}
                        placeholder={placeholder}
                        submitKey={hasFinePointer ? 'enter' : 'shiftEnter'}
                        disabled={inputDisabled}
                        onUpdate={handleComposerUpdate}
                        onKeyDown={handleKeyDown}
                        onPaste={inputDisabled ? undefined : handlePasteNative}
                        onReady={handleShellReady}
                        onSubmit={() => {
                            // dropdown 打开时 Enter 是选择，不是提交
                            if (slash.isOpen || mention.isOpen) return
                            if (hasContent && canSubmit) handleSubmit()
                        }}
                        aria-label={t('composer.inputLabel', '消息输入框')}
                    />

                    {/* 原 Sender footer → 参数条：+（附件）与 send 两端固定，中间可横向拖动滚动 */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '4px var(--composer-rail, 20px) 12px' }}>
                        {/* 附件面板（+）——左端固定锚，其余项进可拖动条 */}
                        <AttachPanel
                            disabled={inputDisabled}
                            onAttach={handleAttach}
                        />
                        <ToolStrip
                            style={{ flex: 1, minWidth: 0 }}
                            items={toolStripItems}
                        />
                        {/* 发送/新建圆钮（原 antd X 官方 SendButton 的等价物）：有内容 = 发送箭头，
                            无内容 = +（同为创建会话动作）；深色圆钮（中性反色，双档主题各自成立） */}
                        <Button
                            variant="primary"
                            aria-label={hasContent ? t('composer.send', '发送') : t('newSession.create', '创建会话')}
                            disabled={!canSubmit}
                            loading={isPending}
                            onClick={() => { if (canSubmit) handleSubmit() }}
                            style={{
                                width: 40,
                                height: 40,
                                minWidth: 40,
                                borderRadius: '50%',
                                padding: 0,
                                background: 'var(--ant-color-text)',
                                color: 'var(--ant-color-bg-container)',
                            }}
                        >
                            {hasContent ? <SendOutlined /> : <PlusOutlined />}
                        </Button>
                    </div>
                    </div>

                    {/* SubBar：配置抽屉，从 Sender 底部滑出 */}
                    <div
                        className="composer-subbar"
                        style={{ position: 'relative', zIndex: 0 }}
                    >
                        <ResponsiveActionBar
                            items={subBarItems}
                            gap={4}
                        />
                    </div>

                    {/* Worktree 名称输入：独立行，不参与响应式折叠，确保用户可见 */}
                    <div style={{
                        display: 'grid',
                        gridTemplateRows: sessionType === 'worktree' ? '1fr' : '0fr',
                        transition: 'grid-template-rows 0.2s ease',
                    }}>
                        {/* 裁切容器自身镜像白卡悬挂量：负 margin 必须落在 overflow:hidden
                            这一层，否则内层内容会被裁掉左右各 4px（图标缺口、输入框右缘消失） */}
                        <div style={{ overflow: 'hidden', marginInline: -16 }}>
                            {/* 与白卡内容轨对齐：var(--composer-rail) 内衬即输入区/参数条那条轨道 */}
                            <div style={{ padding: '0 var(--composer-rail, 20px) 4px' }}>
                                {/* uiarc Input 无 prefix：分支图标移外壳布局行 */}
                                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                    <BranchesOutlined style={{ fontSize: 12, opacity: 0.55, flexShrink: 0 }} />
                                    <Input
                                        inputSize="sm"
                                        placeholder={t('newSession.worktreeNamePlaceholder')}
                                        value={worktreeName}
                                        onChange={e => changeCreationConfig(setWorktreeName, worktreeName, e.target.value)}
                                        disabled={inputDisabled}
                                        style={{ flex: 1, minWidth: 0 }}
                                        inputStyle={{ fontSize: 12 }}
                                    />
                                </div>
                            </div>
                        </div>
                    </div>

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
                            onSelect={(item) => bridge.applySelection(slash.selectItem(item, inputText))}
                            onHover={slash.setActiveIndex}
                        />
                    )}
                    </div>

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
                                拖拽文件到此处上传
                            </span>
                        </div>
                    )}
                </div>
                )}
                </InputCard>

                {/* 新建工作区（工作区下拉底部入口，端别自适应：PC Modal / 移动端底部 Drawer）。
                    完成创建后 onCreated 自动回填选中，机器/目录随工作区派生 */}
                <WorkspaceFormModal
                    open={workspaceModalOpen}
                    onClose={() => setWorkspaceModalOpen(false)}
                    onCreated={selectWorkspace}
                />
            </ContentWrapper>
        </PageContainer>
    )
}
