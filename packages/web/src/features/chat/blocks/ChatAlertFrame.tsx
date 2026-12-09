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

/** 聊天异常共用中性细描边；严重程度由图标和明确文案表达，不给整张卡着色。 */
export function ChatAlertFrame({ role, children }: { role: 'alert' | 'status'; children: ReactNode }) {
    const { token } = antTheme.useToken()
    return (
        <div role={role} style={{
            display: 'flex', flexDirection: 'column', gap: 6,
            minWidth: 0, padding: '10px 12px', margin: '6px 0',
            borderRadius: 'var(--radius-control-sm)',
            background: token.colorBgContainer,
            boxShadow: `inset 0 0 0 1px ${token.colorBorderSecondary}`,
        }}>
            {children}
        </div>
    )
}
