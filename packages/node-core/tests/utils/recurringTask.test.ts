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

import { describe, expect, it, vi, afterEach } from 'vitest'
import { recurringTask } from '@/utils/recurringTask'
import { logger } from '@/logger'

/**
 * 周期任务原语测试（pending #135 层 1，mcp-mgmt 票 06）。
 *
 * 覆盖票面验收项：按周期触发、tick 抛错后下拍继续、stop 幂等且不再触发、
 * unref 生效、onTickError 带归因。全部走 vitest fake timers。
 */

describe('recurringTask', () => {
    afterEach(() => {
        vi.useRealTimers()
        vi.unstubAllGlobals()
        vi.restoreAllMocks()
    })

    it('按周期触发：不立即执行，每拍一次，tick 收到注入时钟读数', () => {
        vi.useFakeTimers()

        let clock = 1000
        const ticks: number[] = []
        const task = recurringTask({
            name: 'period',
            intervalMs: 500,
            now: () => clock,
            tick: (nowMs) => {
                ticks.push(nowMs)
                clock += 10
            },
        })

        // 注册后不立即执行，首拍在 intervalMs 之后
        vi.advanceTimersByTime(499)
        expect(ticks).toEqual([])

        vi.advanceTimersByTime(1)
        expect(ticks).toEqual([1000])

        vi.advanceTimersByTime(500)
        // 第二拍读数随注入时钟推进（tick 内 clock += 10）
        expect(ticks).toEqual([1000, 1010])

        task.stop()
    })

    it('tick 抛错不掀翻进程：onTickError 收到归因，下拍继续', () => {
        vi.useFakeTimers()

        const boom = new Error('boom')
        const reported: Array<[unknown, string]> = []
        let calls = 0
        const task = recurringTask({
            name: 'isolated',
            intervalMs: 1000,
            tick: () => {
                calls++
                if (calls === 1) throw boom
            },
            onTickError: (error, name) => reported.push([error, name]),
        })

        vi.advanceTimersByTime(1000)
        expect(calls).toBe(1)
        expect(reported).toEqual([[boom, 'isolated']])

        // 错误被隔离：下一拍照常触发
        vi.advanceTimersByTime(1000)
        expect(calls).toBe(2)

        task.stop()
    })

    it('onTickError 自身抛错也不掀翻进程，下拍继续', () => {
        vi.useFakeTimers()

        let calls = 0
        const task = recurringTask({
            name: 'handler-boom',
            intervalMs: 1000,
            tick: () => {
                calls++
            },
            onTickError: () => {
                throw new Error('handler boom')
            },
        })

        // tick 抛错（制造 handler 调用）→ handler 又抛错：原语承诺不被打破
        const firstTick = () => vi.advanceTimersByTime(1000)
        expect(firstTick).not.toThrow()
        expect(calls).toBe(1)

        vi.advanceTimersByTime(1000)
        expect(calls).toBe(2)

        task.stop()
    })

    it('stop 幂等且不再触发', () => {
        vi.useFakeTimers()

        let calls = 0
        const task = recurringTask({ name: 'stoppable', intervalMs: 1000, tick: () => calls++ })

        vi.advanceTimersByTime(1000)
        expect(calls).toBe(1)

        // 幂等：重复 stop 不抛
        expect(() => {
            task.stop()
            task.stop()
        }).not.toThrow()

        // 停止后不再触发任何 tick
        vi.advanceTimersByTime(5000)
        expect(calls).toBe(1)
    })

    it('unref 生效：缺省调用 unref()，显式 unref: false 不调', () => {
        vi.useFakeTimers()

        // 包装 fake setInterval 的返回值，观测 unref() 是否被调用
        const fakeSetInterval = globalThis.setInterval
        let unrefCalls = 0
        vi.stubGlobal('setInterval', (fn: () => void, ms?: number) => {
            const timer = fakeSetInterval(fn, ms) as NodeJS.Timeout
            const originalUnref = timer.unref.bind(timer)
            timer.unref = () => {
                unrefCalls++
                return originalUnref()
            }
            return timer
        })

        // 缺省 unref: true → unref() 被调
        const task = recurringTask({ name: 'unref-default', intervalMs: 1000, tick: () => {} })
        expect(unrefCalls).toBe(1)
        task.stop()

        // 显式 unref: false → 不调
        const task2 = recurringTask({ name: 'unref-off', intervalMs: 1000, unref: false, tick: () => {} })
        expect(unrefCalls).toBe(1)
        task2.stop()
    })

    it('缺省 onTickError 走 logger.warn 且带 name 归因', () => {
        vi.useFakeTimers()

        const warnSpy = vi.spyOn(logger, 'warn')
        const task = recurringTask({
            name: 'default-error',
            intervalMs: 1000,
            tick: () => {
                throw new Error('default-path')
            },
        })

        vi.advanceTimersByTime(1000)
        expect(warnSpy).toHaveBeenCalledOnce()
        const message = String(warnSpy.mock.calls[0]?.[0])
        expect(message).toContain('default-error')

        task.stop()
    })
})
