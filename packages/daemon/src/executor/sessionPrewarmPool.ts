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

export interface SessionPrewarmResource<T> {
    readonly resource: T
    /** 可认领时兑现，启动失败则拒绝。 */
    readonly ready: Promise<void>
    /** 仅在确认资源退出后兑现（包括异常退出）；拒绝不等于退出。 */
    readonly exited: Promise<void>
    /** 发起非阻塞关闭，实际退出仍由 exited 报告。 */
    close(): void
}

export interface SessionPrewarmLease<T> {
    readonly resource: T
    /** 检查池内移交资格；调用方应在同一同步段内完成最终检查、持久化提交和 commit。 */
    isEligible(): boolean
    /** 认领失败：幂等关闭，不归还待命。 */
    release(): void
    /** 正式移交：仅首次成功返回 true，脱池不关闭。 */
    commit(): boolean
}

export interface SessionPrewarmPoolOptions<T> {
    readonly capacity: number
    /**
     * 同步、非阻塞地拿到启动句柄；预算不足且未创建资源时返回 null。
     * 只有确认没有创建资源才能抛错。一旦创建，即使初始化出错也必须返回句柄，
     * 以 ready 拒绝通知失败，并在确认退出后兑现 exited。
     */
    readonly start: () => SessionPrewarmResource<T> | null
    /** 启动失败、意外退出或预算不足后的重试间隔，默认 1000 毫秒。 */
    readonly retryDelayMs?: number
}

type Entry<T> = {
    readonly generation: number
    readonly handle: SessionPrewarmResource<T>
    state: 'starting' | 'ready' | 'leased' | 'closing'
}

/** 仅持有待命容量与归属，不判定请求能否走热路径，也不负责会话持久化。 */
export class SessionPrewarmPool<T> {
    private readonly entries = new Set<Entry<T>>()
    private readonly retryDelayMs: number
    private lifecycle: 'idle' | 'running' | 'stopped' = 'idle'
    private generation = 0
    private refillTimer: ReturnType<typeof setTimeout> | undefined

    constructor(private readonly options: SessionPrewarmPoolOptions<T>) {
        if (!Number.isSafeInteger(options.capacity) || options.capacity < 0) {
            throw new RangeError('capacity must be a non-negative safe integer')
        }
        this.retryDelayMs = options.retryDelayMs ?? 1_000
        if (!Number.isInteger(this.retryDelayMs) || this.retryDelayMs < 1 || this.retryDelayMs > 2_147_483_647) {
            throw new RangeError('retryDelayMs must be an integer from 1 to 2147483647')
        }
    }

    /** 激活后台补位；重复激活无效，stop 后不能重启。 */
    start(): void {
        if (this.lifecycle !== 'idle') return
        this.lifecycle = 'running'
        this.scheduleRefill()
    }

    hasReady(): boolean {
        return [...this.entries].some(entry => entry.state === 'ready' && this.isCurrent(entry))
    }

    /** 调用方先判定热路径准入；没有就绪资源就立即返回 null，调用方可直接冷启动。 */
    take(): SessionPrewarmLease<T> | null {
        for (const entry of this.entries) {
            if (entry.state !== 'ready' || !this.isCurrent(entry)) continue
            entry.state = 'leased'
            const isEligible = () => entry.state === 'leased' && this.isCurrent(entry)
            return {
                resource: entry.handle.resource,
                isEligible,
                release: () => {
                    if (isEligible()) this.closeEntry(entry)
                },
                commit: () => {
                    if (!isEligible()) return false
                    this.entries.delete(entry)
                    this.scheduleRefill()
                    return true
                },
            }
        }
        return null
    }

    /** 给正式冷启动让出一个未认领额度；仍占池内名额，直到确认退出。 */
    yieldUnclaimed(onYield: (resource: T) => void): boolean {
        for (const entry of this.entries) {
            if ((entry.state === 'starting' || entry.state === 'ready') && this.isCurrent(entry) && this.closeEntry(entry)) {
                onYield(entry.handle.resource)
                return true
            }
        }
        return false
    }

    /** 先同步撤销整批的认领和移交资格，再发起关闭；退出后才回补。 */
    clear(): void {
        this.generation++
        for (const entry of this.entries) this.closeEntry(entry)
    }

    /** 永久停止后台补位并关闭池内资源，不等待退出、不影响已移交资源。 */
    stop(): void {
        if (this.lifecycle === 'stopped') return
        this.lifecycle = 'stopped'
        this.cancelRefill()
        this.clear()
    }

    private isCurrent(entry: Entry<T>): boolean {
        return this.lifecycle === 'running' && entry.generation === this.generation && this.entries.has(entry)
    }

    private closeEntry(entry: Entry<T>): boolean {
        if (entry.state === 'closing' || !this.entries.has(entry)) return false
        entry.state = 'closing'
        try {
            entry.handle.close()
            return true
        } catch {
            // 关闭请求失败不能冒充已退出；保留名额，也不阻断其他资源的关闭。
            return false
        }
    }

    private cancelRefill(): void {
        if (this.refillTimer === undefined) return
        clearTimeout(this.refillTimer)
        this.refillTimer = undefined
    }

    private scheduleRefill(delay = 0): void {
        if (this.lifecycle !== 'running') return
        if (delay === 0 && (this.refillTimer !== undefined || this.entries.size >= this.options.capacity)) return
        // 失败延长冷却，普通缺位不能绕过它。即使失败的资源还在关闭，也从现在开始计时。
        this.cancelRefill()
        this.refillTimer = setTimeout(() => {
            this.refillTimer = undefined
            this.refill()
        }, delay)
        this.refillTimer.unref()
    }

    private refill(): void {
        while (this.lifecycle === 'running' && this.entries.size < this.options.capacity) {
            const generation = this.generation
            let handle: SessionPrewarmResource<T> | null
            try {
                handle = this.options.start()
            } catch {
                // 按启动契约，此处未创建资源，和预算暂缓一样可以稍后重试。
                handle = null
            }
            if (handle === null) {
                this.scheduleRefill(this.retryDelayMs)
                return
            }
            this.track(handle, generation)
        }
    }

    private track(handle: SessionPrewarmResource<T>, generation: number): void {
        const entry: Entry<T> = { handle, generation, state: 'starting' }
        this.entries.add(entry)
        // 先观察退出：启动时两个结果都已落定的资源不能先被认领。
        void handle.exited.then(() => {
            if (!this.entries.delete(entry)) return
            this.scheduleRefill(entry.state === 'closing' ? 0 : this.retryDelayMs)
        }, () => this.closeEntry(entry))
        void handle.ready.then(() => {
            if (entry.state === 'starting' && this.isCurrent(entry)) entry.state = 'ready'
        }, () => {
            if (entry.state !== 'starting' || !this.isCurrent(entry)) return
            this.scheduleRefill(this.retryDelayMs)
            this.closeEntry(entry)
        })
        // 启动适配器若同步触发了清空或关停，新返回的旧句柄也必须回收。
        if (!this.isCurrent(entry)) this.closeEntry(entry)
    }
}
