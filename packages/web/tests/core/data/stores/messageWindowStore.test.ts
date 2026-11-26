import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
    getMessageWindowState,
    subscribeMessageWindow,
    clearMessageWindow,
    fetchLatestMessages,
    fetchOlderMessages,
    ingestIncomingMessages,
    ingestSnapshotDelta,
    appendOptimisticMessage,
    removeOptimisticMessage,
    markMessagesSubmitted,
    updateMessageStatus,
    reconcileLatestMessages,
    withdrawFrom,
    removeQueuedMessages,
    markSessionActivity,
    _resetForTest,
    _internal,
} from '@/core/data/stores/messageWindowStore'
import type { MobiApi } from '@/core/data/api/client'
import type { DecryptedMessage } from '@mobi/shared'
import type { MessageStatus } from '@/core/data/api/types'

// 测试用 api stub：messages.list 返回指定页
function makeApi(pages: { messages: DecryptedMessage[]; page: { hasMore: boolean; nextBeforeSeq: number | null } }[]): MobiApi {
    let callIdx = 0
    return {
        messages: { list: async (_sid: string, _opts: { beforeSeq?: number | null }) => ({ data: pages[callIdx++] }) },
    } as unknown as MobiApi
}

function msg(id: string, seq: number | null): DecryptedMessage {
    return {
        id,
        seq,
        localId: null,
        lifecycleAt: null,
        lifecycle: null,
        positionAt: seq ?? 0,
        createdAt: seq ?? 0,
        content: { role: 'user', content: { type: 'text', text: id } },
        snapshot: false,
    } as unknown as DecryptedMessage
}

describe('messageWindowStore 基建', () => {
    beforeEach(() => _resetForTest())

    it('空 session 返回 EMPTY_STATE', () => {
        const s = getMessageWindowState('s1')
        expect(s.messages).toEqual([])
        expect(s.hasMore).toBe(false)
        expect(s.isLoading).toBe(false)
    })

    it('subscribe 收到通知 + 取消订阅后不再通知', () => {
        const listener = vi.fn()
        const unsub = subscribeMessageWindow('s1', listener)
        clearMessageWindow('s1')
        expect(listener).toHaveBeenCalled()
        listener.mockClear()
        unsub()
        clearMessageWindow('s1')
        expect(listener).not.toHaveBeenCalled()
    })

    it('getMessageWindowState 首次访问 auto-create + 二次返回同引用（state 持久）', () => {
        const s1 = getMessageWindowState('s1')
        expect(s1.sessionId).toBe('s1')
        const s2 = getMessageWindowState('s1')
        expect(s2).toBe(s1)
    })

    it('clearMessageWindow 重置 messages/hasMore/isLoading 为空', () => {
        // 先填充 state
        const { updateState, buildState } = _internal
        updateState('s1', prev => buildState(prev, {
            messages: [{ seq: 1, role: 'user', content: 'hi' } as never],
            hasMore: true,
            isLoading: true,
        }))
        // clear 后应回到空
        clearMessageWindow('s1')
        const s = getMessageWindowState('s1')
        expect(s.messages).toEqual([])
        expect(s.hasMore).toBe(false)
        expect(s.isLoading).toBe(false)
        expect(s.isLoadingMore).toBe(false)
        expect(s.oldestSeq).toBeNull()
    })

    it('clearMessageWindow 递增 latestGeneration + olderGeneration', () => {
        const before = _internal.getState('s1')
        expect(before.latestGeneration).toBe(0)
        expect(before.olderGeneration).toBe(0)
        clearMessageWindow('s1')
        const after = _internal.getState('s1')
        expect(after.latestGeneration).toBe(1)
        expect(after.olderGeneration).toBe(1)
        clearMessageWindow('s1')
        const after2 = _internal.getState('s1')
        expect(after2.latestGeneration).toBe(2)
        expect(after2.olderGeneration).toBe(2)
    })

    it('多 session 独立（s1 clear 不影响 s2）', () => {
        const { updateState, buildState } = _internal
        updateState('s1', prev => buildState(prev, { hasMore: true }))
        updateState('s2', prev => buildState(prev, { hasMore: true }))

        clearMessageWindow('s1')

        const s1 = getMessageWindowState('s1')
        const s2 = getMessageWindowState('s2')
        expect(s1.hasMore).toBe(false)
        expect(s2.hasMore).toBe(true)
    })
})

