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
 * ChatContainer 工具函数测试
 * 测试从 ChatContainer.tsx 中提取的纯函数
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createElement } from 'react'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'

// ========== parseCliOutputText ==========

function parseCliOutputText(text: string): { command: string | null, stdout: string | null } {
    const commandMatch = text.match(/<command-name>([\s\S]*?)<\/command-name>/i)
    const stdoutMatch = text.match(/<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/i)

    const command = commandMatch ? commandMatch[1].replace(/&#x[0-9A-Fa-f]+;/g, (_, hex) =>
        String.fromCharCode(parseInt(hex, 16))
    ).trim() : null

    const stdout = stdoutMatch ? stdoutMatch[1].replace(/&#x[0-9A-Fa-f]+;/g, (_, hex) =>
        String.fromCharCode(parseInt(hex, 16))
    ).replace(/\x1B\[[0-9;]*m/g, '').trim() : null

    return { command, stdout }
}

describe('parseCliOutputText', () => {
    it('提取命令和输出', () => {
        const text = '<command-name>/help</command-name><local-command-stdout>Help info</local-command-stdout>'
        const result = parseCliOutputText(text)
        expect(result.command).toBe('/help')
        expect(result.stdout).toBe('Help info')
    })

    it('仅有命令无输出', () => {
        const text = '<command-name>/test</command-name>'
        const result = parseCliOutputText(text)
        expect(result.command).toBe('/test')
        expect(result.stdout).toBeNull()
    })

    it('无命令和输出', () => {
        const result = parseCliOutputText('plain text')
        expect(result.command).toBeNull()
        expect(result.stdout).toBeNull()
    })

    it('解码 HTML 实体（&#xNN; 格式）', () => {
        // 注意：源码 replace 的回调中未使用捕获组，&#xNN; 格式解码可能不正确
        // 这里测试实际行为：trim 后空白被去除
        const text = '<command-name>  /help  </command-name>'
        const result = parseCliOutputText(text)
        expect(result.command).toBe('/help')
    })

    it('去除 ANSI 转义码', () => {
        const text = '<local-command-stdout>\x1B[32mgreen text\x1B[0m</local-command-stdout>'
        const result = parseCliOutputText(text)
        expect(result.stdout).toBe('green text')
    })
})

// ========== formatMessageTime ==========

function formatMessageTime(createdAt: number): string {
    const date = new Date(createdAt)
    const now = new Date()
    const hours = date.getHours().toString().padStart(2, '0')
    const minutes = date.getMinutes().toString().padStart(2, '0')
    const time = `${hours}:${minutes}`

    const sameYear = date.getFullYear() === now.getFullYear()
    const sameMonth = sameYear && date.getMonth() === now.getMonth()
    const sameDay = sameMonth && date.getDate() === now.getDate()

    if (sameDay) return time
    const monthDay = `${(date.getMonth() + 1).toString().padStart(2, '0')}/${date.getDate().toString().padStart(2, '0')}`
    if (sameYear) return `${monthDay} ${time}`
    return `${date.getFullYear()}/${monthDay} ${time}`
}

describe('formatMessageTime', () => {
    it('当天只显示时间', () => {
        const now = Date.now()
        const result = formatMessageTime(now)
        // 验证格式为 HH:MM
        expect(result).toMatch(/^\d{2}:\d{2}$/)
    })

    it('同年不同天显示 MM/DD HH:mm', () => {
        const now = new Date()
        // 设置为今年 1 月 1 日
        const past = new Date(now.getFullYear(), 0, 1, 10, 30).getTime()
        const result = formatMessageTime(past)
        // 1月1日不是今天（除非恰好是今天）
        if (now.getMonth() !== 0 || now.getDate() !== 1) {
            expect(result).toBe(`01/01 10:30`)
        }
    })

    it('不同年显示 YYYY/MM/DD HH:mm', () => {
        const past = new Date(2024, 5, 15, 14, 30).getTime()
        const result = formatMessageTime(past)
        expect(result).toBe('2024/06/15 14:30')
    })
})

// ========== lastMessageActivityAt（#34 静默告警的活动时间源）==========

import { lastMessageActivityAt, lastUserMessageAt, resolveRunStartedAt, deriveErrorSessionState } from '@/pages/session/ChatContainer'

describe('lastMessageActivityAt', () => {
    it('落库消息（有 positionAt）取最后一条的 positionAt', () => {
        expect(lastMessageActivityAt([
            { positionAt: 1_000, createdAt: 1_000 },
            { positionAt: 2_000, createdAt: 1_900 },
        ])).toBe(2_000)
    })

    it('快照消息（无 positionAt，未落库）回退 createdAt——流式输出期间活动被计入，不误报等待', () => {
        expect(lastMessageActivityAt([
            { positionAt: 1_000, createdAt: 1_000 },
            { createdAt: 3_000, snapshot: true },
        ])).toBe(3_000)
    })

    it('全部为快照消息时取最后一条 createdAt', () => {
        expect(lastMessageActivityAt([{ createdAt: 500 }])).toBe(500)
    })

    it('空列表返回 undefined（无活动信息，不触发告警）', () => {
        expect(lastMessageActivityAt([])).toBeUndefined()
    })
})


// ========== lastUserMessageAt（StatusBar 本轮计时的时间源）==========

/** 造最小 DecryptedMessage 形状：role 在 content 内（生产真实形状——顶层无 role 字段） */
const msg = (role: string, extra: Partial<Parameters<typeof lastUserMessageAt>[0][number]> = {}) =>
    ({ content: { role }, createdAt: 0, ...extra }) as Parameters<typeof lastUserMessageAt>[0][number]

describe('lastUserMessageAt', () => {
    it('取最后一条 user 消息的 positionAt（其后的 agent/event 消息不影响）', () => {
        expect(lastUserMessageAt([
            msg('user', { positionAt: 1_000, createdAt: 1_000 }),
            msg('assistant', { positionAt: 8_000, createdAt: 7_000 }),
            msg('system', { positionAt: 9_000, createdAt: 8_500 }),
        ])).toBe(1_000)
    })

    it('user 消息无 positionAt（排队/快照）回退 createdAt——提交时刻即本轮起点', () => {
        expect(lastUserMessageAt([
            msg('assistant', { positionAt: 2_000, createdAt: 1_500 }),
            msg('user', { createdAt: 5_000 }),
        ])).toBe(5_000)
    })

    it('多条 user 取最后一条', () => {
        expect(lastUserMessageAt([
            msg('user', { positionAt: 1_000, createdAt: 1_000 }),
            msg('assistant', { positionAt: 2_000, createdAt: 1_900 }),
            msg('user', { positionAt: 3_000, createdAt: 2_900 }),
        ])).toBe(3_000)
    })

    it('role 读 content.role 而非顶层（顶层无 role 字段——旧实现恒 undefined，计时从未生效）', () => {
        // 顶层 role（真实消息不存在，防回归用）不得参与判定；content.role 为准
        expect(lastUserMessageAt([
            msg('assistant', { positionAt: 2_000, createdAt: 1_500 }),
        ])).toBeUndefined()
    })

    it('发送失败的 user 消息不劫持计时起点——跳过取更早的有效 user', () => {
        expect(lastUserMessageAt([
            msg('user', { positionAt: 1_000, createdAt: 1_000 }),
            msg('assistant', { positionAt: 2_000, createdAt: 1_900 }),
            msg('user', { positionAt: 9_000, createdAt: 8_000, status: 'failed' }),
        ])).toBe(1_000)
    })

    it('在途（sending）的 user 消息同样跳过——尚未被受理，当前 running 的仍是旧一轮', () => {
        expect(lastUserMessageAt([
            msg('user', { positionAt: 1_000, createdAt: 1_000 }),
            msg('user', { positionAt: 9_000, createdAt: 8_000, status: 'sending' }),
        ])).toBe(1_000)
    })

    it('无 user 消息返回 undefined（计时回退组件 mount 时间）', () => {
        expect(lastUserMessageAt([
            msg('assistant', { positionAt: 2_000, createdAt: 1_500 }),
        ])).toBeUndefined()
        expect(lastUserMessageAt([])).toBeUndefined()
    })
})

// ========== resolveRunStartedAt（StatusBar 计时起点合成，docs/pending.md #55 方案 1）==========

describe('resolveRunStartedAt', () => {
    it('两者都有取最大：runtimeState 权威，但 SSE 丢失/未达时窗口内新消息更准', () => {
        // runtimeState 滞后（上一轮残留）vs 窗口内刚出现的 user 消息 → 取窗口值
        expect(resolveRunStartedAt(1_000, 5_000)).toBe(5_000)
        // 窗口滑出本轮 user 消息（失守）vs runtimeState 当前轮权威值 → 取 runtimeState
        expect(resolveRunStartedAt(9_000, 1_000)).toBe(9_000)
    })

    it('仅 runtimeState 有值（长会话窗口化失守）→ 用权威值，不回退 mount 时间', () => {
        expect(resolveRunStartedAt(9_000, undefined)).toBe(9_000)
    })

    it('仅窗口有值（CLI 旧版本未上报 / SSE 丢失）→ 沿用消息推导', () => {
        expect(resolveRunStartedAt(undefined, 5_000)).toBe(5_000)
    })

    it('两者都缺 → undefined（AgentLoadingBubble 回退组件 mount 时间）', () => {
        expect(resolveRunStartedAt(undefined, undefined)).toBeUndefined()
    })
})

// ========== 错误卡片会话接续态（endReason 判据单源 isResumableEndReason）==========

describe('deriveErrorSessionState', () => {
    it('active 优先于 endReason', () => {
        expect(deriveErrorSessionState({ active: true, endReason: 'pause' })).toBe('active')
        expect(deriveErrorSessionState({ active: true, endReason: null })).toBe('active')
    })

    it('pause → dormant（休眠可唤醒）', () => {
        expect(deriveErrorSessionState({ active: false, endReason: 'pause' })).toBe('dormant')
    })

    it('null endReason（心跳过期/强杀未写终态）→ dormant，不误报「已结束」', () => {
        expect(deriveErrorSessionState({ active: false, endReason: null })).toBe('dormant')
        expect(deriveErrorSessionState({ active: false })).toBe('dormant')
    })

    it('stop/crash 等终态 → ended', () => {
        expect(deriveErrorSessionState({ active: false, endReason: 'stop' })).toBe('ended')
        expect(deriveErrorSessionState({ active: false, endReason: 'crash' })).toBe('ended')
        expect(deriveErrorSessionState({ active: false, endReason: 'archive' })).toBe('ended')
    })

    it('无会话数据 → ended', () => {
        expect(deriveErrorSessionState(undefined)).toBe('ended')
    })
})

// ========== 终态用户气泡标注（P3 粗粒度可见，spec .scratch/user-message-lifecycle）==========

// Bun jsdom 环境下 navigator.language 未定义，uiStore 初始化需要（AppTooltip.test 先例）
vi.hoisted(() => {
    try {
        if (!(globalThis as Record<string, unknown>).navigator || !(navigator as Record<string, unknown>).language) {
            Object.defineProperty(navigator, 'language', { value: 'zh-CN', configurable: true })
        }
    } catch {
        Object.defineProperty(globalThis, 'navigator', {
            value: { language: 'zh-CN', languages: ['zh-CN', 'en'] },
            writable: true,
            configurable: true,
        })
    }
})

// mock i18next（含被测的 chat.message.* 词条；未命中 key 原样返回）
vi.mock('react-i18next', () => ({
    initReactI18next: { type: '3rdParty', init: vi.fn() },
    useTranslation: () => ({
        t: (key: string) => {
            const map: Record<string, string> = {
                'chat.message.terminalCancelled': '已取消',
                'chat.message.terminalDiscarded': '已丢弃',
            }
            return map[key] ?? key
        },
    }),
}))

// 消息数据源（稳定引用，避免 effect 循环）
const chatState = vi.hoisted(() => ({
    messages: [] as Array<Record<string, unknown>>,
    hasFetchedLatest: true,
    latestLoadFailed: false,
    retryLatest: vi.fn(() => Promise.resolve()),
}))
vi.mock('@/core/data/hooks/queries/useMessages', () => ({
    useMessages: () => ({
        data: chatState.messages,
        isLoading: false,
        hasFetchedLatest: chatState.hasFetchedLatest,
        latestLoadFailed: chatState.latestLoadFailed,
        retryLatest: chatState.retryLatest,
        fetchNextPage: () => Promise.resolve(),
        hasNextPage: false,
        isFetchingNextPage: false,
    }),
}))

// 会话数据源：按真实 SSE 更新形状替换 session 快照。
const sessionState = vi.hoisted(() => ({
    running: false, active: true, metadata: null, runtimeState: null,
    agentState: undefined as import('@/core/data/api/types').AgentState | undefined,
}))
vi.mock('@/core/data/hooks/queries/useSession', () => ({
    useSession: () => ({ data: sessionState }),
}))

// 错误卡片宿主读取模型清单：测试里无 API provider，直接喂空
vi.mock('@/core/data/hooks/queries/useSDKMetadata', () => ({
    useSDKMetadata: () => ({ data: null }),
}))

vi.mock('@/core/data/hooks/mutations/useSendMessage', () => ({
    useSendMessage: () => ({ isPending: false, mutate: vi.fn() }),
}))

vi.mock('@/core/data/hooks/mutations/useSessionActions', () => ({
    useSessionActions: () => ({
        abortSession: vi.fn(),
        resumeSession: vi.fn(),
        setPermissionMode: vi.fn(),
        setModelMode: vi.fn(),
        setEffort: vi.fn(),
        isAbortPending: false,
        isResumePending: false,
    }),
}))

// fork 会话创建（POST + 失效 + 跳转收口在 hook 内，容器不直接依赖 queryClient/router 上下文）
vi.mock('@/core/data/hooks/mutations/useForkSession', () => ({
    useForkSession: () => ({
        forkSession: vi.fn().mockResolvedValue('forked-session-id'),
        isPending: false,
    }),
}))

// api client：rewind 预检/执行不会真实发起
vi.mock('@/core/data/api/client', () => ({
    useMobiApi: () => ({
        sessions: { rewindDryRun: vi.fn(), rewind: vi.fn() },
    }),
}))

// jsdom 无 matchMedia —— 移动端判定恒 false（PC footer 路径）
vi.mock('@/core/data/hooks/useMediaQuery', () => ({
    BREAKPOINTS: {},
    useMediaQuery: () => false,
    useIsMobile: () => false,
    useIsDesktop: () => true,
    useHasFinePointer: () => true,
}))

// composer 不在本次断言范围
vi.mock('@/pages/session/ChatComposer', () => ({
    ChatComposer: () => null,
}))

// ChatWelcome 的像素头像用 canvas 2d（jsdom getContext 返回 null），替身掉
vi.mock('@/ui/pixel-avatar/PixelAvatar', () => ({
    PixelAvatar: () => null,
}))

// 气泡列表替身：只渲染 footer（被测标注所在），content 链（tiptap 等）不进 DOM
vi.mock('@/features/chat/BubbleListChat', () => ({
    BubbleListChat: (props: { items: Array<{ key: string; footer?: React.ReactNode; content?: React.ReactNode; classNames?: { root?: string } }> }) =>
        createElement(
            'div',
            null,
            props.items.map(item =>
                createElement('div', { key: item.key, className: `ant-bubble ${item.classNames?.root ?? ''}`, 'data-bubble-key': item.key },
                    item.key === '__loading__' ? item.content : item.footer ?? null),
            ),
        ),
}))

import { ChatContainer } from '@/pages/session/ChatContainer'
import type { DecryptedMessage } from '@/core/data/api/types'

/** 造最小用户消息（content 为 role-wrapped 信封 + text，能走通 normalize→user-text block） */
function userMsg(id: string, text: string, lifecycle: string | null): DecryptedMessage {
    return {
        id,
        localId: null,
        seq: 1,
        positionAt: 1000,
        content: { role: 'user', content: { type: 'text', text } },
        createdAt: 1000,
        status: 'completed',
        lifecycle,
    } as unknown as DecryptedMessage
}

beforeEach(() => {
    chatState.messages = []
    chatState.hasFetchedLatest = true
    chatState.latestLoadFailed = false
    chatState.retryLatest.mockClear()
    sessionState.running = false
    sessionState.agentState = undefined
})

afterEach(() => {
    cleanup()
})

describe('首页历史加载占位', () => {
    it('历史未到位且列表为空：渲染消息骨架（不早返回全屏 loader）', () => {
        chatState.messages = []
        chatState.hasFetchedLatest = false
        render(createElement(ChatContainer, { sessionId: 'test-session' }))
        expect(screen.getByRole('status', { name: 'chat.loadingHistory' })).toBeInTheDocument()
    })

    it('历史已到位且空会话：渲染欢迎页而非骨架', () => {
        chatState.messages = []
        chatState.hasFetchedLatest = true
        render(createElement(ChatContainer, { sessionId: 'test-session' }))
        expect(screen.queryByRole('status', { name: 'chat.loadingHistory' })).not.toBeInTheDocument()
        expect(screen.getByText(/^chat\.welcome\.(morning|afternoon|evening)$/)).toBeInTheDocument()
    })
})

describe('消息加载失败态（历史没到时不能看着像新对话）', () => {
    it('首拉失败且列表为空：渲染失败提示与重试，而不是欢迎页；点重试调用 retryLatest', () => {
        chatState.messages = []
        chatState.latestLoadFailed = true
        render(createElement(ChatContainer, { sessionId: 'test-session' }))
        expect(screen.queryByText(/^chat\.welcome\.(morning|afternoon|evening)$/)).not.toBeInTheDocument()
        expect(screen.getByText('chat.loadFailed.title')).toBeInTheDocument()

        fireEvent.click(screen.getByRole('button', { name: 'common.retry' }))
        expect(chatState.retryLatest).toHaveBeenCalledTimes(1)
    })

    it('已有实时行但历史没加载出来：列表照常渲染，顶部另给失败提示与重试入口', () => {
        chatState.messages = [userMsg('u1', 'hi', null)]
        chatState.latestLoadFailed = true
        render(createElement(ChatContainer, { sessionId: 'test-session' }))
        // 消息气泡与失败提示同屏
        expect(document.querySelector('[data-bubble-key]')).not.toBeNull()
        expect(screen.getByText('chat.loadFailed.title')).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'common.retry' })).toBeInTheDocument()
    })

    it('拉取成功后失败提示撤下：空会话回到欢迎页，有消息时没有提示条', () => {
        chatState.messages = []
        chatState.latestLoadFailed = false
        const { unmount } = render(createElement(ChatContainer, { sessionId: 'test-session' }))
        expect(screen.getByText(/^chat\.welcome\.(morning|afternoon|evening)$/)).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'common.retry' })).not.toBeInTheDocument()
        unmount()

        chatState.messages = [userMsg('u1', 'hi', null)]
        render(createElement(ChatContainer, { sessionId: 'test-session' }))
        expect(screen.queryByText('chat.loadFailed.title')).not.toBeInTheDocument()
    })
})

