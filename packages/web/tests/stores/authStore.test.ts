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

import { describe, expect, it, beforeEach } from 'vitest'
import { useAuthStore } from '@/core/data/stores/authStore'
import { capturePageFeedback, feedbackQueue } from '@/core/feedback/feedback'

describe('authStore（C-T3 删 token 后）', () => {
    beforeEach(() => {
        // 重置到未认证
        useAuthStore.getState().logout()
    })

    it('初始 authenticated 为 false 且无 token 字段', () => {
        const state = useAuthStore.getState()
        expect(state.authenticated).toBe(false)
        // token 字段已删除（C-T3 httpOnly cookie 闭环）
        expect(state).not.toHaveProperty('token')
    })

    it('setAuthenticated(true) 置 authenticated，不存 token', () => {
        useAuthStore.getState().setAuthenticated(true)
        const state = useAuthStore.getState()
        expect(state.authenticated).toBe(true)
        expect(state).not.toHaveProperty('token')
    })

    it('logout 置 authenticated=false', () => {
        useAuthStore.getState().setAuthenticated(true)
        useAuthStore.getState().logout()
        expect(useAuthStore.getState().authenticated).toBe(false)
    })

    it('旧发布者和旧视口不能更新或关闭新登录期的同 ID 提示', () => {
        const auth = useAuthStore.getState()
        auth.setAuthenticated(true)
        const origin = capturePageFeedback()
        origin.show({ id: 'same', type: 'loading', title: '旧操作' })
        const oldItem = feedbackQueue.getSnapshot()[0]!

        auth.logout()
        auth.setAuthenticated(true)
        capturePageFeedback().show({ id: 'same', type: 'success', title: '新操作' })
        origin.show({ id: 'same', type: 'error', title: '旧操作失败' })
        origin.dismiss('same')
        feedbackQueue.dismissItem(oldItem)

        expect(feedbackQueue.getSnapshot()).toMatchObject([{ id: 'same', title: '新操作' }])
        auth.logout()
    })

    it('logout 在没有 React 应用壳时也同步清空页面反馈', () => {
        const auth = useAuthStore.getState()
        auth.setAuthenticated(true)
        capturePageFeedback().success('旧页面反馈')
        expect(feedbackQueue.getSnapshot()).toHaveLength(1)
        auth.logout()
        expect(feedbackQueue.getSnapshot()).toHaveLength(0)
    })
})