describe('fetchLatest / generation', () => {
    beforeEach(() => _resetForTest())

    it('fetchLatest 首页写入 store + hasMore/oldestSeq', async () => {
        const api = makeApi([{ messages: [msg('a', 3), msg('b', 4)], page: { hasMore: true, nextBeforeSeq: 3 } }])
        await fetchLatestMessages(api, 's1')
        const s = getMessageWindowState('s1')
        expect(s.messages.map(m => m.id)).toEqual(['a', 'b'])
        expect(s.hasMore).toBe(true)
        expect(s.oldestSeq).toBe(3)
        expect(s.isLoading).toBe(false)
    })

    it('fetchLatest 成功后置 hasFetchedLatest=true（防多消费方 effect 重复触发空会话循环）', async () => {
        // 空会话：messages=[] 但仍置 true（已 fetch 过，不重复）
        const api = makeApi([{ messages: [], page: { hasMore: false, nextBeforeSeq: null } }])
        await fetchLatestMessages(api, 's1')
        expect(getMessageWindowState('s1').hasFetchedLatest).toBe(true)
        // 非空会话同样置 true
        const api2 = makeApi([{ messages: [msg('a', 3)], page: { hasMore: false, nextBeforeSeq: null } }])
        await fetchLatestMessages(api2, 's2')
        expect(getMessageWindowState('s2').hasFetchedLatest).toBe(true)
    })

    it('clearMessageWindow 重置 hasFetchedLatest=false（切回会话重新 fetch）', async () => {
        const api = makeApi([{ messages: [msg('a', 3)], page: { hasMore: false, nextBeforeSeq: null } }])
        await fetchLatestMessages(api, 's1')
        expect(getMessageWindowState('s1').hasFetchedLatest).toBe(true)
        clearMessageWindow('s1')
        expect(getMessageWindowState('s1').hasFetchedLatest).toBe(false)
    })

    it('过期 fetchLatest 返回不覆盖新 SSE 状态（generation 丢弃）', async () => {
        const api = makeApi([{ messages: [msg('a', 3)], page: { hasMore: false, nextBeforeSeq: null } }])
        const p = fetchLatestMessages(api, 's1')
        // 在 await 期间，SSE 进来一条新消息
        ingestIncomingMessages('s1', [msg('c', 5)])
        await p
        const ids = getMessageWindowState('s1').messages.map(m => m.id)
        expect(ids).toContain('c')
        expect(ids).toContain('a')
    })

    it('fetchLatest 期间 clearMessageWindow 后，旧 fetchLatest 返回被丢弃（generation mismatch）', async () => {
        // 用延迟的 api 让 list 的 await 可控
        let resolveList: (v: { messages: DecryptedMessage[]; page: { hasMore: boolean; nextBeforeSeq: number | null } }) => void = () => {}
        const api = makeApi([{ messages: [msg('a', 3)], page: { hasMore: false, nextBeforeSeq: null } }])
        api.messages.list = async (_sid: string, _opts: { beforeSeq?: number | null }) =>
            new Promise(resolve => { resolveList = (v) => resolve({ data: v }) as never }) as never

        const p = fetchLatestMessages(api, 's1')
        // await 期间 clearMessageWindow（generation 递增 → 旧 fetchLatest 过期）
        clearMessageWindow('s1')
        // 让 fetchLatest 的 await 完成
        resolveList({ messages: [msg('a', 3)], page: { hasMore: false, nextBeforeSeq: null } })
        await p
        // fetchLatest 返回的 [a] 应被丢弃（gen mismatch），store 仍空（clear 后）
        const ids = getMessageWindowState('s1').messages.map(m => m.id)
        expect(ids).not.toContain('a')
    })

    it('首次加载（store 空）fetchLatest 翻 isLoading=true，hasFetchedLatest 完成才翻 true', async () => {
        let resolveList: (v: { messages: DecryptedMessage[]; page: { hasMore: boolean; nextBeforeSeq: number | null } }) => void = () => {}
        const api = makeApi([{ messages: [msg('a', 3)], page: { hasMore: false, nextBeforeSeq: null } }])
        api.messages.list = async () =>
            new Promise(resolve => { resolveList = (v) => resolve({ data: v }) as never }) as never

        const p = fetchLatestMessages(api, 's1')
        // 进行中：store 为空 → isLoading 应翻 true（首次加载语义）；
        // hasFetchedLatest 仍为 false —— 页面据它渲染历史加载占位（含 SSE 先到的场景）
        expect(getMessageWindowState('s1').isLoading).toBe(true)
        expect(getMessageWindowState('s1').hasFetchedLatest).toBe(false)
        resolveList({ messages: [msg('a', 3)], page: { hasMore: false, nextBeforeSeq: null } })
        await p
        expect(getMessageWindowState('s1').isLoading).toBe(false)
        expect(getMessageWindowState('s1').hasFetchedLatest).toBe(true)
    })

    it('重连补拉（store 已有数据）不翻 isLoading 也不清 hasFetchedLatest', async () => {
        // 首次拉首页，store 有数据
        const api = makeApi([
            { messages: [msg('a', 3)], page: { hasMore: false, nextBeforeSeq: null } },
            { messages: [msg('a', 3)], page: { hasMore: false, nextBeforeSeq: null } },
        ])
        await fetchLatestMessages(api, 's1')
        expect(getMessageWindowState('s1').messages).toHaveLength(1)
        expect(getMessageWindowState('s1').isLoading).toBe(false)

        // 第二次 fetchLatest（重连补拉）—— 用延迟 api 让进行中状态可观测
        let resolveList: (v: { messages: DecryptedMessage[]; page: { hasMore: boolean; nextBeforeSeq: number | null } }) => void = () => {}
        api.messages.list = async () =>
            new Promise(resolve => { resolveList = (v) => resolve({ data: v }) as never }) as never

        const p = fetchLatestMessages(api, 's1')
        // 进行中：store 已有数据 → isLoading 不应翻 true（重连补拉静默 merge）；
        // hasFetchedLatest 保持 true —— 历史已在手，加载占位不得凭空重现
        expect(getMessageWindowState('s1').isLoading).toBe(false)
        expect(getMessageWindowState('s1').hasFetchedLatest).toBe(true)
        resolveList({ messages: [msg('a', 3)], page: { hasMore: false, nextBeforeSeq: null } })
        await p
        expect(getMessageWindowState('s1').isLoading).toBe(false)
    })
})

describe('fetchOlder / generation', () => {
    beforeEach(() => _resetForTest())

    it('已取消的自动恢复页不补进历史、且释放手动分页', async () => {
        await fetchLatestMessages(makeApi([
            { messages: [msg('latest', 3)], page: { hasMore: true, nextBeforeSeq: 3 } },
        ]), 's1')
        const controller = new AbortController()
        const page = { messages: [msg('older', 2)], page: { hasMore: false, nextBeforeSeq: 2 } }
        const api = makeApi([page])
        const list = vi.spyOn(api.messages, 'list')
        const fetching = fetchOlderMessages(api, 's1', controller.signal)
        expect(list).toHaveBeenCalledWith('s1', { beforeSeq: 3 }, { signal: controller.signal })
        expect(getMessageWindowState('s1').isLoadingMore).toBe(true)
        controller.abort()
        await fetching
        expect(getMessageWindowState('s1').isLoadingMore).toBe(false)
        expect(getMessageWindowState('s1').messages.map(m => m.id)).toEqual(['latest'])

        await fetchOlderMessages(makeApi([page]), 's1')
        expect(getMessageWindowState('s1').messages.map(m => m.id)).toEqual(['older', 'latest'])
    })
})

