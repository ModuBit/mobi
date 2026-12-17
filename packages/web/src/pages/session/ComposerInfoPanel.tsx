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
 * Composer 信息面板
 * 在输入区上方展示各种状态信息：工具交互请求、任务列表、文件修改等
 */

import { Component, useMemo, useRef, useState, useEffect, useCallback, useSyncExternalStore, type ReactNode, type RefObject } from 'react'
import { Space, Typography, theme as antTheme } from 'antd'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import { ExclamationCircleOutlined } from '@ant-design/icons'
import { ChevronDown } from 'lucide-react'
import type { AgentState, SessionMetadataSummary, DecryptedMessage } from '@/core/data/api/types'
import type { MobiApi } from '@/core/data/api/client'
import type { AgentStateRequest, PermissionAnswers } from '@mobi/shared'
import { useIsMobile } from '@/core/data/hooks/useMediaQuery'
import { PermissionFooter, getPermissionDisplayText } from '@/features/chat/tool-card/PermissionFooter'
import { AskUserQuestionFooter } from '@/features/chat/tool-card/AskUserQuestionFooter'
import { RequestUserInputFooter } from '@/features/chat/tool-card/RequestUserInputFooter'
import { isAskUserQuestionToolName, joinQuestionHeaders } from '@/domain/tool/askUserQuestion'
import { isRequestUserInputToolName } from '@/domain/tool/requestUserInput'
import { describeActionError } from '@/domain/chat/actionError'
import { isElicitationToolName, parseElicitationPayload } from '@/domain/tool/elicitation'
import { buildPendingToolInfo, getPendingFileProposal } from '@/domain/tool/pendingRequest'
import { FileApprovalCard } from './FileApprovalCard'
import styles from './fileApproval.module.css'
import { ElicitationFormCard } from '@/features/composer/ElicitationFormCard'
import { getPermissionDescription } from '@/core/lib/toolInputUtils'
import { inferToolRow } from '@/core/lib/toolRow'
import { FileChip } from '@/ui/base/display/FileChip'
import { AwaitingConfirmBadge } from '@/ui/base/display/AwaitingConfirmBadge'
import { queryKeys } from '@/core/lib/queryKeys'
import { useMessages } from '@/core/data/hooks/queries/useMessages'
import { isQueuedInMobi } from '@/core/lib/messages'
import { getMessageWindowState, subscribeMessageWindow } from '@/core/data/stores/messageWindowStore'
import { QueuedMessagesBar } from '@/features/composer/QueuedMessagesBar'
import { useTemporarySecretRequests } from '@/core/data/hooks/queries/useTemporarySecretRequests'
import { TemporarySecretRequestCardBinding } from '@/features/chat/TemporarySecretRequestCardBinding'

const { Text } = Typography
const { useToken } = antTheme

/** loading 期稳定空数组默认值，避免每次渲染新建 [] 引用抖动 */
const EMPTY_MESSAGES: DecryptedMessage[] = []

