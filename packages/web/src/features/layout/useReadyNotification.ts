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

import { useCallback } from 'react'
import { App } from 'antd'
import { useNavigate } from '@tanstack/react-router'
import type { ReadyNotification } from '@/core/providers/SSEProvider'
import { useMenuNavigate } from './useMenuNavigate'

/** 普通完成提醒不打断播报，独立成组以避开头部与审批提示。 */
export function useReadyNotification() {
    const { notification } = App.useApp()
    const navigate = useNavigate()
    const navigateAfterMenu = useMenuNavigate()

    return useCallback(({ key, title, body, url }: ReadyNotification) => {
        notification.info({
            key,
            title,
            description: body,
            duration: 6,
            role: 'status',
            className: 'mobi-ready-notice',
            // 双端都用底部组，审批固定在顶部组；不能只挪动同一个栈的外观。
            placement: 'bottom',
            // 只在实际跳转时撤下提醒；重开菜单取消交接后，用户仍可再点。
            onClick: () => navigateAfterMenu(() => {
                notification.destroy(key)
                void navigate({ to: url })
            }),
        })
    }, [navigate, navigateAfterMenu, notification])
}
