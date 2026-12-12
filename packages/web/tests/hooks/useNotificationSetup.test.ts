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

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'

// mock client 的 useMobiApi —— 接收任意参数（包括 token），返回带 push 的 API
// mock 返回结构与真实 axios 一致：AxiosResponse.data 才是 body
// 用合法 base64url 字符串作为 VAPID 公钥（hook 会调用 atob 解码）
const VAPID_KEY = 'BEl62iUYgUizxkuKYYMKAFo'
// hoisted:测试可 per-test 重设(测 hub getSubscriptionStatus 返回 true/false)
const mockPush = vi.hoisted(() => ({
    getVapidKey: vi.fn(),
    subscribe: vi.fn(),
    getSubscriptionStatus: vi.fn(),
}))

vi.mock('@/core/data/api/client', () => ({
    useMobiApi: () => ({ push: mockPush }),
}))

import { useAuthStore } from '@/core/data/stores/authStore'
import { useNotificationSetup } from '@/core/data/hooks/useNotificationSetup'
import { useNotificationStore } from '@/core/data/stores/notificationStore'

beforeEach(() => useAuthStore.getState().setAuthenticated(true))
afterEach(() => useAuthStore.getState().logout())

describe('useNotificationSetup', () => {
    beforeEach(() => {
        vi.restoreAllMocks()
        // store 模块级单例，跨用例隔离：重置为初始状态（default/false/error:null）
        useNotificationStore.setState({ permission: 'default', subscribed: false, error: null })
        // push mock 默认：VAPID key 有效 / 订阅上报成功 / hub 查询未订阅
        mockPush.getVapidKey.mockResolvedValue({ data: { publicKey: VAPID_KEY } })
        mockPush.subscribe.mockResolvedValue({})
        mockPush.getSubscriptionStatus.mockResolvedValue({ data: { subscribed: false } })
    })

    it('引导只提供授权动作，挂载时不查询订阅状态', () => {
        mockPush.getSubscriptionStatus.mockClear()
        renderHook(() => useNotificationSetup('', { readSubscription: false }))
        expect(mockPush.getSubscriptionStatus).not.toHaveBeenCalled()
    })

    it('旧订阅失败跨退登重登后，不写回共享错误反馈', async () => {
        vi.stubGlobal('Notification', { permission: 'granted' })
        let rejectVapid!: (error: Error) => void
        mockPush.getVapidKey.mockReturnValueOnce(new Promise((_resolve, reject) => { rejectVapid = reject }))
        const { result } = renderHook(() => useNotificationSetup('ns1', { readSubscription: false }))
        const pending = result.current.enable()

        await act(async () => {
            useAuthStore.getState().logout()
            useAuthStore.getState().setAuthenticated(true)
            rejectVapid(new Error('old subscription failed'))
            await pending
        })

        expect(useNotificationStore.getState().error).toBeNull()
    })

    it('enable: permission=default → requestPermission → granted → 订阅并上报', async () => {
        vi.stubGlobal('Notification', {
            permission: 'default',
            requestPermission: vi.fn().mockResolvedValue('granted'),
        })
        const subscribeMock = vi.fn().mockResolvedValue({
            endpoint: 'https://push.test/ep1',
            keys: { p256dh: 'p', auth: 'a' },
            toJSON: () => ({
                endpoint: 'https://push.test/ep1',
                keys: { p256dh: 'p', auth: 'a' },
                expirationTime: null,
            }),
        })
        vi.stubGlobal('navigator', {
            serviceWorker: {
                ready: Promise.resolve({ pushManager: { subscribe: subscribeMock } }),
            },
        })

        const { result } = renderHook(() => useNotificationSetup('ns1'))
        await act(async () => {
            await result.current.enable()
        })

        expect(subscribeMock).toHaveBeenCalledWith(
            expect.objectContaining({
                applicationServerKey: expect.any(Uint8Array),
                userVisibleOnly: true,
            }),
        )
    })

    it('enable: permission=denied → 不订阅（返回 denied）', async () => {
        vi.stubGlobal('Notification', {
            permission: 'denied',
            requestPermission: vi.fn(),
        })
        const subscribeMock = vi.fn()
        vi.stubGlobal('navigator', {
            serviceWorker: {
                ready: Promise.resolve({ pushManager: { subscribe: subscribeMock } }),
            },
        })

        const { result } = renderHook(() => useNotificationSetup('ns1'))
        let res: string | undefined
        await act(async () => {
            res = await result.current.enable()
        })

        expect(res).toBe('denied')
        expect(subscribeMock).not.toHaveBeenCalled()
    })

    it('enable: permission=granted → 不再请求权限，直接订阅（重新订阅场景）', async () => {
        vi.stubGlobal('Notification', {
            permission: 'granted',
            requestPermission: vi.fn(),
        })
        const subscribeMock = vi.fn().mockResolvedValue({
            endpoint: 'https://push.test/ep2',
            keys: { p256dh: 'p2', auth: 'a2' },
            toJSON: () => ({
                endpoint: 'https://push.test/ep2',
                keys: { p256dh: 'p2', auth: 'a2' },
                expirationTime: null,
            }),
        })
        vi.stubGlobal('navigator', {
            serviceWorker: {
                ready: Promise.resolve({ pushManager: { subscribe: subscribeMock } }),
            },
        })

        const { result } = renderHook(() => useNotificationSetup('ns1'))
        let res: string | undefined
        await act(async () => {
            res = await result.current.enable()
        })

        expect(res).toBe('granted')
        // 不应再次请求权限
        expect(Notification.requestPermission).not.toHaveBeenCalled()
        // 应直接订阅
        expect(subscribeMock).toHaveBeenCalledTimes(1)
    })

    it('mount 时 hub 已有订阅(getSubscriptionStatus=true)→ subscribed=true', async () => {
        vi.stubGlobal('Notification', { permission: 'granted' })
        mockPush.getSubscriptionStatus.mockResolvedValueOnce({ data: { subscribed: true } })

        const { result } = renderHook(() => useNotificationSetup('ns1'))
        await act(async () => {})

        expect(result.current.subscribed).toBe(true)
    })

    it('mount 时 hub 无订阅(默认)→ subscribed=false', async () => {
        vi.stubGlobal('Notification', { permission: 'default' })

        const { result } = renderHook(() => useNotificationSetup('ns1'))
        await act(async () => {})

        expect(result.current.subscribed).toBe(false)
    })

    it('enable 订阅成功后 → subscribed=true', async () => {
        vi.stubGlobal('Notification', {
            permission: 'default',
            requestPermission: vi.fn().mockResolvedValue('granted'),
        })
        const subscribeMock = vi.fn().mockResolvedValue({
            endpoint: 'https://push.test/ep1',
            keys: { p256dh: 'p', auth: 'a' },
            toJSON: () => ({
                endpoint: 'https://push.test/ep1',
                keys: { p256dh: 'p', auth: 'a' },
                expirationTime: null,
            }),
        })
        vi.stubGlobal('navigator', {
            serviceWorker: {
                ready: Promise.resolve({
                    pushManager: { subscribe: subscribeMock, getSubscription: () => Promise.resolve(null) },
                }),
            },
        })

        const { result } = renderHook(() => useNotificationSetup('ns1'))
        // mount effect: getSubscription=null → subscribed=false
        await act(async () => {})
        await act(async () => {
            await result.current.enable()
        })

        expect(result.current.subscribed).toBe(true)
    })

    it('enable 订阅失败 → subscribed 保持 false', async () => {
        vi.stubGlobal('Notification', {
            permission: 'granted',
            requestPermission: vi.fn(),
        })
        const subscribeMock = vi.fn().mockRejectedValue(new Error('subscribe failed'))
        vi.stubGlobal('navigator', {
            serviceWorker: {
                ready: Promise.resolve({
                    pushManager: { subscribe: subscribeMock, getSubscription: () => Promise.resolve(null) },
                }),
            },
        })

        const { result } = renderHook(() => useNotificationSetup('ns1'))
        await act(async () => {})
        await act(async () => {
            await result.current.enable()
        })

        expect(result.current.subscribed).toBe(false)
    })

    it('多实例共享状态:A 实例授权后,B 实例无需刷新即同步为 granted', async () => {
        // 场景：NotificationPermissionGate（全局）与 NotificationSettings（设置面板）各调一次 hook
        // 修复前：各自独立 useState → Gate 授权后 Settings 仍 default，需刷新页面才生效
        // 修复后：底层共享 store → 一处授权，所有订阅者同步
        vi.stubGlobal('Notification', {
            permission: 'default',
            requestPermission: vi.fn().mockResolvedValue('granted'),
        })
        const subscribeMock = vi.fn().mockResolvedValue({
            endpoint: 'https://push.test/ep',
            keys: { p256dh: 'p', auth: 'a' },
            toJSON: () => ({
                endpoint: 'https://push.test/ep',
                keys: { p256dh: 'p', auth: 'a' },
                expirationTime: null,
            }),
        })
        vi.stubGlobal('navigator', {
            serviceWorker: {
                ready: Promise.resolve({
                    pushManager: { subscribe: subscribeMock, getSubscription: () => Promise.resolve(null) },
                }),
            },
        })

        const a = renderHook(() => useNotificationSetup('ns1'))
        const b = renderHook(() => useNotificationSetup('ns2'))
        await act(async () => {})

        // 初始两实例都是 default
        expect(a.result.current.permission).toBe('default')
        expect(b.result.current.permission).toBe('default')

        // 仅在 A 实例触发授权
        await act(async () => {
            await a.result.current.enable()
        })

        expect(a.result.current.permission).toBe('granted')
        // 关键断言：B 实例从未调用 enable，但因共享 store，permission 同步变为 granted
        expect(b.result.current.permission).toBe('granted')
        expect(b.result.current.subscribed).toBe(true)
    })
})

