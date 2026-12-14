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

import { useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { feedbackQueue } from '@/core/feedback/feedback'
import type { NotificationPlacement } from '@/ui/base/layout/NotificationViewport'
import { ToastStack } from '@/ui/shadcn/toast-stack/toast-stack'

/** 登录与已登录路由共用的短反馈视口；不承载连接状态、会话通知或系统通知。 */
export function FeedbackViewport({ placement }: { placement?: NotificationPlacement } = {}) {
    const { t } = useTranslation()
    const items = useSyncExternalStore(feedbackQueue.subscribe, feedbackQueue.getSnapshot, feedbackQueue.getServerSnapshot)
    return (
        <ToastStack
            placement={placement}
            items={items}
            label={t('notification.feedbackRegion')}
            closeLabel={t('common.close')}
            typeLabels={{
                success: t('common.success'),
                error: t('common.error'),
                warning: t('notification.feedbackWarning'),
                info: t('notification.feedbackInfo'),
                loading: t('common.loading'),
            }}
            onDismiss={feedbackQueue.dismissItem}
            onAction={feedbackQueue.runAction}
        />
    )
}
