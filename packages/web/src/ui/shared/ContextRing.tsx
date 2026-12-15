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
import { theme } from 'antd'
import { keyframes } from '@emotion/react'
import styled from '@emotion/styled'
import { useTranslation } from 'react-i18next'
import type { ContextUsage } from '@mobi/shared'
import { CONTEXT_RING_TONES, type ContextRingTone } from '@/core/config/theme/tokens'
import { formatTokens } from '@/core/lib/formatTokens'
import { useIsMobile } from '@/core/data/hooks/useMediaQuery'
import { ContextBreakdown } from '@/ui/shared/ContextBreakdown'
import { Popover } from '@/ui/base/interactive/popover/Popover'
import { AppTooltip } from '@/ui/base/interactive/AppTooltip'
import { Button } from '@/ui/base/interactive/button/Button'

const pulse = keyframes`0%,100%{opacity:1}50%{opacity:0.35}`
export type RingTone = ContextRingTone

function clampPct(value: number): number {
    return Math.max(0, Math.min(100, Math.round(value)))
}

/** 自动压缩触发点未知时回落到窗口；超过窗口时窗口才是先撞到的限制。 */
export function resolveRingLimit(usage: Pick<ContextUsage, 'maxTokens' | 'autoCompactAtTokens'>): number {
    const threshold = usage.autoCompactAtTokens
    return threshold !== undefined && threshold > 0 ? Math.min(threshold, usage.maxTokens) : usage.maxTokens
}

/** 弧长和数字沿用窗口占比；颜色按有效上限分档，避免压缩阈值低于窗口时从不示警。 */
export function resolveRingTone(
    usage: Pick<ContextUsage, 'totalTokens' | 'maxTokens' | 'percentage' | 'autoCompactAtTokens'>,
): { pct: number; tone: RingTone; limitUsage: number } {
    const pct = clampPct(Number.isFinite(usage.percentage) ? usage.percentage : 0)
    const limit = resolveRingLimit(usage)
    const limitUsage = limit > 0 ? (usage.totalTokens / limit) * 100 : 0
    const band = clampPct(limitUsage)
    const tone: RingTone = band >= 85 ? 'danger' : band >= 70 ? 'warn' : band >= 50 ? 'notice' : 'idle'
    return { pct, tone, limitUsage }
}

const R = 10
const CIRC = 2 * Math.PI * R
const TICK_R_INNER = 7.5
const TICK_R_OUTER = 12.5

/** 阈值缺省或不在窗口内时不画刻度。位置从顶部起顺时针。 */
function compactTick(maxTokens: number, autoCompactAtTokens?: number) {
    if (autoCompactAtTokens === undefined || maxTokens <= 0) return null
    const ratio = autoCompactAtTokens / maxTokens
    if (!Number.isFinite(ratio) || ratio <= 0 || ratio >= 1) return null
    const theta = ratio * 2 * Math.PI
    const sin = Math.sin(theta), cos = Math.cos(theta)
    return {
        x1: 12 + TICK_R_INNER * sin, y1: 12 - TICK_R_INNER * cos,
        x2: 12 + TICK_R_OUTER * sin, y2: 12 - TICK_R_OUTER * cos,
    }
}

interface ContextUsageProps {
    usage: ContextUsage
    /** 压缩入口独立于颜色分档，达到有效上限的 60% 且有处理器才展示。 */
    onCompact?: () => void
    compactDisabled?: boolean
}

const COMPACT_SHOW_MIN = 60

const RingTrigger = styled.button`
    display: inline-flex;
    padding: 0;
    border: 0;
    background: none;
    border-radius: var(--radius-pill);
    cursor: pointer;

    &:focus-visible {
        outline: 2px solid var(--ring);
        outline-offset: 2px;
    }
`

const RingGraphic = styled.svg`
    display: block;
    flex: none;
    @media (prefers-reduced-motion: no-preference) {
        &[data-tone='danger'] { animation: ${pulse} 1.3s ease-in-out infinite; }
    }
`

