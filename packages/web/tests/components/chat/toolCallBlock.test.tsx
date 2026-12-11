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
 * ToolCallRenderer 审批中（pending）渲染测试
 * 验证：审批请求出现时，chat 区也渲染工具卡片（不因 hasPermission return null 而隐藏）
 */

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { act, render, screen, cleanup, fireEvent, within } from '@testing-library/react'
import { TasksPanel } from '@/features/composer/TasksPanel'
import { useForegroundTasksStore } from '@/core/data/stores/foregroundTasksStore'
import { useBackgroundTasksStore } from '@/core/data/stores/backgroundTasksStore'
import '@testing-library/jest-dom/vitest'
import { normalizeDecryptedMessage, reconcileChatBlocks, reduceChatBlocks, type ChatBlock, type ChatBlocksById } from '@/domain/chat'
import type { DecryptedMessage, MessagesResponse } from '@/core/data/api/types'
import type { MobiApi } from '@/core/data/api/client'
import { clearMessageWindow, fetchLatestMessages, fetchOlderMessages, getMessageWindowState, ingestIncomingMessages } from '@/core/data/stores/messageWindowStore'
import i18n from '@/core/config/i18n'

// mock antd X 的 Think（jsdom 下太重）：收起隐藏内容 + 标题点击切换，贴合真实组件
// 语义（CSSMotion visible=expanded）——默认展开/收起的行为锁依赖这个保真度
vi.mock('@ant-design/x', () => ({
    Think: ({ children, title, icon, expanded, onExpand }: {
        children?: React.ReactNode
        title?: React.ReactNode
        icon?: React.ReactNode
        expanded?: boolean
        onExpand?: (v: boolean) => void
    }) => (
        <div data-testid="tool-call-think" data-expanded={String(expanded)}>
            {icon}
            <div
                data-testid="tool-call-title"
                onClick={() => onExpand?.(!expanded)}
            >{title}</div>
            {expanded ? <div data-testid="tool-call-content">{children}</div> : null}
        </div>
    ),
}))

// mock 工具图标（部分 mock：保留真实导出，只替换图标节点）
vi.mock('@/ui/base/display/toolIcons', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/ui/base/display/toolIcons')>()
    return {
        ...actual,
        getToolIcon: () => <span data-testid="tool-icon" />,
        StatusToolIcon: ({ name, state }: { name: string; state: string }) => (
            <span data-testid="status-icon" data-state={state} data-name={name} />
        ),
    }
})

// mock ToolDetailDrawer：open 时渲染标记节点，供 drawer 开合断言
vi.mock('@/features/chat/tool-card/ToolDetailDrawer', () => ({
    ToolDetailDrawer: ({ open }: { open?: boolean }) =>
        open ? <div data-testid="tool-detail-drawer" role="dialog" /> : null,
}))

// mock OverflowContainer / FilePathText 为简单 div
vi.mock('@/ui/base/layout/OverflowContainer', () => ({
    OverflowContainer: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}))
vi.mock('@/ui/base/display/FilePathText', () => ({
    FilePathText: ({ path }: { path: string }) => <span>{path}</span>,
}))

// 工具行新形态的 FileChip 内部走守卫链（router hooks + api），文件级 mock
vi.mock('@tanstack/react-router', () => ({
    useNavigate: () => vi.fn(),
    useParams: () => ({ sessionId: 's1' }),
}))
vi.mock('@/core/data/api/client', async (orig) => {
    const actual = await orig<typeof import('@/core/data/api/client')>()
    return {
        ...actual,
        useMobiApi: () => ({
            sessions: {
                get: async () => ({ data: { session: { id: 's1', active: true } } }),
                resume: vi.fn(async () => ({ data: { sessionId: 's1' } })),
            },
        }),
    }
})

import { ToolCallRenderer } from '@/features/chat/blocks/toolCallBlock'

function makeWriteBlock(overrides: Partial<{ state: ChatBlock extends { kind: 'tool-call' } ? import('@/domain/chat').ChatToolCall['state'] : never }> = {}): Extract<ChatBlock, { kind: 'tool-call' }> {
    return {
        kind: 'tool-call',
        id: 'tool-write',
        localId: 'local-1',
        createdAt: 1000,
        tool: {
            id: 'tool-write',
            name: 'Write',
            input: { file_path: '/demo/hello.txt', content: 'hello' },
            state: 'pending',
            createdAt: 1000,
            startedAt: null,
            completedAt: null,
            description: null,
            permission: { id: 'tool-write', status: 'pending' },
        },
        children: [],
    } as Extract<ChatBlock, { kind: 'tool-call' }>
}