describe('ingestIncomingMessages oldestSeq', () => {
    beforeEach(() => _resetForTest())

    it('SSE 早到空 store 时建立 oldestSeq（首次 ingest 算一次）', () => {
        // 空 store，SSE 早到一条 seq=5 → oldestSeq 应立即建立（不待 fetchLatest）
        ingestIncomingMessages('s1', [msg('a', 5)])
        expect(getMessageWindowState('s1').oldestSeq).toBe(5)
    })

    it('流式期沿用 prev.oldestSeq 不重算（新消息 seq 递增不改变 min）', () => {
        // 首次建立 oldestSeq=5
        ingestIncomingMessages('s1', [msg('a', 5)])
        // 流式追加 seq=10 → min 仍是 5，沿用 prev.oldestSeq（不付 O(n) 重扫）
        ingestIncomingMessages('s1', [msg('b', 10)])
        expect(getMessageWindowState('s1').oldestSeq).toBe(5)
    })
})

describe('ingestIncomingMessages 乱序到达守卫（position 回填消息晚到不出错序）', () => {
    beforeEach(() => _resetForTest())

    it('queue 气泡 position 跳变后，晚到的审查卡 position 更小 → 插到气泡之前（不全量重排）', () => {
        // turn-diff 审查卡 positionAt = 归属 result-1，晚于已被消费（position 跳到消费
        // 时刻）的 queue 气泡到达；ingest 不得盲目 append
        ingestIncomingMessages('s1', [msg('queue-bubble', 1000)])
        ingestIncomingMessages('s1', [msg('result', 998)])
        ingestIncomingMessages('s1', [msg('turn-card', 999)])
        expect(getMessageWindowState('s1').messages.map(m => m.id)).toEqual(['result', 'turn-card', 'queue-bubble'])
    })

    it('守卫只移动乱序行：其余行引用保持不变', () => {
        ingestIncomingMessages('s1', [msg('a', 1), msg('b', 2)])
        const before = getMessageWindowState('s1').messages
        ingestIncomingMessages('s1', [msg('card', 1.5)])
        const after = getMessageWindowState('s1').messages
        expect(after.map(m => m.id)).toEqual(['a', 'card', 'b'])
        expect(after[0]).toBe(before[0])
        expect(after[2]).toBe(before[1])
    })

    it('常态流式 position 单调递增 → append 后仍有序，不触发插入', () => {
        ingestIncomingMessages('s1', [msg('a', 1)])
        ingestIncomingMessages('s1', [msg('b', 2)])
        expect(getMessageWindowState('s1').messages.map(m => m.id)).toEqual(['a', 'b'])
    })
})

describe('ingestIncomingMessages backfill 语义（attach 重播旧行不出 ghost）', () => {
    beforeEach(() => _resetForTest())

    /** 带 metadata 的消息（模拟 hub attach 补写后的广播载荷） */
    function backfillMsg(id: string, seq: number, nsid: string): DecryptedMessage {
        return {
            ...msg(id, seq),
            metadata: { nativeSessionId: nsid },
        } as DecryptedMessage
    }

    it('backfill 且 id 不在窗口 → 丢弃不 append（历史行重播不插入）', () => {
        // 窗口已有 a/b；重播窗口外的旧行 c（长会话裁剪场景）
        ingestIncomingMessages('s1', [msg('a', 5), msg('b', 10)])
        ingestIncomingMessages('s1', [backfillMsg('c-old', 1, 'ns-1')], { skipIfNotSnapshot: true, backfill: true })
        const state = getMessageWindowState('s1')
        expect(state.messages.map(m => m.id)).toEqual(['a', 'b'])
    })

    it('backfill 且 id 在窗口 → merge metadata 增量（rewind 锚点补全不受影响）', () => {
        ingestIncomingMessages('s1', [msg('a', 5)])
        ingestIncomingMessages('s1', [backfillMsg('a', 5, 'ns-1')], { skipIfNotSnapshot: true, backfill: true })
        const state = getMessageWindowState('s1')
        expect(state.messages).toHaveLength(1)
        expect(state.messages[0].metadata?.nativeSessionId).toBe('ns-1')
    })

    it('非 backfill 新消息 id 不在窗口 → 照旧 append（正常流式行为锁定）', () => {
        ingestIncomingMessages('s1', [msg('a', 5)])
        ingestIncomingMessages('s1', [msg('new-1', 6)], { skipIfNotSnapshot: true })
        expect(getMessageWindowState('s1').messages.map(m => m.id)).toEqual(['a', 'new-1'])
    })

    it('实时入库刷新 lastActivityAt；backfill 重播不刷新（历史到达不是模型活动）', () => {
        ingestIncomingMessages('s1', [msg('a', 5)])
        const liveAt = getMessageWindowState('s1').lastActivityAt
        expect(liveAt).not.toBeNull()

        // 人为把活跃时刻压回过去，验证 backfill 分支不会把它推到现在
        _internal.updateState('s1', prev => _internal.buildState(prev, { lastActivityAt: 42 }))
        ingestIncomingMessages('s1', [backfillMsg('a', 5, 'ns-2')], { skipIfNotSnapshot: true, backfill: true })
        expect(getMessageWindowState('s1').lastActivityAt).toBe(42)
    })

    it('窗口为空时 backfill 同样丢弃（reload 竞态下不注入乱序旧行，等 fetchLatest 建立窗口）', () => {
        ingestIncomingMessages('s1', [backfillMsg('x', 3, 'ns-1')], { skipIfNotSnapshot: true, backfill: true })
        expect(getMessageWindowState('s1').messages).toEqual([])
    })
})