/** 工具交互请求面板：根据工具类型分发不同的交互组件 */
function ToolInteractionPanel({
    requests,
    metadata,
    api,
    sessionId,
    disabled,
    onDone
}: {
    requests: AgentState['requests']
    metadata: SessionMetadataSummary | null
    api: MobiApi
    sessionId: string
    disabled: boolean
    onDone: () => void
}) {
    const { t } = useTranslation()

    // 转换为各 Footer 组件需要的格式
    const pendingRequests = useMemo(() => {
        if (!requests) return []
        return Object.entries(requests).map(([requestId, request]) => {
            // mcp_elicitation 由独立 ElicitationFormCard 消费（spec D1 渲染层分流），不进通用审批卡
            if (isElicitationToolName(request.tool)) return null
            // 视图模型与会话页外的审批入口共用同一份映射（通知卡片也走它）
            const tool = buildPendingToolInfo(requestId, request)
            const toolName = tool.name
            return {
                id: requestId,
                tool,
                isAskUserQuestion: isAskUserQuestionToolName(toolName),
                isRequestUserInput: isRequestUserInputToolName(toolName),
                askUserQuestionHeader: isAskUserQuestionToolName(toolName)
                    ? joinQuestionHeaders(request.arguments) ?? undefined
                    : undefined,
            }
        }).filter((entry) => entry !== null)
    }, [requests])

    if (pendingRequests.length === 0) return null

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {pendingRequests.map(({ id, tool, isAskUserQuestion, isRequestUserInput, askUserQuestionHeader }) => {
                const footerNode = isAskUserQuestion ? (
                    <AskUserQuestionFooter
                        api={api}
                        sessionId={sessionId}
                        tool={tool}
                        disabled={disabled}
                        onDone={onDone}
                    />
                ) : isRequestUserInput ? (
                    <RequestUserInputFooter
                        sessionId={sessionId}
                        tool={tool}
                        disabled={disabled}
                        onDone={onDone}
                    />
                ) : (
                    <PermissionFooter
                        api={api}
                        sessionId={sessionId}
                        metadata={metadata}
                        tool={tool}
                        disabled={disabled}
                        onDone={onDone}
                    />
                )

                const titleText = isAskUserQuestion
                    ? (askUserQuestionHeader || t('chat.tool.askUserQuestion.title'))
                    : getPermissionDisplayText(tool.permission, tool.name, tool.input, t, tool.sdkHints)
                // 具体授权内容（Bash 命令/文件路径等）；与 titleText 去重避免重复显示
                const detail = (isAskUserQuestion || isRequestUserInput)
                    ? null
                    : getPermissionDescription(tool.name, tool.input)
                const subtitle = detail && !titleText.includes(detail) ? detail : undefined
                // 文件 Chip（审批前先看文件再决策）：跳转类工具的路径同步可点击，
                // 走与工具行同一守卫分发；chip 即授权细节，subtitle 让位避免重复
                const row = inferToolRow(tool.name, tool.input, metadata)
                const chipNode = row?.chip?.uri
                    ? <FileChip chip={row.chip} />
                    : undefined
                const subtitleForChip = chipNode ? undefined : subtitle

                return (
                    <ToolRequestCard
                        key={id}
                        testId={`tool-request-toggle-${id}`}
                        titleText={titleText}
                        subtitle={subtitleForChip}
                        chipNode={chipNode}
                        footerNode={footerNode}
                    />
                )
            })}
        </div>
    )
}

/** 判定「请求已被处理」的 404（首次提交成功但 SSE 滞后致卡片残留，用户重复点击）：静默收起不报错 */
function isPermissionRequestGone(e: unknown): boolean {
    if (!isAxiosError(e) || e.response?.status !== 404) return false
    const data = e.response.data as { code?: string; error?: string } | undefined
    return data?.code === 'permission_request_gone' || data?.error === 'Request not found'
}

/**
 * Elicitation 表单区（批次 C，spec D1 渲染层分流）：过滤 agentState.requests 的 mcp_elicitation
 * 条目逐个渲染 ElicitationFormCard。提交/拒绝复用既有审批提交 API（approve 带 answers 通道，spec D3）；
 * 成功（或 404 已处理）后失效 session 重拉 agentState——卡片随条目从 requests 移除而卸载（spec D5），
 * 本区不维护「已提交」本地态。
 */
function ElicitationRequestsSection({
    requests,
    api,
    sessionId,
    disabled,
    onDone,
}: {
    requests: AgentState['requests']
    api: MobiApi
    sessionId: string
    disabled: boolean
    onDone: () => void
}) {
    const { t } = useTranslation()
    const queryClient = useQueryClient()
    const [submitError, setSubmitError] = useState<string | null>(null)
    // 正在提交的 requestId（approve/deny await 期间 disable 对应卡片，防双击重复请求）
    const [submittingId, setSubmittingId] = useState<string | null>(null)

    const entries = useMemo(
        () => Object.entries(requests ?? {}).filter(([, request]) => isElicitationToolName(request.tool)),
        [requests],
    )
    if (entries.length === 0) return null

    // 与 PermissionFooter.run 同口径：成功或「已被处理」都失效 session 让 UI 立即移除卡片
    const settle = () => {
        queryClient.invalidateQueries({ queryKey: queryKeys.session(sessionId) })
        onDone()
    }

    const run = async (id: string, action: () => Promise<unknown>) => {
        setSubmitError(null)
        setSubmittingId(id)
        try {
            await action()
        } catch (e) {
            if (!isPermissionRequestGone(e)) {
                setSubmitError(describeActionError(e, t))
                return
            }
        } finally {
            setSubmittingId(null)
        }
        settle()
    }

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {entries.map(([id, request]) => {
                // arguments 缺失/形态不符时给空载荷兜底渲染：至少保留拒绝出口，避免 pending 卡死
                const payload = parseElicitationPayload(request.arguments)
                    ?? { serverName: '', message: '', requestedSchema: null }
                return (
                    <ElicitationFormCard
                        key={id}
                        requestId={id}
                        serverName={payload.serverName}
                        message={payload.message}
                        requestedSchema={payload.requestedSchema}
                        sdkHints={request.sdkHints}
                        disabled={disabled || submittingId === id}
                        onSubmit={(answers: PermissionAnswers) => run(id, () => api.permissions.approve(sessionId, id, { answers }))}
                        onDecline={(reason?: string) => run(id, () => api.permissions.deny(sessionId, id, reason ? { reason } : undefined))}
                    />
                )
            })}
            {submitError ? (
                <div style={{ fontSize: 12, color: 'var(--ant-color-error)' }} role="alert">{submitError}</div>
            ) : null}
        </div>
    )
}

