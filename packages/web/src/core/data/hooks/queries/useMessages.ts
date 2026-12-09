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

import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { useMobiApi } from '@/core/data/api/client'
import type { DecryptedMessage } from '@/core/data/api/types'
import {
    fetchLatestMessages,
    fetchOlderMessages,
    getMessageWindowState,
    subscribeMessageWindow,
    isMessageGapPending,
    isSubscriptionConfirmed,
    syncRenderedMessageGaps,
    EMPTY_STATE,
} from '@/core/data/stores/messageWindowStore'

/**
 * 获取会话消息列表（自管 store，替代 useInfiniteQuery）
 *
 * 数据源从 react-query 切换到 messageWindowStore（useSyncExternalStore），
 * SSE 增量直接写 store，hook 自动重选，无需 invalidate 缓存。
 *
 * @param sessionId 会话 id
 * @param select 可选投影（如排队子集 / 是否存在布尔）。
 *   注意：与 react-query 的结构化共享不同，select 每次 render 产生新引用，
 *   订阅方可能因此多渲染——已知 trade-off，后续按需优化。
 *   useSyncExternalStore 的 getSnapshot 返回 state 对象（稳定引用），
 *   select 在 hook body 算，不在 getSnapshot 里，不会触发无限循环。
 */
export function useMessages<T = DecryptedMessage[]>(
    sessionId: string | null,
    select?: (messages: DecryptedMessage[]) => T,
) {
    const api = useMobiApi()
    const state = useSyncExternalStore(
        useCallback(l => sessionId ? subscribeMessageWindow(sessionId, l) : () => {}, [sessionId]),
        useCallback(() => sessionId ? getMessageWindowState(sessionId) : EMPTY_STATE, [sessionId]),
        () => EMPTY_STATE,
    )

    useEffect(() => {
        if (!api || !sessionId) return
        // 防多消费方重复触发 fetchLatest：ChatContainer + ComposerInfoPanel 都用 useMessages，
        // 每个 hook 实例都会跑本 effect。hasFetchedLatest（store 级共享标记）挡住已完成的
        // 首拉，isLoading 挡住在途首拉，clearMessageWindow 时重置。失败同样置
        // hasFetchedLatest=true（见 store），避免空会话下反复重试成请求风暴。
        const state = getMessageWindowState(sessionId)
        if (state.hasFetchedLatest || state.isLoading) return
        void fetchLatestMessages(api, sessionId)
    }, [api, sessionId])

    useEffect(() => {
        if (!api || !sessionId) return
        // 窗口建立后连接断过、缺口至今未补（断连时不在场，没轮到补拉；窗口离开会话页
        // 不清，回来不会首拉）→ 回到会话页补上。订阅尚未确认时不发：等确认事件统一补
        //（订阅登记前拉的快照，盖不住登记时刻前后的行）
        if (isMessageGapPending(sessionId) && isSubscriptionConfirmed()) syncRenderedMessageGaps(api)
    }, [api, sessionId])

    const messages = state.messages
    const projected = select ? select(messages) : (messages as unknown as T)
    return {
        data: projected,
        messages,
        /** 最近一次实时入库时刻（含 snapshot delta 帧）；null = 本次载入后尚无实时事件 */
        lastActivityAt: state.lastActivityAt,
        hasNextPage: state.hasMore,
        oldestSeq: state.oldestSeq,
        isLoading: state.isLoading,
        /**
         * 首页历史是否已拉取完成（含失败）——false 表示历史仍在路上，会话列表区
         * 应显示加载占位。不能用 isLoading 代替：SSE 快照先于首拉入库时
         * isLoading 恒 false（isLoading 语义 = 「首拉且 store 为空」），加载态会凭空消失。
         */
        hasFetchedLatest: state.hasFetchedLatest,
        /**
         * 首页拉取失败且窗口还没有服务端内容——页面看着像新对话 / 只有几条消息，其实是历史没到，
         * 应显示失败提示而不是欢迎态（见 MessageWindowState.latestLoadFailed）
         */
        latestLoadFailed: state.latestLoadFailed,
        isFetchingNextPage: state.isLoadingMore,
        fetchNextPage: useCallback((signal?: AbortSignal) => api && sessionId ? fetchOlderMessages(api, sessionId, signal) : Promise.resolve(), [api, sessionId]),
        /** 失败提示的重试入口：重新拉首页。已有在途拉取时复用它，不重复发 */
        retryLatest: useCallback(() => api && sessionId ? fetchLatestMessages(api, sessionId) : Promise.resolve(), [api, sessionId]),
    }
}