describe('queued/optimistic actions', () => {
    beforeEach(() => _resetForTest())

    it('appendOptimisticMessage 追加到末尾 + messagesVersion 递增', () => {
        ingestIncomingMessages('s1', [msg('a', 1)])
        const v0 = getMessageWindowState('s1').messagesVersion
        // 发送时刻晚于已锚定行（真实发送路径 positionAt/createdAt = Date.now()）
        const now = Date.now()
        appendOptimisticMessage('s1', { ...msg('opt', null), positionAt: now, createdAt: now })
        const s = getMessageWindowState('s1')
        expect(s.messages.map(m => m.id)).toEqual(['a', 'opt'])
        expect(s.messagesVersion).toBe(v0 + 1)
    })

    it('removeOptimisticMessage 按 localId 移除', () => {
        const m = { ...msg('x', null), localId: 'loc-1' } as DecryptedMessage
        appendOptimisticMessage('s1', m)
        removeOptimisticMessage('s1', 'loc-1')
        expect(getMessageWindowState('s1').messages.map(m => m.id)).toEqual([])
    })

    it('markMessagesSubmitted 把命中 localId 翻为 pushed', () => {
        const m = { ...msg('x', null), localId: 'loc-1', lifecycle: 'queued' as const } as DecryptedMessage
        appendOptimisticMessage('s1', m)
        markMessagesSubmitted('s1', ['loc-1'], 123)
        const r = getMessageWindowState('s1').messages[0]
        expect(r.lifecycle).toBe('pushed')
        expect(r.lifecycleAt).toBe(123)
    })

    it('markMessagesSubmitted 消费后按 positionAt 重排（排队消息跳到 turn 之后）', () => {
        const assistant = (id: string, seq: number, positionAt: number) =>
            ({ ...msg(id, seq), positionAt, lifecycle: null, localId: null } as DecryptedMessage)
        // 运行中发消息：到达顺序 assistant A(100) → 排队 q(150) → assistant B(200)
        ingestIncomingMessages('s1', [assistant('a', 1, 100)])
        appendOptimisticMessage('s1', { ...msg('q', null), positionAt: 150, lifecycle: 'queued' as const, localId: 'loc-q' } as DecryptedMessage)
        ingestIncomingMessages('s1', [assistant('b', 2, 200)])
        expect(getMessageWindowState('s1').messages.map(m => m.id)).toEqual(['a', 'q', 'b'])

        // 消费 q：positionAt 跳变到 999 → 重排到 turn 消息之后，而非卡在 a/b 中间
        markMessagesSubmitted('s1', ['loc-q'], 999)
        expect(getMessageWindowState('s1').messages.map(m => m.id)).toEqual(['a', 'b', 'q'])
    })

    it('乐观行锚点被服务端 echo 校正后重排（跨设备时钟偏快：用户消息不坠到工具卡下方）', () => {
        ingestIncomingMessages('s1', [msg('a', 1)])
        // 客户端时钟偏快：乐观 positionAt 落在未来（900）
        appendOptimisticMessage('s1', {
            ...msg('opt', null),
            localId: 'loc-opt',
            positionAt: 900,
            createdAt: 900,
            status: 'sending' as MessageStatus,
        } as DecryptedMessage)
        // 服务端 !bash 合成工具消息（position 150）后到：乱序守卫把工具行插到乐观行之前
        const tool = { ...msg('tool', 2), positionAt: 150, createdAt: 150 } as DecryptedMessage
        ingestIncomingMessages('s1', [tool])
        expect(getMessageWindowState('s1').messages.map(m => m.id)).toEqual(['a', 'tool', 'opt'])

        // 用户消息 echo（同 id，服务端锚点 120）→ 锚点校正后应回到工具行之前
        const echo = {
            ...msg('opt', 3),
            localId: 'loc-opt',
            positionAt: 120,
            createdAt: 120,
            status: 'sent' as MessageStatus,
        } as DecryptedMessage
        ingestIncomingMessages('s1', [echo], { skipIfNotSnapshot: true })
        expect(getMessageWindowState('s1').messages.map(m => m.id)).toEqual(['a', 'opt', 'tool'])
    })

    it('updateMessageStatus 改 status', () => {
        const m = { ...msg('x', null), localId: 'loc-1', status: 'sending' as MessageStatus } as DecryptedMessage
        appendOptimisticMessage('s1', m)
        updateMessageStatus('s1', 'loc-1', 'failed')
        expect(getMessageWindowState('s1').messages[0].status).toBe('failed')
    })
})

// ──────────────────────────────────────────────────────────────
// reconcileLatestMessages（rewind 超时对账，M4：以服务端真相替换）
// ──────────────────────────────────────────────────────────────

