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

import { memo } from 'react'
import type { ReactNode } from 'react'
import { theme as antTheme } from 'antd'
import type { AgentEventBlock as AgentEventBlockType, ErrorEvent } from '@/domain/chat'
import type { NormalizedErrorEvent } from '@mobi/shared'
import { formatEvent } from '@/domain/chat'
import { EventText } from '../EventText'
import { ErrorEventCard } from './ErrorEventCard'
import type { ChatBlockPart, ErrorCardContext } from './types'

/** Agent 事件渲染。actions 仅 turn-result 概要行消费（复制/fork 操作组，挂行尾）。
 *  part 见 ChatBlockPart：装配器把块拆成多个气泡时，本气泡只画指定分面 */
export const AgentEventBlock = memo(function AgentEventBlock({ block, actions, errorCard, part }: {
    block: AgentEventBlockType
    actions?: ReactNode
    errorCard?: ErrorCardContext
    part?: ChatBlockPart
}) {
    const { token } = antTheme.useToken()

    // 统一错误事件的卡片装配（error 事件与 result.errorDetail 两处共用）
    const renderErrorCard = (errorEvent: NormalizedErrorEvent) => {
        const context = errorCard?.contextFor(block.id)
        return (
            <ErrorEventCard
                event={errorEvent}
                context={context}
                createdAt={block.createdAt}
                onAction={context && errorCard
                    ? (action) => errorCard.onAction(action, block.id, errorEvent)
                    : undefined}
            />
        )
    }

    // 统一错误事件 → 分类卡片（error-presentation 票 01）
    if (block.event.type === 'error') {
        return renderErrorCard(block.event as ErrorEvent)
    }

    // result 携带的错误（票 05）与 api_error 同一张卡片。装配器把它拆成独立气泡、排在概要
    // 气泡之前（原因见 buildBubbleItems「result 错误卡拆气泡」），按 part 指定本气泡画哪一面；
    // 未指定 part 时整块同画——不经装配器的直接渲染不丢错误卡
    const resultError = block.event.type === 'turn-result' ? (block.event as Extract<AgentEventBlockType['event'], { type: 'turn-result' }>).errorDetail : undefined
    if (part === 'error') return resultError ? renderErrorCard(resultError) : null

    // 后台任务完成卡片
    if (block.event.type === 'bg-task-completed') {
        const evt = block.event as { type: string; [k: string]: unknown }
        const status = String(evt.status ?? 'completed')
        const summary = typeof evt.summary === 'string' ? evt.summary : undefined
        const description = typeof evt.description === 'string' ? evt.description : 'Background task'
        return (
            <div style={{
                display: 'flex', alignItems: 'center', gap: 8,
                padding: '8px 12px', margin: '4px 0',
                borderRadius: 'var(--radius-control-sm)', background: token.colorBgContainer,
                boxShadow: `inset 0px 0px 0px 1px ${token.colorBorderSecondary}`,
            }}>
                <span style={{ fontSize: 14 }}>
                    {status === 'completed' ? '✓' : status === 'failed' ? '✗' : '■'}
                </span>
                <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 12, color: token.colorText }}>
                        {description}
                    </div>
                    {summary && (
                        <div style={{ fontSize: 11, color: token.colorTextSecondary, marginTop: 2 }}>
                            {summary}
                        </div>
                    )}
                </div>
            </div>
        )
    }

    if (block.event.type === 'message' || block.event.type === 'summary') {
        return (
            <div style={{
                padding: '4px 0',
                fontSize: 11,
                color: token.colorTextQuaternary,
            }}>
                {String(block.event.message ?? '')}
            </div>
        )
    }

    // domain 产出结构化描述（分层治理票 01：i18n key + params），EventText 执行 t() 与呈现
    const formatted = formatEvent(block.event, block.createdAt)
    if (formatted === null) return null

    // 整块渲染（未指定 part）：错误卡排在 turn 概要之前
    const errorCardNode = part === 'summary' ? null : resultError ? renderErrorCard(resultError) : null

    const d = block.display
    // 对齐由列表项声明（buildBubbleItems 的 bubble-event-align-*，消费方是 antd.css）；
    // 行内不再重复声明 event-align-*（旧 :has() 锚点删除后已无消费方）
    // goal-progress met=true → success 绿；met=false → default 走 colorTextQuaternary（中性）
    const colorValue = d?.color === 'error'
        ? token.colorError
        : d?.color === 'warning'
            ? token.colorWarning
            : d?.color === 'success'
                ? token.colorSuccess
                : d?.color === 'secondary' ? token.colorTextSecondary : token.colorTextQuaternary
    return (
        <>
            {errorCardNode}
            <div
                style={{
                    padding: d?.padding === false ? 0 : '4px 0',
                    fontSize: 11,
                    color: colorValue,
                }}
            >
                <EventText formatted={formatted} actions={actions} />
            </div>
        </>
    )
})
