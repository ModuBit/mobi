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
 * MCP 状态徽标（mcp-mgmt 票 03）：拨测五态的语义色小徽标。颜色全部走 antd token
 * （success / error / warning / 中性四档，主题响应式双档各自成立），组件不持硬编码色。
 * failed 态携带原因时以 title 悬停可见（行详情另有完整原因行）。
 * data-mcp-status 供测试按行锚定徽标态。
 */
import { theme as antTheme } from 'antd'
import { useTranslation } from 'react-i18next'
import styled from '@emotion/styled'
import type { McpStatusState } from '@mobi/shared'

const { useToken } = antTheme
type Token = ReturnType<typeof useToken>['token']

/** 徽标语义档：成功 / 失败 / 待授权 / 中性（拨测中、已停用） */
type Tone = 'success' | 'error' | 'warning' | 'neutral'

interface StatusMeta {
    /** 前缀字形（票面约定 ✔ / ✘ / ! / ⏸；已停用无字形） */
    glyph: string
    labelKey: string
    tone: Tone
}

const STATUS_META: Record<McpStatusState, StatusMeta> = {
    connected: { glyph: '✔', labelKey: 'settings.mcp.status.connected', tone: 'success' },
    failed: { glyph: '✘', labelKey: 'settings.mcp.status.failed', tone: 'error' },
    'needs-auth': { glyph: '!', labelKey: 'settings.mcp.status.needsAuth', tone: 'warning' },
    pending: { glyph: '⏸', labelKey: 'settings.mcp.status.pending', tone: 'neutral' },
    disabled: { glyph: '', labelKey: 'settings.mcp.status.disabled', tone: 'neutral' },
    undetermined: { glyph: '?', labelKey: 'settings.mcp.status.undetermined', tone: 'neutral' },
}

const TONE_COLOR: Record<Tone, (t: Token) => { color: string; background: string }> = {
    success: t => ({ color: t.colorSuccess, background: t.colorSuccessBg }),
    error: t => ({ color: t.colorError, background: t.colorErrorBg }),
    warning: t => ({ color: t.colorWarning, background: t.colorWarningBg }),
    neutral: t => ({ color: t.colorTextTertiary, background: t.colorFillQuaternary }),
}

const Badge = styled.span<{ $color: string; $background: string }>`
    font-size: 11px;
    line-height: 1;
    padding: 3px 8px;
    border-radius: var(--radius-square);
    white-space: nowrap;
    color: ${p => p.$color};
    background: ${p => p.$background};
`

export interface McpStatusBadgeProps {
    status: McpStatusState
    /** 失败原因（failed 态；悬停可见） */
    error?: string
}

export function McpStatusBadge({ status, error }: McpStatusBadgeProps) {
    const { token } = useToken()
    const { t } = useTranslation()
    const meta = STATUS_META[status]
    const tone = TONE_COLOR[meta.tone](token)
    return (
        <Badge
            $color={tone.color}
            $background={tone.background}
            data-mcp-status={status}
            title={error}
        >
            {meta.glyph && <span aria-hidden="true">{meta.glyph} </span>}
            {t(meta.labelKey)}
        </Badge>
    )
}
