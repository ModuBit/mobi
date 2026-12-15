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

import styled from '@emotion/styled'
import { Lightbulb, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'

const SuggestionRail = styled.div`
    max-height: 48px;
    overflow: hidden;
    opacity: 1;
    transition: max-height var(--duration-standard) var(--ease-enter), opacity var(--duration-fast) var(--ease-enter);

    &[inert] { max-height: 0; opacity: 0; }
    @media (prefers-reduced-motion: reduce) { transition: none; }
`

const SuggestionRow = styled.div`
    display: flex;
    align-items: stretch;
    min-height: 44px;
    margin-block-end: 4px;
    border-radius: var(--radius-control);
    background: var(--surface-muted);
    color: var(--text-muted);
    font-size: var(--text-sm);

    & button {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 0 10px;
        border: 0;
        border-radius: inherit;
        background: none;
        color: inherit;
        font: inherit;
        cursor: pointer;
    }
    & button:active { background: var(--ant-color-fill-secondary); color: var(--foreground); }
    & button:focus-visible { outline: 2px solid var(--ring); outline-offset: -2px; }
    & svg { flex: none; }
    & button:first-of-type { flex: 1; min-width: 0; text-align: start; color: var(--foreground); }
    & button:last-of-type { flex: none; width: 44px; justify-content: center; }
    & span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
`

interface SuggestionChipProps {
    text: string
    /** 视觉隐藏（用户输入时）：保持挂载，靠 CSS 过渡丝滑收起，store 不清 */
    hidden?: boolean
    onAccept: () => void
    onDismiss: () => void
}

/** 手机输入卡上方的建议条：点击回填，单独关闭；用户输入时隐藏，清空草稿后可恢复。 */
export function SuggestionChip({ text, hidden, onAccept, onDismiss }: SuggestionChipProps) {
    const { t } = useTranslation()
    return (
        <SuggestionRail inert={hidden || undefined} aria-hidden={hidden || undefined}>
            <SuggestionRow>
                <button type="button" onClick={onAccept}>
                    <Lightbulb size={15} aria-hidden="true" />
                    <span>{text}</span>
                </button>
                <button type="button" aria-label={t('common.close')} onClick={onDismiss}>
                    <X size={15} aria-hidden="true" />
                </button>
            </SuggestionRow>
        </SuggestionRail>
    )
}
