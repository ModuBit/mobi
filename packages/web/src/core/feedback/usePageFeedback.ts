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
import { subscribeAuthGeneration } from '@/core/data/stores/authGeneration'
import { capturePageFeedback, type FeedbackSender } from './feedback'

/** 页面回调闭包持有本次渲染所属的登录期，晚到结果不能借用新一代发布者。 */
export function usePageFeedback(): FeedbackSender {
    return useSyncExternalStore(subscribeAuthGeneration, capturePageFeedback, capturePageFeedback)
}