describe('ready 超时与失败反馈', () => {
    beforeEach(() => {
        vi.useFakeTimers()
        vi.restoreAllMocks()
        useNotificationStore.setState({ permission: 'default', subscribed: false, error: null })
    })
    afterEach(() => {
        vi.useRealTimers()
    })

    it('enable: ready 永不 resolve → 超时 → error.kind=timeout', async () => {
        vi.stubGlobal('Notification', { permission: 'granted' })
        vi.stubGlobal('navigator', {
            serviceWorker: {
                ready: new Promise(() => {}), // controller 孤儿：永不 resolve/reject
                pushManager: { subscribe: vi.fn(), getSubscription: () => Promise.resolve(null) },
            },
        })

        const { result } = renderHook(() => useNotificationSetup('ns1'))
        // flush mount effect 的 ready 超时（mount 也 awaitServiceWorkerReady，同时让 result.current 就绪）
        await act(async () => {
            await vi.advanceTimersByTimeAsync(10000)
        })

        // enable：advanceTimersByTimeAsync 推进 + flush microtask，触发 ready 超时 reject
        await act(async () => {
            const p = result.current.enable()
            await vi.advanceTimersByTimeAsync(10000)
            await p
        })

        expect(result.current.error?.kind).toBe('timeout')
        expect(result.current.subscribed).toBe(false)
    })

    it('enable: subscribe 抛错 → error.kind=subscribe', async () => {
        vi.stubGlobal('Notification', { permission: 'granted' })
        vi.stubGlobal('navigator', {
            serviceWorker: {
                ready: Promise.resolve({
                    pushManager: {
                        subscribe: vi.fn().mockRejectedValue(new Error('subscribe failed')),
                        getSubscription: () => Promise.resolve(null),
                    },
                }),
            },
        })

        const { result } = renderHook(() => useNotificationSetup('ns1'))
        // flush mount（ready resolve，microtask 需 flush 让 result.current 就绪）
        await act(async () => {
            await vi.advanceTimersByTimeAsync(10000)
        })
        await act(async () => {
            await result.current.enable()
        })

        expect(result.current.error?.kind).toBe('subscribe')
    })

    it('enable: 成功路径 → error 清空（null）', async () => {
        vi.stubGlobal('Notification', {
            permission: 'default',
            requestPermission: vi.fn().mockResolvedValue('granted'),
        })
        vi.stubGlobal('navigator', {
            serviceWorker: {
                ready: Promise.resolve({
                    pushManager: {
                        subscribe: vi.fn().mockResolvedValue({
                            endpoint: 'https://push.test/ep',
                            keys: { p256dh: 'p', auth: 'a' },
                            toJSON: () => ({ endpoint: 'https://push.test/ep', keys: { p256dh: 'p', auth: 'a' }, expirationTime: null }),
                        }),
                        getSubscription: () => Promise.resolve(null),
                    },
                }),
            },
        })

        const { result } = renderHook(() => useNotificationSetup('ns1'))
        // 预置一个旧 error，enable 成功后应清空
        useNotificationStore.setState({ error: { kind: 'subscribe' } })
        await act(async () => {
            await vi.advanceTimersByTimeAsync(10000)
        })
        await act(async () => {
            await result.current.enable()
        })

        expect(result.current.error).toBeNull()
        expect(result.current.subscribed).toBe(true)
    })

    it('mount effect: 查询 hub 订阅状态(mock 默认未订阅 → subscribed 保持 false)', async () => {
        vi.stubGlobal('Notification', { permission: 'granted' })

        const { result } = renderHook(() => useNotificationSetup('ns1'))
        await act(async () => {
            await vi.advanceTimersByTimeAsync(0)
        })

        // mount effect 调 api.push.getSubscriptionStatus(mock 返回 subscribed:false)
        expect(result.current.subscribed).toBe(false)
    })
})