describe('reconcileLatestMessages（rewind 超时对账）', () => {
    beforeEach(() => _resetForTest())

    it('服务端已删的行从窗口移除（SSE 事件丢失时的本地残留），保留服务端现存行', async () => {
        // 本地窗口有 a(3) b(4) c(5)；Hub 已软删 b/c（SSE 丢了），服务端真相只剩 a
        _internal.updateState('s1', prev => _internal.buildState(prev, {
            messages: [msg('a', 3), msg('b', 4), msg('c', 5)],
            hasFetchedLatest: true,
        }))
        const api = makeApi([{ messages: [msg('a', 3)], page: { hasMore: false, nextBeforeSeq: null } }])

        await reconcileLatestMessages(api, 's1')

        expect(getMessageWindowState('s1').messages.map(m => m.id)).toEqual(['a'])
    })

    it('本地未提交乐观行（sending/queued/failed）保留，不随替换丢失——queued 是运行中排队行，服务端同样无行', async () => {
        const mkOptimistic = (id: string, status: 'sending' | 'queued' | 'failed'): DecryptedMessage => ({
            ...msg(id, null),
            localId: `loc-${id}`,
            status,
        }) as DecryptedMessage
        _internal.updateState('s1', prev => _internal.buildState(prev, {
            messages: [msg('a', 3), mkOptimistic('opt', 'sending'), mkOptimistic('q', 'queued'), mkOptimistic('f', 'failed')],
            hasFetchedLatest: true,
        }))
        const api = makeApi([{ messages: [msg('a', 3)], page: { hasMore: false, nextBeforeSeq: null } }])

        await reconcileLatestMessages(api, 's1')

        const ids = getMessageWindowState('s1').messages.map(m => m.id)
        // 乐观行 seq 为 null 排在服务端行之前；批内相对顺序不依赖（排序锚点相同，稳定性不作保证）
        expect(ids[ids.length - 1]).toBe('a')
        expect([...ids].sort()).toEqual(['a', 'f', 'opt', 'q'])
    })

    it('tombstone 命中的 localPending 行对账不复活（撤回闸门覆盖乐观行合并路径）', async () => {
        const now = Date.now()
        const opt = { ...msg('opt', null), positionAt: now, createdAt: now, localId: 'loc-opt', status: 'queued' as const } as DecryptedMessage
        ingestIncomingMessages('s1', [msg('a', 3)])
        appendOptimisticMessage('s1', opt)
        withdrawFrom('s1', 'loc-opt') // 撤回：墓碑 + 乐观移除
        // 模拟重入路径把同 id 乐观行带回窗口（迟到重放/重试等）
        appendOptimisticMessage('s1', opt)
        expect(getMessageWindowState('s1').messages.map(m => m.id)).toContain('opt')

        const api = makeApi([{ messages: [msg('a', 3)], page: { hasMore: false, nextBeforeSeq: null } }])
        await reconcileLatestMessages(api, 's1')

        // 修复前：localPending 合并不经 filterWithdrawn，已撤回行对账时复活
        expect(getMessageWindowState('s1').messages.map(m => m.id)).toEqual(['a'])
    })

    it('hasMore 跟随响应更新：旧窗口 hasMore=false 且已加载全量历史，替换后只剩一页 hasMore=true 时不得沿用旧值（否则更早历史永远无法再加载）', async () => {
        _internal.updateState('s1', prev => _internal.buildState(prev, {
            messages: [msg('old', 1), msg('a', 3), msg('b', 4)],
            hasFetchedLatest: true,
            hasMore: false,
        }))
        const api = makeApi([{ messages: [msg('a', 3), msg('b', 4)], page: { hasMore: true, nextBeforeSeq: 3 } }])

        await reconcileLatestMessages(api, 's1')

        const state = getMessageWindowState('s1')
        expect(state.messages.map(m => m.id)).toEqual(['a', 'b'])
        expect(state.hasMore).toBe(true)
    })

    it('对账失败 → 保持现状（不破坏窗口），hasFetchedLatest 仍置位', async () => {
        _internal.updateState('s1', prev => _internal.buildState(prev, {
            messages: [msg('a', 3), msg('b', 4)],
            hasFetchedLatest: true,
        }))
        const api = {
            messages: { list: async () => { throw new Error('network down') } },
        } as unknown as MobiApi

        await reconcileLatestMessages(api, 's1')

        expect(getMessageWindowState('s1').messages.map(m => m.id)).toEqual(['a', 'b'])
        expect(getMessageWindowState('s1').hasFetchedLatest).toBe(true)
    })

    it('对账期间窗口被 clear → 旧响应按 generation 丢弃', async () => {
        _internal.updateState('s1', prev => _internal.buildState(prev, {
            messages: [msg('a', 3)],
            hasFetchedLatest: true,
        }))
        const api = makeApi([{ messages: [msg('stale', 1)], page: { hasMore: false, nextBeforeSeq: null } }])
        const pending = reconcileLatestMessages(api, 's1')
        clearMessageWindow('s1')
        await pending

        expect(getMessageWindowState('s1').messages).toEqual([])
    })
})

describe('withdrawFrom（消息撤回，#53：移除目标行及其后全部，与 hub softDeleteMessagesFrom 无上界对齐）', () => {
    beforeEach(() => _resetForTest())

    it('移除目标 localId 及其后全部行', () => {
        ingestIncomingMessages('s1', [msg('a', 1), msg('b', 2), msg('c', 3), msg('d', 4)])
        withdrawFrom('s1', 'b')
        expect(getMessageWindowState('s1').messages.map(m => m.id)).toEqual(['a'])
    })

    it('命中 id（hub 侧 localId 缺失时以行 id 作锚点）', () => {
        ingestIncomingMessages('s1', [msg('a', 1), msg('b', 2)])
        withdrawFrom('s1', 'a')
        expect(getMessageWindowState('s1').messages.map(m => m.id)).toEqual([])
    })

    it('目标不存在时不移除任何行', () => {
        ingestIncomingMessages('s1', [msg('a', 1), msg('b', 2)])
        withdrawFrom('s1', 'nope')
        expect(getMessageWindowState('s1').messages.map(m => m.id)).toEqual(['a', 'b'])
    })

    it('返回是否实际移除了行（目标在窗口 → true；已不在窗口/不存在 → false）', () => {
        ingestIncomingMessages('s1', [msg('a', 1)])
        expect(withdrawFrom('s1', 'a')).toBe(true)
        // 行已移除：目标不在本地窗口，返回 false（SSE 层据此决定是否 refetch 对账）
        expect(withdrawFrom('s1', 'a')).toBe(false)
        expect(withdrawFrom('s1', 'nope')).toBe(false)
    })
})

describe('removeQueuedMessages（清队列档批量取消，与 hub 批删同步）', () => {
    beforeEach(() => _resetForTest())

    it('移除全部 lifecycle=queued 行，保留其他 lifecycle', () => {
        ingestIncomingMessages('s1', [
            msg('q1', 1),
            msg('done', 2),
            msg('pushed', 3),
        ])
        _internal.updateState('s1', prev => _internal.buildState(prev, {
            messages: prev.messages.map(m => m.id === 'q1'
                ? { ...m, lifecycle: 'queued' as const }
                : m.id === 'done'
                    ? { ...m, lifecycle: 'done' as const }
                    : { ...m, lifecycle: 'pushed' as const }),
        }))
        removeQueuedMessages('s1')
        expect(getMessageWindowState('s1').messages.map(m => m.id)).toEqual(['done', 'pushed'])
    })

    it('保留 sending/failed 乐观在途行（与 isQueuedInMobi 排除口径一致）', () => {
        ingestIncomingMessages('s1', [msg('a', 1)])
        _internal.updateState('s1', prev => _internal.buildState(prev, {
            messages: [
                ...prev.messages,
                { ...msg('sending', null), lifecycle: 'queued' as const, status: 'sending' as const } as DecryptedMessage,
                { ...msg('failed', null), lifecycle: 'queued' as const, status: 'failed' as const } as DecryptedMessage,
                { ...msg('queued2', null), lifecycle: 'queued' as const } as DecryptedMessage,
            ],
        }))
        removeQueuedMessages('s1')
        expect(getMessageWindowState('s1').messages.map(m => m.id)).toEqual(['a', 'sending', 'failed'])
    })
})