describe('前台工具转后台', () => {
    const sessionId = 'handoff-ui'
    const label = () => i18n.t('chat.runningTasks.backgroundAction')
    const task = { toolUseId: 'tool-write', taskId: 'shell-1', toolName: 'Bash' as const, description: '运行回归', startedAt: 1000 }
    const makeBash = () => {
        const block = makeWriteBlock()
        block.tool.name = 'Bash'
        block.tool.state = 'running'
        block.tool.input = { command: 'bun run test' }
        delete block.tool.permission
        return block
    }
    afterEach(() => {
        cleanup()
        useForegroundTasksStore.getState().clearSession(sessionId)
        useBackgroundTasksStore.getState().clearSession(sessionId)
    })

    it('仅已确认的前台 Bash 在两个入口有图标；任一处点击只发一个请求，不展开或跳详情', async () => {
        let resolve: (result: { data: { backgrounded: boolean } }) => void = () => {}
        const backgroundTask = vi.fn(() => new Promise<{ data: { backgrounded: boolean } }>(done => { resolve = done }))
        const api = { sessions: { backgroundTask, stopTask: vi.fn() } } as unknown as MobiApi
        const openDetails = vi.fn()
        const block = makeBash()
        useForegroundTasksStore.getState().set(sessionId, [{ toolUseId: task.toolUseId, startedAt: 1000 }])
        render(<>
            <ToolCallRenderer block={block} metadata={null} sessionId={sessionId} api={api} />
            <section aria-label="running"><TasksPanel sessionId={sessionId} api={api} onOpenToolUseId={openDetails} onClear={async () => {}} /></section>
        </>)
        expect(screen.queryByRole('button', { name: label() })).not.toBeInTheDocument()
        act(() => useForegroundTasksStore.getState().set(sessionId, [task]))
        const title = screen.getByTestId('tool-call-title')
        const panel = screen.getByRole('region', { name: 'running' })
        const inChat = within(title).getByRole('button', { name: label() })
        const inPanel = within(panel).getByRole('button', { name: label() })
        expect(inChat).toHaveTextContent(/^$/)
        fireEvent.click(inPanel)
        fireEvent.click(inChat)
        expect(backgroundTask).toHaveBeenCalledExactlyOnceWith(sessionId, task.toolUseId)
        expect(openDetails).not.toHaveBeenCalled()
        expect(screen.getByTestId('tool-call-think')).toHaveAttribute('data-expanded', 'false')
        await act(async () => resolve({ data: { backgrounded: true } }))
        expect(within(panel).getByText('运行回归')).toBeInTheDocument()
        expect(within(title).queryByLabelText(i18n.t('chat.runningTasks.backgroundRunning'))).not.toBeInTheDocument()
        act(() => useBackgroundTasksStore.getState().setTasks(sessionId, [{
            ...task, isBackground: true, status: 'running', fromForeground: true,
        }]))
        expect(within(panel).getAllByText('运行回归')).toHaveLength(1)
        expect(screen.queryByRole('button', { name: label() })).not.toBeInTheDocument()
        expect(within(title).getByLabelText(i18n.t('chat.runningTasks.backgroundRunning'))).toBeInTheDocument()
    })

    it('从头就在后台的 Bash / Agent 不显示「后台运行中」：小闪电只留给真正从前台转过去的任务', () => {
        const api = { sessions: { backgroundTask: vi.fn(), stopTask: vi.fn() } } as unknown as MobiApi
        const agent = makeBash()
        agent.tool.id = 'toolu-default-bg-agent'
        agent.tool.name = 'Agent'
        agent.tool.input = { description: '后台研究', subagent_type: 'Explore' }
        const explicitBash = makeBash()
        explicitBash.tool.input = { command: 'bun run test', run_in_background: true }
        render(<>
            <ToolCallRenderer block={agent} metadata={null} sessionId={sessionId} api={api} />
            <ToolCallRenderer block={explicitBash} metadata={null} sessionId={sessionId} api={api} />
        </>)
        const running = i18n.t('chat.runningTasks.backgroundRunning')
        const agentTask = { ...task, toolUseId: agent.tool.id, toolName: 'Agent' as const, isBackground: true, status: 'running' as const }
        const bashTask = { ...task, isBackground: true, status: 'running' as const }
        act(() => useBackgroundTasksStore.getState().setTasks(sessionId, [agentTask, bashTask]))

        expect(screen.queryByLabelText(running)).not.toBeInTheDocument()

        // 同一条后台条目只有确认是「前台转后台」的交接，原工具行才显示
        act(() => useBackgroundTasksStore.getState().setTasks(sessionId, [{ ...agentTask, fromForeground: true }, bashTask]))

        expect(within(screen.getAllByTestId('tool-call-title')[0]!).getByLabelText(running)).toBeInTheDocument()
    })

    it('不会为嵌套详情里的历史副本显示操作', () => {
        useForegroundTasksStore.getState().set(sessionId, [task])
        render(<ToolCallRenderer block={makeBash()} metadata={null} sessionId={sessionId} disableDrawer />)
        expect(screen.queryByRole('button', { name: label() })).not.toBeInTheDocument()
    })
})

