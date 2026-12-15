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

import { useCallback, useEffect, useRef, useState } from 'react'
import { isLifecycleAhead, isObject, unwrapRoleWrappedRecordEnvelope } from '@mobi/shared'
import type { DecryptedMessage } from '@/core/data/api/types'
import { useSendMessage } from '@/core/data/hooks/mutations/useSendMessage'
import { getMessageWindowState, isMessageWithdrawn, removeOptimisticMessage, subscribeMessageWindow } from '@/core/data/stores/messageWindowStore'
import { makeClientSideId } from '@/core/lib/messages'
import { emptySegments } from '@/domain/chat/composerSegments'
import { COMPACT_COMMAND } from '@/domain/chat/presentation'

function manualCompactCompleted(message: DecryptedMessage): boolean {
    const envelope = unwrapRoleWrappedRecordEnvelope(message.content)
    const content = envelope?.content
    return envelope?.role === 'agent' && isObject(content) && content.type === 'event'
        && isObject(content.data) && content.data.type === 'compact-completed'
}

/** 一个会话页内的两个用量入口共用提交闸，切换断点和重开浮层都不会重置。 */
export function useCompactAction(sessionId: string, running: boolean) {
    const { mutateAsync } = useSendMessage(sessionId, running)
    const pending = useRef<{ sessionId: string; unsubscribe: () => void } | null>(null)
    const [pendingSessionId, setPendingSessionId] = useState<string | null>(null)

    useEffect(() => () => {
        if (pending.current?.sessionId === sessionId) {
            pending.current.unsubscribe()
            pending.current = null
            setPendingSessionId(null)
        }
    }, [sessionId])

    const onCompact = useCallback(() => {
        if (running || pending.current?.sessionId === sessionId) return
        const localId = makeClientSideId('local')
        const submission = { sessionId, unsubscribe: () => {} }
        pending.current = submission
        setPendingSessionId(sessionId)

        const release = () => {
            if (pending.current !== submission) return
            submission.unsubscribe()
            pending.current = null
            setPendingSessionId(null)
        }
        const readSubmitted = () => getMessageWindowState(sessionId).messages.find(message => message.localId === localId)
        const checkCompletion = () => {
            const submitted = readSubmitted()
            if (isMessageWithdrawn(sessionId, localId) || isLifecycleAhead('processing', submitted?.lifecycle)) {
                release()
                return
            }
            // 只接本次发送之后的手动压缩终态；历史回填、乐观发送和 HTTP 受理不算完成。
            const acceptedSeq = submitted?.seq
            if (acceptedSeq != null && getMessageWindowState(sessionId).messages.some(message =>
                message.seq != null && message.seq > acceptedSeq && manualCompactCompleted(message)
            )) release()
        }
        const watchCompletion = () => {
            if (pending.current !== submission) return
            // HTTP 回执跟 SSE 可能前后任一方向到达。先订阅，再对已收到的帧立即对账。
            submission.unsubscribe = subscribeMessageWindow(sessionId, checkCompletion)
            checkCompletion()
        }
        void mutateAsync({ ...emptySegments(), text: COMPACT_COMMAND }, { localId }).then(watchCompletion, () => {
            // HTTP 断开不等于服务端未受理。若真实回显已到，继续等待终态；只撤乐观行。
            const submitted = readSubmitted()
            if (submitted?.seq != null) {
                watchCompletion()
                return
            }
            if (submitted) removeOptimisticMessage(sessionId, localId)
            release()
        })
    }, [mutateAsync, running, sessionId])

    return { onCompact, compactDisabled: running || pendingSessionId === sessionId }
}