describe('withdrawFrom tombstone（撤回复活防护：迟到广播/snapshot 同 id 重放不复活）', () => {
    beforeEach(() => _resetForTest())

    it('tombstone 命中的行 ingest 不复活，未命中行照常合并', () => {
        ingestIncomingMessages('s1', [msg('a', 1), msg('b', 2), msg('c', 3)])
        withdrawFrom('s1', 'b')
        // 迟到的 acked 行广播：同 id 重新到达 → 跳过
        ingestIncomingMessages('s1', [msg('b', 2)])
        expect(getMessageWindowState('s1').messages.map(m => m.id)).toEqual(['a'])
        // 未命中行照常合并
        ingestIncomingMessages('s1', [msg('d', 4)])
        expect(getMessageWindowState('s1').messages.map(m => m.id)).toEqual(['a', 'd'])
    })

    it('被移除的尾随行同样进 tombstone（软删无上界，迟到达同样不复活）', () => {
        ingestIncomingMessages('s1', [msg('a', 1), msg('b', 2), msg('c', 3)])
        withdrawFrom('s1', 'b')
        ingestIncomingMessages('s1', [msg('c', 3)])
        expect(getMessageWindowState('s1').messages.map(m => m.id)).toEqual(['a'])
    })

    it('fetchLatest 响应含已撤回行时跳过合并（对账防护）', async () => {
        ingestIncomingMessages('s1', [msg('a', 1), msg('b', 2)])
        withdrawFrom('s1', 'b')   // 撤最后一行（及其后无行）——仅 b 进墓碑
        const api = makeApi([{ messages: [msg('a', 1), msg('b', 2)], page: { hasMore: false, nextBeforeSeq: null } }])
        await fetchLatestMessages(api, 's1')
        // 未撤回的 a 照常合并回（响应迟到场景），已撤回的 b 跳过
        expect(getMessageWindowState('s1').messages.map(m => m.id)).toEqual(['a'])
    })

    it('clearMessageWindow 清除 tombstone（会话删除后同 id 新行不再被拦截）', () => {
        ingestIncomingMessages('s1', [msg('a', 1)])
        withdrawFrom('s1', 'a')
        clearMessageWindow('s1')
        ingestIncomingMessages('s1', [msg('a', 1)])
        expect(getMessageWindowState('s1').messages.map(m => m.id)).toEqual(['a'])
    })
})

