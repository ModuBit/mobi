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
 * 审查视图（inspector「审查」tab；审查重写 v2 票05 最小适配）：顶部 header（目标切换 +
 * 汇总统计 + 右侧功能按钮），content 平铺文件列表（单击懒加载展开该文件 diff，
 * 多开不互斥），可开合右侧 diff 文件树面板（筛选 + 目录树，与文件
 * 目录树同款交互）。档位寻址 = DiffTarget（turn/worktree/commit，shared 单源）。
 * 档位受控——inspector 侧挂 tab viewState 持久化，组件自身保持可测
 * （数据经 deps 注入的 hooks 拉取，测试注入假数据不碰网络）。
 *
 * 子模块：reviewEntries（可展开/查询语义纯函数）、reviewDeps（数据注入点）、
 * RowDiff（行内 diff 区）、DiffTreePanel（右侧文件树）。本文件只留视图主体与文件行头。
 */

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { App, Collapse, Empty, Flex, Spin } from 'antd'
import { AppTooltip } from '@/ui/base/interactive/AppTooltip'
import { Button } from '@/ui/base/interactive/button/Button'
import { IconButton } from '@/ui/base/interactive/IconButton'
import { useTranslation } from 'react-i18next'
import { CheckCheck, ChevronsDownUp, ChevronDown, Columns2, Copy, ExternalLink, FileQuestion, FolderTree, MoreHorizontal, RefreshCw, WrapText } from 'lucide-react'
import { type DiffTarget, type ReviewFileEntry, type ReviewOverview } from '@mobi/shared'
import { useWorkspaceStore, type ReviewExpansion } from '@/core/data/stores/workspaceStore'
import { useUiStore, resolveTheme } from '@/core/data/stores/uiStore'
import { useIsMobile } from '@/core/data/hooks/useMediaQuery'
import { Popover } from '@/ui/base/interactive/popover/Popover'
import { basename } from '@/core/utils/path'
import { formatRelativeTime } from '@/core/utils/timeFormat'
import { copyTextToClipboard } from '@/core/utils/clipboard'
import { FilePathLabel, KindBadge, DiffStat } from '@/ui/shared/present'
import { DropdownMenu, type DropdownItem } from '@/ui/base/interactive/dropdown-menu/DropdownMenu'
import { CollapsibleSplitLayout } from '@/ui/base/layout/CollapsibleSplitLayout'
import { RowDiff } from './RowDiff'
import { DiffTreePanel } from './DiffTreePanel'
import { defaultDeps, type GitReviewDeps } from './reviewDeps'
import { isDiffable, isTargetUnavailable } from './reviewEntries'
import { serializeTargetKey } from '@/core/lib/targetKey'

// 对外保持原导出面（测试/消费方从 GitReviewView 取注入接口类型）
export type { GitReviewDeps } from './reviewDeps'

/** 「已提交」子菜单在 scope 菜单里的 key（commit 档选中态高亮它） */
const COMMITS_MENU_KEY = 'commits'

/** commit 菜单项/占位/哨兵的统一宽度：子菜单 popup 宽由它撑定，三处必须一致。
 *  窄屏不会因此溢出：面板 max-width 收口 + 菜单组件自带横向贴边校正（见 dropdown-menu.tsx），
 *  本行窄了由省略号链（每层 min-width:0）收。 */
const COMMIT_ITEM_WIDTH = 300

/** 树点文件定位前等 Collapse 展开动画结束的延时：动画中行头位置未定，立即滚会停偏 */
const COLLAPSE_SETTLE_DELAY_MS = 260

/** 档位选项（DiffTarget 单源遍历）：菜单项 key 用稳定序列化键；「已提交」二级子菜单内选 commit。
 *  序列化键在模块加载时算一次——否则每次渲染对每个档位各算一遍（触发器 label 的 find 还要再算）。 */
const TARGET_OPTIONS = (
    [
        { target: { kind: 'turn' }, labelKey: 'review.scope.lastTurn' },
        { target: { kind: 'worktree', area: 'uncommitted' }, labelKey: 'review.scope.uncommitted' },
        { target: { kind: 'worktree', area: 'unstaged' }, labelKey: 'review.scope.unstaged' },
        { target: { kind: 'worktree', area: 'staged' }, labelKey: 'review.scope.staged' },
    ] as Array<{ target: DiffTarget; labelKey: string }>
).map((o) => ({ ...o, key: serializeTargetKey(o.target) }))

function isRequestedTurnExpired(overview: ReviewOverview | undefined, target: DiffTarget): boolean {
    // 归档只保留最新一轮。历史卡的统计仍可读，但绝不能拿新轮 patch 代替。
    return target.kind === 'turn' && target.turnIndex !== undefined && overview !== undefined && (
        overview.scopes.turn === null || (overview.turnIndex !== undefined && overview.turnIndex !== target.turnIndex)
    )
}

