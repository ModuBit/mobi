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

import { useCallback, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { canPrewarmSession } from '@mobi/shared'
import type { MobiApi } from '@/core/data/api/client'
import type { Session } from '@/core/data/api/types'
import { captureAuthGeneration, isAuthGenerationCurrent, subscribeAuthGeneration } from '@/core/data/stores/authGeneration'

// 只记本页当前登录尝试过的会话：独立于详情缓存，刷新不保留。超限按最近尝试时间淘汰最早一条。
const MAX_ATTEMPTED_SESSIONS = 4096
const attemptedRounds = new Map<string, number | null>()
subscribeAuthGeneration(() => attemptedRounds.clear())

function rememberAttempt(sessionId: string, round: number | null) {
    attemptedRounds.delete(sessionId)
    attemptedRounds.set(sessionId, round)
    if (attemptedRounds.size > MAX_ATTEMPTED_SESSIONS) {
        const oldest = attemptedRounds.keys().next()
        if (!oldest.done) attemptedRounds.delete(oldest.value)
    }
}

/** 用户首次编辑时尽力预热；请求结果不改变草稿或会话状态。 */
export function useDraftPrewarm(
    sessionId: string,
    session: Session | null | undefined,
    prewarm: MobiApi['sessions']['prewarm'],
) {
    const authGeneration = useSyncExternalStore(subscribeAuthGeneration, captureAuthGeneration, captureAuthGeneration)
    const nextPrewarm = useRef<(() => void) | null>(null)
    const active = session?.active === true
    const eligible = session != null && canPrewarmSession(session)
    // 未挂载期间可能错过上线，但新的休眠时刻仍能区分下一轮。
    const round = session?.endedAt ?? null

    useLayoutEffect(() => {
        if (authGeneration === null) return
        // 只把已附着当作本轮结束的证据；加载态、归档和请求失败均不重置。
        if (active) {
            attemptedRounds.delete(sessionId)
            return
        }
        if (!eligible || attemptedRounds.get(sessionId) === round) return
        nextPrewarm.current = () => {
            // 只在兑现一次性闸时核对：旧编辑器可能还没退场，另一处也可能已登记本轮。
            if (!isAuthGenerationCurrent(authGeneration) || attemptedRounds.get(sessionId) === round) return
            rememberAttempt(sessionId, round)
            void prewarm(sessionId).catch(() => {
                // 预热失败不重试；显式发送仍沿用原有唤醒链路。
            })
        }
        return () => { nextPrewarm.current = null }
    }, [active, authGeneration, eligible, prewarm, round, sessionId])

    return useCallback(() => {
        const send = nextPrewarm.current
        if (!send) return
        nextPrewarm.current = null
        send()
    }, [])
}
