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
import { theme } from 'antd'

const HintWrapper = styled.div<{ $visible: boolean }>`
    overflow: hidden;
    max-height: ${({ $visible }) => ($visible ? '60px' : '0')};
    opacity: ${({ $visible }) => ($visible ? 1 : 0)};
    /* 垂直衬只给顶部 12px（对齐 COMPOSER_CARD_HEADER_INSET 的卡顶基准——曾只有 6px，
       描述文字顶在圆弧上）；底部留白归输入区的 12px 顶衬独供（曾 6+12 叠出 18px 隔缝，
       与卡顶 6px 一小一大撞在一起，即「hint 行与正文忽远忽近」的根因）。
       白卡内组间距由此统一为单一节奏 12px，见 composerSurface.styles。 */
    padding-top: ${({ $visible }) => ($visible ? '12px' : '0')};
    padding-bottom: ${({ $visible }) => ($visible ? '0' : '0')};
    transition: max-height 0.2s ease, opacity 0.2s ease, padding 0.2s ease;
`

interface CommandHintBarProps {
    /** 是否可见 */
    visible: boolean
    /** 参数提示文本（如 <message>） */
    hint?: string
    /** 命令描述 */
    description?: string
}

/**
 * Slash Command 参数提示条
 * 在 Sender header 区域展示选中命令的参数提示和描述
 * 始终挂载，通过 visible 控制展开/收起动画
 */
export function CommandHintBar({ visible, hint, description }: CommandHintBarProps) {
    const { token } = theme.useToken()

    return (
        <HintWrapper $visible={visible} style={{
            // 与头部其他内容行同轨：COMPOSER_CARD_HEADER_INSET 的侧向
            // var(--composer-rail)（桌面 20px / 移动端 16px，见 composerSurface.styles）
            paddingLeft: 'var(--composer-rail, 20px)',
            paddingRight: 'var(--composer-rail, 20px)',
            fontSize: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
        }}>
            {hint && (
                <span style={{
                    color: token.colorTextSecondary,
                    fontFamily: 'monospace',
                }}>
                    {hint}
                </span>
            )}
            {description && (
                <span style={{ color: token.colorTextTertiary }}>
                    {description}
                </span>
            )}
        </HintWrapper>
    )
}
