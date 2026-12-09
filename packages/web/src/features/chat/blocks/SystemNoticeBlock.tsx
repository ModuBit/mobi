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

import { Fragment, memo } from 'react'
import { theme as antTheme } from 'antd'
import { CircleAlert, Info } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { translateMessage } from '@/core/config/i18n/translate'
import type { SystemNoticeBlock as SystemNoticeBlockType } from '@/domain/chat'
import { ChatAlertFrame } from './ChatAlertFrame'

/** 只渲染通用文案和样式；不识别原生通知类型。 */
export const SystemNoticeBlock = memo(function SystemNoticeBlock({ block }: { block: SystemNoticeBlockType }) {
    const { token } = antTheme.useToken()
    const { t } = useTranslation()

    const description = (
        <div style={{ minWidth: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 12, lineHeight: '18px', color: token.colorTextSecondary }}>
            {block.lines.map((line, row) => (
                <div key={row}>
                    {line.map((part, column) => (
                        <Fragment key={column}>
                            {typeof part === 'string' ? part : 'code' in part
                                ? <code style={{ fontFamily: 'var(--font-mono)' }}>{part.code}</code>
                                : translateMessage(t, part)}
                        </Fragment>
                    ))}
                </div>
            ))}
        </div>
    )

    if (block.tone === 'blocked') {
        return (
            <ChatAlertFrame role="alert">
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 600, color: token.colorText }}>
                    <CircleAlert size={14} aria-hidden style={{ color: token.colorError, flexShrink: 0 }} />
                    {t('chat.systemNotice.executionStopped')}
                </div>
                {description}
            </ChatAlertFrame>
        )
    }

    return (
        <div style={{ display: 'flex', gap: 6, margin: '4px 0' }}>
            <Info size={14} aria-hidden style={{ color: token.colorTextSecondary, flexShrink: 0, marginTop: 2 }} />
            {description}
        </div>
    )
})
