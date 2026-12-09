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
import styled from '@emotion/styled'
import { CloudOff } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/ui/base/interactive/button/Button'

/**
 * 「消息加载失败」的两种呈现，共用同一组文案。
 *
 * 首页拉取失败、而窗口里还没有服务端内容时（useMessages.latestLoadFailed），页面原本的空态是
 * 欢迎语——看着像新对话；若其间到了实时行，则像「只有几条消息」。两种都在误导：其实是历史
 * 没加载出来。所以窗口为空时用整屏失败态取代欢迎语，已有实时行时在列表顶部浮一条提示，
 * 两者都带重试入口。补拉轮次在后台自动重试（见 messageWindowStore 的退避与慢速续试），
 * 成功后 latestLoadFailed 撤下，这两块随之消失。
 */

const FullState = styled.div`
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 12px;
    height: 100%;
    padding: 0 16px;
    text-align: center;
    user-select: none;
`

const Icon = styled(CloudOff)`
    color: var(--mobi-ink-tertiary);
`

const Title = styled.div`
    font-size: 20px;
    font-weight: 600;
    opacity: 0.85;
    color: var(--mobi-ink);
`

const Desc = styled.div`
    font-size: 14px;
    color: var(--mobi-ink-tertiary);
`

interface ChatLoadFailedProps {
    /** 重试进行中（窗口为空时即 store 的 isLoading） */
    retrying: boolean
    onRetry: () => void
}

/** 整屏失败态：窗口为空时取代欢迎语 */
export function ChatLoadFailed({ retrying, onRetry }: ChatLoadFailedProps) {
    const { t } = useTranslation()
    return (
        <FullState role="alert">
            <Icon size={44} strokeWidth={1.5} />
            <Title>{t('chat.loadFailed.title')}</Title>
            <Desc>{t('chat.loadFailed.desc')}</Desc>
            <Button variant="primary" loading={retrying} onClick={onRetry}>
                {t('common.retry')}
            </Button>
        </FullState>
    )
}

const Notice = styled.div`
    position: absolute;
    top: 8px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 10;
    display: flex;
    align-items: center;
    gap: 8px;
    max-width: calc(100% - 24px);
    padding: 4px 4px 4px 12px;
    border-radius: var(--radius-pill);
    background: var(--ant-color-bg-elevated);
    border: 1px solid var(--ant-color-border);
    box-shadow: var(--ant-box-shadow-secondary);
    color: var(--mobi-ink);
    font-size: 13px;
    white-space: nowrap;
`

interface ChatLoadFailedNoticeProps {
    /** 返回的 promise 落定即重试结束（成功 / 失败皆然） */
    onRetry: () => Promise<void>
}

/** 顶部提示条：窗口里已有实时行，列表照常可用，这里给出重试入口 */
export function ChatLoadFailedNotice({ onRetry }: ChatLoadFailedNoticeProps) {
    const { t } = useTranslation()
    // 手动重试的在途态只能由这次点击自己记：窗口非空时 store 不翻 isLoading
    const [retrying, setRetrying] = useState(false)
    const retry = async () => {
        setRetrying(true)
        try {
            await onRetry()
        } finally {
            setRetrying(false)
        }
    }
    return (
        <Notice role="status">
            <CloudOff size={14} strokeWidth={1.75} style={{ color: 'var(--mobi-ink-tertiary)', flexShrink: 0 }} />
            <span>{t('chat.loadFailed.title')}</span>
            <Button variant="ghost" size="sm" loading={retrying} onClick={() => { void retry() }}>
                {t('common.retry')}
            </Button>
        </Notice>
    )
}