describe('ToolCallRenderer 审批中（pending）渲染', () => {
    beforeEach(() => {
        vi.clearAllMocks()
    })
    afterEach(cleanup)

    it('pending 权限时渲染工具卡片（标题 + 输入预览），不因 hasPermission 隐藏', () => {
        const block = makeWriteBlock()

        render(
            <ToolCallRenderer
                block={block}
                metadata={null}
                sessionId="s1"
            />,
        )

        // 卡片本体渲染
        expect(screen.getByTestId('tool-call-think')).toBeInTheDocument()
        // 标题含工具名（Write）与文件路径
        expect(screen.getByTestId('tool-call-title').textContent).toContain('Write')
    })

    it('pending 时不渲染审批操作按钮（Allow/Deny 由 ComposerInfoPanel 承担）', () => {
        const block = makeWriteBlock()

        render(
            <ToolCallRenderer
                block={block}
                metadata={null}
                sessionId="s1"
            />,
        )

        // 审批按钮不应出现在 chat 区卡片里
        expect(screen.queryByText(/Allow/i)).not.toBeInTheDocument()
        expect(screen.queryByText(/Deny/i)).not.toBeInTheDocument()
    })

    it.each(['Bash', 'Agent'])('%s 在原卡标题行只展示一次最终耗时，不用实时指标替代', name => {
        const block = makeWriteBlock()
        block.tool.name = name
        block.tool.state = 'completed'
        block.tool.executionDurationMs = 4392
        if (name === 'Agent') block.tool.agentMetrics = { tokens: 25, toolUses: 1, durationMs: 2500 }
        render(<ToolCallRenderer block={block} metadata={null} sessionId="s1" />)
        const title = screen.getByTestId('tool-call-title').textContent ?? ''
        expect(title.match(/4\.4s/g)).toHaveLength(1)
        expect(title).not.toContain('2.5s')
    })

    it('完成态标题只按实际差异和目标展示，不再从申请内容计算行数', () => {
        const block = makeWriteBlock()
        const into = (next: typeof block) => <ToolCallRenderer block={next} metadata={null} sessionId="s1" />
        const { rerender } = render(into(block))
        const title = screen.getByTestId('tool-call-title')
        expect(title).toHaveTextContent('+1')
        const tool = { ...block.tool, state: 'completed' as const, result: 'done' }
        rerender(into({ ...block, tool }))
        expect(title).not.toHaveTextContent('+1')
        rerender(into({ ...block, tool: {
            ...tool, changedFilePath: '/demo/actual.txt',
            structuredPatch: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 2, lines: ['+a', '+b'] }],
        } }))
        expect(title).toHaveTextContent('+2')
        expect(title).toHaveTextContent('actual.txt')
        expect(title).not.toHaveTextContent('hello.txt')
    })

    it('completed 状态渲染结果（非 pending）', () => {
        const block = makeWriteBlock({ state: 'completed' })
        block.tool.result = 'wrote 1 line'
        block.tool.permission = undefined

        render(
            <ToolCallRenderer
                block={block}
                metadata={null}
                sessionId="s1"
            />,
        )

        expect(screen.getByTestId('tool-call-think')).toBeInTheDocument()
        expect(screen.getByTestId('tool-call-title').textContent).toContain('Write')
    })
})

