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

import { useId, useState } from 'react'
import styled from '@emotion/styled'
import { useTranslation } from 'react-i18next'
import type { WorkflowTask } from '@mobi/shared'
import type { MobiApi } from '@/core/data/api/client'
import type { BackgroundTask } from '@/domain/chat/types'
import { resolveTheme, useUiStore } from '@/core/data/stores/uiStore'
import { agentCardBg } from '@/ui/base/display/agentPalette'
import { WorkflowTaskRow } from './WorkflowTaskRow'
import { getWorkflowStopOptions } from './useWorkflowStopRequest'

const Card = styled.div`
    min-width: 0;
    border-radius: var(--radius-control-sm);
`

const Details = styled.div`
    &:not([hidden]) { display: grid; }
    gap: 6px;
    padding: 0 8px 8px 12px;
`

const Phase = styled.div`
    min-width: 0;
    border-inline-start: 1px solid var(--mobi-hairline-strong);
    padding-inline-start: 4px;
`

const PhaseTitle = styled.div`
    color: var(--mobi-ink-secondary);
    font-size: 11px;
    font-weight: 600;
    padding: 4px 8px;
    overflow-wrap: anywhere;
`

type Progress = NonNullable<WorkflowTask['progress']>
type AgentGroup = { key: number | 'other'; title: string; agents: Progress['agents'] }

/** 不猜阶段：缺省或未声明的 phaseIndex 仍展示，但不归到任意已知阶段。 */
function groupProgress(progress: Progress, otherTitle: string): AgentGroup[] {
    const phases = new Map<number, AgentGroup>()
    for (const phase of progress.phases) phases.set(phase.index, { key: phase.index, title: phase.title, agents: [] })
    const other: AgentGroup = { key: 'other', title: otherTitle, agents: [] }
    for (const agent of progress.agents) {
        const phase = agent.phaseIndex === undefined ? undefined : phases.get(agent.phaseIndex)
        const group = phase ?? other
        group.agents.push(agent)
    }
    return [...phases.values(), ...(other.agents.length > 0 ? [other] : [])]
}

export function WorkflowTaskCard({ task, sessionId, api }: { task: BackgroundTask; sessionId: string; api: MobiApi }) {
    const { t } = useTranslation()
    const isDark = useUiStore(s => resolveTheme(s.theme, s.systemIsDark) === 'dark')
    const [expanded, setExpanded] = useState(false)
    const detailsId = useId()
    const title = task.workflow?.name?.trim() || task.description.trim() || t('chat.workflowTask.name')
    const progress = task.workflow?.progress
    const hasDetails = !!progress && (progress.phases.length > 0 || progress.agents.length > 0)
    const options = getWorkflowStopOptions(task)
    const rowContext = { api, sessionId, taskId: task.taskId }

    return (
        <Card style={{ background: agentCardBg(title, isDark) }}>
            <WorkflowTaskRow {...rowContext} root label={title} status={task.status}
                disclosure={hasDetails ? { id: detailsId, open: expanded, toggle: () => setExpanded(!expanded) } : undefined}
                target={options && { runId: options.runId }} />
            {hasDetails && (
                <Details id={detailsId} hidden={!expanded}>
                    {expanded && groupProgress(progress, t('chat.workflowTask.otherAgents')).map(group => {
                        const titleId = `${detailsId}-${group.key}`
                        return (
                            <Phase key={group.key} role="group" aria-labelledby={titleId}>
                                <PhaseTitle id={titleId}>{group.title}</PhaseTitle>
                                {group.agents.map(agent => (
                                    <WorkflowTaskRow key={agent.index} {...rowContext} label={agent.label} status={agent.status}
                                        target={options && agent.agentId && options.runningAgents.has(agent.agentId)
                                            ? { runId: options.runId, agentId: agent.agentId }
                                            : undefined} />
                                ))}
                            </Phase>
                        )
                    })}
                </Details>
            )}
        </Card>
    )
}
