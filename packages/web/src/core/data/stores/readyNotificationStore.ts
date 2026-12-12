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

import { create } from 'zustand'

export type ReadyNotificationItem = {
    sessionId: string
    sessionName?: string
    body: string
    url: string
}

type ReadyNotificationState = {
    items: ReadyNotificationItem[]
    push: (item: ReadyNotificationItem) => void
    remove: (sessionId: string) => void
    clear: () => void
}

/** 瞬时完成提醒按会话合并，最新的排最前；不拥有会话列表的未读角标。 */
export const useReadyNotificationStore = create<ReadyNotificationState>((set) => ({
    items: [],
    push: (item) => set(({ items }) => ({ items: [item, ...items.filter(row => row.sessionId !== item.sessionId)] })),
    remove: (sessionId) => set(state => state.items.some(row => row.sessionId === sessionId)
        ? { items: state.items.filter(row => row.sessionId !== sessionId) }
        : state),
    clear: () => set(state => state.items.length ? { items: [] } : state),
}))