function resolveReviewTarget(target: DiffTarget, overview: ReviewOverview | undefined): DiffTarget | null {
    if (target.kind === 'turn' && target.archiveId !== undefined) return target
    if (!overview || isTargetUnavailable(overview, target) || isRequestedTurnExpired(overview, target)) return null
    if (target.kind !== 'turn') return target
    // 滚动别名解析为总览读取的归档；清单、patch 和全文始终使用同一目标。
    const turnIndex = target.turnIndex ?? overview.turnIndex
    return turnIndex === undefined ? null : { kind: 'turn', turnIndex, ...(overview.archiveId ? { archiveId: overview.archiveId } : {}) }
}

/**
 * 「已提交」子菜单的滚动加载哨兵：列表滚到底（哨兵进入滚动容器视口）即翻页。
 * 后端 commit 列表是游标分页（50/页），历史很多的仓库不能一次全拉——
 * 滚动懒加载替代原「加载更多」按钮；无 IO 环境（jsdom 未 stub）静默降级为不自动翻页。
 */
function CommitLoadSentinel({ onLoad, active, loading }: { onLoad: () => void; active: boolean; loading: boolean }) {
    const ref = useRef<HTMLDivElement>(null)
    // onLoad 每渲染新引用，存 ref 避免观察器反复拆挂
    const onLoadRef = useRef(onLoad)
    onLoadRef.current = onLoad
    useEffect(() => {
        const el = ref.current
        if (!active || !el || typeof IntersectionObserver === 'undefined') return
        const io = new IntersectionObserver((entries) => {
            if (entries.some((e) => e.isIntersecting)) onLoadRef.current()
        }, { root: el.closest('[data-dropdown-scroll-root]') })
        io.observe(el)
        return () => io.disconnect()
    }, [active])
    return (
        <div ref={ref} data-testid="review-commit-sentinel" style={{ display: 'flex', justifyContent: 'center', width: COMMIT_ITEM_WIDTH, padding: loading ? 6 : 0, height: loading ? undefined : 1 }}>
            {loading && <Spin size="small" />}
        </div>
    )
}

/** 非 git 目录空态（票06）：说明 + 一键 init，成功后总览失效五档上线 */
function NonGitEmptyState({ onInit, pending }: { onInit: () => void; pending: boolean }) {
    const { t } = useTranslation()
    return (
        <Flex vertical align="center" justify="center" gap={12} style={{ height: '100%', padding: 24 }}>
            <FileQuestion size={36} color="var(--ant-color-text-quaternary)" />
            <span style={{ fontSize: 12, color: 'var(--ant-color-text-tertiary)' }}>{t('review.needsGit')}</span>
            <Button variant="secondary" size="sm" data-testid="review-init-git" loading={pending} onClick={onInit}>
                {t('review.initRepo')}
            </Button>
        </Flex>
    )
}

/** 手风琴文件行的头（Collapse label）：徽标/路径 + 紧随其后的统计与展开箭头（均 hover 显现），
 *  行尾 hover 操作（复制/打开标签页）。Collapse 自带展开图标关闭（expandIcon=null） */