/** 圆环只是视觉指示；焦点、名称和操作由所属按钮提供。 */
export function ContextRingGraphic({ usage, size }: { usage: ContextUsage; size: number }) {
    const { token } = theme.useToken()
    const { pct, tone } = resolveRingTone(usage)
    const tick = compactTick(usage.maxTokens, usage.autoCompactAtTokens)
    return (
        <RingGraphic
            aria-hidden="true"
            data-tone={tone}
            width={size}
            height={size}
            viewBox="0 0 24 24"
        >
            <circle cx="12" cy="12" r={R} fill="none" stroke={token.colorBorderSecondary} strokeWidth="2.5" />
            <circle
                cx="12" cy="12" r={R} fill="none" stroke={CONTEXT_RING_TONES[tone]} strokeWidth="2.5"
                strokeLinecap="round" strokeDasharray={CIRC} strokeDashoffset={CIRC * (1 - pct / 100)}
                transform="rotate(-90 12 12)"
            />
            {tick && (
                <line x1={tick.x1} y1={tick.y1} x2={tick.x2} y2={tick.y2}
                    stroke={token.colorTextTertiary} strokeWidth="1.4" strokeLinecap="round" />
            )}
        </RingGraphic>
    )
}

function usageSummary(usage: ContextUsage, pct: number) {
    return `${formatTokens(usage.totalTokens)} / ${formatTokens(usage.maxTokens)} (${pct}%)`
}

const UsageLayout = styled.div`
    font-family: var(--font-mono);
    font-size: 12px;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 4px;
`

const UsageRow = styled.div`
    display: flex;
    justify-content: space-between;
    gap: 16px;
    & > :last-child { font-variant-numeric: tabular-nums; text-align: end; }
`

const CompactButton = styled(Button)`
    @media (pointer: coarse) { min-height: 44px; }
`

/** 明细与压缩资格单源；弹层和滚动由调用方提供。 */
export function ContextUsageDetails({ usage, onCompact, compactDisabled }: ContextUsageProps) {
    const { t } = useTranslation()
    const { token } = theme.useToken()
    const { pct, limitUsage } = resolveRingTone(usage)
    const rows: [string, string][] = [
        ['used', usageSummary(usage, pct)],
        ['remaining', formatTokens(Math.max(0, usage.maxTokens - usage.totalTokens))],
    ]
    if (usage.modelContextTokens != null && usage.modelContextTokens !== usage.maxTokens) {
        rows.push(['modelLimit', formatTokens(usage.modelContextTokens)])
    }
    if (usage.autoCompactAtTokens != null) rows.push(['autoCompact', formatTokens(usage.autoCompactAtTokens)])

    return (
        <UsageLayout>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 2 }}>
                <span style={{ fontWeight: 600 }}>{t('session.contextUsage.title')}</span>
                {onCompact && Math.round(limitUsage) >= COMPACT_SHOW_MIN && (
                    <CompactButton variant="ghost" size="sm" disabled={compactDisabled} onClick={onCompact}>
                        {t('session.contextUsage.compact')}
                    </CompactButton>
                )}
            </div>
            {rows.map(([key, value]) => (
                <UsageRow key={key}>
                    <span style={{ color: token.colorTextTertiary }}>{t(`session.contextUsage.${key}`)}</span>
                    <span>{value}</span>
                </UsageRow>
            ))}
            <ContextBreakdown usage={usage} />
        </UsageLayout>
    )
}

interface ContextRingProps extends ContextUsageProps {
    size?: number
    placement?: 'top' | 'bottomRight' | 'bottom'
}

/** 独立用量入口：悬停查看概要，点击查看详情。 */
export function ContextRing({ usage, size = 20, placement = 'top', onCompact, compactDisabled }: ContextRingProps) {
    const { t } = useTranslation()
    const isMobile = useIsMobile()
    const [popoverOpen, setPopoverOpen] = useState(false)
    const { pct } = resolveRingTone(usage)
    const tooltipTitle = isMobile || popoverOpen ? undefined : usageSummary(usage, pct)

    return (
        <AppTooltip title={tooltipTitle} placement="top" mouseEnterDelay={0.15}>
            <Popover
                trigger="click"
                side={placement === 'top' ? 'top' : 'bottom'}
                align={placement === 'bottomRight' ? 'end' : 'center'}
                open={popoverOpen}
                onOpenChange={setPopoverOpen}
                panelStyle={{ width: 'min(300px, calc(100vw - 32px))' }}
                content={(
                    <div className="hide-scrollbar" style={{ padding: '4px 2px', maxHeight: 'min(420px, 65dvh)', overflowY: 'auto' }}>
                        <ContextUsageDetails usage={usage} compactDisabled={compactDisabled} onCompact={onCompact && (() => {
                            setPopoverOpen(false)
                            onCompact()
                        })} />
                    </div>
                )}
            >
                <RingTrigger type="button" aria-label={`${t('session.contextUsage.title')} · ${pct}%`}>
                    <ContextRingGraphic usage={usage} size={size} />
                </RingTrigger>
            </Popover>
        </AppTooltip>
    )
}