describe('原生 SendMessage 的投递状态', () => {
    const messageId = 'e399f163-9f78-40e3-ae59-3a88e1008f4c'
    const otherMessageId = '5ffa4a1f-503e-4ef0-8ac7-1bad01c6a683'
    const inbox = '已进入对方收件箱'
    const held = '待对方放行'
    const released = '对方已放行'
    const makeOutput = (seq: number, data: unknown): DecryptedMessage => ({
        id: `row-${seq}`, localId: `local-${seq}`, seq, createdAt: seq * 1000, positionAt: seq * 1000,
        content: { role: 'agent', content: { type: 'output', data } },
    })
    const toolUse = (name = 'SendMessage', id = 'toolu-send') => ({
        type: 'tool_use', id, name, input: { to: 'recipient', message: 'hello' },
    })
    const toolResult = (id = 'toolu-send', isError = false) => ({
        type: 'tool_result', tool_use_id: id, content: 'Sent message to recipient', is_error: isError,
    })
    const use = (name?: string) => makeOutput(1, { type: 'assistant', message: { content: [toolUse(name)] } })
    const result = (data: unknown = { success: true, msg_id: messageId }, isError = false) => makeOutput(2, {
        type: 'user', tool_use_result: data, message: { content: [toolResult('toolu-send', isError)] },
    })
    const receipt = (seq: number, status: string, id = messageId) => makeOutput(seq, {
        type: 'system', subtype: 'mobi_cross_session_delivery', messageId: id, status,
    })

    function project(rows: DecryptedMessage[], prevById: ChatBlocksById = new Map()) {
        const normalized = rows.map(normalizeDecryptedMessage).filter(row => row !== null)
        return reconcileChatBlocks(reduceChatBlocks(normalized, null).blocks, prevById)
    }

    function renderCard(blocks: ChatBlock[]) {
        expect(blocks).toHaveLength(1)
        const [block] = blocks
        if (block.kind !== 'tool-call') throw new Error('投递信息应复用工具卡')
        return <ToolCallRenderer block={block} metadata={null} sessionId="s1" />
    }

    beforeEach(async () => { await i18n.changeLanguage('zh') })
    afterEach(async () => { cleanup(); await i18n.changeLanguage('en') })

    it.each([
        ['released', released],
        ['refused', '对方已拒收'],
        ['expired', '已过期'],
    ])('在同一张原卡上从收件箱、暂扣更新到 %s，迟到的 held 不回退', (status, label) => {
        const rows = [use(), result()]
        const initial = project(rows)
        const { rerender } = render(renderCard(initial.blocks))
        const card = screen.getByTestId('tool-call-think')
        expect(card).toHaveTextContent(inbox)
        expect(card).not.toHaveTextContent('已读')

        const heldRows = [...rows, receipt(3, 'held')]
        const heldProjection = project(heldRows, initial.byId)
        rerender(renderCard(heldProjection.blocks))
        expect(card).toHaveTextContent(held)
        expect(card).not.toHaveTextContent(inbox)

        const persisted = [...heldRows, receipt(4, status), receipt(5, 'held')]
        rerender(renderCard(project(persisted, heldProjection.byId).blocks))
        expect(screen.getByTestId('tool-call-think')).toBe(card)
        expect(card).toHaveTextContent(label)
        expect(card).not.toHaveTextContent(held)
    })

    it('首拉迟到不会盖过实时终态；刷新并上滚补回原卡仍可回放终态', async () => {
        const sessionId = 'send-message-replay'
        const terminal = receipt(4, 'released')
        const olderRows = [use(), result(), receipt(3, 'held')]
        const page = (messages: DecryptedMessage[], nextBeforeSeq: number | null = null): { data: MessagesResponse } => ({
            data: { messages, page: { limit: 100, beforeSeq: null, hasMore: nextBeforeSeq !== null, nextBeforeSeq } },
        })
        const api = { messages: { list: vi.fn()
            .mockResolvedValueOnce(page(olderRows))
            .mockResolvedValueOnce(page([terminal], 4))
            .mockResolvedValueOnce(page(olderRows)),
        } } as unknown as MobiApi
        const blocks = () => project(getMessageWindowState(sessionId).messages).blocks

        const pending = fetchLatestMessages(api, sessionId)
        ingestIncomingMessages(sessionId, [terminal])
        expect(blocks()).toEqual([])
        await pending
        const { unmount } = render(renderCard(blocks()))
        expect(screen.getByTestId('tool-call-think')).toHaveTextContent(released)
        unmount()

        clearMessageWindow(sessionId)
        await fetchLatestMessages(api, sessionId)
        expect(blocks()).toEqual([])
        await fetchOlderMessages(api, sessionId)
        render(renderCard(blocks()))
        expect(screen.getByTestId('tool-call-think')).toHaveTextContent(released)
        clearMessageWindow(sessionId)
    })

    it('已入收件箱的状态英文同样不宣称已读', async () => {
        await i18n.changeLanguage('en')
        render(renderCard(project([use(), result()]).blocks))
        expect(screen.getByTestId('tool-call-think')).toHaveTextContent("In recipient’s inbox")
    })

    it('晚到的调用及结果可以消费已先入窗的回执，孤立回执不占聊天行', () => {
        const early = receipt(3, 'released')
        expect(project([early]).blocks).toEqual([])
        render(renderCard(project([early, result(), use()]).blocks))
        expect(screen.getByTestId('tool-call-think')).toHaveTextContent(released)
    })

    it('不匹配的回执、临时快照及用户正文内仿写的回执不能改原卡', () => {
        const syntheticReceipt = { type: 'system', subtype: 'mobi_cross_session_delivery', messageId, status: 'released' }
        const message: DecryptedMessage = { id: 'user', seq: 6, localId: null, createdAt: 6000, content: {
            role: 'user', content: JSON.stringify(syntheticReceipt),
        } }
        const projected = project([use(), result(), receipt(3, 'released', otherMessageId),
            { ...receipt(4, 'released'), snapshot: true }, receipt(5, 'read'), message])
        expect(projected.blocks.map(block => block.kind)).toEqual(['tool-call', 'user-text'])
        render(renderCard(projected.blocks.slice(0, 1)))
        expect(screen.getByTestId('tool-call-think')).toHaveTextContent(inbox)
    })

    it.each([
        ['Mobi 工具', [use('mcp__mobi-apps__send_message_to_session'), result()]],
        ['未知原调用', [result()]],
        ['失败结果', [use(), result({ success: true, msg_id: messageId }, true)]],
        ['业务未发送', [use(), result({ success: false, msg_id: messageId })]],
        ['无消息 ID', [use(), result({ success: true })]],
    ])('%s 不产生投递状态', (_, rows) => {
        render(renderCard(project([...rows, receipt(3, 'released')]).blocks))
        const card = screen.getByTestId('tool-call-think')
        expect(card).not.toHaveTextContent(inbox)
        expect(card).not.toHaveTextContent(released)
    })

    it('批量结果中的其他工具不能把自己的消息 ID 归到原生 SendMessage', () => {
        const calls = makeOutput(1, { type: 'assistant', message: { content: [
            toolUse('Read', 'toolu-other'), toolUse(),
        ] } })
        const results = makeOutput(2, { type: 'user', message: { content: [toolResult('toolu-other'), toolResult()] },
            tool_use_result: [{ success: true, msg_id: messageId }, { success: true, msg_id: otherMessageId }],
        })
        const projected = project([calls, results, receipt(3, 'released')])
        expect(projected.blocks).toHaveLength(2)
        render(renderCard(projected.blocks.slice(1)))
        expect(screen.getByTestId('tool-call-think')).toHaveTextContent(inbox)
        expect(screen.getByTestId('tool-call-think')).not.toHaveTextContent(released)
    })
})