/** memo：清单 50+ 行时，单行展开/pending 翻转只重渲该行（props 全为稳定原语/引用） */
const FileRowHeader = memo(function FileRowHeader({ sessionId, file, expanded, pending }: { sessionId: string; file: ReviewFileEntry; expanded: boolean; pending?: boolean }) {
    const { t } = useTranslation()
    const isDark = useUiStore((s) => resolveTheme(s.theme, s.systemIsDark) === 'dark')
    const openFileTab = useWorkspaceStore((s) => s.openFileTab)

    /** 复制点击反馈：图标切绿勾 2s（与气泡 CopyButton 同款节奏）；卸载清定时器。
     *  反馈不等剪贴板结果——writeText 在无焦点文档里可能长时间挂起，别拖住 UI */
    const [copied, setCopied] = useState(false)
    const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    useEffect(() => () => {
        if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current)
    }, [])
    const handleCopy = () => {
        void copyTextToClipboard(file.path)
        setCopied(true)
        if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current)
        copiedTimerRef.current = setTimeout(() => setCopied(false), 2000)
    }

    return (
        <div
            role="button"
            className="review-file-row"
            data-testid="review-file-row"
            data-path={file.path}
            // lineHeight 收紧：徽标/mono 路径/统计三档字号混排时，antd 继承的 22px 行盒
            // 让不同字体的 baseline 错位（徽标视觉偏离行中心）；小行高 + flex 居中即对齐
            style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, lineHeight: 1.2 }}
        >
            <KindBadge kind={file.kind} isDark={isDark} fontSize={12} />
            {/* 不许伸长（flex-grow 0）只可收缩省略：统计/箭头才能紧跟文件名，右侧空间归 spacer */}
            <span style={{ flex: '0 1 auto', minWidth: 0 }}>
                <FilePathLabel path={file.path} />
            </span>
            {/* 重命名成对呈现：旧名弱化跟在新名后（票07） */}
            {file.previousPath && (
                <span style={{ fontSize: 11, fontFamily: 'var(--font-mono, monospace)', color: 'var(--ant-color-text-tertiary)', flexShrink: 0 }} title={file.previousPath}>
                    ← {basename(file.previousPath)}
                </span>
            )}
            <DiffStat additions={file.additions ?? 0} deletions={file.deletions ?? 0} binary={file.binary} fontSize={12} />
            {/* 行操作：桌面 hover/focus 显现，触屏常显（antd.css 规则）。
                复制点击反馈与气泡 CopyButton 同款：图标切绿勾 2s 后还原 */}
            <Flex component="span" align="center" className="review-row-actions" style={{ flexShrink: 0 }}>
                <AppTooltip title={copied ? t('chat.copied') : t('files.copyPath')}>
                    <IconButton
                        size={28}
                        icon={copied ? <CheckCheck size={13} color="var(--ant-color-success)" /> : <Copy size={13} />}
                        aria-label={t('files.copyPath')}
                        onClick={(e) => { e.stopPropagation(); handleCopy() }}
                    />
                </AppTooltip>
                <AppTooltip title={t('review.openInTab')}>
                    <IconButton
                        size={28}
                        icon={<ExternalLink size={13} />}
                        aria-label={t('review.openInTab')}
                        onClick={(e) => { e.stopPropagation(); openFileTab(sessionId, file.path, basename(file.path)) }}
                    />
                </AppTooltip>
            </Flex>
            {/* 展开/收起箭头放行尾：hover 显现（Collapse 自带图标已关），随开合旋转。
                不可展开的条目（非文本）不给箭头——行本身不响应展开。
                请求中：箭头位置换 loading 指示（RowDiff 上报 pending，就绪还原） */}
            {isDiffable(file) && (
                <span className="review-row-chevron" style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center', color: 'var(--ant-color-text-tertiary)' }}>
                    {pending ? (
                        <Spin size="small" data-testid="review-row-loading" />
                    ) : (
                        <ChevronDown
                            size={13}
                            style={{
                                transform: expanded ? 'none' : 'rotate(-90deg)',
                                transition: `transform var(--ant-motion-duration-mid, 0.2s) var(--ant-motion-ease-in-out, ease)`,
                            }}
                        />
                    )}
                </span>
            )}
        </div>
    )
})

const NO_EXPANDED_PATHS: string[] = []

