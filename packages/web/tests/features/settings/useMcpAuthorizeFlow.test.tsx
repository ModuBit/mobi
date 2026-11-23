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

/**
 * useMcpAuthorizeFlow 状态机测试（架构深化候选 2）：发起开窗（不带 features + opener
 * 切断）/ 翻转收口（name+scope 键对齐）/ 超时 / 视角锚定（发起后轮询失效恒指发起视角，
 * 另一视角同名异 scope 行翻转不误收口）/ 方案 C 降级（发起失败与被拦两路）。
 * fake timers 驱动轮询与超时；提示经 AntdApp 渲染进 document.body，按文案键断言。
 */
import { describe, expect, it, vi, afterEach, beforeEach } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { App as AntdApp } from 'antd'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { McpServerInfo, McpStatusRow } from '@mobi/shared'

/** 发起 mutation 桩 + 拨测视图桩（按视角回状态并记录 hook 的观察点；vi.hoisted 先于工厂） */
const { mockAuthorizeAsync, flowState } = vi.hoisted(() => ({
    mockAuthorizeAsync: vi.fn(async () => ({ authUrl: 'https://idp.test/authorize?client_id=abc' })),
    flowState: {
        statusByView: {} as Record<string, McpStatusRow[]>,
        lastStatusCall: null as { viewId: string; enabled?: boolean } | null,
    },
}))

vi.mock('react-i18next', () => ({
    // t 带 interpolation 投影：超时/成功提示的 name 参数进断言（键 + 参数一并可见）
    useTranslation: () => ({ t: (k: string, opts?: Record<string, unknown>) => (opts ? `${k}:${JSON.stringify(opts)}` : k) }),
    initReactI18next: { type: '3rd-party', init: () => {} },
}))
vi.mock('@/core/data/hooks/queries/useMcp', () => ({
    MCP_STATUS_POLL_MS: 3000,
    // hook 只消费这三个导出；useMcpStatus 实现读 live flowState（rerender 可见翻转）
    useMcpStatus: vi.fn((viewId: string, opts?: { enabled?: boolean }) => {
        flowState.lastStatusCall = { viewId, enabled: opts?.enabled }
        return {
            statuses: opts?.enabled === false ? [] : (flowState.statusByView[viewId] ?? []),
            isLoading: false,
        }
    }),
    useMcpAuthorize: vi.fn(() => ({ mutateAsync: mockAuthorizeAsync, isPending: false })),
    // 纯函数定位器照实复刻（与 McpSection.test 同款）
    mcpAuthorizeWorkspaceId: (server: { scope: string }, viewId: string) => (server.scope === 'user' ? undefined : viewId),
}))

import {
    MCP_AUTHORIZE_POLL_MS,
    MCP_AUTHORIZE_TIMEOUT_MS,
    useMcpAuthorizeFlow,
} from '@/features/settings/mcp/useMcpAuthorizeFlow'
import { queryKeys } from '@/core/lib/queryKeys'

/** 个人视角远程行（授权目标：user scope → 发起走 global probe） */
const USER_LINEAR: McpServerInfo = {
    name: 'linear', scope: 'user', transport: 'http', approval: null, conflictScopes: [],
    config: { type: 'http', url: 'https://mcp.linear.app/mcp' },
}
/** 项目视角远程行（授权目标：local scope → 发起落所在 workspace） */
const LOCAL_CONTEXT7: McpServerInfo = {
    name: 'context7', scope: 'local', transport: 'http', approval: null, conflictScopes: [],
    config: { type: 'http', url: 'https://mcp.context7.com/mcp' },
}

/** 挂载 hook（QueryClientProvider + AntdApp 双壳，提示经 App 上下文渲染进 body） */
function renderFlow() {
    const onDegraded = vi.fn()
    const props = { onDegraded }
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries')
    const utils = renderHook((flowProps: typeof props) => useMcpAuthorizeFlow(flowProps), {
        initialProps: props,
        wrapper: ({ children }) => (
            <QueryClientProvider client={qc}>
                <AntdApp>{children}</AntdApp>
            </QueryClientProvider>
        ),
    })
    // rerender 需显式带原 props（无参调用会把 props 置 undefined）；模拟数据到达触发的重渲染
    const rerenderSame = () => utils.rerender(props)
    return { ...utils, rerenderSame, invalidateSpy, onDegraded }
}

beforeEach(() => {
    mockAuthorizeAsync.mockClear()
    flowState.statusByView = {}
    flowState.lastStatusCall = null
    // 轮询间隔与超时全走 fake timers（Date.now 随之推进，超时判定可精确驱动）
    vi.useFakeTimers()
})

afterEach(() => {
    cleanup()
    vi.useRealTimers()
    // resetAllMocks：用例级覆盖（reject / open 返回值）随用例结束恢复工厂原始实现
    vi.resetAllMocks()
})

