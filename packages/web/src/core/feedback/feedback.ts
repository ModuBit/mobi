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
    revision: number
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
        revision: previous ? previous.revision + 1 : 0,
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

function report(type: FeedbackType, title: string, durationMs?: number) {
    show({ type, title, durationMs })
}

export const feedback = {
    show,
    dismiss,
    success: (title: string, durationMs?: number) => report('success', title, durationMs),
    info: (title: string, durationMs?: number) => report('info', title, durationMs),
    warning: (title: string, durationMs?: number) => report('warning', title, durationMs),
    error: (title: string, durationMs?: number) => report('error', title, durationMs),
}

/** 只供视口消费；异步动作完成后只关闭未更新的原条目，不能误关同 ID 的新结果。 */
export const feedbackQueue = {
    subscribe(listener: () => void) {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
    },
    getSnapshot: () => items,
    getServerSnapshot: () => EMPTY,
    async runAction(item: FeedbackItem) {
        if (!item.action || !items.includes(item)) return
        await item.action.onClick()
        if (items.includes(item)) dismiss(item.id)
    },
}
