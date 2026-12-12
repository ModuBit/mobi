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

import {
    captureAuthGeneration, captureLoginGeneration, isAuthGenerationCurrent, subscribeAuthGeneration,
} from '@/core/data/stores/authGeneration'

export type FeedbackType = 'success' | 'info' | 'warning' | 'error' | 'loading'

interface FeedbackOptions {
    id?: string
    type: FeedbackType
    title: string
    description?: string
    /** 毫秒；0 或 Infinity 表示手动关闭，loading 默认不计时。 */
    durationMs?: number
    action?: { label: string; onClick: () => void | Promise<void> }
}

export type FeedbackItem = Readonly<Omit<FeedbackOptions, 'id' | 'durationMs'> & {
    id: string
    sequence: number
    durationMs: number
}>

// UIArc Toast Stack 的 ID 更新与队列逻辑下沉到非 React 层。页面与非组件调用点共用
// 同一个队列；仅应用壳订阅渲染，无独立 React 根，也不访问系统通知能力。
const DEFAULT_DURATION_MS = 3000
const QUEUE_LIMIT = 12
const EMPTY: readonly FeedbackItem[] = []
let items = EMPTY
let sequence = 0
const listeners = new Set<() => void>()

function commit(next: readonly FeedbackItem[]) {
    items = next
    listeners.forEach(listener => listener())
}

function show({ id, durationMs, ...content }: FeedbackOptions): string {
    const previous = items.find(item => item.id === id)
    const nextSequence = previous?.sequence ?? ++sequence
    // 自动 ID 与显式 ID 共同经过更新查找；跳过调用方已占用的自动编号。
    if (id === undefined) {
        id = `feedback-${nextSequence}`
        while (items.some(item => item.id === id)) id = `feedback-${++sequence}`
    }
    const entry: FeedbackItem = {
        ...content,
        id,
        sequence: previous?.sequence ?? sequence,
        durationMs: durationMs ?? (content.type === 'loading' ? Infinity : DEFAULT_DURATION_MS),
    }
    commit(previous ? items.map(item => item === previous ? entry : item) : [entry, ...items].slice(0, QUEUE_LIMIT))
    return id
}

function dismiss(id?: string) {
    if (id === undefined) {
        if (items.length) commit(EMPTY)
    } else if (items.some(item => item.id === id)) {
        commit(items.filter(item => item.id !== id))
    }
}

function createSender(isCurrent: () => boolean) {
    const scopedShow = (options: FeedbackOptions) => isCurrent() ? show(options) : undefined
    const report = (type: FeedbackType, title: string, durationMs?: number) => {
        scopedShow({ type, title, durationMs })
    }
    return {
        show: scopedShow,
        dismiss: (id: string) => { if (isCurrent()) dismiss(id) },
        success: (title: string, durationMs?: number) => report('success', title, durationMs),
        info: (title: string, durationMs?: number) => report('info', title, durationMs),
        warning: (title: string, durationMs?: number) => report('warning', title, durationMs),
        error: (title: string, durationMs?: number) => report('error', title, durationMs),
    }
}

export type FeedbackSender = ReturnType<typeof createSender>

let pageSender = createSender(() => false)

function bindPageSender() {
    const generation = captureAuthGeneration()
    pageSender = createSender(() => isAuthGenerationCurrent(generation))
    // 不经组件 effect；退登当下撤销旧发布者，同时清除已显示及排队的内容。
    if (generation === null) dismiss()
}

bindPageSender()
subscribeAuthGeneration(bindPageSender)

/** 非 React 操作在发起时（await 之前）捕获，并将同一入口传给收尾 helper。 */
export const capturePageFeedback = () => pageSender

/** 登录页在提交前捕获；错误留在登录页，成功可随导航进入主界面。 */
export function captureLoginFeedback() {
    const generation = captureLoginGeneration()
    return createSender(() => generation === captureLoginGeneration())
}

function dismissItem(item: FeedbackItem) {
    if (items.includes(item)) dismiss(item.id)
}

/** 视口关闭及动作完成只作用于对应快照，不能误关同 ID 的新条目。 */
export const feedbackQueue = {
    dismiss,
    dismissItem,
    subscribe(listener: () => void) {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
    },
    getSnapshot: () => items,
    getServerSnapshot: () => EMPTY,
    async runAction(item: FeedbackItem) {
        if (!item.action || !items.includes(item)) return
        await item.action.onClick()
        dismissItem(item)
    },
}