describe('messageWindowStore - snapshot delta apply（.scratch/snapshot-delta 票 02）', () => {
    beforeEach(() => _resetForTest())

    /** 与 CLI 真实发送一致的 snapshot 信封 */
    function snapshotMsg(localId: string, text: string, rev?: number): DecryptedMessage {
        return {
            id: localId,
            seq: null,
            localId,
            snapshot: true,
            snapshotRev: rev,
            createdAt: 1,
            content: {
                role: 'agent',
                content: {
                    type: 'output',
                    data: { type: 'assistant', message: { role: 'assistant', id: 'm', content: [{ type: 'text', text }], model: 'm' } },
                },
            },
        } as unknown as DecryptedMessage
    }

    function seed(messages: DecryptedMessage[]): void {
        _internal.updateState('s1', prev => _internal.buildState(prev, { messages }))
    }

    function textOf(state = getMessageWindowState('s1')): string {
        const last = state.messages.at(-1) as unknown as { content: { content: { data: { message: { content: Array<{ type: string; text?: string }> } } } } }
        return last.content.content.data.message.content[0]?.text ?? ''
    }

    it('baseRev 衔接 → op 应用到消息内容 + rev 推进 + messages 引用更新（驱动 memo 失效）', () => {
        seed([snapshotMsg('u1', 'hel', 1)])
        const before = getMessageWindowState('s1').messages

        ingestSnapshotDelta('s1', { localId: 'u1', rev: 2, baseRev: 1, deltas: [{ op: 'append', index: 0, text: 'lo' }] })

        const after = getMessageWindowState('s1')
        expect(textOf(after)).toBe('hello')
        expect((after.messages.at(-1) as unknown as { snapshotRev?: number }).snapshotRev).toBe(2)
        expect(after.messages).not.toBe(before) // 引用更新驱动下游 memo
    })

    it('delta 帧刷新 lastActivityAt（行 createdAt 不变——still waiting 重新计时的唯一依据）', () => {
        seed([snapshotMsg('u1', 'hel', 1)])
        expect(getMessageWindowState('s1').lastActivityAt).toBeNull()

        const before = Date.now()
        ingestSnapshotDelta('s1', { localId: 'u1', rev: 2, baseRev: 1, deltas: [{ op: 'append', index: 0, text: 'lo' }] })

        const state = getMessageWindowState('s1')
        expect(state.lastActivityAt).toBeGreaterThanOrEqual(before)
        // 行自身的 createdAt 保持流首帧时刻（不因 active 判据被改写）
        expect((state.messages.at(-1) as unknown as { createdAt: number }).createdAt).toBe(1)
    })

    it('不衔接 / 无命中的 delta 不刷新 lastActivityAt（丢弃帧不算活动）', () => {
        seed([snapshotMsg('u1', 'stale', 1)])
        ingestSnapshotDelta('s1', { localId: 'u1', rev: 5, baseRev: 4, deltas: [{ op: 'append', index: 0, text: 'x' }] })
        expect(getMessageWindowState('s1').lastActivityAt).toBeNull()

        ingestSnapshotDelta('s1', { localId: 'nope', rev: 2, baseRev: 1, deltas: [{ op: 'append', index: 0, text: 'x' }] })
        expect(getMessageWindowState('s1').lastActivityAt).toBeNull()
    })

    it('非消息活动（runtimeState 事件）刷新 lastActivityAt，且时间单调不回退', () => {
        seed([msg('m1', 1)])
        markSessionActivity('s1', 5000)
        expect(getMessageWindowState('s1').lastActivityAt).toBe(5000)
        // 旧事件乱序到达不覆盖新活动
        markSessionActivity('s1', 4000)
        expect(getMessageWindowState('s1').lastActivityAt).toBe(5000)
        // 只刷活动时间，不动消息窗口
        expect(getMessageWindowState('s1').messages).toHaveLength(1)
    })

    it('未进入过会话页的会话不建状态（markSessionActivity 不膨胀 states Map）', () => {
        markSessionActivity('never-opened', 1234)
        expect(getMessageWindowState('never-opened').lastActivityAt).toBeNull()
    })

    it('窗口无该消息（中途打开）→ 丢弃 delta（等 resync 全量或终态）', () => {
        seed([])
        ingestSnapshotDelta('s1', { localId: 'u1', rev: 2, baseRev: 1, deltas: [{ op: 'append', index: 0, text: 'x' }] })
        expect(getMessageWindowState('s1').messages).toHaveLength(0)
    })

    it('baseRev 不衔接（失联/半死窗口丢帧）→ 丢弃且不推进（内容停留在失联点，等终态替换）', () => {
        seed([snapshotMsg('u1', 'stale', 1)])
        ingestSnapshotDelta('s1', { localId: 'u1', rev: 5, baseRev: 4, deltas: [{ op: 'append', index: 0, text: 'x' }] })
        expect(textOf()).toBe('stale')
        expect((getMessageWindowState('s1').messages.at(-1) as unknown as { snapshotRev?: number }).snapshotRev).toBe(1)
    })

    it('无 snapshotRev 的消息（legacy 全量/落库行）不应用 delta', () => {
        seed([snapshotMsg('u1', 'legacy', undefined)])
        ingestSnapshotDelta('s1', { localId: 'u1', rev: 2, baseRev: 1, deltas: [{ op: 'append', index: 0, text: 'x' }] })
        expect(textOf()).toBe('legacy')
    })

    it('违规 op（append 到 tool_use）→ no-op（丢弃优于错乱）', () => {
        const toolMsg = {
            id: 'u1', seq: null, localId: 'u1', snapshot: true, snapshotRev: 1, createdAt: 1,
            content: {
                role: 'agent',
                content: { type: 'output', data: { type: 'assistant', message: { role: 'assistant', id: 'm', content: [{ type: 'tool_use', id: 't', name: 'Bash', input: {} }], model: 'm' } } },
            },
        } as unknown as DecryptedMessage
        seed([toolMsg])
        ingestSnapshotDelta('s1', { localId: 'u1', rev: 2, baseRev: 1, deltas: [{ op: 'append', index: 0, text: 'x' }] })
        expect(getMessageWindowState('s1').messages.at(-1)).toBe(toolMsg) // 原引用未动
    })

    it('撤回墓碑命中（localId）→ 丢弃 delta（迟到的增量不复活已撤回行）', () => {
        seed([snapshotMsg('u1', 'hi', 1)])
        withdrawFrom('s1', 'u1') // 记录墓碑并移除
        ingestSnapshotDelta('s1', { localId: 'u1', rev: 2, baseRev: 1, deltas: [{ op: 'append', index: 0, text: '!' }] })
        expect(getMessageWindowState('s1').messages).toHaveLength(0)
    })

    it('C1：多 op 帧中途失败 → 整帧 no-op 且旧消息 content 不被半应用污染（克隆后 apply，无回滚需求）', () => {
        // blocks[0]=text, blocks[1]=tool_use：第一个 append 成功、第二个 append 到 tool_use 失败
        const mixed = {
            id: 'u1', seq: null, localId: 'u1', snapshot: true, snapshotRev: 1, createdAt: 1,
            content: {
                role: 'agent',
                content: { type: 'output', data: { type: 'assistant', message: { role: 'assistant', id: 'm', content: [
                    { type: 'text', text: 'hel' },
                    { type: 'tool_use', id: 't', name: 'Bash', input: {} },
                ], model: 'm' } } },
            },
        } as unknown as DecryptedMessage
        seed([mixed])
        const frozenText = (mixed.content as { content: { data: { message: { content: Array<{ type: string; text?: string }> } } } }).content.data.message.content[0].text

        ingestSnapshotDelta('s1', { localId: 'u1', rev: 2, baseRev: 1, deltas: [
            { op: 'append', index: 0, text: 'lo' },
            { op: 'append', index: 1, text: 'x' }, // 违规：append 到 tool_use
        ] })

        // 整帧丢弃：行未换、rev 未推进、旧 content 的 text 未被半应用污染（下游 memo 引用仍看到原值）
        expect(getMessageWindowState('s1').messages.at(-1)).toBe(mixed)
        expect((getMessageWindowState('s1').messages.at(-1) as unknown as { snapshotRev?: number }).snapshotRev).toBe(1)
        expect(frozenText).toBe('hel')
        const blocks = (mixed.content as { content: { data: { message: { content: Array<{ type: string; text?: string }> } } } }).content.data.message.content
        expect(blocks[0].text).toBe('hel')
    })

    it('C3：localId 命中非 snapshot 行（如 full 落库行复用流 uuid）→ 不拼半截内容', () => {
        const plain = {
            id: 'row-1', seq: 5, localId: 'u1', snapshot: false, createdAt: 1,
            content: { role: 'agent', content: { type: 'output', data: { type: 'assistant', message: { role: 'assistant', id: 'm', content: [{ type: 'text', text: 'full' }], model: 'm' } } } },
        } as unknown as DecryptedMessage
        seed([plain])

        ingestSnapshotDelta('s1', { localId: 'u1', rev: 2, baseRev: 1, deltas: [{ op: 'append', index: 0, text: '!' }] })
        expect(getMessageWindowState('s1').messages.at(-1)).toBe(plain) // 原引用未动
    })
})