/**
 * 单个工具交互请求卡片：标题区（图标 + 标题 + 展开箭头）作为折叠头，
 * 折叠/展开能力上移到此层，Footer 自身不再含折叠头（消除两层标题头语义重复）。
 * 等待状态独占第一行；标题和影响范围不因窄屏省略。
 * chipNode 是可交互元素（文件 Chip），渲染在折叠 button 之外——按钮内嵌链接非法且
 * 点击语义冲突（折叠 vs 打开文件）。
 */
function ToolRequestCard({ titleText, subtitle, chipNode, footerNode, testId }: {
    titleText: string
    subtitle?: string
    chipNode?: ReactNode
    footerNode: ReactNode
    testId: string
}) {
    const { token } = useToken()
    const isMobile = useIsMobile()
    const [collapsed, setCollapsed] = useState(false)
    const reducedMotion = typeof window !== 'undefined' && window.matchMedia
        ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
        : false

    return (
        <div style={{
            padding: '10px 12px 12px',
            background: `color-mix(in srgb, ${token.colorWarningBg} 65%, ${token.colorBgContainer})`,
            border: `1px solid ${token.colorWarningBorder}`,
            borderRadius: token.borderRadiusLG,
        }}>
            {/* 先标明谁需要行动；依据和操作在下方，不挤占标题宽度。 */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 2 }}>
                <ExclamationCircleOutlined aria-hidden style={{ color: token.colorWarningText, fontSize: 14 }} />
                <AwaitingConfirmBadge />
            </div>
            <button
                type="button"
                data-testid={testId}
                aria-expanded={!collapsed}
                aria-controls={`${testId}-panel`}
                onClick={() => setCollapsed((c) => !c)}
                style={{
                    display: 'flex', alignItems: 'center', gap: 8, width: '100%',
                    minHeight: isMobile ? 44 : 32, cursor: 'pointer',
                    color: token.colorText, fontSize: 13, fontWeight: 500,
                    background: 'transparent', border: 'none', padding: 0, textAlign: 'left',
                }}
            >
                <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <Text strong style={{ fontSize: isMobile ? 16 : 18, fontWeight: 650, lineHeight: 1.25, overflowWrap: 'anywhere' }}>
                        {titleText}
                    </Text>
                    {subtitle ? (
                        <Text style={{
                            fontSize: 12, color: token.colorTextSecondary, overflowWrap: 'anywhere',
                            fontFamily: titleText.includes('Bash') ? 'var(--font-mono)' : undefined,
                        }}>
                            {subtitle}
                        </Text>
                    ) : null}
                </div>
                <ChevronDown
                    size={14}
                    style={{
                        flexShrink: 0, color: token.colorTextTertiary,
                        transform: collapsed ? 'none' : 'rotate(180deg)',
                        transition: reducedMotion ? 'none' : 'transform .2s',
                    }}
                />
            </button>
            {chipNode ? (
                <div style={{ marginTop: 6 }}>{chipNode}</div>
            ) : null}
            {!collapsed ? (
                <div id={`${testId}-panel`} style={{ marginTop: 8 }}>
                    {footerNode}
                </div>
            ) : null}
        </div>
    )
}

export type ComposerInfoPanelProps = {
    sessionId: string
    agentState: AgentState | null | undefined
    metadata: SessionMetadataSummary | null
    api: MobiApi
    disabled: boolean
    onRequestDone: () => void
}

