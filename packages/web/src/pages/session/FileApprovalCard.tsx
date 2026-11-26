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

import { useId, useRef, useState, type CSSProperties } from 'react'
import { ChevronDown, CircleAlert } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { PendingFileProposal } from '@/domain/tool/pendingRequest'
import type { ToolInfo } from '@/domain/tool/types'
import type { MobiApi } from '@/core/data/api/client'
import type { SessionMetadataSummary } from '@/core/data/api/types'
import { inferToolRow } from '@/core/lib/toolRow'
import { STATUS_DOT_COLORS } from '@/core/utils/statusColor'
import { PermissionFooter } from '@/features/chat/tool-card/PermissionFooter'
import { FileChip } from '@/ui/base/display/FileChip'
import { AdaptiveDialog } from '@/ui/base/interactive/adaptiveDialog/AdaptiveDialog'
import { Button } from '@/ui/base/interactive/button/Button'
import { FileProposalBody } from './FileProposalBody'
import styles from './fileApproval.module.css'

type FileApprovalCardProps = {
    id: string
    tool: ToolInfo
    proposal: PendingFileProposal
    sessionId: string
    api: MobiApi
    metadata: SessionMetadataSummary | null
    disabled: boolean
    onDone: () => void
}

/** 这里只呈现仍在 agentState.requests 中的提案；审批结果与文件执行结果不在此推断。 */
export function FileApprovalCard({ id, tool, proposal, ...footerProps }: FileApprovalCardProps) {
    const { t } = useTranslation()
    const titleId = useId()
    const actionsId = useId()
    const [collapsed, setCollapsed] = useState(false)
    const [previewOpen, setPreviewOpen] = useState(false)
    const previewTrigger = useRef<HTMLButtonElement>(null)
    const chip = inferToolRow(tool.name, tool.input, footerProps.metadata)?.chip
    const isEdit = proposal.kind === 'edit'
    const title = t(isEdit ? 'chat.tool.proposedEditTitle' : 'chat.tool.proposedWriteTitle')
    const previewLabel = t(isEdit ? 'chat.tool.previewEdit' : 'chat.tool.previewWrite')
    const scopeText = isEdit
        ? t(proposal.replaceAll ? 'chat.tool.previewEditScopeAll' : 'chat.tool.previewEditScopeSingle')
        : undefined

    return (
        <section className={styles.card} aria-labelledby={titleId} data-file-approval=""
            style={{ '--approval-signal': STATUS_DOT_COLORS.awaiting_auth } as CSSProperties}>
            <button className={styles.heading} type="button" data-testid={`tool-request-toggle-${id}`}
                aria-expanded={!collapsed} aria-controls={actionsId} onClick={() => setCollapsed((value) => !value)}>
                <span className={styles.icon}><CircleAlert size={20} aria-hidden="true" /></span>
                <span className={styles.copy}>
                    <span className={styles.state}>{t('common.awaitingConfirm')}</span>
                    <span className={styles.title} id={titleId}>{title}</span>
                </span>
                <ChevronDown className={styles.chevron} size={16} aria-hidden="true" />
            </button>
            <div className={styles.details}>
                {chip?.uri ? <FileChip chip={chip} /> : proposal.filePath ? <code>{proposal.filePath}</code> : null}
                {scopeText && <span>{scopeText}</span>}
            </div>
            {!collapsed && (
                <div id={actionsId}>
                    <PermissionFooter {...footerProps} tool={tool} previewAction={(
                        <Button ref={previewTrigger} variant="secondary" aria-haspopup="dialog"
                            className={styles.previewAction} onClick={() => setPreviewOpen(true)}>
                            {previewLabel}
                        </Button>
                    )} />
                </div>
            )}
            <AdaptiveDialog open={previewOpen} onOpenChange={setPreviewOpen} title={previewLabel} width={700}
                className={styles.preview} returnFocusRef={previewTrigger} showMobileClose
                body={<FileProposalBody proposal={proposal} scopeText={scopeText} />}
                footer={<Button variant="secondary" className={styles.previewAction} onClick={() => setPreviewOpen(false)}>{t('common.back')}</Button>}
            />
        </section>
    )
}