describe('useMcpAuthorizeFlow（架构深化候选 2：授权流状态机）', () => {
    it('发起成功开窗（不带 features + opener 切断）→ 锚定视角行翻转 connected 即收口提示成功', async () => {
        flowState.statusByView.global = [{ name: 'linear', scope: 'user', status: 'needs-auth' }]
        const openSpy = vi.spyOn(window, 'open').mockReturnValue({} as Window)
        const { result, rerenderSame } = renderFlow()

        await act(async () => { await result.current.start(USER_LINEAR, 'global') })

        expect(mockAuthorizeAsync).toHaveBeenCalledWith({ name: 'linear', workspaceId: undefined })
        // 不带 features 三参（'noopener' 特性会令 open 恒返回 null，被拦判定恒假——票 09 修复保留）
        expect(openSpy).toHaveBeenCalledWith('https://idp.test/authorize?client_id=abc', '_blank')
        expect(openSpy.mock.calls[0]).toHaveLength(2)
        expect((openSpy.mock.results[0]?.value as { opener: string | null }).opener).toBeNull()
        expect(result.current.pendingKey).toBe('user:linear')
        // 拨测观察锚定发起视角（等待期挂 enabled observer）
        expect(flowState.lastStatusCall).toEqual({ viewId: 'global', enabled: true })

        // 锚定视角行翻转 → 收口：等待态清除 + 成功提示
        flowState.statusByView.global = [{ name: 'linear', scope: 'user', status: 'connected', tools: [] }]
        rerenderSame()
        expect(result.current.pendingKey).toBeNull()
        expect(document.body.textContent).toContain('settings.mcp.authorizeSuccess')
    })

    it('超时（630s 略大于 daemon TTL）：警告提示（含 name 参数）并回到空闲态', async () => {
        flowState.statusByView.global = [{ name: 'linear', scope: 'user', status: 'needs-auth' }]
        vi.spyOn(window, 'open').mockReturnValue({} as Window)
        const { result } = renderFlow()
        await act(async () => { await result.current.start(USER_LINEAR, 'global') })
        expect(result.current.pendingKey).toBe('user:linear')

        await act(async () => {
            await vi.advanceTimersByTimeAsync(MCP_AUTHORIZE_TIMEOUT_MS + MCP_AUTHORIZE_POLL_MS * 2)
        })
        expect(result.current.pendingKey).toBeNull()
        expect(document.body.textContent).toContain('settings.mcp.authorizeTimeout')
        expect(document.body.textContent).toContain('"name":"linear"')
    })

    it('视角锚定：发起后轮询失效恒指发起视角；另一视角同名异 scope 行翻转不误收口', async () => {
        // ws 视角发起 local 行；global 视角存在同名 user 行且已 connected（同名多 scope 场景）
        flowState.statusByView['ws-1'] = [{ name: 'context7', scope: 'local', status: 'needs-auth' }]
        flowState.statusByView.global = [{ name: 'context7', scope: 'user', status: 'connected', tools: [] }]
        vi.spyOn(window, 'open').mockReturnValue({} as Window)
        const { result, rerenderSame, invalidateSpy } = renderFlow()

        await act(async () => { await result.current.start(LOCAL_CONTEXT7, 'ws-1') })
        expect(mockAuthorizeAsync).toHaveBeenCalledWith({ name: 'context7', workspaceId: 'ws-1' })
        expect(result.current.pendingKey).toBe('local:context7')
        expect(flowState.lastStatusCall).toEqual({ viewId: 'ws-1', enabled: true })

        // 模拟等待期组件切 tab（外部视角变化对 hook 不可见）+ 轮询推进：失效目标恒定
        invalidateSpy.mockClear()
        await act(async () => {
            rerenderSame()
            await vi.advanceTimersByTimeAsync(MCP_AUTHORIZE_POLL_MS * 2)
            rerenderSame()
        })
        const polledKeys = invalidateSpy.mock.calls.map(call => (call[0] as { queryKey: readonly string[] }).queryKey)
        expect(polledKeys.length).toBeGreaterThan(0)
        for (const key of polledKeys) expect(key).toEqual(queryKeys.mcpStatus('ws-1'))
        // 观察点自始至终锚定发起视角，从不改挂其他视角
        expect(flowState.lastStatusCall).toEqual({ viewId: 'ws-1', enabled: true })

        // global 视角的同名 user 行已 connected：键对齐（local:context7 ≠ user:context7）不得收口
        expect(result.current.pendingKey).toBe('local:context7')
        expect(document.body.textContent).not.toContain('settings.mcp.authorizeSuccess')

        // 发起视角翻转 → 才收口成功
        flowState.statusByView['ws-1'] = [{ name: 'context7', scope: 'local', status: 'connected', tools: [] }]
        rerenderSame()
        expect(result.current.pendingKey).toBeNull()
        expect(document.body.textContent).toContain('settings.mcp.authorizeSuccess')
    })

    it('发起失败（SDK 控制请求失败）→ onDegraded 回调携带目标 server，不进入等待态', async () => {
        mockAuthorizeAsync.mockRejectedValueOnce(new Error('SDK auth failed'))
        const openSpy = vi.spyOn(window, 'open')
        const { result, onDegraded } = renderFlow()

        await act(async () => { await result.current.start(USER_LINEAR, 'global') })

        expect(onDegraded).toHaveBeenCalledWith(USER_LINEAR)
        expect(result.current.pendingKey).toBeNull()
        expect(openSpy).not.toHaveBeenCalled()
    })

    it('新窗口被拦（open 返回 null）→ onDegraded 回调携带目标 server，不进入等待态', async () => {
        vi.spyOn(window, 'open').mockReturnValue(null)
        const { result, onDegraded } = renderFlow()

        await act(async () => { await result.current.start(USER_LINEAR, 'global') })

        expect(onDegraded).toHaveBeenCalledWith(USER_LINEAR)
        expect(result.current.pendingKey).toBeNull()
    })
})
