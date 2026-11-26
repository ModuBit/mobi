/*
 * Copyright Maner·Fan
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License at
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { theme } from 'antd'
import { useElapsedSeconds } from '@/ui/base/display/useElapsedSeconds'
import { formatElapsedTime } from '@/core/utils/timeFormat'
import { StatusStateIcon } from '@/ui/base/display/toolIcons'
import { PixelLoader } from '@/ui/base/motion/PixelLoader'
import { AWAITING_AUTH_LOADER } from '@/core/utils/sessionStatus'
import type { AgentStatus } from '@/core/utils/agentStatus'

/**
 * 静默告警阈值（毫秒）：距最近一次消息活动超过该值时，状态文案从「正在回复」
 * 切换为「仍在等待响应」。区分「在干活」vs「在干等」——正常长任务期间消息/工具
 * 事件持续到达，上游挂死（如代理建立连接但无 token）时则完全静默（见 docs/pending.md #34）。
 * 阈值取 120s：实测 /code-review high 这类重任务正常也需 ~85s 才出第一个事件。
 */
const STALL_WARN_MS = 120_000

interface AgentLoadingBubbleProps {
    status: AgentStatus
    /** 外部指定的运行起始时间戳（毫秒），如 tool.startedAt；无值时使用组件 mount 时间 */
    startedAt?: number
    /**
     * 最近一次**实时活动**时间戳（毫秒）：由 ChatContainer 合成——store 的实时入库时刻
     * （含 snapshot delta 帧）与最后一条消息的锚点时间取最大。传入且静默超过
     * {@link STALL_WARN_MS} 时切换为等待响应提示（挂死可观测）。不传则不启用检测——
     * sidechain 卡片等无活动时间来源的场景保持原行为。
     */
    lastActivityAt?: number
    /**
     * 是否有工具正在执行。工具卡自身已表达「执行中/耗时」，此时上游不是「无响应」——
     * 长工具（Bash/Agent 等）静默超阈值时不切换等待提示，避免误报（工具卡死属另一维度，
     * 不复用这条模型响应判据）。
     */
    toolRunning?: boolean
    /** 已观测到的工具动作；等待确认时优先交接，不再显示此文案。 */
    toolActivity?: string
    /** 状态已经在别处呈现时，本行继续保留原计时。 */
    elapsedOnly?: boolean
}

export function AgentLoadingBubble({ status, startedAt, lastActivityAt, toolRunning, toolActivity, elapsedOnly }: AgentLoadingBubbleProps) {
    const { token } = theme.useToken()
    const { t } = useTranslation()
    const mountTimeRef = useRef(Date.now())
    const effectiveStartedAt = startedAt ?? mountTimeRef.current
    const elapsed = useElapsedSeconds(effectiveStartedAt)
    // 静默计时没有有效来源时回退到 startedAt，但不启用告警。
    const stallElapsed = useElapsedSeconds(lastActivityAt ?? effectiveStartedAt)
    const elapsedTime = formatElapsedTime(effectiveStartedAt, effectiveStartedAt + elapsed * 1000)

    const isAwaitingAuth = status === 'awaiting_auth'
    // 只在活跃回合等模型响应时计算停滞，启动、待确认和工具执行有不同含义。
    const stalled = status === 'outputting'
        && !toolRunning
        && lastActivityAt !== undefined
        && (stallElapsed * 1000) >= STALL_WARN_MS
    const loaderVariant = status === 'outputting' ? (stalled ? 'orbit' : 'drive')
        : isAwaitingAuth ? 'orbit' : null
    const labelKey = isAwaitingAuth ? 'chat.tool.waitingForApproval'
        : status === 'inactive' ? 'chat.runStatus.starting'
        : toolRunning ? 'chat.runStatus.usingTool'
        : stalled ? 'chat.runStatus.stillWaiting' : 'chat.runStatus.responding'
    // 状态色板用于图形；小字号文字沿用双主题的正文色，避免浅色下橙字对比不足。
    const loaderColor = isAwaitingAuth ? AWAITING_AUTH_LOADER.color : stalled ? token.colorWarning : undefined

    return (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: token.colorTextSecondary, maxWidth: '100%' }}>
            {!elapsedOnly && (
                <>
                    {loaderVariant ? <PixelLoader variant={loaderVariant} size={3} color={loaderColor} /> : <StatusStateIcon state={status} />}
                    {/* 文字只随实际状态改变；动画留给图形，计时不进 live region。 */}
                    <span role="status" style={{ fontSize: 13, fontWeight: 600, minWidth: 0, overflowWrap: 'anywhere' }}>
                        {(status === 'outputting' && toolActivity) || t(labelKey)}
                    </span>
                </>
            )}
            <span aria-hidden="true" style={{ color: token.colorTextTertiary, fontSize: 11, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                {elapsedTime}
            </span>
        </div>
    )
}