describe('Auto 审查结果的工具行', () => {
    const toolId = 'toolu-auto'
    const toolInput = { command: 'printf "hello"' }
    const deniedText = 'Permission for this action was denied by the Claude Code auto mode classifier. Reason: A specific custom rule'
    const uncheckedText = 'Auto mode cannot determine the safety of Bash.'
    const output = (seq: number, data: unknown): DecryptedMessage => ({
        id: `auto-${seq}`, localId: `auto-${seq}`, seq, createdAt: seq * 1000, positionAt: seq * 1000,
        content: { role: 'agent', content: { type: 'output', data } },
    })
    const use = output(1, { type: 'assistant', message: { content: [
        { type: 'tool_use', id: toolId, name: 'Bash', input: toolInput },
    ] } })
    const denial = (message: string, reasonType = 'classifier', id = toolId) => output(2, {
        type: 'system', subtype: 'permission_denied', tool_use_id: id, tool_name: 'Bash',
        decision_reason_type: reasonType, message,
    })
    const result = (content: string, isError = true) => output(3, { type: 'user', message: { content: [
        { type: 'tool_result', tool_use_id: toolId, content, is_error: isError },
    ] } })
    const turn = (fields: Record<string, unknown> = {}, id = toolId, extra = {}) => output(5, {
        type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: '本轮正常结束',
        permission_denials: [{ tool_use_id: id, tool_name: 'Bash', tool_input: toolInput, ...fields }], ...extra,
    })

    function project(rows: DecryptedMessage[], byId: ChatBlocksById = new Map()) {
        return reconcileChatBlocks(reduceChatBlocks(rows.map(normalizeDecryptedMessage).filter(row => row !== null), null).blocks, byId)
    }

    function card(blocks: ChatBlock[]) {
        const [tool] = blocks.filter(block => block.kind === 'tool-call')
        return <ToolCallRenderer block={tool} metadata={null} sessionId="s1" />
    }

    beforeEach(async () => { await i18n.changeLanguage('zh') })
    afterEach(async () => { cleanup(); await i18n.changeLanguage('en') })

    it.each([
        ['Auto 已拒绝', deniedText, {}],
        ['Auto 未完成审查', uncheckedText, { auto_mode_unchecked: 'no_verdict' }],
        ['Auto 未完成审查', uncheckedText, { autoModeUnchecked: 'no_check_in_session' }],
    ])('终态晚到时在同一折叠工具行显示「%s」，重放一致且保留详情原文', (label, text, fields) => {
        const rows = [use, denial(text), result(text)]
        const before = project(rows)
        expect(before.blocks.map(block => block.kind)).toEqual(['tool-call'])
        const { rerender, unmount } = render(card(before.blocks))
        const title = screen.getByTestId('tool-call-title')
        expect(title).not.toHaveTextContent(/Auto /)
        expect(screen.getByTestId('status-icon')).toHaveAttribute('data-state', 'error')

        const after = project([...rows, turn(fields)], before.byId)
        expect(after.blocks.map(block => block.kind)).toEqual(['tool-call', 'agent-event'])
        rerender(card(after.blocks))
        expect(screen.getByTestId('tool-call-title')).toBe(title)
        expect(title).toHaveTextContent(label)
        expect(screen.queryByText(text)).not.toBeInTheDocument()
        fireEvent.click(title)
        expect(screen.getByTestId('tool-call-content')).toHaveTextContent(text)
        unmount()

        render(card(project([use, turn(fields), result(text), denial(text)]).blocks))
        expect(screen.getByTestId('tool-call-title')).toHaveTextContent(label)
        expect(screen.getByTestId('tool-call-think')).toHaveAttribute('data-expanded', 'false')
    })

    it.each([
        ['手动拒绝', [denial(deniedText, 'permissionPromptTool'), turn()]],
        ['原因未知，不从缺字段推断明确拒绝', [denial(uncheckedText), turn()]],
        ['缺少原生拒绝事件，不凭工具结果正文推断', [turn()]],
        ['其他工具的未审查终态', [denial(deniedText), turn({ auto_mode_unchecked: 'no_verdict' }, 'other')]],
        ['其他工具的明确拒绝', [denial(deniedText, 'classifier', 'other'), turn()]],
        ['未知审查标记', [denial(deniedText), turn({ auto_mode_unchecked: 'unknown' })]],
        ['拒绝事件只存在于快照', [{ ...denial(deniedText), snapshot: true }, turn()]],
        ['回合结果只存在于快照', [denial(deniedText), { ...turn(), snapshot: true }]],
    ])('%s 不添加 Auto 标签', (_, evidence) => {
        render(card(project([use, result(deniedText), ...evidence]).blocks))
        expect(screen.getByTestId('tool-call-title')).not.toHaveTextContent(/Auto /)
    })

    it('再次收到无标记条目时不盖过未审查证据，中断终态也能保留原工具说明', () => {
        const rows = [use, denial(deniedText), result(uncheckedText),
            turn({ auto_mode_unchecked: 'no_verdict' }, toolId, { terminal_reason: 'aborted_streaming' }), { ...turn(), id: 'duplicate-turn' }]
        const after = project(rows)
        expect(after.blocks).toContainEqual(expect.objectContaining({ kind: 'agent-event', event: expect.objectContaining({ type: 'aborted' }) }))
        render(card(after.blocks))
        const title = screen.getByTestId('tool-call-title')
        expect(title).toHaveTextContent('Auto 未完成审查')
        expect(title).not.toHaveTextContent('Auto 已拒绝')
    })

    it('只标注失败工具，真正的回合错误仍按原终态保留', () => {
        const after = project([use, result(uncheckedText), turn({ auto_mode_unchecked: 'no_verdict' }, toolId, {
            is_error: true, errors: ['本轮因未审查失败'],
        })])
        const event = after.blocks.find(block => block.kind === 'agent-event')
        expect(event?.event).toMatchObject({ type: 'turn-result', error: '本轮因未审查失败' })
        render(card(after.blocks))
        expect(screen.getByTestId('tool-call-title')).toHaveTextContent('Auto 未完成审查')
        cleanup()
        render(card(project([use, result('executed', false), turn({ auto_mode_unchecked: 'no_verdict' })]).blocks))
        expect(screen.getByTestId('tool-call-title')).not.toHaveTextContent(/Auto /)
        expect(screen.getByTestId('status-icon')).toHaveAttribute('data-state', 'completed')
    })
})