describe('迟到 snapshot 帧闸门（turn 尾孤立工具块根因，2026-10 报障）', () => {
    beforeEach(() => _resetForTest())

    /** agent 落库行（full 形状：seq/positionAt 齐全，行 id = localId = 流 uuid） */
    function agentFull(id: string, seq: number, messageId: string): DecryptedMessage {
        return {
            id, seq, localId: id, positionAt: seq, createdAt: seq, snapshot: false,
            content: { role: 'agent', content: { type: 'output', data: { type: 'assistant', message: { role: 'assistant', id: messageId, content: [{ type: 'tool_use', id: 'tu-1', name: 'Edit', input: {} }], model: 'm' } } } },
        } as unknown as DecryptedMessage
    }

    /** agent 全量 snapshot 帧（500ms 节流 flush 与落库广播竞态的迟到帧，行 id 复用流 uuid） */
    function agentSnapshotFrame(id: string, messageId: string): DecryptedMessage {
        return {
            id, seq: null, localId: id, positionAt: null, createdAt: 999, snapshot: true,
            content: { role: 'agent', content: { type: 'output', data: { type: 'assistant', message: { role: 'assistant', id: messageId, content: [{ type: 'tool_use', id: 'tu-1', name: 'Edit', input: {} }], model: 'm' } } } },
        } as unknown as DecryptedMessage
    }

    it('full 已落库后迟到全量 snapshot 帧被丢弃——窗口无 ghost 行、落库行 seq 不丢', () => {
        // 时序：user 消息 → assistant 消息落库（行 id 复用流 uuid）→ turn 定格 →
        // 终态全量 snapshot 帧后到。旧逻辑把落库行打回 snapshot=true（seq/positionAt
        // 丢失）→ compareMessages 判「锚点在未来」坠到 turn-result 之后 → turn 状态行
        // 下方孤立 Edit 工具块；刷新后（窗口只剩落库行）消失。
        ingestIncomingMessages('s1', [msg('user-1', 1)])
        ingestIncomingMessages('s1', [agentFull('stream-uuid-1', 2, 'anthropic-A')])
        ingestIncomingMessages('s1', [agentSnapshotFrame('stream-uuid-1', 'anthropic-A')])

        const messages = getMessageWindowState('s1').messages
        expect(messages).toHaveLength(2)
        expect(messages.every(m => !m.snapshot)).toBe(true)
        const tail = messages.at(-1) as unknown as { id: string; seq: number }
        expect(tail.id).toBe('stream-uuid-1')
        expect(tail.seq).toBe(2)
    })
})

// ──────────────────────────────────────────────────────────────
// turn 终态清理死流快照（「用户消息上方多出 thinking」，2026-10 报障）
// ──────────────────────────────────────────────────────────────

describe('turn 终态清理死流快照', () => {
    beforeEach(() => _resetForTest())

    /** 流式快照行（未落库，行 id = 流 uuid；positionAt/seq 均空） */
    function snapshotRow(id: string): DecryptedMessage {
        return {
            id, seq: null, localId: id, positionAt: null, createdAt: Date.now(), snapshot: true,
            content: { role: 'agent', content: { type: 'output', data: { type: 'assistant', message: { id: `anthropic-${id}`, content: [{ type: 'thinking', thinking: '…' }] } } } },
        } as unknown as DecryptedMessage
    }

    /** turn 终态行（SDK result，已落库） */
    function turnResultRow(id: string, seq: number): DecryptedMessage {
        return {
            id, seq, localId: id, positionAt: seq, createdAt: seq, snapshot: false,
            content: { role: 'agent', content: { type: 'output', data: { type: 'result', subtype: 'success' } } },
        } as unknown as DecryptedMessage
    }

    it('result 实时入库 → 剪掉未等到 full 的 snapshot 行（死流基线重放不残留）', () => {
        // 现场：死流（中断/被拒）基线经 resync 重放，落成窗口尾部的 snapshot 行
        ingestIncomingMessages('s1', [msg('user-1', 1)])
        ingestIncomingMessages('s1', [snapshotRow('stream-orphan')])
        expect(getMessageWindowState('s1').messages.map(m => m.id)).toEqual(['user-1', 'stream-orphan'])

        ingestIncomingMessages('s1', [turnResultRow('result-1', 3)])

        expect(getMessageWindowState('s1').messages.map(m => m.id)).toEqual(['user-1', 'result-1'])
    })

    it('backfill 重播的 result 行不触发清理（历史回放不能误判活流已死）', () => {
        ingestIncomingMessages('s1', [msg('user-1', 1)])
        ingestIncomingMessages('s1', [turnResultRow('result-1', 2)])
        ingestIncomingMessages('s1', [snapshotRow('stream-live')])

        // 带 metadata 补写让 backfill 命中「有变化」路径，确保走到清理判定
        const replay = { ...turnResultRow('result-1', 2), metadata: { nativeId: 'native-1' } } as DecryptedMessage
        ingestIncomingMessages('s1', [replay], { skipIfNotSnapshot: true, backfill: true })

        expect(getMessageWindowState('s1').messages.some(m => m.id === 'stream-live')).toBe(true)
    })

    it('普通消息入库不清 snapshot 行（流式期间每条增量都会到达）', () => {
        ingestIncomingMessages('s1', [snapshotRow('stream-live')])
        ingestIncomingMessages('s1', [msg('later', 2)])
        expect(getMessageWindowState('s1').messages.some(m => m.id === 'stream-live')).toBe(true)
    })
})

describe('乐观消息有序插入（不落在残余 snapshot 行之后）', () => {
    beforeEach(() => _resetForTest())

    it('尾部有 snapshot 行时，乐观用户消息插到其前（已锚定行之后）', () => {
        ingestIncomingMessages('s1', [msg('a', 1)])
        ingestIncomingMessages('s1', [{
            id: 'ghost', seq: null, localId: 'ghost', positionAt: null, createdAt: Date.now(), snapshot: true,
            content: { role: 'agent', content: { type: 'output', data: { type: 'assistant', message: { id: 'anthropic-ghost', content: [{ type: 'thinking', thinking: '…' }] } } } },
        } as unknown as DecryptedMessage])

        const now = Date.now()
        appendOptimisticMessage('s1', { ...msg('opt', null), positionAt: now, createdAt: now })

        // snapshot 行恒排在已锚定行之后，但用户气泡不得被它压住
        expect(getMessageWindowState('s1').messages.map(m => m.id)).toEqual(['a', 'opt', 'ghost'])
    })
})