export const GitReviewView = memo(function GitReviewView({
    sessionId, target: targetProp, onTargetChange, layout: layoutProp, onLayoutChange,
    expansion: expansionProp, onExpansionChange, deps = defaultDeps,
}: {
    sessionId: string
    /** 受控审查目标（inspector 经 tab viewState 持久化）；缺省「上一轮」 */
    target?: DiffTarget
    onTargetChange?: (t: DiffTarget) => void
    /** 受控 diff 布局（票06，inspector 经 tab viewState 持久化）；缺省 unified */
    layout?: 'unified' | 'split'
    onLayoutChange?: (l: 'unified' | 'split') => void
    expansion?: ReviewExpansion | null
    onExpansionChange?: (expansion: ReviewExpansion | null) => void
    deps?: GitReviewDeps
}) {
    const { t } = useTranslation()
    const { message } = App.useApp()
    const [targetState, setTargetState] = useState<DiffTarget>({ kind: 'turn' })
    const target = targetProp ?? targetState
    const changeTarget = onTargetChange ?? setTargetState
    const [layoutState, setLayoutState] = useState<'unified' | 'split'>('unified')
    const layout = layoutProp ?? layoutState
    const changeLayout = onLayoutChange ?? setLayoutState

    const overview = deps.useReviewOverview(sessionId)
    const running = deps.useSessionRunning(sessionId)
    const commits = deps.useReviewCommits(sessionId)
    const initGit = deps.useReviewInit(sessionId)
    const targetKey = serializeTargetKey(target)
    const resolvedTarget = resolveReviewTarget(target, overview.error || overview.isLoading ? undefined : overview.data)
    const resolvedTargetKey = resolvedTarget && serializeTargetKey(resolvedTarget)
    const version = overview.data?.targetGeneration ?? ''
    // 清单和 diff 共用解析后的目标；缓存版本变化不改变同一轮的展开身份。
    const filesResult = deps.useReviewFiles(sessionId, resolvedTarget, version)
    const filesError = resolvedTarget && filesResult.error
    // 精确目标由文件接口直接裁决；总览缓存不能把刚封口的新卡误判成过期。
    const exactTurn = target.kind === 'turn' && target.archiveId !== undefined
    const turnExpired = filesResult.data?.turnExpired === true || (!exactTurn && isRequestedTurnExpired(overview.data, target))
    const scopeData = resolvedTarget && !turnExpired && !filesError ? filesResult.data : undefined
    const canPersistExpansion = !!scopeData && !filesResult.isLoading
    const [expansionState, setExpansionState] = useState<ReviewExpansion | null>(null)
    const expansion = expansionProp === undefined ? expansionState : expansionProp
    const changeExpansion = onExpansionChange ?? setExpansionState
    const expandedPaths = resolvedTargetKey && expansion?.targetKey === resolvedTargetKey ? expansion.paths : NO_EXPANDED_PATHS
    const setExpandedPaths = useCallback((paths: string[]) => {
        if (!resolvedTargetKey || !canPersistExpansion) return
        if (paths.length) changeExpansion({ targetKey: resolvedTargetKey, paths })
        else if (expansion?.targetKey === resolvedTargetKey) changeExpansion(null)
    }, [canPersistExpansion, changeExpansion, expansion?.targetKey, resolvedTargetKey])
    /** 展开行 patch 查询 pending 集合（RowDiff 上报；行头 loading 指示的来源） */
    const [pendingPaths, setPendingPaths] = useState<ReadonlySet<string>>(() => new Set())
    const reportPending = useCallback((path: string, pending: boolean) => {
        setPendingPaths((prev) => {
            if (prev.has(path) === pending) return prev
            const next = new Set(prev)
            if (pending) next.add(path)
            else next.delete(path)
            return next
        })
    }, [])
    const [treeOpen, setTreeOpen] = useState(false)
    /** 树是否开过：桌面右栏「收起仅折叠不销毁」（保筛选/展开状态），但首开前不挂载——
     *  清单大时躲开隐藏 pane 的整棵树构建成本，用户不开树就零付费 */
    const [treeEverOpened, setTreeEverOpened] = useState(false)
    const openTree = useCallback((open: boolean) => {
        if (open) setTreeEverOpened(true)
        setTreeOpen(open)
    }, [])
    /** 移动/窄屏（<768px）不摆分栏：文件树走 Popover 弹层（与文件内容头「从树打开」同款） */
    const isMobile = useIsMobile()

    /** 把指定行滚进视口（树点文件定位用）：顶格到可视区顶部——行头 + 展开的 diff
     *  从头展示（'nearest' 会停在「行头刚好贴底」，diff 全在视口外等于没定位）；
     *  delayMs 供等 Collapse 展开动画结束——动画中行头位置未定，立即滚会停偏 */
    const revealRow = useCallback((path: string, delayMs: number) => {
        window.setTimeout(() => {
            document.querySelector(`[data-path="${CSS.escape(path)}"][data-testid="review-file-row"]`)
                ?.scrollIntoView({ block: 'start' })
        }, delayMs)
    }, [])
    /** diff 自动换行（默认开，保持既有行为；关闭后长行横向滚动） */
    const [wrap, setWrap] = useState(true)

    // init 失败 toast（mutation 错误文案）；成功 toast 一次性（succeededAt 变化沿触发）
    const succeededAtRef = useRef(0)
    useEffect(() => {
        if (initGit.error) void message.error(initGit.error)
    }, [initGit.error, message])
    useEffect(() => {
        if (initGit.succeededAt && initGit.succeededAt !== succeededAtRef.current) {
            succeededAtRef.current = initGit.succeededAt
            void message.success(t('review.initRepoSuccess'))
        }
    }, [initGit.succeededAt, message, t])

    // 审查数据是易变工作区事实：tab 常挂不卸载，靠「running→idle 翻转」驱动 refetch——
    // 开着审查 tab 跑新轮次，turn 结束后上一轮档自动刷新（E2E 实证缺失此刷新的坑）
    const wasRunningRef = useRef(false)
    useEffect(() => {
        const isRunning = running ?? false
        if (wasRunningRef.current && !isRunning) overview.refetch()
        wasRunningRef.current = isRunning
    }, [running, overview])

    const files = scopeData?.files ?? []
    const diffablePaths = useMemo(() => {
        const paths = new Set<string>()
        for (const file of scopeData?.files ?? []) {
            if (isDiffable(file)) paths.add(file.path)
        }
        return paths
    }, [scopeData?.files])
    // 只用已确认目标的清单整理存档；总览或明细暂缺时不清，也不把旧轮路径套给新轮。
    useEffect(() => {
        if (!expansion || !resolvedTargetKey || !canPersistExpansion || overview.isFetching) return
        if (expansion.targetKey !== resolvedTargetKey) {
            changeExpansion(null)
            return
        }
        if (expandedPaths.some((path) => !diffablePaths.has(path))) {
            setExpandedPaths(expandedPaths.filter((path) => diffablePaths.has(path)))
        }
    }, [canPersistExpansion, changeExpansion, diffablePaths, expandedPaths, expansion, overview.isFetching, resolvedTargetKey, setExpandedPaths])

    // 「上一轮」无快照链（会话无轮次变更消息）→ 禁用该档（空态文案诚实，不装死数据）
    const lastTurnMissing = overview.data?.scopes.turn === null

    /** 树点文件 → 主列表展开该行（与清单同闸：非文本条目不展开），返回是否真的展开。
     *  桌面分栏与移动弹层两个树入口共用；移动端按返回值决定是否收起弹层 */
    const handleTreeOpenFile = useCallback((path: string): boolean => {
        if (!diffablePaths.has(path)) return false
        // 已展开无动画立即定位；新展开等 Collapse 动画结束再滚
        const already = expandedPaths.includes(path)
        if (!already) setExpandedPaths([...expandedPaths, path])
        revealRow(path, already ? 0 : COLLAPSE_SETTLE_DELAY_MS)
        return true
    }, [diffablePaths, expandedPaths, revealRow, setExpandedPaths])
    // 非 git 目录：git 系档禁用/隐藏，commit 选择器一并隐藏（仅 turn 可用）
    const isGitRepo = overview.data?.isGitRepository !== false

    // 树开关按钮单源：移动包 Popover（触屏无 hover，不叠 Tooltip）、桌面包 Tooltip，
    // 按钮本体（icon 着色/aria/testid）只写一遍——onClick 仅桌面需要（移动由 Popover 受控）
    const treeToggleButton = (
        // Popover（移动触发器）与 AppTooltip（桌面）都需触发元素可锚定——IconButton 已 forwardRef
        <IconButton
            size={28}
            icon={<FolderTree size={15} style={{ color: treeOpen ? 'var(--ant-color-text)' : 'var(--ant-color-text-tertiary)' }} />}
            aria-label={t('review.fileTree')}
            aria-expanded={treeOpen}
            data-testid="review-tree-toggle"
            onClick={isMobile ? undefined : () => openTree(!treeOpen)}
        />
    )

    if (overview.isLoading) {
        return (
            <Flex data-testid="git-review-view" align="center" justify="center" gap={8} style={{ height: '100%', fontSize: 12, color: 'var(--ant-color-text-tertiary)' }}>
                <Spin size="small" />
                {t('review.loading')}
            </Flex>
        )
    }
    if (overview.error) {
        return (
            <Flex data-testid="git-review-view" align="center" justify="center" style={{ height: '100%' }}>
                <Empty image={<FileQuestion size={36} color="var(--ant-color-text-quaternary)" />} description={<span style={{ fontSize: 12 }}>{overview.error}</span>} />
            </Flex>
        )
    }
    // 逐档可用性（非 git 目录 turn 档仍可用——工具层降级源；git 系档诚实空态 + 一键 init）
    if (!exactTurn && !turnExpired && isTargetUnavailable(overview.data, target)) {
        if (overview.data?.isGitRepository === false) {
            return (
                <Flex data-testid="git-review-view" vertical style={{ height: '100%' }}>
                    <NonGitEmptyState onInit={initGit.init} pending={initGit.isPending} />
                </Flex>
            )
        }
        return (
            <Flex data-testid="git-review-view" align="center" justify="center" style={{ height: '100%', padding: 24 }}>
                <Empty image={<FileQuestion size={36} color="var(--ant-color-text-quaternary)" />} description={<span style={{ fontSize: 12 }}>{t('review.unavailable')}</span>} />
            </Flex>
        )
    }

    // 清单请求若遇到滚动归档换轮会失败；错误留在内容区，保留上方的刷新入口。
    // 清单提为局部 ReactNode：桌面进 CollapsibleSplitLayout 左栏，移动/窄屏满宽直渲染（同一份 JSX）
    const listNode = turnExpired ? (
        <div style={{ padding: 16, color: 'var(--ant-color-text-secondary)' }}>
            {t('review.expiredTurn')}
        </div>
    ) : filesResult.isLoading && exactTurn ? (
        <Flex align="center" justify="center" gap={8} style={{ height: '100%', fontSize: 12, color: 'var(--ant-color-text-tertiary)' }}>
            <Spin size="small" />
            {t('review.loading')}
        </Flex>
    ) : filesError ? (
        <Flex align="center" justify="center" style={{ height: '100%' }}>
            <Empty image={<FileQuestion size={36} color="var(--ant-color-text-quaternary)" />} description={<span style={{ fontSize: 12 }}>{filesError}</span>} />
        </Flex>
    ) : (
        <Flex vertical style={{ height: '100%', overflowY: 'auto' }}>
            <Collapse
                // 折叠组件会保留已展开过的面板；换目标时一起卸载，避免同名行提前拉新 diff。
                key={JSON.stringify([sessionId, resolvedTargetKey])}
                className="review-collapse"
                ghost
                size="small"
                // 多开受控：activeKey 即展开集合，点按切换各自开合。
                // 自带展开图标关闭——箭头画在行尾（hover 显现，随开合旋转）
                expandIcon={() => null}
                activeKey={expandedPaths}
                // 非文本条目不展开，和树入口、恢复状态共用同一份清单判断。
                onChange={(keys) => setExpandedPaths(keys.map(String).filter((path) => diffablePaths.has(path)))}
                // 面板体懒加载语义：rc-collapse 未展开过的面板不渲染 children——
                // RowDiff（diff 查询）展开才挂载，与「单击懒加载展开」一致
                items={files.map((file) => ({
                    key: file.path,
                    label: <FileRowHeader sessionId={sessionId} file={file} expanded={expandedPaths.includes(file.path)} pending={pendingPaths.has(file.path)} />,
                    // 只有文本类条目才有 children（不可展开项永远不会出现在 activeKey）
                    children: resolvedTarget && isDiffable(file) && (
                        <div data-testid="review-file-diff" style={{ flex: 1, minWidth: 0, display: 'flex' }}>
                            <RowDiff
                                sessionId={sessionId}
                                target={resolvedTarget}
                                entry={file}
                                version={version}
                                deps={deps}
                                wrap={wrap}
                                layout={layout}
                                onPendingChange={reportPending}
                            />
                        </div>
                    ),
                    styles: {
                        // 宽度 100% + 高度不限：diff 随内容自然撑开，滚动交给外层清单
                        body: {
                            width: '100%', padding: 0, display: 'flex',
                            background: 'var(--ant-color-bg-container)',
                        },
                    },
                }))}
            />
            {scopeData && files.length === 0 && (
                <Flex vertical style={{ padding: 12, fontSize: 12, color: 'var(--ant-color-text-tertiary)' }}>
                    {target.kind === 'turn' ? t('review.noSnapshotChanges') : t('review.empty')}
                </Flex>
            )}
            {!scopeData && (
                <Flex vertical style={{ padding: 12, fontSize: 12, color: 'var(--ant-color-text-tertiary)' }}>
                    {target.kind === 'turn' ? t('review.noSnapshot') : t('review.empty')}
                </Flex>
            )}
        </Flex>
    )

    // scope 菜单：四个档位 + 「已提交」二级子菜单（ZCode 同款：hover/click 展开直接列 commit，
    // 选中即切 commit 档）。子菜单内容随 commits 分页动态长出来——加载/失败/空态用禁用项占位
    // （语义就是「不可选的一行」），滚动哨兵用 content 渲染为非菜单项。
    // 桌面 hover 展开、触屏与键盘 click 展开都是 Radix Sub 内建，无需再分类判决；
    // 子菜单关闭即卸载，antd 时代 destroyOnHidden 兜的 popup 残留不存在。

    const commitItems: DropdownItem[] = [
        ...(commits.isLoading
            ? [{ key: '__loading__', disabled: true, label: <Flex justify="center" style={{ width: COMMIT_ITEM_WIDTH, padding: 6 }}><Spin size="small" /></Flex> }]
            : []),
        ...(commits.error ? [{ key: '__error__', disabled: true, label: commits.error }] : []),
        ...commits.data.map((c) => ({
            key: c.sha,
            disabled: c.parentSha === null,
            title: c.subject,
            selected: target.kind === 'commit' && target.range.head === c.sha,
            label: (
                <span
                    data-testid="review-commit-item"
                    data-sha={c.sha}
                    data-root={c.parentSha === null || undefined}
                    style={{ display: 'flex', alignItems: 'center', gap: 8, width: COMMIT_ITEM_WIDTH, maxWidth: '100%' }}
                >
                    <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {c.subject}
                    </span>
                    <span style={{ color: 'var(--ant-color-text-tertiary)', flexShrink: 0, fontSize: 12 }}>
                        {formatRelativeTime(c.authorTimestamp * 1000, t)}
                    </span>
                </span>
            ),
            onSelect: () => changeTarget({ kind: 'commit', range: { base: c.parentSha ?? '', head: c.sha } }),
        })),
        // 滚动到底翻页哨兵：hasNextPage 才挂，滚近底部自动 loadMore（滚动根靠面板上的
        // data-dropdown-scroll-root 定位，不再依赖 antd 的 DOM 类名）
        ...(commits.hasNextPage
            ? [{ key: '__sentinel__', content: <CommitLoadSentinel onLoad={commits.loadMore} active={!commits.isLoadingMore} loading={commits.isLoadingMore} /> }]
            : []),
        ...(commits.data.length === 0 && !commits.isLoading && !commits.error
            ? [{ key: '__empty__', disabled: true, label: t('review.empty') }]
            : []),
    ]

    const scopeMenuItems: DropdownItem[] = [
        ...TARGET_OPTIONS.map(({ target: t2, labelKey, key }) => ({
            key,
            label: (
                <span>
                    {t(labelKey)}
                    {!isGitRepo && t2.kind !== 'turn' && (
                        <span style={{ color: 'var(--ant-color-text-quaternary)' }}> · {t('review.needsGit')}</span>
                    )}
                </span>
            ),
            disabled: (t2.kind === 'turn' && lastTurnMissing) || (!isGitRepo && t2.kind !== 'turn'),
            selected: target.kind !== 'commit' && key === targetKey,
            // 原先经 key 字符串回解（serialize → parse）拿档位，键与对象本就同源，直取即可
            onSelect: () => changeTarget(t2),
        })),
        ...(isGitRepo
            ? [{
                key: COMMITS_MENU_KEY,
                label: t('review.scope.commits'),
                selected: target.kind === 'commit',
                children: commitItems,
            }]
            : []),
    ]

    const commit = target.kind === 'commit' ? commits.data.find((c) => c.sha === target.range.head) : undefined
    const scopeLabel = target.kind === 'commit'
        ? commit ? `${commit.sha.slice(0, 7)} · ${commit.subject}` : t('review.scope.commits')
        : target.kind === 'turn' && target.turnIndex !== undefined
            ? t('review.scope.numberedTurn', { number: target.turnIndex })
            : t(TARGET_OPTIONS.find((o) => o.key === targetKey)?.labelKey ?? 'review.scope.commits')

    return (
        <Flex data-testid="git-review-view" vertical style={{ height: '100%', minHeight: 0 }}>
            {/* Header：范围切换 + 汇总统计 + 功能按钮 */}
            <Flex
                align="center"
                gap={10}
                style={{ padding: '8px 12px', borderBottom: '1px solid var(--ant-color-border-secondary)', flexShrink: 0 }}
            >
                <DropdownMenu
                    trigger={
                        <Button
                            variant="ghost" size="sm"
                            data-testid="review-scope-switch"
                            aria-haspopup="menu"
                            aria-label={scopeLabel}
                            style={{ maxWidth: 180, paddingInline: 6 }}
                        >
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{scopeLabel}</span>
                            <ChevronDown size={12} style={{ flexShrink: 0, color: 'var(--ant-color-text-tertiary)' }} />
                        </Button>
                    }
                    items={scopeMenuItems}
                    side="bottom"
                    align="start"
                />
                {scopeData && (
                    <span style={{ fontSize: 12, fontFamily: 'var(--font-mono, monospace)', whiteSpace: 'nowrap' }}>
                        <span style={{ color: 'var(--ant-color-text-secondary)' }}>{t('review.fileCount', { count: scopeData.stats.files })}</span>{' '}
                        <DiffStat additions={scopeData.stats.additions} deletions={scopeData.stats.deletions} fontSize={12} />
                        {scopeData.truncated && (
                            <AppTooltip title={t('review.truncated')}>
                                <span style={{ marginLeft: 6, color: 'var(--ant-color-text-tertiary)', cursor: 'help' }}>…</span>
                            </AppTooltip>
                        )}
                    </span>
                )}
                <Flex flex={1} />
                {/* 右侧工具区：面板级功能按钮（新工具并列挂入，勿混进左侧摘要区）。
                    移动端四键收进「更多」Dropdown 节省横宽，桌面保持平铺 */}
                <Flex align="center" gap={2} style={{ marginLeft: 'auto' }} data-testid="review-toolbar">
                    {isMobile ? (
                        <DropdownMenu
                            items={[
                                { key: 'refresh', label: t('review.refresh'), icon: <RefreshCw size={14} />, disabled: overview.isFetching, onSelect: () => overview.refetch() },
                                { key: 'collapseAll', label: t('review.collapseAll'), icon: <ChevronsDownUp size={14} />, onSelect: () => setExpandedPaths([]) },
                                { key: 'wrap', label: t('review.wrap'), icon: <WrapText size={14} />, onSelect: () => setWrap((v) => !v) },
                                { key: 'layout', label: layout === 'split' ? t('review.layoutUnified') : t('review.layoutSplit'), icon: <Columns2 size={14} />, onSelect: () => changeLayout(layout === 'split' ? 'unified' : 'split') },
                            ]}
                            trigger={
                                <IconButton
                                    size={28}
                                    icon={<MoreHorizontal size={15} style={{ color: 'var(--ant-color-text-tertiary)' }} />}
                                    aria-label={t('common.more')}
                                    aria-haspopup="menu"
                                    data-testid="review-more"
                                />
                            }
                        />
                    ) : (
                        <>
                            <AppTooltip title={t('review.refresh')}>
                        <IconButton
                            size={28}
                            aria-label={t('review.refresh')}
                            data-testid="review-refresh"
                            onClick={() => overview.refetch()}
                            icon={<RefreshCw
                                size={15}
                                style={{
                                    color: 'var(--ant-color-text-tertiary)',
                                    // 取数中转圈（CSS animation，同 TasksPanel 先例）
                                    animation: overview.isFetching ? 'review-refresh-spin 1s linear infinite' : undefined,
                                }}
                            />}
                        />
                    </AppTooltip>
                    <AppTooltip title={t('review.collapseAll')}>
                        <IconButton
                            size={28}
                            icon={<ChevronsDownUp size={15} style={{ color: 'var(--ant-color-text-tertiary)' }} />}
                            aria-label={t('review.collapseAll')}
                            data-testid="review-collapse-all"
                            onClick={() => setExpandedPaths([])}
                        />
                    </AppTooltip>
                    <AppTooltip title={t('review.wrap')}>
                        <IconButton
                            size={28}
                            icon={<WrapText size={15} style={{ color: wrap ? 'var(--ant-color-text)' : 'var(--ant-color-text-tertiary)' }} />}
                            aria-label={t('review.wrap')}
                            data-testid="review-wrap-toggle"
                            onClick={() => setWrap((v) => !v)}
                        />
                    </AppTooltip>
                    <AppTooltip title={layout === 'split' ? t('review.layoutUnified') : t('review.layoutSplit')}>
                        <IconButton
                            size={28}
                            icon={<Columns2 size={15} style={{ color: layout === 'split' ? 'var(--ant-color-text)' : 'var(--ant-color-text-tertiary)' }} />}
                            aria-label={layout === 'split' ? t('review.layoutUnified') : t('review.layoutSplit')}
                            data-testid="review-layout-toggle"
                            onClick={() => changeLayout(layout === 'split' ? 'unified' : 'split')}
                        />
                    </AppTooltip>
                        </>
                    )}
                    {isMobile ? (
                        /* 移动/窄屏：树按钮锚定 Popover 弹层（触屏无 hover，不叠 Tooltip，
                            与 FileContentViewHeader 的树 Popover 同款交互） */
                        <Popover
                            open={treeOpen}
                            onOpenChange={openTree}
                            trigger="click"
                            /* 树内容持有展开/过滤状态：关闭后保留挂载（antd 默认行为），
                               重开不会回到初始态 */
                            keepMounted
                            side="bottom"
                            align="start"
                            /* 面板上限由组件几何接管（碰撞翻转 + 视口上限）；
                               树内容超宽交给面板内部溢出滚动 */
                            maxWidth={560}
                            content={
                                <div style={{ width: '100%', height: 'min(70dvh, 560px)', overflow: 'auto' }}>
                                    <DiffTreePanel
                                        files={files}
                                        selectedPath={expandedPaths[expandedPaths.length - 1] ?? null}
                                        onOpenFile={(path) => {
                                            if (handleTreeOpenFile(path)) setTreeOpen(false)
                                        }}
                                    />
                                </div>
                            }
                        >
                            {treeToggleButton}
                        </Popover>
                    ) : (
                        <AppTooltip title={t('review.fileTree')}>
                            {treeToggleButton}
                        </AppTooltip>
                    )}
                </Flex>
            </Flex>

            {/* Content：平铺文件清单（Collapse 手风琴）。桌面 = 清单↔树可拖拽分栏
                （比例由分栏组内部管理：拖拽期间本组件、清单行与 DiffTreePanel 都不重渲——
                树里 antd Tree 自带的虚拟列表监听容器尺寸，面板宽度变化时它会自行重渲，与分栏底座无关；
                treeOpen 切展开态，分隔线拖过收起线 / 键盘收起经 onExpandedChange 回报）；
                移动/窄屏 = 清单满宽，文件树走 header 的 Popover 弹层，无分栏 */}
            {isMobile ? (
                <div style={{ flex: 1, minHeight: 0 }}>
                    {listNode}
                </div>
            ) : (
                <CollapsibleSplitLayout
                    expanded={treeOpen}
                    onExpandedChange={openTree}
                    leftLabel={t('review.fileList')}
                    rightLabel={t('review.fileTree')}
                    left={listNode}
                    right={
                        /* 变更文件树：收起仅折叠不销毁——筛选/展开状态在开合往返间保留；
                            首开前不挂载（treeEverOpened），躲开隐藏 pane 的整棵树成本 */
                        <div data-testid="review-tree-holder" aria-hidden={!treeOpen} style={{ height: '100%', overflow: 'hidden' }}>
                            {treeEverOpened && (
                                <DiffTreePanel
                                    files={files}
                                    selectedPath={expandedPaths[expandedPaths.length - 1] ?? null}
                                    onOpenFile={handleTreeOpenFile}
                                />
                            )}
                        </div>
                    }
                />
            )}
        </Flex>
    )
})
