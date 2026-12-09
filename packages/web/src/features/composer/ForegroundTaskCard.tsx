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

import { theme } from 'antd'
import { PixelAvatar } from '@/ui/pixel-avatar/PixelAvatar'
import { agentCardBg } from '@/ui/base/display/agentPalette'
import { useUiStore, resolveTheme } from '@/core/data/stores/uiStore'
import { useTranslation } from 'react-i18next'
import { Terminal } from 'lucide-react'
import type { ReactNode } from 'react'

/**
 * 运行中任务面板的前台卡片。Agent 保留头像，Bash 使用 Shell 图标；
 * 等待确认与执行中仍可共用卡片，只有得到原生运行确认后才会出现转后台操作。
 */
export function ForegroundTaskCard({ name, seed, onClick, toolName, action }: {
    name: string
    /** 头像与 testid 的种子（toolUseId，跨渲染稳定） */
    seed: string
    onClick?: () => void
    toolName?: 'Bash' | 'Agent'
    action?: ReactNode
}) {
    const { t } = useTranslation()
    const { token } = theme.useToken()
    const isDark = useUiStore((s) => resolveTheme(s.theme, s.systemIsDark) === 'dark')

    return (
        <div
            data-testid={`agent-card-${seed}`}
            onClick={onClick}
            style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                width: 'var(--agent-card-width, 200px)',
                height: 40,
                padding: '4px 8px',
                borderRadius: 'var(--radius-control-sm)',
                cursor: onClick ? 'pointer' : 'default',
                border: 'none',
                background: agentCardBg(name, isDark),
                transition: 'opacity 0.3s',
                boxSizing: 'border-box',
            }}
        >
            <div style={{ flexShrink: 0, lineHeight: 0 }}>
                {toolName === 'Bash' ? (
                    <span style={{ width: 24, height: 24, display: 'grid', placeItems: 'center', color: token.colorTextSecondary }}>
                        <Terminal size={16} aria-hidden="true" />
                    </span>
                ) : <PixelAvatar name={seed} status="outputting" size={24} />}
            </div>
            <div style={{
                flex: 1,
                minWidth: 0,
                overflow: 'hidden',
                display: 'flex',
                flexDirection: 'column',
                gap: 1,
            }}>
                <div style={{
                    fontSize: 11,
                    color: token.colorTextSecondary,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    lineHeight: '1.3',
                }}>
                    {name}
                </div>
                <div style={{
                    fontSize: 9,
                    color: token.colorTextQuaternary,
                    fontFamily: 'var(--font-mono)',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    lineHeight: '1.3',
                }}>
                    {t('chat.runningTasks.agentRunning', 'running')}
                </div>
            </div>
            {action}
        </div>
    )
}