describe('ToolCallRenderer 工具行新形态（动词 + chip + 统计）', () => {
    beforeEach(() => {
        vi.clearAllMocks()
    })
    afterEach(cleanup)

    function makeEditBlock(): Extract<ChatBlock, { kind: 'tool-call' }> {
        return {
            kind: 'tool-call',
            id: 'tool-edit',
            localId: 'local-2',
            createdAt: 1000,
            tool: {
                id: 'tool-edit',
                name: 'Edit',
                input: { file_path: '/demo/src/a.ts', old_string: 'proposal', new_string: 'request' },
                structuredPatch: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 3, lines: ['-a', '-b', '+x', '+y', '+z'] }],
                state: 'completed',
                createdAt: 1000,
                startedAt: null,
                completedAt: null,
                description: null,
                permission: undefined,
            },
            children: [],
        } as unknown as Extract<ChatBlock, { kind: 'tool-call' }>
    }

    it('Edit 标题渲染动词 + 可点击 chip + diff 统计，替代 Edit(path) 文字形态', () => {
        render(<ToolCallRenderer block={makeEditBlock()} metadata={null} sessionId="s1" />)
        const title = screen.getByTestId('tool-call-title')
        const chip = title.querySelector('a.tool-chip-link')
        expect(chip).not.toBeNull()
        expect(chip).toHaveAttribute('href', expect.stringContaining('mobi://file/open'))
        expect(title.textContent).toContain('Edit')
        expect(title.textContent).toContain('+3')
        expect(title.textContent).toContain('−2')
        // 旧形态文字不再出现
        expect(title.textContent).not.toContain('Edit(/demo/src/a.ts)')
    })

    it.each([null, '运行回归测试'])('Bash 描述为 %j 时，只有无描述才让标题展示命令', (description) => {
        const block = {
            kind: 'tool-call',
            id: 'tool-bash',
            localId: 'local-3',
            createdAt: 1000,
            tool: {
                id: 'tool-bash',
                name: 'Bash',
                input: { command: 'bun run test' },
                result: { stdout: 'ok' },
                state: 'completed',
                createdAt: 1000,
                startedAt: null,
                completedAt: null,
                description,
                permission: undefined,
            },
            children: [],
        } as unknown as Extract<ChatBlock, { kind: 'tool-call' }>

        render(<ToolCallRenderer block={block} metadata={null} sessionId="s1" />)
        const title = screen.getByTestId('tool-call-title')
        if (description) {
            expect(title).toHaveTextContent(description)
            expect(title).not.toHaveTextContent('bun run test')
        } else {
            expect(title).toHaveTextContent('bun run test')
            expect(title.querySelector('a.tool-chip-link')).toBeNull()
        }
        fireEvent.click(title)
        expect(screen.getByTestId('tool-call-content')).toHaveTextContent('bun run test')
    })
})