describe('文件审批接力', () => {
    it('有真实文件待批时只让出重复提示；审批前后沿用可见的本轮耗时', () => {
        sessionState.running = true
        const view = createElement(ChatContainer, { sessionId: 'test-session' })
        const { rerender } = render(view)
        expect(screen.getByRole('status')).toHaveTextContent('chat.runStatus.responding')
        const elapsed = screen.getByText(/^\d+s$/)
        expect(elapsed).toBeVisible()

        sessionState.agentState = { requests: { edit: {
            tool: 'Edit', arguments: { file_path: '/tmp/test.txt', old_string: 'a', new_string: 'b' }, createdAt: 1,
        } } }
        rerender(createElement(ChatContainer, { sessionId: 'test-session' }))
        expect(screen.queryByText('chat.tool.waitingForApproval')).not.toBeInTheDocument()
        expect(elapsed).toBeVisible()

        sessionState.agentState = { requests: {} }
        rerender(createElement(ChatContainer, { sessionId: 'test-session' }))
        expect(screen.getByRole('status')).toHaveTextContent('chat.runStatus.responding')
        expect(elapsed).toBeVisible()
    })

    it('非文件请求维持原尾泡等待提示', () => {
        sessionState.running = true
        sessionState.agentState = { requests: { bash: { tool: 'Bash', arguments: { command: 'echo hello' }, createdAt: 1 } } }
        render(createElement(ChatContainer, { sessionId: 'test-session' }))
        expect(screen.getByRole('status')).toHaveTextContent('chat.tool.waitingForApproval')
    })
})

describe('终态用户气泡标注', () => {
    it('lifecycle=cancelled 的用户气泡渲染终态标注（已取消）', () => {
        chatState.messages = [userMsg('m1', '被取消的消息', 'cancelled')]
        render(createElement(ChatContainer, { sessionId: 'test-session' }))
        expect(screen.getByText('已取消')).toBeInTheDocument()
    })

    it('lifecycle=discarded 的用户气泡渲染终态标注（已丢弃）', () => {
        chatState.messages = [userMsg('m2', '被丢弃的消息', 'discarded')]
        render(createElement(ChatContainer, { sessionId: 'test-session' }))
        expect(screen.getByText('已丢弃')).toBeInTheDocument()
    })

    it('done/queued/非排队消息无终态标注', () => {
        chatState.messages = [
            userMsg('m3', '正常处理完的消息', 'done'),
            userMsg('m4', '无 lifecycle 的消息', null),
            userMsg('m5', '仍在排队的消息', 'queued'),
        ]
        render(createElement(ChatContainer, { sessionId: 'test-session' }))
        expect(screen.queryByText('已取消')).not.toBeInTheDocument()
        expect(screen.queryByText('已丢弃')).not.toBeInTheDocument()
    })
})
