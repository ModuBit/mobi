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

import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { PendingFileProposal } from '@/domain/tool/pendingRequest'
import { DiffView } from '@/features/chat/tool-card/views/DiffView'
import { ToolViewPanel } from '@/features/chat/tool-card/views/ToolViewPanel'
import { ToolViewScopeProvider } from '@/features/chat/tool-card/views/toolViewScope'
import { FilePathText } from '@/ui/base/display/FilePathText'
import { Button } from '@/ui/base/interactive/button/Button'

// DiffView 对无原生 patch 的入参同步做行级二次扫描。两道预算分别限制扫描次数和文本处理量，
// 不能只限制字符（短行也能很多），也不能只限制行数（单行也能很长）。
const MAX_DIFF_LINES_PER_SIDE = 200
const MAX_DIFF_CODE_UNITS = 32 * 1024
const RAW_PAGE_CODE_UNITS = 16 * 1024

function fitsDiffLineBudget(text: string): boolean {
    let newline = -1
    for (let i = 0; i < MAX_DIFF_LINES_PER_SIDE; i++) {
        newline = text.indexOf('\n', newline + 1)
        if (newline === -1) return true
    }
    return false
}

function fitsDiffBudget(before: string, after: string): boolean {
    return before.length + after.length <= MAX_DIFF_CODE_UNITS
        && fitsDiffLineBudget(before) && fitsDiffLineBudget(after)
}

/** 固定分段边界，只检查相邻字符；不拆开代理对或 CRLF，不预切全部原文。 */
function rawPageBoundary(text: string, page: number): number {
    const index = page * RAW_PAGE_CODE_UNITS
    const left = text.charCodeAt(index - 1)
    const right = text.charCodeAt(index)
    const splitSurrogatePair = left >= 0xD800 && left <= 0xDBFF && right >= 0xDC00 && right <= 0xDFFF
    return splitSurrogatePair || (left === 13 && right === 10) ? index - 1 : index
}

function RawProposalText({ text, label }: { text: string; label: string }) {
    const { t } = useTranslation()
    const [page, setPage] = useState(0)
    const total = Math.max(1, Math.ceil(text.length / RAW_PAGE_CODE_UNITS))
    const current = Math.min(page, total - 1)
    const fragment = total === 1 ? text : text.slice(rawPageBoundary(text, current), rawPageBoundary(text, current + 1))
    return (
        <>
            {total > 1 && (
                <div role="group" aria-label={label} style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, padding: '4px 12px 0' }}>
                    <Button variant="ghost" size="sm" style={{ minHeight: 44 }} disabled={current === 0} onClick={() => setPage(current - 1)}>
                        {t('chat.tool.previewTextPrevious')}
                    </Button>
                    <span aria-live="polite" style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
                        {t('chat.tool.previewTextSegment', { current: current + 1, total })}
                    </span>
                    <Button variant="ghost" size="sm" style={{ minHeight: 44 }} disabled={current === total - 1} onClick={() => setPage(current + 1)}>
                        {t('chat.tool.previewTextNext')}
                    </Button>
                </div>
            )}
            <pre style={{ margin: 0, padding: 12, fontSize: 12, fontFamily: 'var(--font-mono)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                {fragment || t('chat.tool.previewTextEmpty')}
            </pre>
        </>
    )
}

export function FileProposalBody({ proposal, scopeText }: { proposal: PendingFileProposal; scopeText?: string }) {
    const { t } = useTranslation()
    const path = proposal.filePath ? <div style={{ display: 'flex' }}><FilePathText path={proposal.filePath} /></div> : undefined
    if (proposal.kind === 'write') {
        // Write 不提供旧内容，不能假装这是执行后的 diff。
        return (
            <ToolViewPanel header={path}>
                <RawProposalText text={proposal.content} label={t('chat.tool.previewWrite')} />
            </ToolViewPanel>
        )
    }

    const showDiff = fitsDiffBudget(proposal.before, proposal.after)
    const beforeLabel = t('chat.tool.previewEditBefore')
    const afterLabel = t('chat.tool.previewEditAfter')
    return (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 8 }}>
            <div style={{ fontSize: 13 }}>
                <strong>{scopeText}</strong>
                <p style={{ margin: '2px 0 0', color: 'var(--mobi-ink-secondary)' }}>
                    {t(showDiff ? 'chat.tool.previewEditRelativeLines' : 'chat.tool.previewEditRaw')}
                </p>
            </div>
            {showDiff ? (
                <ToolViewScopeProvider fullHeight>
                    <DiffView oldString={proposal.before} newString={proposal.after} filePath={proposal.filePath} showStats={false} />
                </ToolViewScopeProvider>
            ) : (
                <>
                    {path}
                    <ToolViewPanel header={beforeLabel}>
                        <RawProposalText text={proposal.before} label={beforeLabel} />
                    </ToolViewPanel>
                    <ToolViewPanel header={afterLabel}>
                        <RawProposalText text={proposal.after} label={afterLabel} />
                    </ToolViewPanel>
                </>
            )}
        </div>
    )
}