describe('ToolCallBlock 后台 Agent drawer（批次 B，spec D5）', () => {
    afterEach(cleanup)

    function makeBgAgentBlock(): Extract<ChatBlock, { kind: 'tool-call' }> {
        return {
            kind: 'tool-call',
            id: 'tool-bg-agent',
            localId: null,
            createdAt: 1000,
            tool: {
                id: 'tool-bg-agent',
                name: 'Agent',
                input: { prompt: 'x', run_in_background: true },
                state: 'running',
                createdAt: 1000,
                startedAt: 1000,
                completedAt: null,
                description: null,
                agentSummary: '后台研究中…',
            },
            children: [],
        } as Extract<ChatBlock, { kind: 'tool-call' }>
    }

    it('isBgAgent（run_in_background input）的 Agent 卡片点击打开 drawer', () => {
        render(
            <ToolCallRenderer
                block={makeBgAgentBlock()}
                metadata={null}
                sessionId="s1"
            />,
        )

        // 初始不打开 drawer；「查看详情」在卡片内容里，先点标题展开（真实 Think 语义）
        expect(screen.queryByTestId('tool-detail-drawer')).not.toBeInTheDocument()
        fireEvent.click(screen.getByTestId('tool-call-title'))
        // 点击「查看详情」入口（stopPropagation 后走 handleViewDetail）
        fireEvent.click(screen.getByTestId('tool-view-detail'))
        expect(screen.getByTestId('tool-detail-drawer')).toBeInTheDocument()
    })

    it('disableDrawer（drawer 内嵌套块）不渲染「查看详情」死链入口（review fix2 C4）', () => {
        render(
            <ToolCallRenderer
                block={makeBgAgentBlock()}
                metadata={null}
                sessionId="s1"
                disableDrawer
            />,
        )

        // 入口隐藏：展开后也不渲染（drawer 内点击本就无响应的死链不再渲染）
        fireEvent.click(screen.getByTestId('tool-call-title'))
        expect(screen.queryByTestId('tool-view-detail')).not.toBeInTheDocument()
        expect(screen.queryByTestId('tool-detail-drawer')).not.toBeInTheDocument()
    })
})

