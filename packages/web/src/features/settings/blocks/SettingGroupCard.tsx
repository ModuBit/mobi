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

import type { ReactNode } from 'react'
import { theme as antTheme } from 'antd'
import { css } from '@emotion/react'
import styled from '@emotion/styled'

const { useToken } = antTheme
type Token = ReturnType<typeof useToken>['token']

const Card = styled.div<{ $token: Token; $navigation: boolean }>`
    ${p => p.$navigation ? css`
        display: grid;
        gap: 3px;
        /* 入口是成组的独立点击目标，内角克制，组首和组尾才用外角。 */
        & > *:first-child {
            border-start-start-radius: ${p.$token.borderRadiusLG}px;
            border-start-end-radius: ${p.$token.borderRadiusLG}px;
        }
        & > *:last-child {
            border-end-start-radius: ${p.$token.borderRadiusLG}px;
            border-end-end-radius: ${p.$token.borderRadiusLG}px;
        }
    ` : css`
        background: ${p.$token.colorBgContainer};
        border: 1px solid ${p.$token.colorBorderSecondary};
        border-radius: ${p.$token.borderRadiusLG}px;

        & > * + * { border-top: 1px solid ${p.$token.colorBorderSecondary}; }
        /* CardHint 是注脚，不参与表单行的分隔线。 */
        & > [data-hint], & > [data-hint] + * { border-top: none; }

        /* 不裁切容器：行内可能有非 portal 的 Combobox 建议。 */
        & > *:first-child {
            border-top-left-radius: ${p.$token.borderRadiusLG}px;
            border-top-right-radius: ${p.$token.borderRadiusLG}px;
        }
        & > *:last-child {
            border-bottom-left-radius: ${p.$token.borderRadiusLG}px;
            border-bottom-right-radius: ${p.$token.borderRadiusLG}px;
        }
    `}
`

const GroupTitle = styled.div<{ $token: Token }>`
    padding: 0 4px 6px;
    font-size: 12.5px;
    font-weight: 500;
    color: ${p => p.$token.colorTextSecondary};
`

export interface SettingGroupCardProps {
    /** 组标签（卡外灰字小节标题，ChatGPT「常规 / 昵称」式）；缺省不渲染标签节点 */
    title?: ReactNode
    /** navigation 用于设置入口，不改变子页表单行的无缝布局。 */
    layout?: 'form' | 'navigation'
    /** 设置行（SettingRow）列表。 */
    children: ReactNode
}

/** 表单组保留分隔线，入口组通过间距与角行轮廓表达分组。 */
export function SettingGroupCard({ title, children, layout = 'form' }: SettingGroupCardProps) {
    const { token } = useToken()
    return (
        <div>
            {title !== undefined && <GroupTitle $token={token}>{title}</GroupTitle>}
            <Card $token={token} $navigation={layout === 'navigation'}>{children}</Card>
        </div>
    )
}
