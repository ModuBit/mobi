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

import { Fragment, useState, type CSSProperties, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import styled from '@emotion/styled'
import { ArrowUpRight } from 'lucide-react'
import { DEFAULT_EFFORT, DEFAULT_MODEL, findCatalogModel, resolveModelEffortLevels, type WorktreeSummary } from '@mobi/shared'
import { classifyRequestFailure } from '@/core/data/api/client'
import type { Session } from '@/core/data/api/types'
import { useSDKMetadata } from '@/core/data/hooks/queries/useSDKMetadata'
import { useSession } from '@/core/data/hooks/queries/useSession'
import { useWorkspaces } from '@/core/data/hooks/queries/useWorkspaces'
import { useWorktrees } from '@/core/data/hooks/queries/useWorktrees'
import { getSessionAvatarStatus } from '@/core/utils/sessionStatus'
import { getSessionDisplayName } from '@/core/utils/sessionUtils'
import { STATUS_DOT_COLORS } from '@/core/utils/statusColor'
import { buildModelSelectOptions } from '@/domain/session/modelSelectOptions'
import { IconButton } from '@/ui/base/interactive/IconButton'
import { Button } from '@/ui/base/interactive/button/Button'
import { CopyButton } from '@/ui/base/interactive/copy-button/CopyButton'
import { Popover } from '@/ui/base/interactive/popover/Popover'
import { ContextRingGraphic, ContextUsageDetails } from '@/ui/shared/ContextRing'
import { WorktreeMergeModal } from '@/ui/shared/WorktreeMergeModal'
import { WorktreeStateTag } from '@/ui/shared/WorktreeStateTag'

const AVATAR_TOUCH_OUTSET = 8

const AvatarButton = styled(IconButton)`
    position: relative;
    flex: none;
    padding: 0;

    /* 底色和占位紧贴头像；热区只向四周借空隙，不覆盖相邻菜单按钮。 */
    &::after {
        content: '';
        position: absolute;
        inset: -6px;
    }
    /* 桌面侧栏已展开时头像是首项，避免页头左边缘裁掉额外热区。 */
    &:first-of-type { margin-inline-start: 6px; }
    @media (pointer: coarse) {
        &::after { inset: -${AVATAR_TOUCH_OUTSET}px; }
        &:first-of-type { margin-inline-start: ${AVATAR_TOUCH_OUTSET}px; }
    }
`

const HeaderTitle = styled.span`
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--font-body);
    font-weight: 500;
`

const InlineAvatar = styled.span`
    display: grid;
    flex: none;
    place-items: center;
`

const HeaderIdentity = styled.span`
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    flex: 1;
    min-width: 0;
    line-height: 1.25;
`

const HeaderMeta = styled.span`
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    min-width: 0;
    color: var(--text-secondary);
    font-size: 11px;

    & > svg { margin-inline-start: auto; }
`

const WorkspaceTitle = styled.span`
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
`

const CompactTrigger = styled.button`
    display: flex;
    align-items: center;
    flex: 1 1 auto;
    min-width: 0;
    min-height: 44px;
    gap: 6px;
    padding: 4px 10px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-pill);
    background: var(--surface-muted);
    color: inherit;
    font: inherit;
    font-size: 14px;
    text-align: start;
    cursor: pointer;

    &[aria-expanded='true'], &:active { background: var(--ant-color-bg-text-active); }
    &:focus-visible {
        outline: 2px solid var(--ring);
        outline-offset: -2px;
    }
`

const Panel = styled.div`
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
    padding: 2px;
    max-height: min(480px, 76dvh);
    overflow-y: auto;
    font-size: 13px;
    line-height: 1.5;
`

const Identity = styled.div`
    display: grid;
    justify-items: start;
    gap: 5px;
    padding: 12px;
    border-radius: var(--radius-control);
    background: var(--surface-muted);
`

const Title = styled.h2`
    margin: 0;
    min-width: 0;
    font-size: 16px;
    font-weight: 650;
    line-height: 1.3;
    overflow-wrap: anywhere;
    text-wrap: balance;
`

const State = styled.span`
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--text-secondary);
    font-size: 12px;

    &::before {
        content: '';
        width: 6px;
        height: 6px;
        flex: none;
        border-radius: 50%;
        background: var(--session-state-color, currentColor);
    }
`

const Section = styled.section`
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 6px;
    padding-inline: 4px;

    & + & {
        border-top: 1px solid var(--border-subtle);
        padding-top: 10px;
    }
`

const SectionTitle = styled.h3`
    margin: 0;
    font-size: 12px;
    font-weight: 600;
    overflow-wrap: anywhere;
`

const Fields = styled.dl`
    display: grid;
    grid-template-columns: minmax(0, 29%) minmax(0, 1fr);
    gap: 5px 12px;
    margin: 0;

    & > dt {
        color: var(--text-secondary);
        overflow-wrap: anywhere;
    }

    & > dd {
        margin: 0;
        overflow-wrap: anywhere;
    }
`

const CodeValue = styled.dd`
    font-family: var(--font-mono);
    font-size: 12px;
`

const BranchValue = styled(CodeValue)`
    color: var(--mobi-success);
`

/** 优先在目录段之间折行，不插入可见字符，也不改变选中复制的路径。 */
function PathValue({ path }: { path: string }) {
    return (
        <CodeValue>
            {path.split(/(?<=[/\\])/).map((part, index) => (
                <Fragment key={index}>{index > 0 && <wbr />}{part}</Fragment>
            ))}
        </CodeValue>
    )
}

const Effort = styled.span`
    color: var(--text-secondary);
    font-size: 12px;
    white-space: nowrap;
`

const WorktreeState = styled.dd`
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    font-variant-numeric: tabular-nums;
`

const Hint = styled.p`
    margin: 0;
    color: var(--text-secondary);
    text-wrap: pretty;
`

const ActionRow = styled.div`
    display: flex;
    justify-content: flex-end;
`

const Footer = styled.div`
    display: flex;
    justify-content: flex-start;
    border-top: 1px solid var(--border-subtle);
    padding-top: 4px;
`

const CardButton = styled(Button)`
    min-height: 40px;
    @media (pointer: coarse) { min-height: 44px; }
`

const CopyLinkButton = styled(CopyButton)`
    min-height: 40px;
    @media (pointer: coarse) { min-height: 44px; }
`

const SourceRow = styled.div`
    & > a {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        min-height: 40px;
        color: var(--primary);
        overflow-wrap: anywhere;
        text-decoration: none;
    }

    & svg { flex: none; }
    @media (pointer: coarse) { & > a { min-height: 44px; } }
    @media (hover: hover) { & > a:hover { text-decoration: underline; } }
`

/** 路径归一差异时按 name + branch + repoRoot 兜底，不能命中另一仓库的同名工作树。 */
function findWorktree(worktree: NonNullable<Session['metadata']>['worktree'], worktrees: WorktreeSummary[] | undefined) {
    if (!worktree || !worktrees) return null
    return worktrees.find(item => item.worktreePath === worktree.worktreePath)
        ?? worktrees.find(item => item.name === worktree.name && item.branch === worktree.branch && item.repoRoot === worktree.basePath)
        ?? null
}

/** 保留状态优先；在线态与头像共用待确认 / 输出 / 空闲的判据。 */
function readSessionState(session: Session): { key: string; color?: string } {
    if (session.status === 'archived' || session.status === 'dormant') return { key: session.status }
    switch (getSessionAvatarStatus(session)) {
        case 'awaiting_auth': return { key: 'awaiting', color: STATUS_DOT_COLORS.awaiting_auth }
        case 'outputting': return { key: 'running', color: STATUS_DOT_COLORS.running }
        case 'idle': return { key: 'idle', color: STATUS_DOT_COLORS.idle }
        default: return { key: 'inactive' }
    }
}

function ForkSource({ sessionId, onNavigate }: { sessionId: string; onNavigate: () => void }) {
    const { t } = useTranslation()
    const { data: source, error } = useSession(sessionId)
    return (
        <Section>
            <SectionTitle>{t('session.details.forkSource')}</SectionTitle>
            {error && classifyRequestFailure(error) === 'not-found' ? (
                <Hint>{t('session.details.sourceMissing')}</Hint>
            ) : (
                <SourceRow>
                    <Link to="/sessions/$sessionId" params={{ sessionId }} onClick={onNavigate}>
                        <span>{source ? getSessionDisplayName(source) : t('session.details.openSource')}</span>
                        <ArrowUpRight size={14} strokeWidth={1.5} aria-hidden="true" />
                    </Link>
                </SourceRow>
            )}
        </Section>
    )
}

function SessionCard({ session, displayName, summary, workspaceName, usageDetails, onMerge, onNavigate }: {
    session: Session
    displayName: string
    summary: WorktreeSummary | null
    workspaceName?: string
    usageDetails?: ReactNode
    onMerge: () => void
    onNavigate: () => void
}) {
    const { t } = useTranslation()
    const { path, gitBranch, worktree, forkedFrom, forkFrom } = session.metadata ?? {}
    const model = session.runtimeState?.model ?? DEFAULT_MODEL
    const { data: sdkMetadata } = useSDKMetadata(session.id, model !== DEFAULT_MODEL)
    const catalogModel = findCatalogModel(sdkMetadata?.models, model)
    const modelLabel = catalogModel?.displayName
        ?? buildModelSelectOptions(sdkMetadata?.models).find(option => option.value === model)?.label
        ?? model
    const effort = resolveModelEffortLevels(catalogModel).length > 0
        ? session.runtimeState?.effort ?? DEFAULT_EFFORT
        : undefined
    const permissionMode = session.permissionMode ?? 'default'
    const state = readSessionState(session)
    const sourceId = forkedFrom?.sessionId ?? forkFrom?.parentSessionId
    const worktreeRunning = summary?.state === 'running'
    // Worktree 会话的当前工作目录和分支通常就是工作树的，只展示不同的值。
    const worktreePath = worktree?.worktreePath !== path ? worktree?.worktreePath : undefined
    const worktreeBranch = worktree?.branch !== gitBranch ? worktree?.branch : undefined

    // 复制当前站点的稳定会话地址，不带当前页的查询参数或片段。
    const sessionPath = `/sessions/${encodeURIComponent(session.id)}`
    const sessionLink = typeof window === 'undefined' ? sessionPath : new URL(sessionPath, window.location.origin).href

    return (
        <Panel>
            <Identity>
                <Title>{displayName}</Title>
                <State style={{ '--session-state-color': state.color } as CSSProperties}>
                    {t(`session.details.status.${state.key}`)}
                </State>
            </Identity>
            <Section>
                <SectionTitle>{t('session.details.configuration')}</SectionTitle>
                <Fields>
                    <dt>{t('composer.model')}</dt>
                    <dd>
                        <span>{modelLabel}</span>
                        {effort && <><span aria-hidden="true"> · </span><Effort>{t(`composer.effortLevels.${effort}`)}</Effort></>}
                    </dd>
                    <dt>{t('composer.permissionMode')}</dt>
                    <dd>{t(`composer.permissionModes.${permissionMode}`)}</dd>
                </Fields>
            </Section>
            {usageDetails && <Section>{usageDetails}</Section>}
            {(workspaceName || path || gitBranch) && (
                <Section>
                    <SectionTitle>{t('session.details.environment')}</SectionTitle>
                    <Fields>
                        {workspaceName && <><dt>{t('session.details.workspace')}</dt><dd>{workspaceName}</dd></>}
                        {path && <><dt>{t('session.details.directory')}</dt><PathValue path={path} /></>}
                        {gitBranch && <><dt>{t('settings.worktrees.columns.branch')}</dt><BranchValue>{gitBranch}</BranchValue></>}
                    </Fields>
                </Section>
            )}
            {worktree && (
                <Section>
                    <SectionTitle>{t('session.worktree.title', { name: worktree.name })}</SectionTitle>
                    {(worktreeBranch || worktreePath || summary) && (
                        <Fields>
                            {worktreeBranch && <><dt>{t('settings.worktrees.columns.branch')}</dt><BranchValue>{worktreeBranch}</BranchValue></>}
                            {worktreePath && <><dt>{t('settings.worktrees.columns.path')}</dt><PathValue path={worktreePath} /></>}
                            {summary && (
                                <>
                                    <dt>{t('settings.worktrees.columns.state')}</dt>
                                    <WorktreeState>
                                        <WorktreeStateTag state={summary.state} />
                                        <span>{t('settings.worktrees.dirtyFiles', { count: summary.dirtyFileCount })}</span>
                                    </WorktreeState>
                                </>
                            )}
                        </Fields>
                    )}
                    {worktreeRunning && <Hint>{t('session.worktree.runningHint')}</Hint>}
                    {!summary && <Hint>{t('session.worktree.unavailableHint')}</Hint>}
                    <ActionRow>
                        <CardButton variant="primary" size="sm" disabled={!summary || worktreeRunning} onClick={onMerge}>
                            {t('session.worktree.mergeBack')}
                        </CardButton>
                    </ActionRow>
                </Section>
            )}
            {sourceId && <ForkSource sessionId={sourceId} onNavigate={onNavigate} />}
            <Footer>
                <CopyLinkButton
                    variant="plain"
                    value={sessionLink}
                    label={t('session.details.copyLink')}
                    copiedLabel={t('chat.copied')}
                    failedLabel={t('chat.copyFailed')}
                />
            </Footer>
        </Panel>
    )
}

interface SessionContextPopoverProps {
    session: Session
    displayName: string
    /** 紧凑页头将标题和头像合为一个触发器，以标题宽度补足触区。 */
    compact?: boolean
    onCompact?: () => void
    children: ReactNode
}

/** 页头打开会话名片，移动端同时在这里查看上下文用量。 */
export function SessionContextPopover({ session, displayName, compact = false, onCompact, children }: SessionContextPopoverProps) {
    const { t } = useTranslation()
    const [open, setOpen] = useState(false)
    const [mergeOpen, setMergeOpen] = useState(false)
    const worktree = session.metadata?.worktree
    const { data: worktrees } = useWorktrees({ enabled: Boolean(worktree) })
    const summary = findWorktree(worktree, worktrees)
    const infoLabel = t('session.details.title')
    const { data: workspaces } = useWorkspaces()
    const workspaceName = workspaces?.find(workspace => workspace.id === session.workspaceId)?.name
    const usage = compact ? session.runtimeState?.contextUsage : undefined
    const compactAction = session.status !== 'archived' && onCompact ? () => {
        setOpen(false)
        onCompact()
    } : undefined

    return (
        <>
            <Popover
                trigger="click"
                open={open}
                onOpenChange={setOpen}
                side="bottom"
                align="start"
                sideOffset={compact ? 4 : AVATAR_TOUCH_OUTSET}
                maxWidth="calc(100vw - 32px)"
                panelStyle={{ width: 'min(340px, calc(100vw - 32px))' }}
                content={(
                    <SessionCard
                        session={session}
                        displayName={displayName}
                        summary={summary}
                        workspaceName={workspaceName}
                        usageDetails={usage && <ContextUsageDetails usage={usage} onCompact={compactAction} compactDisabled={session.running} />}
                        onNavigate={() => setOpen(false)}
                        onMerge={() => {
                            setOpen(false)
                            setMergeOpen(true)
                        }}
                    />
                )}
            >
                {compact ? (
                    <CompactTrigger type="button" aria-label={`${displayName} · ${infoLabel}`}>
                        <InlineAvatar aria-hidden="true">{children}</InlineAvatar>
                        <HeaderIdentity>
                            <HeaderTitle>{displayName}</HeaderTitle>
                            {(workspaceName || usage) && (
                                <HeaderMeta>
                                    {workspaceName && <WorkspaceTitle>{workspaceName}</WorkspaceTitle>}
                                    {usage && <ContextRingGraphic usage={usage} size={14} />}
                                </HeaderMeta>
                            )}
                        </HeaderIdentity>
                    </CompactTrigger>
                ) : (
                    <AvatarButton type="button" icon={children} size={28} aria-label={infoLabel} active={open} />
                )}
            </Popover>
            {!compact && <HeaderTitle>{displayName}</HeaderTitle>}
            {worktree && (
                <WorktreeMergeModal open={mergeOpen} summary={summary} onClose={() => setMergeOpen(false)} />
            )}
        </>
    )
}