describe('ToolCallRenderer 问答卡（AskUserQuestion）默认展开（2026-10-31 用户决策）', () => {
    afterEach(cleanup)

    function makeAskBlock(): Extract<ChatBlock, { kind: 'tool-call' }> {
        return {
            kind: 'tool-call',
            id: 'tool-ask',
            localId: null,
            createdAt: 1000,
            tool: {
                id: 'tool-ask',
                name: 'AskUserQuestion',
                input: {
                    questions: [
                        { header: '修法确认', question: '根因修正后，按哪个方案修？', multiSelect: false, options: [{ label: '按修正方案修（推荐）', description: null, preview: null }] },
                        { header: '发布', question: '顺带报上游吗？', multiSelect: false, options: [{ label: '报', description: null, preview: null }] },
                    ],
                },
                state: 'completed',
                createdAt: 1000,
                startedAt: 1000,
                completedAt: 2000,
                description: null,
                permission: {
                    id: 'tool-ask',
                    status: 'approved',
                    answers: { '根因修正后，按哪个方案修？': ['按修正方案修（推荐）'] },
                },
                result: '"根因修正后，按哪个方案修？"="按修正方案修（推荐）"',
            },
            children: [],
        } as unknown as Extract<ChatBlock, { kind: 'tool-call' }>
    }

    it('挂载即展开：问题与答案直接可见，无需点击（问答摘要两行形态在 AskUserQuestionView.test 锁）', () => {
        render(<ToolCallRenderer block={makeAskBlock()} metadata={null} sessionId="s1" />)

        const content = screen.getByTestId('tool-call-content')
        expect(content.textContent).toContain('根因修正后，按哪个方案修？')
        expect(content.textContent).toContain('按修正方案修（推荐）')
        // 旧「→ 同行连接」形态不再出现（问题/答案分离的 DOM 结构归视图层测试）
        expect(content.textContent).not.toContain('→')
    })

    it('其他工具默认收起：内容不渲染，点标题后才展开', () => {
        const block = makeWriteBlock({ state: 'completed' })
        block.tool.result = 'wrote 1 line'
        block.tool.permission = undefined

        render(<ToolCallRenderer block={block} metadata={null} sessionId="s1" />)

        expect(screen.queryByTestId('tool-call-content')).not.toBeInTheDocument()
        fireEvent.click(screen.getByTestId('tool-call-title'))
        expect(screen.getByTestId('tool-call-content')).toBeInTheDocument()
    })
})
