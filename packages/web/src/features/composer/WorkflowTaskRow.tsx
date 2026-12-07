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

import { useId, useLayoutEffect, useRef, useState } from 'react'
import styled from '@emotion/styled'
import { ChevronDown, ChevronRight, CircleStop, Workflow } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { StopBackgroundTaskRequest, WorkflowAgent } from '@mobi/shared'
import { Button } from '@/ui/base/interactive/button/Button'
import { IconButton } from '@/ui/base/interactive/IconButton'
import type { MobiApi } from '@/core/data/api/client'
import type { BackgroundTask } from '@/domain/chat/types'
import { useWorkflowStopRequest } from './useWorkflowStopRequest'

const Row = styled.div`
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    color: var(--mobi-ink-secondary);
    &[data-root] { color: var(--mobi-ink); }
    &:focus-visible { outline: 2px solid var(--ring); outline-offset: -2px; }
`

const Label = styled.span`
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    min-height: 32px;
    padding-block: 4px;
    padding-inline: 8px 4px;
    box-sizing: border-box;
    font-size: 12px;
    line-height: 1.35;
    overflow-wrap: anywhere;
    svg { flex: none; }
    [data-root] & { min-height: 44px; font-weight: 500; }
`

const Disclosure = styled.button`
    appearance: none;
    border: none;
    border-radius: var(--radius-control-sm);
    padding: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: start;
    cursor: pointer;
    touch-action: manipulation;
    &:focus-visible { outline: 2px solid var(--ring); outline-offset: -2px; }
    @media (hover: hover) { &:hover { background: var(--mobi-hover); } }
    &:active { background: var(--mobi-pressed); }
`

const Status = styled.span`
    display: block;
    color: var(--mobi-ink-secondary);
    font-size: 11px;
    font-weight: 400;
`

const Notice = styled.div`
    grid-column: 1 / -1;
    &:not(:empty) { padding: 0 8px 6px; }
    color: var(--mobi-ink-secondary);
    font-size: 12px;
`

const ConfirmActions = styled.div`
    display: flex;
    gap: 4px;
    flex-wrap: wrap;
    justify-content: flex-end;
    & > button { min-height: 44px; }
`

type Props = {
    root?: boolean
    label: string
    status: BackgroundTask['status'] | WorkflowAgent['status']
    api: MobiApi
    sessionId: string
    taskId: string
    target?: StopBackgroundTaskRequest['workflow']
    disclosure?: { id: string; open: boolean; toggle: () => void }
}

/** 展开和停止是并列的原生按钮；请求反馈独立于行内的实际运行状态。 */
export function WorkflowTaskRow({ root, label, status, api, sessionId, taskId, target, disclosure }: Props) {
    const { t } = useTranslation()
    const labelId = useId()
    const statusId = useId()
    const promptId = useId()
    const { key: targetKey, phase, pending, request } = useWorkflowStopRequest(api, sessionId, taskId, target)
    const [asked, setAsked] = useState<string | null>(null)
    const confirming = Boolean(asked && asked === targetKey && !pending)
    const rowRef = useRef<HTMLDivElement>(null)
    const stopRef = useRef<HTMLButtonElement>(null)
    const confirmRef = useRef<HTMLButtonElement>(null)

    useLayoutEffect(() => {
        if (confirming) confirmRef.current?.focus({ preventScroll: true })
        else if (asked) {
            setAsked(null)
            // 运行态撤掉了确认区时，只接回已经掉到页面上的焦点。
            if (document.activeElement === document.body) rowRef.current?.focus({ preventScroll: true })
        }
    }, [asked, confirming])

    const cancel = () => {
        setAsked(null)
        stopRef.current?.focus({ preventScroll: true })
    }
    const confirm = () => {
        setAsked(null)
        // SSE 可能在 HTTP 回执之前移除停止钮；确认后焦点交给行本身。
        rowRef.current?.focus({ preventScroll: true })
        request()
    }
    const workflowName = t('chat.workflowTask.name')
    const labelContent = (
        <Label>
            {root && <Workflow size={16} aria-hidden="true" />}
            <span style={{ flex: 1, minWidth: 0 }}>
                <span id={labelId}>{label}</span>
                <Status id={statusId}>
                    {root && label !== workflowName && <>{workflowName} · </>}
                    <span>{t(`chat.workflowTask.status.${status}`)}</span>
                </Status>
            </span>
            {disclosure && (disclosure.open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />)}
        </Label>
    )

    return (
        <Row ref={rowRef} tabIndex={-1} role="group" data-root={root || undefined} aria-labelledby={labelId} aria-describedby={statusId}
            onKeyDown={event => {
                if (event.key !== 'Escape' || !confirming) return
                event.preventDefault()
                event.stopPropagation()
                cancel()
            }}>
            {disclosure ? (
                <Disclosure type="button" aria-expanded={disclosure.open} aria-controls={disclosure.id}
                    aria-labelledby={labelId} aria-describedby={statusId} onClick={disclosure.toggle}>
                    {labelContent}
                </Disclosure>
            ) : labelContent}
            {target && (
                <IconButton ref={stopRef} type="button" size={44} danger
                    icon={<CircleStop size={16} aria-hidden="true" />}
                    aria-label={t(root ? 'chat.workflowTask.stopRoot' : 'chat.workflowTask.stopAgent', { name: label })}
                    aria-disabled={pending || undefined} aria-expanded={confirming} aria-controls={confirming ? promptId : undefined}
                    onClick={() => {
                        if (pending || !targetKey) return
                        if (confirming) cancel()
                        else setAsked(targetKey)
                    }} />
            )}
            {confirming && (
                <Notice id={promptId} role="group" aria-labelledby={`${promptId}-label`}>
                    <div id={`${promptId}-label`}>{t(root ? 'chat.workflowTask.confirmRoot' : 'chat.workflowTask.confirmAgent', { name: label })}</div>
                    <ConfirmActions>
                        <Button type="button" variant="ghost" size="sm" onClick={cancel}>{t('chat.clearState.cancel')}</Button>
                        <Button ref={confirmRef} type="button" variant="ghost" danger size="sm" onClick={confirm}>
                            {t('chat.workflowTask.confirmStop')}
                        </Button>
                    </ConfirmActions>
                </Notice>
            )}
            <Notice role="status">{phase && t(`chat.workflowTask.feedback.${phase}`)}</Notice>
        </Row>
    )
}
