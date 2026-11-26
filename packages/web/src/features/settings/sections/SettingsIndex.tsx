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
import { theme as antTheme } from 'antd'
import { SearchField } from '@/ui/base/interactive/search-field/SearchField'
import { useTranslation } from 'react-i18next'
import { useNavigate } from '@tanstack/react-router'
import styled from '@emotion/styled'
import { searchSettingsItems, searchSettingsSectionGroups } from './registry'
import { useSettingsDestination } from '@/features/settings/blocks/settingsDestination'
import { WebToolsStatusBadge } from './WebToolsStatusBadge'
import { SettingGroupCard } from '@/features/settings/blocks/SettingGroupCard'
import { SettingRow } from '@/features/settings/blocks/SettingRow'

const { useToken } = antTheme
type Token = ReturnType<typeof useToken>['token']

/** 底部悬浮搜索需避让的净空：搜索框高度 + 间距 + safe-area */
const FLOATING_SEARCH_CLEARANCE = 76

const Wrap = styled.div`
    display: flex;
    flex-direction: column;
    gap: 18px;
    /* 底部净空 = 悬浮搜索框 + safe-area（搜索框 fixed 不占流） */
    padding-bottom: calc(${FLOATING_SEARCH_CLEARANCE}px + env(safe-area-inset-bottom));
`

const GroupList = styled.div`
    display: flex;
    flex-direction: column;
    gap: 18px;
`

const EmptyHint = styled.div<{ $token: Token }>`
    padding: 12px 4px;
    font-size: 13px;
    color: ${p => p.$token.colorTextTertiary};
`

/** 底部悬浮搜索（ChatGPT 移动端设置首页形态）：胶囊浮在视口底部，视觉（边/底/圆角）归 SearchField。
 * 不用 styled $token 透传：emotion 对组件目标不剥 $ 前缀，$token 会经 SearchField 的 {...props}
 * 泄到 <input> DOM（Invalid attribute name）——主题相关值经 style prop 传（阴影） */
const FloatingSearch = styled(SearchField)`
    position: fixed;
    left: 50%;
    transform: translateX(-50%);
    /* 键盘腾出（overlay 模式，Android）：键盘浮在内容上，fixed 悬浮框自行抬到键盘上沿——
       --kb-inset 由 useKeyboardViewport 写 <html>，动画走 --kb-anim 与全站腾出同步；
       无键盘时 0px 原位。iOS vv 模式变量恒缺省，回落视口收缩路径 */
    bottom: calc(max(12px, calc(env(safe-area-inset-bottom, 0px) + 8px)) + var(--kb-inset, 0px));
    transition: bottom var(--kb-anim, 0ms);
    width: min(420px, calc(100% - 24px));
    z-index: 10;

    /* 胶囊形态：经 --search-field-radius 声明意图（SearchField 公开 seam），
       不 reach-in 组件内部 DOM 结构 */
    --search-field-radius: var(--radius-pill);
`

/**
 * /settings index（mobile 专属）：PC 由路由 beforeLoad「记住上次分区」重定向，落不到这里。
 * 分组入口保留既有次序，用形状与留白区分层级；底部搜索依旧悬浮在触屏可达区域。
 * 入口 = registry 分组视图；声明了 badge 的分区行右侧显示实时状态徽标。
 */
export function SettingsIndex() {
    const { token } = useToken()
    const { t } = useTranslation()
    const navigate = useNavigate()
    const destination = useSettingsDestination()
    const draft = destination?.draft
    const [keyword, setKeyword] = useState(() => draft?.current ?? '')
    const changeKeyword = (value: string) => {
        if (draft) draft.current = value
        setKeyword(value)
    }

    const groups = searchSettingsSectionGroups(keyword, t)
    const items = searchSettingsItems(keyword, t)

    return (
        <Wrap>
            <GroupList>
                {items.length > 0 && (
                    <SettingGroupCard title={t('settings.itemSearch.title')} layout="navigation">
                        {items.map(({ section, title, target }) => (
                            <SettingRow key={target} label={title} description={t(section.titleKey)} icon={section.icon}
                                variant="navigate" appearance="entry"
                                onClick={() => destination?.openItem(section.id, target)} />
                        ))}
                    </SettingGroupCard>
                )}
                {groups.map((group) => (
                    <SettingGroupCard key={group.id} title={t(group.titleKey)} layout="navigation">
                        {group.sections.map((s) => {
                            // 搜索结果不人为强调某一分区；仅总览首入口保留说明和更大的动作区。
                            const featured = !keyword.trim() && s.id === 'notifications'
                            return (
                                <SettingRow
                                    key={s.id}
                                    label={t(s.titleKey)}
                                    description={featured ? t(s.descKey) : undefined}
                                    icon={s.icon}
                                    variant="navigate"
                                    appearance={featured ? 'featured' : 'entry'}
                                    value={s.badge === 'web-tools-status' ? <WebToolsStatusBadge /> : undefined}
                                    onClick={() => {
                                        void navigate({ to: `/settings/${s.id}` })
                                    }}
                                />
                            )
                        })}
                    </SettingGroupCard>
                ))}
                {groups.length === 0 && items.length === 0 && <EmptyHint $token={token} role="status">{t('settings.searchEmpty')}</EmptyHint>}
            </GroupList>
            <FloatingSearch
                style={{ boxShadow: `0 4px 16px ${token.colorBgMask}` }}
                value={keyword}
                onValueChange={changeKeyword}
                placeholder={t('settings.search')}
                aria-label={t('settings.search')}
            />
        </Wrap>
    )
}