/**
 * 排队消息区：独立订阅排队消息子集。
 * 父面板只订阅「是否存在排队」布尔（见下 useMessages）；此处再开一个观察者取排队数组，
 * useSyncExternalStore 按 sessionId 共享同一 messageWindowStore，不发额外请求。
 *
 * 注意：与原 react-query 不同——store 每次 SSE 写入都 notify（无结构化共享），
 * 本组件会随消息变动重渲染。已知 trade-off（select 在 hook body 不触发无限循环，
 * getSnapshot 返回稳定 state 引用）；若流式期 reconcile 开销显著，后续加 selector 缓存。
 *
 * 编辑回填不经本组件：mutation settle 前排队可能清空、本区随之下卸载，
 * 回填载荷经 composerBackfillStore 由 ChatContainer 消费（见 useCancelQueuedMessage）。
 */
function QueuedMessagesSection({ sessionId }: { sessionId: string }) {
    // 只取排队子集。cancelled/discarded 终态消息不进 composer 区——
    // 终态可见性由聊天流内的灰色标注承担（ChatContainer footer 标注）
    const { data: messages = EMPTY_MESSAGES } = useMessages(sessionId, (all) => all.filter(isQueuedInMobi))
    if (messages.length === 0) return null
    return <QueuedMessagesBar sessionId={sessionId} messages={messages} />
}

type ApprovalScrollProps = {
    scrollRef: RefObject<HTMLDivElement | null>
    fileRequestIds: readonly string[]
    children: ReactNode
}

type ApprovalScrollSnapshot = { anchor: HTMLElement; offsetTop: number } | 'show-first-file' | null

/** 文件卡前插/收起时，量取 DOM 提交前后的位置；不能等 layout effect 才找旧坐标。 */
class ApprovalScroll extends Component<ApprovalScrollProps, object, ApprovalScrollSnapshot> {
    getSnapshotBeforeUpdate(previous: ApprovalScrollProps): ApprovalScrollSnapshot {
        const { fileRequestIds, scrollRef } = this.props
        const before = previous.fileRequestIds
        if (before === fileRequestIds || (before.length === fileRequestIds.length
            && before.every((id, index) => id === fileRequestIds[index]))) return null

        const scroll = scrollRef.current
        const anchor = document.activeElement
        if (scroll && anchor instanceof HTMLElement && scroll.contains(anchor)) {
            return { anchor, offsetTop: anchor.getBoundingClientRect().top - scroll.getBoundingClientRect().top }
        }
        return fileRequestIds.length > 0 && fileRequestIds[0] !== before[0] ? 'show-first-file' : null
    }

    componentDidUpdate(_previous: ApprovalScrollProps, _state: object, snapshot: ApprovalScrollSnapshot) {
        const scroll = this.props.scrollRef.current
        if (!scroll || !snapshot) return
        if (snapshot === 'show-first-file') {
            scroll.scrollTop = 0
        } else if (document.activeElement === snapshot.anchor && scroll.contains(snapshot.anchor)) {
            const offsetTop = snapshot.anchor.getBoundingClientRect().top - scroll.getBoundingClientRect().top
            scroll.scrollTop += offsetTop - snapshot.offsetTop
        }
    }

    render() {
        const { scrollRef, fileRequestIds, children } = this.props
        const hasFile = fileRequestIds.length > 0
        return (
            <div ref={scrollRef} className={hasFile ? `hide-scrollbar ${styles.scroll}` : 'hide-scrollbar'}
                style={{ overflow: 'auto', maxHeight: hasFile ? undefined : '40dvh' }}>
                {children}
            </div>
        )
    }
}

/**
 * Composer 信息面板
 * 在输入区上方展示各种状态信息
 */
