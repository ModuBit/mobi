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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionPrewarmPool } from '@/executor/sessionPrewarmPool'
import { SessionGovernor } from '@/executor/sessionGovernor'

const RETRY_MS = 100

function fakeResource() {
    const readiness = Promise.withResolvers<void>()
    const termination = Promise.withResolvers<void>()
    return {
        resource: {},
        ready: readiness.promise,
        exited: termination.promise,
        close: vi.fn(),
        readiness,
        termination,
    }
}

function makePool(capacity: number, start?: () => ReturnType<typeof fakeResource> | null) {
    const resources: ReturnType<typeof fakeResource>[] = []
    const attempt = vi.fn(start ?? (() => {
        const resource = fakeResource()
        resources.push(resource)
        return resource
    }))
    const pool = new SessionPrewarmPool({ capacity, start: attempt, retryDelayMs: RETRY_MS })
    return { pool, resources, attempt }
}

function takeReady<T>(pool: SessionPrewarmPool<T>) {
    const lease = pool.take()
    if (!lease) throw new Error('预期可立即取得就绪资源')
    return lease
}

async function tick(ms = 0) {
    await vi.advanceTimersByTimeAsync(ms)
}

describe('SessionPrewarmPool', () => {
    beforeEach(() => { vi.useFakeTimers() })
    afterEach(() => { vi.useRealTimers() })

    it('仅在激活后从后台启动，启动中与已租用的资源共同占用容量，领取不等待', async () => {
        const { pool, resources, attempt } = makePool(2)
        expect(pool.take()).toBeNull()
        await tick()
        expect(attempt).not.toHaveBeenCalled()

        pool.start()
        pool.start()
        expect(attempt).not.toHaveBeenCalled()
        expect(pool.take()).toBeNull()
        await tick()
        expect(attempt).toHaveBeenCalledTimes(2)
        expect(pool.take()).toBeNull()

        resources[1].readiness.resolve()
        await tick()
        const first = takeReady(pool)
        expect(first.resource).toBe(resources[1].resource)
        expect(first.isEligible()).toBe(true)
        expect(pool.take()).toBeNull()
        resources[0].readiness.resolve()
        await tick()
        const second = takeReady(pool)
        expect(second.resource).toBe(resources[0].resource)
        expect(pool.take()).toBeNull()
        await tick(10 * RETRY_MS)
        expect(attempt).toHaveBeenCalledTimes(2)
    })

    it('成功移交只生效一次，立即腾出容量，不再关闭或跟随原资源退出补位', async () => {
        const { pool, resources, attempt } = makePool(1)
        pool.start()
        await tick()
        resources[0].readiness.resolve()
        await tick()
        const lease = takeReady(pool)
        expect(lease.commit()).toBe(true)
        expect(lease.isEligible()).toBe(false)
        expect(lease.commit()).toBe(false)
        lease.release()
        expect(resources[0].close).not.toHaveBeenCalled()

        await tick()
        expect(attempt).toHaveBeenCalledTimes(2)
        resources[0].termination.resolve()
        await tick(10 * RETRY_MS)
        expect(attempt).toHaveBeenCalledTimes(2)
        pool.clear()
        pool.stop()
        expect(resources[0].close).not.toHaveBeenCalled()
        expect(resources[1].close).toHaveBeenCalledTimes(1)
    })

    it('冷新建同步接管未认领额度；不逐出正式会话，不关闭已认领项，也不让补位抢回额度', async () => {
        const resources: Array<ReturnType<typeof fakeResource>> = []
        let activeCount = 2
        const evictSession = vi.fn(async () => true)
        const governor = new SessionGovernor({
            getActiveCount: () => activeCount,
            getCapOverride: () => 6,
            onEvent: () => {},
            getGovernedSessions: () => [{ sessionId: 'idle', state: 'idle', lastActivityAt: 0, gateBlockers: [] }],
            evictSession,
        })
        const start = vi.fn(() => {
            const slot = governor.acquireSlot('warm')
            if (!slot.granted) return null
            const handle = fakeResource()
            resources.push(handle)
            void handle.exited.then(slot.release)
            return { ...handle, resource: { releaseSlot: slot.release } }
        })
        const pool = new SessionPrewarmPool({ capacity: 4, start, retryDelayMs: RETRY_MS })
        const yieldStandby = () => pool.yieldUnclaimed(resource => resource.releaseSlot())
        pool.start()
        await tick()
        resources[0].readiness.resolve()
        resources[1].readiness.resolve()
        resources[3].readiness.resolve()
        await tick()
        const committed = takeReady(pool)
        expect(committed.commit()).toBe(true)
        activeCount++
        committed.resource.releaseSlot()
        const leased = takeReady(pool)
        // 比上限多一个：两个未认领额度都需要让位，包括仍在启动的项。
        activeCount++
        expect(governor.acquireSlot('warm', yieldStandby).granted).toBe(false)
        expect(resources.every(item => item.close.mock.calls.length === 0)).toBe(true)
        const slot = governor.acquireSlot('user', yieldStandby)
        expect(slot.granted).toBe(true)
        expect(governor.effective).toBe(6)
        expect(evictSession).not.toHaveBeenCalled()
        expect(resources[0].close).not.toHaveBeenCalled()
        expect(resources[1].close).not.toHaveBeenCalled()
        expect(resources[2].close).toHaveBeenCalledTimes(1)
        expect(resources[3].close).toHaveBeenCalledTimes(1)
        expect(leased.isEligible()).toBe(true)
        expect(pool.take()).toBeNull()

        // 重试发生在后台；不能因为让位提前退出记账，或把刚转交前台的额度拿回去。
        await tick(RETRY_MS)
        expect(resources).toHaveLength(4)
        resources[2].termination.resolve()
        resources[3].termination.resolve()
        await tick(2 * RETRY_MS)
        expect(resources).toHaveLength(4)
        expect(governor.effective).toBe(6)

        // 只剩租约，后续冷新建仍按原链条逐出正式会话。
        expect(governor.acquireSlot('user', yieldStandby).granted).toBe(true)
        expect(evictSession).toHaveBeenCalledWith('idle')
        expect(leased.isEligible()).toBe(true)
    })

    it('放弃认领会关闭而非归还；仅确认退出才能补位', async () => {
        const { pool, resources, attempt } = makePool(1)
        pool.start()
        await tick()
        resources[0].readiness.resolve()
        await tick()
        const lease = takeReady(pool)
        lease.release()
        lease.release()
        expect(lease.isEligible()).toBe(false)
        expect(lease.commit()).toBe(false)
        expect(pool.take()).toBeNull()
        expect(resources[0].close).toHaveBeenCalledTimes(1)
        await tick(10 * RETRY_MS)
        expect(attempt).toHaveBeenCalledTimes(1)

        resources[0].termination.resolve()
        await tick()
        expect(attempt).toHaveBeenCalledTimes(2)
    })

    it('清空立即撤销启动中、就绪和未移交的整批，迟到就绪无效，等各自退出再补位', async () => {
        const { pool, resources, attempt } = makePool(3)
        pool.start()
        await tick()
        resources[0].readiness.resolve()
        resources[1].readiness.resolve()
        await tick()
        const lease = takeReady(pool)
        // 关闭适配器执行前，整批已不可领取或提交，不依赖关闭顺序。
        let duringClose: unknown
        resources[0].close.mockImplementation(() => {
            duringClose = { candidate: pool.take(), eligible: lease.isEligible() }
        })
        pool.clear()
        pool.clear()
        expect(duringClose).toEqual({ candidate: null, eligible: false })
        expect(pool.take()).toBeNull()
        expect(lease.commit()).toBe(false)
        lease.release()
        for (const entry of resources) expect(entry.close).toHaveBeenCalledTimes(1)

        resources[2].readiness.resolve()
        await tick(10 * RETRY_MS)
        expect(pool.take()).toBeNull()
        expect(attempt).toHaveBeenCalledTimes(3)
        resources[1].termination.resolve()
        await tick()
        expect(attempt).toHaveBeenCalledTimes(4)
        resources[3].readiness.resolve()
        await tick()
        expect(takeReady(pool).resource).toBe(resources[3].resource)
        resources[0].termination.resolve()
        resources[2].termination.resolve()
        await tick()
        expect(attempt).toHaveBeenCalledTimes(6)
    })

    it.each(['clear', 'stop'] as const)('启动适配器同步触发 %s 时，尚未返回的句柄也不能漏收', async (action) => {
        const old = fakeResource()
        const replacement = fakeResource()
        let first = true
        let invalidate = () => {}
        const { pool, attempt } = makePool(1, () => {
            if (!first) return replacement
            first = false
            invalidate()
            return old
        })
        invalidate = () => pool[action]()
        pool.start()
        await tick()
        expect(old.close).toHaveBeenCalledTimes(1)
        old.readiness.resolve()
        await tick(10 * RETRY_MS)
        expect(pool.take()).toBeNull()
        expect(attempt).toHaveBeenCalledTimes(1)

        old.termination.resolve()
        await tick()
        expect(attempt).toHaveBeenCalledTimes(action === 'clear' ? 2 : 1)
    })

    it('关闭异常不会打断整批回收，也不能作为退出证据', async () => {
        const { pool, resources, attempt } = makePool(2)
        pool.start()
        await tick()
        resources[0].close.mockImplementation(() => { throw new Error('关闭请求失败') })
        expect(() => pool.clear()).not.toThrow()
        expect(resources[1].close).toHaveBeenCalledTimes(1)
        await tick(10 * RETRY_MS)
        expect(attempt).toHaveBeenCalledTimes(2)
        resources[0].termination.resolve()
        await tick()
        expect(attempt).toHaveBeenCalledTimes(3)
    })

    it('停止关闭池内资源并永久禁止启动，不受之后的就绪或退出影响', async () => {
        const { pool, resources, attempt } = makePool(3)
        pool.start()
        await tick()
        resources[0].readiness.resolve()
        resources[1].readiness.resolve()
        await tick()
        const lease = takeReady(pool)
        pool.stop()
        pool.stop()
        pool.start()
        expect(lease.isEligible()).toBe(false)
        expect(lease.commit()).toBe(false)
        expect(pool.take()).toBeNull()
        for (const entry of resources) {
            expect(entry.close).toHaveBeenCalledTimes(1)
            entry.readiness.resolve()
            entry.termination.resolve()
        }
        await tick(10 * RETRY_MS)
        expect(attempt).toHaveBeenCalledTimes(3)
    })

    it.each(['启动中', '就绪后', '领取后'] as const)('意外退出（%s）使资源不可再用，节流后补位', async (phase) => {
        const { pool, resources, attempt } = makePool(1)
        pool.start()
        await tick()
        if (phase !== '启动中') {
            resources[0].readiness.resolve()
            await tick()
        }
        const lease = phase === '领取后' ? takeReady(pool) : null
        resources[0].termination.resolve()
        await tick(RETRY_MS - 1)
        expect(attempt).toHaveBeenCalledTimes(1)
        expect(pool.take()).toBeNull()
        if (lease) {
            expect(lease.isEligible()).toBe(false)
            expect(lease.commit()).toBe(false)
            lease.release()
        }
        resources[0].readiness.resolve()
        await tick(1)
        expect(attempt).toHaveBeenCalledTimes(2)
        expect(resources[0].close).not.toHaveBeenCalled()
        expect(pool.take()).toBeNull()
    })

    it('启动后就绪失败先发起关闭，确认退出和退避缺一不可', async () => {
        const { pool, resources, attempt } = makePool(2)
        pool.start()
        await tick()
        resources[0].readiness.reject(new Error('启动完成前控件出错'))
        resources[1].readiness.reject(new Error('启动完成前控件出错'))
        resources[1].termination.resolve()
        await tick(RETRY_MS - 1)
        expect(resources[0].close).toHaveBeenCalledTimes(1)
        expect(attempt).toHaveBeenCalledTimes(2)
        expect(pool.take()).toBeNull()

        await tick(1)
        expect(attempt).toHaveBeenCalledTimes(3)
        await tick(10 * RETRY_MS)
        expect(attempt).toHaveBeenCalledTimes(3)
        resources[0].termination.resolve()
        await tick()
        expect(attempt).toHaveBeenCalledTimes(4)
    })

    it('退出观测失败不是进程退出：撤销资格并请求关闭，但不释放容量', async () => {
        const { pool, resources, attempt } = makePool(1)
        pool.start()
        await tick()
        resources[0].readiness.resolve()
        await tick()
        const lease = takeReady(pool)
        resources[0].termination.reject(new Error('未能确认退出'))
        await tick(10 * RETRY_MS)
        expect(lease.isEligible()).toBe(false)
        expect(lease.commit()).toBe(false)
        expect(attempt).toHaveBeenCalledTimes(1)
        expect(resources[0].close).toHaveBeenCalledTimes(1)
    })

    it.each(['预算不足', '创建前抛错'] as const)('%s时无忙循环，恢复后自动补齐', async (failure) => {
        let blocked = true
        const { pool, attempt } = makePool(2, () => {
            if (!blocked) return fakeResource()
            if (failure === '创建前抛错') throw new Error('未创建进程')
            return null
        })
        pool.start()
        await tick(RETRY_MS - 1)
        expect(attempt).toHaveBeenCalledTimes(1)
        expect(pool.take()).toBeNull()
        await tick(RETRY_MS)
        expect(attempt).toHaveBeenCalledTimes(2)

        blocked = false
        await tick(1)
        expect(attempt).toHaveBeenCalledTimes(4)
        await tick(10 * RETRY_MS)
        expect(attempt).toHaveBeenCalledTimes(4)
    })

    it('停止取消因资源预算不足而挂起的重试', async () => {
        const { pool, attempt } = makePool(1, () => null)
        pool.start()
        await tick()
        expect(attempt).toHaveBeenCalledTimes(1)
        pool.stop()
        await tick(10 * RETRY_MS)
        expect(attempt).toHaveBeenCalledTimes(1)
    })
})