export function ComposerInfoPanel({
    sessionId,
    agentState,
    metadata,
    api,
    disabled,
    onRequestDone,
}: ComposerInfoPanelProps) {
    const requests = agentState?.requests
    // 待确认的文件卡先露出，其他请求及队列仍各自保留顺序、挂载和按钮。
    const { fileApprovals, fileRequestIds, otherRequests } = useMemo(() => {
        const fileApprovals = []
        const otherEntries: [string, AgentStateRequest][] = []
        for (const [id, request] of Object.entries(requests ?? {})) {
            const proposal = getPendingFileProposal(request)
            if (proposal) fileApprovals.push({ id, proposal, tool: buildPendingToolInfo(id, request) })
            else otherEntries.push([id, request])
        }
        return { fileApprovals, fileRequestIds: fileApprovals.map(({ id }) => id), otherRequests: Object.fromEntries(otherEntries) }
    }, [requests])
    const secretRequests = useTemporarySecretRequests().filter(request => request.sessionId === sessionId)
    const hasPendingRequests = fileApprovals.length > 0 || Object.keys(otherRequests).length > 0 || secretRequests.length > 0

    // 只订阅「是否存在排队消息」布尔（hasContent 门禁信号，无第二个消费者）。
    // 不走 useMessages：它的 getSnapshot 返回 state 对象，messageWindowStore 每次 SSE
    // 写入都换引用 → 订阅方逐次重渲染。此处 getSnapshot 直接返回原始值（稳定），
    // 只有布尔翻转才重渲染；select 在 getSnapshot 里算原始值不会触发无限循环。
    const hasQueued = useSyncExternalStore(
        useCallback(listener => sessionId ? subscribeMessageWindow(sessionId, listener) : () => {}, [sessionId]),
        useCallback(() => sessionId ? getMessageWindowState(sessionId).messages.some(isQueuedInMobi) : false, [sessionId]),
        () => false,
    )

    const { token } = useToken()

    const scrollRef = useRef<HTMLDivElement>(null)
    const [showFade, setShowFade] = useState(false)

    // 是否渲染了滚动容器（有任何内容面板）。
    // ResizeObserver effect 依赖它而非 []：空挂载时组件 return null、scrollRef 为 null，
    // 若用 [] 依赖，effect 只在 mount 跑一次（此时 el=null 直接 return），之后内容出现也不重跑
    // → observer 永不挂载、showFade 恒 false。依赖 hasContent 后，内容后于挂载出现时 effect 重跑、observer 才挂上。
    // 任务/团队/清单面板已移出（聊天区浮层气泡），这里只剩请求交互与排队消息。
    const hasContent = Boolean(hasPendingRequests || hasQueued)
    useEffect(() => {
        if (!hasContent) return
        const el = scrollRef.current
        if (!el) return
        const observer = new ResizeObserver(() => {
            setShowFade(el.scrollHeight > el.clientHeight)
        })
        observer.observe(el)
        return () => observer.disconnect()
    }, [hasContent])

    if (!hasContent) return null

    return (
        <div style={{ position: 'relative', padding: '8px 0', marginBottom: 4 }}>
            <ApprovalScroll scrollRef={scrollRef} fileRequestIds={fileRequestIds}>
                <Space orientation="vertical" size={8} style={{ width: '100%' }}>
                    {fileApprovals.length > 0 && (
                        <div key="file-approvals" className={styles.list}>
                            {fileApprovals.map(({ id, proposal, tool }) => (
                                <FileApprovalCard key={id} id={id} proposal={proposal} tool={tool} sessionId={sessionId}
                                    api={api} metadata={metadata} disabled={disabled} onDone={onRequestDone} />
                            ))}
                        </div>
                    )}
                    {secretRequests.length > 0 && (
                        <div key="temporary-secret-requests" className={styles.list}>
                            {secretRequests.map(request => <TemporarySecretRequestCardBinding key={request.id} request={request} />)}
                        </div>
                    )}
                    <QueuedMessagesSection key="queue" sessionId={sessionId} />

                    <ElicitationRequestsSection
                        key="elicitation"
                        requests={otherRequests}
                        api={api}
                        sessionId={sessionId}
                        disabled={disabled}
                        onDone={onRequestDone}
                    />

                    <ToolInteractionPanel
                        key="tool-requests"
                        requests={otherRequests}
                        metadata={metadata}
                        api={api}
                        sessionId={sessionId}
                        disabled={disabled}
                        onDone={onRequestDone}
                    />
                </Space>
            </ApprovalScroll>
            {showFade && (
                <div style={{
                    position: 'absolute',
                    bottom: 4,
                    left: 0,
                    right: 0,
                    height: 24,
                    background: `linear-gradient(transparent, ${token.colorBgLayout})`,
                    pointerEvents: 'none',
                }} />
            )}
        </div>
    )
}
