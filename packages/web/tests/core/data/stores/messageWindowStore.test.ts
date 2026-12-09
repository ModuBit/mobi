import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
    getMessageWindowState,
    subscribeMessageWindow,
    clearMessageWindow,
    fetchLatestMessages,
    syncMessageGap,
    syncRenderedMessageGaps,
    noteConnectionGap,
    noteSubscribed,
    isMessageGapPending,
    getRenderedGapSessions,
    GAP_FILL_MAX_PAGES,
    PAGE_FETCH_TIMEOUT_MS,
    GAP_RESYNC_RETRY_DELAYS_MS,
    GAP_RESYNC_KEEPALIVE_MS,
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

/** 挂一个 store 订阅者 = 该窗口「在场」（正被渲染）：补拉轮次只补在场的欠补窗口 */
function render(sessionId: string): () => void {
    return subscribeMessageWindow(sessionId, () => {})
}

/** 按 beforeSeq 应答的服务端桩（未传 = 最新页），返回 list spy 与 api */
function serviceByKey(pages: Record<number, Page>, latest: Page) {
    const list = vi.fn((_sid: string, params?: { beforeSeq?: number }) =>
        Promise.resolve({ data: params?.beforeSeq === undefined ? latest : pages[params.beforeSeq] }))
    return { list, api: { messages: { list } } as unknown as MobiApi }
}

// ── 「服务端背书 / 首拉失败」两组共用的素材与探针 ──────────────────────────────
const ids = (sessionId: string): string[] => getMessageWindowState(sessionId).messages.map(m => m.id)
const seqRange = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)
const rowsOf = (from: number, to: number): DecryptedMessage[] => seqRange(from, to).map(seq => msg(`m${seq}`, seq))
const idsOf = (from: number, to: number): string[] => seqRange(from, to).map(seq => `m${seq}`)
const pageOf = (messages: DecryptedMessage[], hasMore = false): Page => ({
    messages,
    page: { hasMore, nextBeforeSeq: messages.length > 0 ? (messages[0]!.seq as number) : null },
})

/** SSE 实时入窗（会话页从未打开，窗口照样被建出来并攒行） */
function ingestRows(sessionId: string, from: number, to: number): void {
    for (const seq of seqRange(from, to)) ingestIncomingMessages(sessionId, [msg(`m${seq}`, seq)])
}

/** 进度可控的首拉：list 第一次挂起，由调用方放行 */
function deferredFirstPage(first: Page, rest: Page[]) {
    let release: (v: { data: Page }) => void = () => {}
    const list = vi.fn()
        .mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    for (const page of rest) list.mockResolvedValueOnce({ data: page })
    return { list, api: { messages: { list } } as unknown as MobiApi, release: (v: Page = first) => release({ data: v }) }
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

type Page = { messages: DecryptedMessage[]; page: { hasMore: boolean; nextBeforeSeq: number | null } }

describe('缺口补拉（断连期间落库的行必须补齐，窗口不得留空洞）', () => {
    beforeEach(() => {
        _resetForTest()
        // 稳态：连接正常、服务端已确认订阅（「未订阅」的用例自行 _resetForTest 回到未订阅）
        noteSubscribed()
        vi.spyOn(console, 'error').mockImplementation(() => {})
    })
    afterEach(() => vi.useRealTimers())

    /** 预置一个已建立的本地窗口：seq 连续的 from..to 行 */
    async function seedWindow(sessionId: string, from: number, to: number): Promise<void> {
        const rows = Array.from({ length: to - from + 1 }, (_, i) => msg(`m${from + i}`, from + i))
        await fetchLatestMessages(makeApi([{ messages: rows, page: { hasMore: true, nextBeforeSeq: from } }]), sessionId)
    }

    function ids(sessionId: string): string[] {
        return getMessageWindowState(sessionId).messages.map(m => m.id)
    }

    /** 一次「断连 → 重新订阅」：窗口记缺口欠账，服务端确认订阅 */
    function disconnectAndResubscribe(): void {
        noteConnectionGap()
        noteSubscribed()
    }

    it('缺口跨多页：最新页接不上断连前沿 → 连续向前翻页直到衔接，合并后无空洞', async () => {
        await seedWindow('s1', 1, 5)
        disconnectAndResubscribe()
        const api = makeApi([
            { messages: [msg('m10', 10), msg('m11', 11), msg('m12', 12)], page: { hasMore: true, nextBeforeSeq: 10 } },
            { messages: [msg('m6', 6), msg('m9', 9)], page: { hasMore: true, nextBeforeSeq: 6 } },
            { messages: [msg('m1', 1), msg('m5', 5)], page: { hasMore: false, nextBeforeSeq: 1 } },
        ])
        const list = vi.spyOn(api.messages, 'list')
        expect(isMessageGapPending('s1')).toBe(true)

        await syncMessageGap(api, 's1')

        expect(list).toHaveBeenCalledTimes(3)
        expect(list).toHaveBeenCalledWith('s1', { beforeSeq: 10 }, expect.anything())
        expect(list).toHaveBeenCalledWith('s1', { beforeSeq: 6 }, expect.anything())
        expect(ids('s1')).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm9', 'm10', 'm11', 'm12'])
        expect(isMessageGapPending('s1')).toBe(false)
        // 游标仍指向窗口最老行（更早历史照常上滚加载）
        expect(getMessageWindowState('s1').oldestSeq).toBe(1)
    })

    it('最新页与窗口重叠（缺口在一页内）→ 只拉一次，不多拉', async () => {
        await seedWindow('s1', 1, 5)
        disconnectAndResubscribe()
        const list = vi.fn(async () => ({
            data: { messages: [msg('m3', 3), msg('m8', 8)], page: { hasMore: true, nextBeforeSeq: 3 } },
        }))
        const api = { messages: { list } } as unknown as MobiApi

        await syncMessageGap(api, 's1')

        expect(list).toHaveBeenCalledTimes(1)
        expect(ids('s1')).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm8'])
        expect(isMessageGapPending('s1')).toBe(false)
    })

    it('游标恰在断连前沿之后一行 → 仍翻一页确认衔接（seq 不连续是常态，不能靠 seq 差判无缺口）', async () => {
        await seedWindow('s1', 1, 5)
        disconnectAndResubscribe()
        const api = makeApi([
            { messages: [msg('m6', 6)], page: { hasMore: true, nextBeforeSeq: 6 } },
            { messages: [msg('m5', 5)], page: { hasMore: false, nextBeforeSeq: 5 } },
        ])
        const list = vi.spyOn(api.messages, 'list')

        await syncMessageGap(api, 's1')

        expect(list).toHaveBeenCalledTimes(2)
        expect(ids('s1')).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6'])
    })

    it('历史已穷尽（hasMore=false）即停止翻页', async () => {
        await seedWindow('s1', 3, 5)
        disconnectAndResubscribe()
        const api = makeApi([
            { messages: [msg('m8', 8), msg('m10', 10)], page: { hasMore: true, nextBeforeSeq: 8 } },
            { messages: [msg('m6', 6), msg('m7', 7)], page: { hasMore: false, nextBeforeSeq: 6 } },
        ])
        const list = vi.spyOn(api.messages, 'list')

        await syncMessageGap(api, 's1')

        expect(list).toHaveBeenCalledTimes(2)
        expect(ids('s1')).toEqual(['m3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm10'])
        expect(getMessageWindowState('s1').hasMore).toBe(false)
    })

    it('补拉在途时实时入窗的新行不丢', async () => {
        await seedWindow('s1', 1, 5)
        disconnectAndResubscribe()
        let resolveFirst: (v: { data: Page }) => void = () => {}
        const olderPages: Page[] = [
            { messages: [msg('m6', 6), msg('m9', 9)], page: { hasMore: true, nextBeforeSeq: 6 } },
            { messages: [msg('m5', 5)], page: { hasMore: false, nextBeforeSeq: 5 } },
        ]
        const list = vi.fn((_sid: string, params?: { beforeSeq?: number }) => {
            if (params?.beforeSeq === undefined) return new Promise(resolve => { resolveFirst = resolve })
            return Promise.resolve({ data: olderPages.shift() })
        })
        const api = { messages: { list } } as unknown as MobiApi

        const p = syncMessageGap(api, 's1')
        ingestIncomingMessages('s1', [msg('live', 20)])
        resolveFirst({ data: { messages: [msg('m10', 10), msg('m11', 11)], page: { hasMore: true, nextBeforeSeq: 10 } } })

        await p

        expect(list).toHaveBeenCalledTimes(3)
        expect(ids('s1')).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm9', 'm10', 'm11', 'live'])
    })

    it('离开会话页期间断连：重连后实时行先入窗（窗口最大 seq 已越过缺口）→ 仍按断连那一刻记下的前沿补齐', async () => {
        await seedWindow('s1', 1, 5)
        // 断连时不在场：窗口欠账，前沿定格在 5
        noteConnectionGap()
        noteSubscribed()
        // 重连后该会话的实时行照常入窗（SSE 订阅是全局的），缺口里的行没人补
        ingestIncomingMessages('s1', [msg('live', 30), msg('live2', 31)])
        const api = makeApi([
            { messages: [msg('m20', 20), msg('m29', 29)], page: { hasMore: true, nextBeforeSeq: 20 } },
            { messages: [msg('m6', 6), msg('m19', 19)], page: { hasMore: true, nextBeforeSeq: 6 } },
            { messages: [msg('m1', 1), msg('m5', 5)], page: { hasMore: false, nextBeforeSeq: 1 } },
        ])
        const list = vi.spyOn(api.messages, 'list')

        await syncMessageGap(api, 's1')

        // 若拿「窗口最大 seq（31）」当锚点，会判成已衔接、一页都不翻
        expect(list).toHaveBeenCalledTimes(3)
        expect(ids('s1')).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm19', 'm20', 'm29', 'live', 'live2'])
        expect(isMessageGapPending('s1')).toBe(false)
    })

    it(`缺口超过 ${GAP_FILL_MAX_PAGES} 页上限 → 放弃衔接：窗口以拉到的最新几页为界，更早内容回落为上滚按需加载（无空洞、hasMore 保留）`, async () => {
        await seedWindow('s1', 1, 5)
        disconnectAndResubscribe()
        // 每页 3 行、页首 seq 逐页前移 100：拉满上限后页首仍远在断连前沿（5）之后
        const pages = Array.from({ length: GAP_FILL_MAX_PAGES }, (_, i) => {
            const head = 1000 - i * 100
            return {
                messages: [msg(`p${i}-a`, head), msg(`p${i}-b`, head + 1), msg(`p${i}-c`, head + 2)],
                page: { hasMore: true, nextBeforeSeq: head },
            }
        })
        const api = makeApi([...pages, { messages: [msg('never', 1)], page: { hasMore: false, nextBeforeSeq: 1 } }])
        // 窗口里另有一条未落库行（乐观消息，无 seq）：不属于「更早历史」，必须保留
        appendOptimisticMessage('s1', msg('optimistic', null))
        const list = vi.spyOn(api.messages, 'list')

        await syncMessageGap(api, 's1')

        expect(list).toHaveBeenCalledTimes(GAP_FILL_MAX_PAGES)
        const oldestHead = 1000 - (GAP_FILL_MAX_PAGES - 1) * 100
        const state = getMessageWindowState('s1')
        // 旧尾部（m1..m5）让位；未落库行保留；窗口从最老一页的页首起
        expect(state.messages[0]!.id).toBe('optimistic')
        expect(state.messages.slice(1).every(m => (m.seq as number) >= oldestHead)).toBe(true)
        expect(state.messages).toHaveLength(1 + GAP_FILL_MAX_PAGES * 3)
        expect(state.hasMore).toBe(true)
        expect(state.oldestSeq).toBe(oldestHead)
        expect(isMessageGapPending('s1')).toBe(false)
    })

    describe('衔接锚点取 positionAt（时间线顺序），不取 seq', () => {
        /** seq = positionAt = from..to 的连续行 */
        function rowsOf(from: number, to: number): DecryptedMessage[] {
            return Array.from({ length: to - from + 1 }, (_, i) => msg(`m${from + i}`, from + i))
        }
        const seqArgs = (list: ReturnType<typeof vi.fn>) => list.mock.calls.map(c => c[1]?.beforeSeq)

        it('排队消息被消费后跳到时间线上方（seq 不变）：页内最小 seq 已低于前沿、页底却还差几百行 → 继续翻到前沿之前', async () => {
            // 窗口：100..1000，其中 q（seq 995）仍在排队
            const q = { ...msg('q', 995), lifecycle: 'queued' as const }
            await fetchLatestMessages(makeApi([{ messages: [...rowsOf(100, 994), q, ...rowsOf(996, 1000)], page: { hasMore: false, nextBeforeSeq: 100 } }]), 's1')
            disconnectAndResubscribe()
            // 断连期间：agent 又产出 1001..1300，q 被消费（position 跳到 1301），随后 1302..1350。
            // 最新页（按 position 取最后 200 行）= 1151..1300 + q + 1302..1350：最小 seq 是 q 的 995
            const { list, api } = serviceByKey(
                { 1151: { messages: rowsOf(952, 1150), page: { hasMore: true, nextBeforeSeq: 952 } } },
                { messages: [...rowsOf(1151, 1300), { ...q, lifecycle: 'pushed' as const, positionAt: 1301 }, ...rowsOf(1302, 1350)], page: { hasMore: true, nextBeforeSeq: 995 } },
            )

            await syncMessageGap(api, 's1')

            // 按 seq 判衔接会停在第一页（995 ≤ 前沿 1000），1001..1150 永久缺失
            expect(seqArgs(list)).toEqual([undefined, 1151])
            expect(ids('s1')).toEqual([...rowsOf(100, 1300), q, ...rowsOf(1302, 1350)].map(m => m.id))
            expect(isMessageGapPending('s1')).toBe(false)
        })

        it('首页额外钉入的未提交排队行（不在分页范围内，位置可能远早于页底）不参与底边判定', async () => {
            const q = { ...msg('q', 700), lifecycle: 'queued' as const }
            await fetchLatestMessages(makeApi([{ messages: [...rowsOf(100, 699), q, ...rowsOf(701, 1100)], page: { hasMore: false, nextBeforeSeq: 100 } }]), 's1')
            disconnectAndResubscribe()
            // 断连期间产出 1101..1250（约 150 行）；q 仍未提交 → 服务端把它钉在首页尾部
            const { list, api } = serviceByKey(
                {
                    1151: { messages: rowsOf(1101, 1150), page: { hasMore: true, nextBeforeSeq: 1101 } },
                    1101: { messages: rowsOf(902, 1100), page: { hasMore: true, nextBeforeSeq: 902 } },
                },
                { messages: [...rowsOf(1151, 1250), q], page: { hasMore: true, nextBeforeSeq: 1151 } },
            )

            await syncMessageGap(api, 's1')

            // 若 q 的位置（700）算进底边，会判「已翻到前沿 1100 之前」而停在第一页，1101..1150 缺失
            expect(seqArgs(list)).toEqual([undefined, 1151, 1101])
            expect(ids('s1')).toEqual([...rowsOf(100, 699), q, ...rowsOf(701, 1250)].map(m => m.id))
            expect(isMessageGapPending('s1')).toBe(false)
        })

        it('底边恰好停在前沿行上还不够（须严格小于）：审查卡落在归属 result 前一位，要再翻一页才拉得到', async () => {
            await fetchLatestMessages(makeApi([{ messages: rowsOf(1900, 2000), page: { hasMore: false, nextBeforeSeq: 1900 } }]), 's1')
            disconnectAndResubscribe()
            // 断连期间：2000 所在 turn 的审查卡补写落库（position = 2000 − 1），随后新一轮 2001..2199。
            // 最新页（最后 200 行）= 2000..2199，底边正好是前沿行 2000
            const card = { ...msg('card', 2200), positionAt: 1999 }
            const { list, api } = serviceByKey(
                { 2000: { messages: [...rowsOf(1900, 1999), card], page: { hasMore: false, nextBeforeSeq: 1900 } } },
                { messages: rowsOf(2000, 2199), page: { hasMore: true, nextBeforeSeq: 2000 } },
            )

            await syncMessageGap(api, 's1')

            expect(seqArgs(list)).toEqual([undefined, 2000])
            expect(ids('s1')).toEqual([...rowsOf(1900, 1999), card, ...rowsOf(2000, 2199)].map(m => m.id))
            // 历史已穷尽
            expect(getMessageWindowState('s1').hasMore).toBe(false)
        })

        it('乐观消息的 positionAt（客户端时钟，可能落在未来）不作前沿', async () => {
            await seedWindow('s1', 1, 5)
            appendOptimisticMessage('s1', { ...msg('opt', null), positionAt: 50, createdAt: 50 })
            disconnectAndResubscribe()
            const { list, api } = serviceByKey(
                {
                    30: { messages: rowsOf(15, 29), page: { hasMore: true, nextBeforeSeq: 15 } },
                    15: { messages: rowsOf(5, 14), page: { hasMore: true, nextBeforeSeq: 5 } },
                    5: { messages: rowsOf(1, 4), page: { hasMore: false, nextBeforeSeq: 1 } },
                },
                { messages: rowsOf(30, 40), page: { hasMore: true, nextBeforeSeq: 30 } },
            )

            await syncMessageGap(api, 's1')

            // 若拿乐观行的 50 当前沿，最新页底边 30 已在其下，6..29 整段缺失
            expect(seqArgs(list)).toEqual([undefined, 30, 15, 5])
            expect(ids('s1')).toEqual([...rowsOf(1, 40).map(m => m.id), 'opt'])
            expect(isMessageGapPending('s1')).toBe(false)
        })

        it('游标行之前已无行（页内含跳变行时服务端的 hasMore 偏保守）→ 以实际返回为准：停翻、hasMore=false', async () => {
            const q = { ...msg('q', 3), lifecycle: 'queued' as const }
            await fetchLatestMessages(makeApi([{ messages: [q], page: { hasMore: false, nextBeforeSeq: 3 } }]), 's1')
            disconnectAndResubscribe()
            // 断连期间：新行 a 落在 q 跳变后的位置之前；服务端按「页内最小 seq（q 的 3）」报 hasMore=true
            const a = msg('a', 4)
            const { list, api } = serviceByKey(
                { 4: { messages: [], page: { hasMore: false, nextBeforeSeq: null } } },
                { messages: [a, { ...q, lifecycle: 'pushed' as const, positionAt: 11 }], page: { hasMore: true, nextBeforeSeq: 3 } },
            )

            await syncMessageGap(api, 's1')

            expect(seqArgs(list)).toEqual([undefined, 4])
            expect(ids('s1')).toEqual(['a', 'q'])
            expect(getMessageWindowState('s1').hasMore).toBe(false)
            expect(isMessageGapPending('s1')).toBe(false)
        })

        it('多页补拉中途失败（第 2 页报错）→ 欠账保留，重试从头补齐', async () => {
            await seedWindow('s1', 1, 5)
            disconnectAndResubscribe()
            // 最新页 = [m7, m9]（底边 7 仍在前沿 5 之后）→ 第 2 页（beforeSeq = 7）第一次报错
            let failOnce = true
            const list = vi.fn((_sid: string, params?: { beforeSeq?: number }) => {
                if (params?.beforeSeq === 7 && failOnce) {
                    failOnce = false
                    return Promise.reject(new Error('network'))
                }
                return Promise.resolve({
                    data: params?.beforeSeq === undefined
                        ? { messages: [msg('m7', 7), msg('m9', 9)], page: { hasMore: true, nextBeforeSeq: 7 } }
                        : { messages: [msg('m6', 6)], page: { hasMore: false, nextBeforeSeq: 6 } },
                })
            })
            const api = { messages: { list } } as unknown as MobiApi

            await syncMessageGap(api, 's1')
            expect(isMessageGapPending('s1')).toBe(true)

            await syncMessageGap(api, 's1')
            expect(ids('s1')).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm9'])
            expect(isMessageGapPending('s1')).toBe(false)
        })
    })

    describe('在途请求的复用与让位', () => {
        it('在途请求发起于订阅确认之前（快照盖不住当前缺口）→ 让位，其迟到结果判废', async () => {
            await seedWindow('s1', 1, 5)
            noteConnectionGap()
            let resolveStale: (v: { data: Page }) => void = () => {}
            const list = vi.fn()
                .mockImplementationOnce(() => new Promise(resolve => { resolveStale = resolve }))
                .mockResolvedValueOnce({ data: { messages: [msg('m6', 6), msg('m9', 9)], page: { hasMore: true, nextBeforeSeq: 6 } } })
                .mockResolvedValueOnce({ data: { messages: [msg('m5', 5)], page: { hasMore: false, nextBeforeSeq: 5 } } })
            const api = { messages: { list } } as unknown as MobiApi

            // 断连期间（订阅未确认）发起的一笔普通刷新还没回来，此时重新订阅并补拉
            const stale = fetchLatestMessages(api, 's1')
            noteSubscribed()
            await syncMessageGap(api, 's1')
            expect(list).toHaveBeenCalledTimes(3)
            expect(ids('s1')).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm9'])

            // 在途那笔迟到返回（快照取于重新订阅之前，不含缺口里的行）→ 不得覆盖窗口
            resolveStale({ data: { messages: [msg('stale', 7)], page: { hasMore: false, nextBeforeSeq: 7 } } })
            await stale
            expect(ids('s1')).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm9'])
        })

        it('在途请求发起于订阅确认之后（快照不早于订阅）→ 复用，不重复发请求', async () => {
            await seedWindow('s1', 1, 5)
            disconnectAndResubscribe()
            let resolveFirst: (v: { data: Page }) => void = () => {}
            const list = vi.fn()
                .mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve }))
                .mockResolvedValueOnce({ data: { messages: [msg('m5', 5)], page: { hasMore: false, nextBeforeSeq: 5 } } })
            const api = { messages: { list } } as unknown as MobiApi

            const first = syncMessageGap(api, 's1')
            const second = syncMessageGap(api, 's1')
            expect(list).toHaveBeenCalledTimes(1)
            resolveFirst({ data: { messages: [msg('m6', 6)], page: { hasMore: true, nextBeforeSeq: 6 } } })

            await Promise.all([first, second])

            expect(list).toHaveBeenCalledTimes(2)
            expect(ids('s1')).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6'])
            expect(isMessageGapPending('s1')).toBe(false)
        })
    })

    describe('欠账的记与销', () => {
        it('断连给每个已建立的窗口记欠账（前沿 = 当时窗口尾部）；首拉未完成的窗口不记', async () => {
            await seedWindow('s1', 1, 5)
            await seedWindow('s2', 100, 103)
            // s3 只有实时行、从未首拉：不算已建立
            ingestIncomingMessages('s3', [msg('x', 1)])
            expect(isMessageGapPending('s1')).toBe(false)

            noteConnectionGap()

            expect(isMessageGapPending('s1')).toBe(true)
            expect(isMessageGapPending('s2')).toBe(true)
            expect(isMessageGapPending('s3')).toBe(false)
            // 不 notify：断连这一刻没有内容可渲染
            expect(getRenderedGapSessions()).toEqual([])
        })

        it('连着断两次：保留更早的前沿（缺口下界不后移）', async () => {
            await seedWindow('s1', 1, 5)
            noteConnectionGap()
            // 断连期间另一端发了消息：重连后它先入窗，窗口尾部已是 8
            ingestIncomingMessages('s1', [msg('m8', 8)])
            noteConnectionGap()
            noteSubscribed()
            const api = makeApi([
                { messages: [msg('m8', 8)], page: { hasMore: true, nextBeforeSeq: 8 } },
                { messages: [msg('m6', 6), msg('m7', 7)], page: { hasMore: true, nextBeforeSeq: 6 } },
                { messages: [msg('m1', 1), msg('m5', 5)], page: { hasMore: false, nextBeforeSeq: 1 } },
            ])
            const list = vi.spyOn(api.messages, 'list')

            await syncMessageGap(api, 's1')

            expect(list).toHaveBeenCalledTimes(3)
            expect(ids('s1')).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8'])
        })

        it('补拉失败 → 欠账保留；重试成功才销账', async () => {
            await seedWindow('s1', 1, 5)
            disconnectAndResubscribe()
            const list = vi.fn()
                .mockRejectedValueOnce(new Error('network'))
                .mockResolvedValueOnce({ data: { messages: [msg('m6', 6)], page: { hasMore: false, nextBeforeSeq: 6 } } })
            const api = { messages: { list } } as unknown as MobiApi

            await syncMessageGap(api, 's1')
            expect(isMessageGapPending('s1')).toBe(true)

            await syncMessageGap(api, 's1')
            expect(isMessageGapPending('s1')).toBe(false)
        })

        it('list 同步抛错 → 在途位照常释放（不留「已完成」的在途记录短路后续补拉）', async () => {
            await seedWindow('s1', 1, 5)
            disconnectAndResubscribe()
            const list = vi.fn()
                .mockImplementationOnce(() => { throw new Error('sync boom') })
                .mockResolvedValueOnce({ data: { messages: [msg('m9', 9)], page: { hasMore: false, nextBeforeSeq: 9 } } })
            const api = { messages: { list } } as unknown as MobiApi

            await syncMessageGap(api, 's1')
            expect(isMessageGapPending('s1')).toBe(true)

            await syncMessageGap(api, 's1')
            expect(list).toHaveBeenCalledTimes(2)
            expect(ids('s1')).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm9'])
            expect(isMessageGapPending('s1')).toBe(false)
        })

        it('补拉请求挂死（axios 默认不超时，会一直占着在途位）→ 超时判失败、欠账保留、在途位释放', async () => {
            vi.useFakeTimers()
            await seedWindow('s1', 1, 5)
            disconnectAndResubscribe()
            // 模拟 axios：请求挂起，仅 signal abort 时 reject
            const list = vi.fn((_sid: string, _params: unknown, opts?: { signal?: AbortSignal }) =>
                new Promise<never>((_resolve, reject) => {
                    opts?.signal?.addEventListener('abort', () => reject(new Error('timeout')), { once: true })
                }))
            const api = { messages: { list } } as unknown as MobiApi

            const p = syncMessageGap(api, 's1')
            expect(list).toHaveBeenCalledTimes(1)
            await vi.advanceTimersByTimeAsync(PAGE_FETCH_TIMEOUT_MS - 1)
            let settled = false
            void p.then(() => { settled = true })
            await vi.advanceTimersByTimeAsync(0)
            expect(settled).toBe(false)

            await vi.advanceTimersByTimeAsync(1)
            await p
            expect(isMessageGapPending('s1')).toBe(true)

            // 在途位已释放：下一次补拉照常发请求并成功
            const ok = makeApi([{ messages: [msg('m6', 6)], page: { hasMore: false, nextBeforeSeq: 6 } }])
            await syncMessageGap(ok, 's1')
            expect(ids('s1')).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6'])
            expect(isMessageGapPending('s1')).toBe(false)
        })

        it('多页补拉每页各自计时：单页都没超时，就不该被「整个补拉共享一份预算」拖垮', async () => {
            vi.useFakeTimers()
            await seedWindow('s1', 1, 5)
            disconnectAndResubscribe()
            const pages: Page[] = [
                { messages: [msg('m10', 10)], page: { hasMore: true, nextBeforeSeq: 10 } },
                { messages: [msg('m6', 6)], page: { hasMore: true, nextBeforeSeq: 6 } },
                { messages: [msg('m5', 5)], page: { hasMore: false, nextBeforeSeq: 5 } },
            ]
            const pending: Array<(v: { data: Page }) => void> = []
            const list = vi.fn((_sid: string, _params: unknown, opts?: { signal?: AbortSignal }) =>
                new Promise<{ data: Page }>((resolve, reject) => {
                    opts?.signal?.addEventListener('abort', () => reject(new Error('timeout')), { once: true })
                    pending.push(resolve)
                }))
            const api = { messages: { list } } as unknown as MobiApi

            const p = syncMessageGap(api, 's1')
            for (const [i, page] of pages.entries()) {
                // 每页都要 20s 才回（低于单页超时），累计 60s
                await vi.advanceTimersByTimeAsync(20_000)
                pending[i]!({ data: page })
                await vi.advanceTimersByTimeAsync(0)
            }

            await p
            expect(ids('s1')).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm10'])
            expect(isMessageGapPending('s1')).toBe(false)
        })

        it('拉取在途期间再次断连 → 这次成功不销账（快照早于新缺口），前沿仍是断连时的窗口尾部', async () => {
            await seedWindow('s1', 1, 5)
            disconnectAndResubscribe()
            let resolveFirst: (v: { data: Page }) => void = () => {}
            const list = vi.fn()
                .mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve }))
                .mockResolvedValueOnce({ data: { messages: [msg('m6', 6)], page: { hasMore: false, nextBeforeSeq: 6 } } })
            const api = { messages: { list } } as unknown as MobiApi

            const p = syncMessageGap(api, 's1')
            noteConnectionGap()
            resolveFirst({ data: { messages: [msg('m6', 6)], page: { hasMore: false, nextBeforeSeq: 6 } } })
            await p
            expect(isMessageGapPending('s1')).toBe(true)

            noteSubscribed()
            await syncMessageGap(api, 's1')
            expect(list).toHaveBeenCalledTimes(2)
            expect(isMessageGapPending('s1')).toBe(false)
        })

        it('发起于订阅确认之前的拉取成功 → 仍欠账；补记的前沿是快照顶部，不含其后入窗的实时行', async () => {
            _resetForTest()
            // 快照取于服务端登记订阅之前：登记时刻前后的行可能两头落空
            let resolveFetch: (v: { data: Page }) => void = () => {}
            const list = vi.fn().mockImplementationOnce(() => new Promise(resolve => { resolveFetch = resolve }))
            const api = { messages: { list } } as unknown as MobiApi

            const p = fetchLatestMessages(api, 's1')
            // 订阅确认后实时行先入窗，快照才返回
            noteSubscribed()
            ingestIncomingMessages('s1', [msg('live', 60)])
            resolveFetch({ data: { messages: [msg('m1', 1), msg('m5', 5)], page: { hasMore: false, nextBeforeSeq: 1 } } })
            await p
            expect(isMessageGapPending('s1')).toBe(true)

            // 欠账前沿 = 快照顶部 5。若误取合并后的窗口尾部（实时行的 60），最新页 [40..59] 的底边
            // 已在其下，一页都不翻——(5, 40) 就成了永久空洞
            list
                .mockResolvedValueOnce({ data: { messages: [msg('m40', 40), msg('m59', 59)], page: { hasMore: true, nextBeforeSeq: 40 } } })
                .mockResolvedValueOnce({ data: { messages: [msg('m6', 6), msg('m39', 39)], page: { hasMore: true, nextBeforeSeq: 6 } } })
                .mockResolvedValueOnce({ data: { messages: [msg('m5', 5)], page: { hasMore: false, nextBeforeSeq: 5 } } })
            await syncMessageGap(api, 's1')

            expect(list).toHaveBeenCalledTimes(4)
            expect(ids('s1')).toEqual(['m1', 'm5', 'm6', 'm39', 'm40', 'm59', 'live'])
            expect(isMessageGapPending('s1')).toBe(false)
        })

        it('订阅确认之前首拉建立的窗口：视同欠账（冷启动时首拉快照可能早于订阅登记），确认后补一次才销账', async () => {
            _resetForTest()
            await seedWindow('s1', 1, 5)
            expect(isMessageGapPending('s1')).toBe(true)

            // 订阅确认后补一次：补齐 + 销账
            noteSubscribed()
            const api = makeApi([{ messages: [msg('m6', 6)], page: { hasMore: false, nextBeforeSeq: 6 } }])
            await syncMessageGap(api, 's1')
            expect(ids('s1')).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6'])
            expect(isMessageGapPending('s1')).toBe(false)
        })

        it('订阅确认之前发起、确认时仍在途的首拉不被补拉复用：其快照盖不住登记时刻前后', async () => {
            _resetForTest()
            let resolveStale: (v: { data: Page }) => void = () => {}
            const list = vi.fn()
                .mockImplementationOnce(() => new Promise(resolve => { resolveStale = resolve }))
                .mockResolvedValueOnce({ data: { messages: [msg('m6', 6)], page: { hasMore: false, nextBeforeSeq: 6 } } })
            const api = { messages: { list } } as unknown as MobiApi

            const stale = fetchLatestMessages(api, 's1')
            noteSubscribed()
            const gap = syncMessageGap(api, 's1')
            expect(list).toHaveBeenCalledTimes(2)

            resolveStale({ data: { messages: [msg('stale', 1)], page: { hasMore: false, nextBeforeSeq: 1 } } })
            await Promise.all([stale, gap])
            expect(ids('s1')).toEqual(['m6'])
            expect(isMessageGapPending('s1')).toBe(false)
        })

        it('窗口与订阅连续时（订阅确认后首拉 / 操作后刷新）不欠账；其失败也不凭空记欠账', async () => {
            noteSubscribed()
            const ok = makeApi([{ messages: [msg('m1', 1)], page: { hasMore: false, nextBeforeSeq: 1 } }])
            await fetchLatestMessages(ok, 's1')
            expect(isMessageGapPending('s1')).toBe(false)

            const failing = { messages: { list: vi.fn().mockRejectedValue(new Error('network')) } } as unknown as MobiApi
            await fetchLatestMessages(failing, 's1')
            // 内容没变，此前的连续性结论仍成立
            expect(isMessageGapPending('s1')).toBe(false)
        })
        it('补拉没带来任何变化（例行重连）→ 窗口行引用与 messagesVersion 不变，不触发整列表重渲染', async () => {
            const rows = Array.from({ length: 5 }, (_, i) => msg(`m${i + 1}`, i + 1))
            const page = { hasMore: false, nextBeforeSeq: 1 }
            await fetchLatestMessages(makeApi([{ messages: rows, page }]), 's1')
            const before = getMessageWindowState('s1')
            disconnectAndResubscribe()

            await syncMessageGap(makeApi([{ messages: structuredClone(rows), page }]), 's1')

            const after = getMessageWindowState('s1')
            expect(after.messages).toBe(before.messages)
            expect(after.messagesVersion).toBe(before.messagesVersion)
            expect(isMessageGapPending('s1')).toBe(false)
        })

        it('reconcile 结果与窗口内容相同 → 行引用与 messagesVersion 不变（不触发整列表重渲染）', async () => {
            const rows = Array.from({ length: 5 }, (_, i) => msg(`m${i + 1}`, i + 1))
            const page = { hasMore: false, nextBeforeSeq: 1 }
            noteSubscribed()
            await fetchLatestMessages(makeApi([{ messages: rows, page }]), 's1')
            const before = getMessageWindowState('s1')

            await reconcileLatestMessages(makeApi([{ messages: structuredClone(rows), page }]), 's1')

            expect(getMessageWindowState('s1').messages).toBe(before.messages)
            expect(getMessageWindowState('s1').messagesVersion).toBe(before.messagesVersion)
        })

        it('reconcile 把窗口整体换成服务端最新页：旧前沿作废，改为以新窗口前沿欠账（订阅内对账则销账）', async () => {
            await seedWindow('s1', 1, 5)
            noteConnectionGap()
            // 仍在断连中对账成功：新窗口只覆盖最新页 [50, 60]，更早历史降为按需加载——欠账前沿跟着换成 60
            await reconcileLatestMessages(makeApi([{ messages: [msg('m50', 50), msg('m60', 60)], page: { hasMore: true, nextBeforeSeq: 50 } }]), 's1')
            expect(isMessageGapPending('s1')).toBe(true)

            noteSubscribed()
            const { list, api } = serviceByKey({
                70: { messages: [msg('m61', 61), msg('m69', 69)], page: { hasMore: true, nextBeforeSeq: 61 } },
                61: { messages: [msg('m60', 60)], page: { hasMore: true, nextBeforeSeq: 60 } },
                60: { messages: [msg('m50', 50), msg('m59', 59)], page: { hasMore: true, nextBeforeSeq: 50 } },
                50: { messages: [msg('m1', 1), msg('m49', 49)], page: { hasMore: false, nextBeforeSeq: 1 } },
            }, { messages: [msg('m70', 70), msg('m100', 100)], page: { hasMore: true, nextBeforeSeq: 70 } })
            await syncMessageGap(api, 's1')
            // 翻到 60 之前为止；若仍拿断连时的旧前沿（5）当锚点，会一路翻到第 5 页
            expect(list.mock.calls.map(c => c[1]?.beforeSeq)).toEqual([undefined, 70, 61, 60])
            expect(ids('s1')).toEqual(['m50', 'm59', 'm60', 'm61', 'm69', 'm70', 'm100'])
            expect(getMessageWindowState('s1').hasMore).toBe(true)
            expect(isMessageGapPending('s1')).toBe(false)

            // 重新订阅后对账：窗口与实时流衔接，直接销账
            disconnectAndResubscribe()
            await reconcileLatestMessages(makeApi([{ messages: [msg('m50', 50), msg('m101', 101)], page: { hasMore: true, nextBeforeSeq: 50 } }]), 's1')
            expect(isMessageGapPending('s1')).toBe(false)
        })
    })

    describe('补拉轮次（syncRenderedMessageGaps）', () => {
        it('只补在场的欠补窗口；离场的窗口欠账留着', async () => {
            await seedWindow('s1', 1, 5)
            await seedWindow('s2', 100, 103)
            await seedWindow('s3', 200, 203)
            disconnectAndResubscribe()
            const unsubs = [render('s1'), render('s3')]
            const api = makeApi([
                { messages: [msg('m9', 9)], page: { hasMore: false, nextBeforeSeq: 9 } },
                { messages: [msg('m209', 209)], page: { hasMore: false, nextBeforeSeq: 209 } },
            ])
            const list = vi.spyOn(api.messages, 'list')

            syncRenderedMessageGaps(api)
            expect(list.mock.calls.map(c => c[0])).toEqual(['s1', 's3'])

            expect(isMessageGapPending('s2')).toBe(true)
            unsubs.forEach(u => u())
        })

        it('一轮下来仍有窗口欠补 → 退避重试，且只补还欠着的；全部补齐后停止', async () => {
            vi.useFakeTimers()
            await seedWindow('s1', 1, 5)
            await seedWindow('s2', 100, 103)
            disconnectAndResubscribe()
            const unsubs = [render('s1'), render('s2')]
            // s1 第一次失败、第二次成功；s2 一直成功
            const list = vi.fn((sid: string) => {
                if (sid === 's1' && list.mock.calls.filter(c => c[0] === 's1').length === 1) {
                    return Promise.reject(new Error('network'))
                }
                return Promise.resolve({ data: { messages: [msg(`${sid}-x`, 999)], page: { hasMore: false, nextBeforeSeq: 999 } } })
            })
            const api = { messages: { list } } as unknown as MobiApi

            syncRenderedMessageGaps(api)
            await vi.advanceTimersByTimeAsync(0)
            expect(list.mock.calls.map(c => c[0]).sort()).toEqual(['s1', 's2'])
            expect(isMessageGapPending('s1')).toBe(true)
            expect(isMessageGapPending('s2')).toBe(false)

            await vi.advanceTimersByTimeAsync(GAP_RESYNC_RETRY_DELAYS_MS[0]!)
            // 只补还欠着的 s1
            expect(list.mock.calls.map(c => c[0])).toEqual(['s1', 's2', 's1'])
            expect(isMessageGapPending('s1')).toBe(false)

            // 全部补齐：之后不再有请求
            await vi.advanceTimersByTimeAsync(60_000)
            expect(list).toHaveBeenCalledTimes(3)
            unsubs.forEach(u => u())
        })

        it('重试用尽仍欠补 → 停止重试（欠账保留，留给下一次触发）；再次触发可续', async () => {
            vi.useFakeTimers()
            await seedWindow('s1', 1, 5)
            disconnectAndResubscribe()
            const unsub = render('s1')
            const list = vi.fn().mockRejectedValue(new Error('network'))
            const api = { messages: { list } } as unknown as MobiApi

            syncRenderedMessageGaps(api)
            await vi.advanceTimersByTimeAsync(GAP_RESYNC_RETRY_DELAYS_MS.reduce((sum, d) => sum + d, 0) + 1)
            expect(list).toHaveBeenCalledTimes(1 + GAP_RESYNC_RETRY_DELAYS_MS.length)
            expect(isMessageGapPending('s1')).toBe(true)
            // 屏幕上已有内容（窗口有服务端背书）：退避用尽就是停了，不转入慢速续试
            await vi.advanceTimersByTimeAsync(GAP_RESYNC_KEEPALIVE_MS * 3)
            expect(list).toHaveBeenCalledTimes(1 + GAP_RESYNC_RETRY_DELAYS_MS.length)

            // 再次触发（回前台 / 重连 / 回到会话页）→ 续补
            list.mockResolvedValue({ data: { messages: [msg('m9', 9)], page: { hasMore: false, nextBeforeSeq: 9 } } })
            syncRenderedMessageGaps(api)
            await vi.advanceTimersByTimeAsync(0)
            expect(list).toHaveBeenCalledTimes(2 + GAP_RESYNC_RETRY_DELAYS_MS.length)
            expect(isMessageGapPending('s1')).toBe(false)
            unsub()
        })

        it('断连作废排队中的重试（欠账仍在，由订阅确认后的新一轮去补）', async () => {
            vi.useFakeTimers()
            await seedWindow('s1', 1, 5)
            disconnectAndResubscribe()
            const unsub = render('s1')
            const list = vi.fn().mockRejectedValue(new Error('network'))
            const api = { messages: { list } } as unknown as MobiApi

            syncRenderedMessageGaps(api)
            await vi.advanceTimersByTimeAsync(0)
            noteConnectionGap()
            await vi.advanceTimersByTimeAsync(60_000)
            expect(list).toHaveBeenCalledTimes(1)

            noteSubscribed()
            syncRenderedMessageGaps(api)
            await vi.advanceTimersByTimeAsync(0)
            expect(list).toHaveBeenCalledTimes(2)
            unsub()
        })

        it('补拉在途时断连 → 旧轮次跑完后不续排重试（欠账留给订阅确认后的新一轮）', async () => {
            vi.useFakeTimers()
            await seedWindow('s1', 1, 5)
            disconnectAndResubscribe()
            const unsub = render('s1')
            let resolveFirst: (v: { data: Page }) => void = () => {}
            const list = vi.fn()
                .mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve }))
                .mockResolvedValue({ data: { messages: [msg('m9', 9)], page: { hasMore: false, nextBeforeSeq: 9 } } })
            const api = { messages: { list } } as unknown as MobiApi

            syncRenderedMessageGaps(api)
            noteConnectionGap()
            // 旧轮次在途的请求回来了（快照早于这次断连，不销账）
            resolveFirst({ data: { messages: [msg('m9', 9)], page: { hasMore: false, nextBeforeSeq: 9 } } })
            await vi.advanceTimersByTimeAsync(60_000)
            expect(list).toHaveBeenCalledTimes(1)
            expect(isMessageGapPending('s1')).toBe(true)

            // 订阅确认后的新一轮接管
            noteSubscribed()
            syncRenderedMessageGaps(api)
            await vi.advanceTimersByTimeAsync(0)
            expect(list).toHaveBeenCalledTimes(2)
            expect(isMessageGapPending('s1')).toBe(false)
            unsub()
        })

        it('没有在场的欠补窗口 → no-op，不发请求', async () => {
            vi.useFakeTimers()
            await seedWindow('s1', 1, 5)
            disconnectAndResubscribe()
            const list = vi.fn()
            const api = { messages: { list } } as unknown as MobiApi

            syncRenderedMessageGaps(api)
            await vi.advanceTimersByTimeAsync(60_000)

            expect(list).not.toHaveBeenCalled()
            expect(isMessageGapPending('s1')).toBe(true)
        })
    })
})

/**
 * 进入会话页消息不全的另外两个来源（2026-12-09 报障：断连缺口补拉之后「不但没好，反而更严重」）。
 *
 * 缺口补拉只认窗口的欠账，而欠账只在「已建立的窗口断连」时记——两条路径都落在它的盲区里：
 * 1. 从未首拉的窗口：all=true 订阅给每个活跃会话都建了窗口，SSE 实时往里攒行；其间断过连
 *    （休眠 / daemon 重启）攒行中间就是一段洞。断连不给未建立的窗口记账，首拉又只带回最新一页
 *    并与攒行 merge——页底之前的攒行悬在洞口上，上滚游标指向窗口最老行，那段洞永远补不回来。
 * 2. 首拉失败：为防空会话循环照样置 hasFetchedLatest，此后既不首拉也不欠账——重连、回前台
 *    都只补欠账，页面一直停在「空会话 / 只有实时行」直到手动刷新（修复前重连会整页重拉）。
 */
describe('窗口的服务端背书（进入会话页消息不全）', () => {
    beforeEach(() => {
        _resetForTest()
        // 稳态：连接正常、服务端已确认订阅（「冷启动 / 断网」的用例自行回到未订阅）
        noteSubscribed()
        vi.spyOn(console, 'error').mockImplementation(() => {})
    })
    afterEach(() => vi.useRealTimers())

    describe('首次成功拉取以服务端为准（页底之前的 SSE 攒行没有连续性保证）', () => {
        it('从未打开过的会话页、其间断过连：页底之前的攒行让位，窗口 + 上滚拿回服务端全部行', async () => {
            ingestRows('s1', 1, 5)
            // 断连期间（休眠 / daemon 重启）别的设备又落了 m6..m40；重连后的实时行照常入窗
            noteConnectionGap()
            noteSubscribed()
            ingestIncomingMessages('s1', [msg('m41', 41)])
            const { list, api } = serviceByKey({ 21: pageOf(rowsOf(1, 20)) }, pageOf(rowsOf(21, 41), true))

            await fetchLatestMessages(api, 's1')

            // 只拉最新页：攒行没有连续性保证，不按窗口前沿去衔接（衔接不上，只会白翻页）
            expect(list.mock.calls.map(c => c[1]?.beforeSeq)).toEqual([undefined])
            // m1..m5 不再悬在洞口上：首屏 = 服务端最新页
            expect(ids('s1')).toEqual(idsOf(21, 41))
            expect(getMessageWindowState('s1')).toMatchObject({ hasMore: true, oldestSeq: 21, hasFetchedLatest: true })
            expect(isMessageGapPending('s1')).toBe(false)

            // 让位的部分由上滚按需加载回来，无空洞
            await fetchOlderMessages(api, 's1')
            expect(ids('s1')).toEqual(idsOf(1, 41))
        })

        it('没断过连的攒行同样让位（首拉 = 刷新后的首屏）；快照顶部之后的实时行与未落库行保留', async () => {
            ingestRows('s1', 1, 5)
            ingestIncomingMessages('s1', [{ ...msg('snap-1', null), positionAt: undefined, snapshot: true } as DecryptedMessage])
            appendOptimisticMessage('s1', { ...msg('local-1', null), localId: 'local-1', positionAt: 46, createdAt: 46, status: 'sending' } as DecryptedMessage)
            const { list, api, release } = deferredFirstPage(pageOf(rowsOf(21, 40), true), [])

            const p = fetchLatestMessages(api, 's1')
            // 首拉在途期间到达的实时落库行（比快照顶部新）
            ingestIncomingMessages('s1', [msg('m45', 45)])
            release()
            await p

            expect(ids('s1')).toEqual([...idsOf(21, 40), 'm45', 'local-1', 'snap-1'])
            expect(list).toHaveBeenCalledTimes(1)
        })

        it('断网时进入会话页而窗口里已有攒行：补齐后同样以服务端为准，不把带洞的攒行接在最新页上方', async () => {
            vi.useFakeTimers()
            ingestRows('s1', 1, 5)
            // 网络断（未建立的窗口不记欠账），断连期间别的设备又落了 m6..m40
            noteConnectionGap()
            const unsub = render('s1')
            const list = vi.fn()
                .mockRejectedValueOnce(new Error('Network Error'))
                .mockResolvedValueOnce({ data: pageOf(rowsOf(21, 41), true) })
            const api = { messages: { list } } as unknown as MobiApi

            await fetchLatestMessages(api, 's1')
            noteSubscribed()
            ingestIncomingMessages('s1', [msg('m41', 41)])
            syncRenderedMessageGaps(api)
            await vi.advanceTimersByTimeAsync(0)

            expect(list).toHaveBeenCalledTimes(2)
            expect(ids('s1')).toEqual(idsOf(21, 41))
            expect(isMessageGapPending('s1')).toBe(false)
            unsub()
        })
    })

    describe('首拉失败不再是终局（无背书窗口的失败什么都没证明 → 记欠账）', () => {
        it('断网时进入会话页：记欠账，订阅确认后补齐', async () => {
            vi.useFakeTimers()
            // 网络先断：SSE 已掉线（窗口为空，断连不记欠账），用户此时进入会话页
            noteConnectionGap()
            const unsub = render('s1')
            const list = vi.fn()
                .mockRejectedValueOnce(new Error('Network Error'))
                .mockResolvedValueOnce({ data: pageOf(rowsOf(1, 5)) })
            const api = { messages: { list } } as unknown as MobiApi

            await fetchLatestMessages(api, 's1')
            expect(ids('s1')).toEqual([])
            // 仍置位（不空会话循环），但窗口欠补
            expect(getMessageWindowState('s1').hasFetchedLatest).toBe(true)
            expect(isMessageGapPending('s1')).toBe(true)
            // 还没重新订阅：不抢跑（订阅登记前的快照盖不住登记时刻前后的行）
            expect(list).toHaveBeenCalledTimes(1)

            // 网络恢复：SSE 重连 → 服务端确认订阅 → 触发补拉
            noteSubscribed()
            syncRenderedMessageGaps(api)
            await vi.advanceTimersByTimeAsync(0)

            expect(list).toHaveBeenCalledTimes(2)
            expect(ids('s1')).toEqual(idsOf(1, 5))
            expect(isMessageGapPending('s1')).toBe(false)
            unsub()
        })

        it('订阅一直有效时首拉失败（如网关 5xx）：没有连接事件可触发 → 自己启动补拉轮次，按退避重试直到建立', async () => {
            vi.useFakeTimers()
            const unsub = render('s1')
            const list = vi.fn()
                .mockRejectedValueOnce(new Error('HTTP 502'))
                .mockRejectedValueOnce(new Error('HTTP 502'))
                .mockResolvedValueOnce({ data: pageOf(rowsOf(1, 5)) })
            const api = { messages: { list } } as unknown as MobiApi

            await fetchLatestMessages(api, 's1')
            await vi.advanceTimersByTimeAsync(0)
            // 失败即启动一轮补拉（不等退避间隔）；这一轮也失败 → 欠账保留，交给轮次退避
            expect(list).toHaveBeenCalledTimes(2)
            expect(isMessageGapPending('s1')).toBe(true)
            expect(list.mock.calls[1]![2]).toMatchObject({ signal: expect.any(AbortSignal) })

            await vi.advanceTimersByTimeAsync(GAP_RESYNC_RETRY_DELAYS_MS[0]!)
            expect(list).toHaveBeenCalledTimes(3)
            expect(ids('s1')).toEqual(idsOf(1, 5))
            expect(isMessageGapPending('s1')).toBe(false)

            // 补齐后不再有请求
            await vi.advanceTimersByTimeAsync(60_000)
            expect(list).toHaveBeenCalledTimes(3)
            unsub()
        })

        it('首拉一直失败：快速退避用尽后转入慢速续试（窗口里还没有服务端内容，页面空着），补齐即止', async () => {
            vi.useFakeTimers()
            const unsub = render('s1')
            const list = vi.fn().mockRejectedValue(new Error('HTTP 502'))
            const api = { messages: { list } } as unknown as MobiApi

            await fetchLatestMessages(api, 's1')
            // 快速退避窗口走完（最后一位重试恰在此刻落定）
            const fastWindow = GAP_RESYNC_RETRY_DELAYS_MS.reduce((sum, d) => sum + d, 0)
            await vi.advanceTimersByTimeAsync(fastWindow)
            // 首拉 1 次 + 补拉轮次 1 次首发 + 快速退避重试
            const fastRetries = 2 + GAP_RESYNC_RETRY_DELAYS_MS.length
            expect(list).toHaveBeenCalledTimes(fastRetries)

            // 接口恢复得比退避窗口慢、而连接没断（不会有重连来触发）：不就此停手，按慢速间隔续试
            await vi.advanceTimersByTimeAsync(GAP_RESYNC_KEEPALIVE_MS - 1)
            expect(list).toHaveBeenCalledTimes(fastRetries)
            await vi.advanceTimersByTimeAsync(1)
            expect(list).toHaveBeenCalledTimes(fastRetries + 1)
            await vi.advanceTimersByTimeAsync(GAP_RESYNC_KEEPALIVE_MS)
            expect(list).toHaveBeenCalledTimes(fastRetries + 2)
            expect(isMessageGapPending('s1')).toBe(true)

            // 恢复 → 补齐，之后不再有请求
            list.mockResolvedValue({ data: pageOf(rowsOf(1, 5)) })
            await vi.advanceTimersByTimeAsync(GAP_RESYNC_KEEPALIVE_MS)
            expect(ids('s1')).toEqual(idsOf(1, 5))
            expect(isMessageGapPending('s1')).toBe(false)
            await vi.advanceTimersByTimeAsync(GAP_RESYNC_KEEPALIVE_MS * 3)
            expect(list).toHaveBeenCalledTimes(fastRetries + 3)
            unsub()
        })

        it('慢速续试到点时页面在后台 → 这一发不补（欠账保留，回前台再补）', async () => {
            vi.useFakeTimers()
            const unsub = render('s1')
            const list = vi.fn().mockRejectedValue(new Error('HTTP 502'))
            const api = { messages: { list } } as unknown as MobiApi

            await fetchLatestMessages(api, 's1')
            await vi.advanceTimersByTimeAsync(GAP_RESYNC_RETRY_DELAYS_MS.reduce((sum, d) => sum + d, 0) + 1)
            const before = list.mock.calls.length

            const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
            await vi.advanceTimersByTimeAsync(GAP_RESYNC_KEEPALIVE_MS * 2)
            expect(list).toHaveBeenCalledTimes(before)
            hidden.mockRestore()

            // 回前台（可见性触发新一轮）
            syncRenderedMessageGaps(api)
            await vi.advanceTimersByTimeAsync(0)
            expect(list).toHaveBeenCalledTimes(before + 1)
            unsub()
        })

        it('窗口离开会话页（不再在场）→ 不再续试；回到会话页再补', async () => {
            vi.useFakeTimers()
            const list = vi.fn().mockRejectedValue(new Error('HTTP 502'))
            const api = { messages: { list } } as unknown as MobiApi
            const unsub = render('s1')

            await fetchLatestMessages(api, 's1')
            await vi.advanceTimersByTimeAsync(GAP_RESYNC_RETRY_DELAYS_MS.reduce((sum, d) => sum + d, 0) + 1)
            unsub()
            const before = list.mock.calls.length

            await vi.advanceTimersByTimeAsync(GAP_RESYNC_KEEPALIVE_MS * 2)
            expect(list).toHaveBeenCalledTimes(before)
            expect(isMessageGapPending('s1')).toBe(true)
        })

        it('断连作废排队中的慢速续试（与快速退避同一套作废规则；订阅确认后新一轮从快速退避重新开始）', async () => {
            vi.useFakeTimers()
            const unsub = render('s1')
            const list = vi.fn().mockRejectedValue(new Error('HTTP 502'))
            const api = { messages: { list } } as unknown as MobiApi

            await fetchLatestMessages(api, 's1')
            await vi.advanceTimersByTimeAsync(GAP_RESYNC_RETRY_DELAYS_MS.reduce((sum, d) => sum + d, 0) + 1)
            const before = list.mock.calls.length

            noteConnectionGap()
            await vi.advanceTimersByTimeAsync(GAP_RESYNC_KEEPALIVE_MS * 2)
            // 断连期间一发不发：服务端多半不可达，重试只是请求风暴
            expect(list).toHaveBeenCalledTimes(before)

            noteSubscribed()
            syncRenderedMessageGaps(api)
            await vi.advanceTimersByTimeAsync(0)
            expect(list).toHaveBeenCalledTimes(before + 1)
            unsub()
        })

        it('无背书窗口的对账失败同样记欠账（与 loadLatest 同一规则）', async () => {
            vi.useFakeTimers()
            const unsub = render('s1')
            const list = vi.fn()
                .mockRejectedValueOnce(new Error('network'))
                .mockResolvedValueOnce({ data: pageOf(rowsOf(1, 5)) })
            const api = { messages: { list } } as unknown as MobiApi

            await reconcileLatestMessages(api, 's1')
            await vi.advanceTimersByTimeAsync(0)

            expect(list).toHaveBeenCalledTimes(2)
            expect(ids('s1')).toEqual(idsOf(1, 5))
            expect(isMessageGapPending('s1')).toBe(false)
            unsub()
        })
    })

    describe('拉取落定后仍欠账而订阅已确认 → 立即补一轮', () => {
        it('冷启动直进会话页：首拉在途期间订阅确认，首拉返回后自动补（确认那一刻窗口还不欠账，那一轮补拉空转）', async () => {
            vi.useFakeTimers()
            _resetForTest()
            // 冷启动：首拉先于 SSE 建连发出
            const unsub = render('s1')
            const { list, api, release } = deferredFirstPage(pageOf(rowsOf(1, 5)), [pageOf(rowsOf(1, 5))])

            const p = fetchLatestMessages(api, 's1')
            // SSE 建连、服务端确认订阅：此刻窗口还不欠账
            noteSubscribed()
            syncRenderedMessageGaps(api)
            await vi.advanceTimersByTimeAsync(0)
            expect(list).toHaveBeenCalledTimes(1)

            // 首拉返回：快照取于订阅登记之前 → 仍欠账。不等回前台 / 重连 / 回到会话页，落定即补
            release()
            await p
            expect(isMessageGapPending('s1')).toBe(true)
            await vi.advanceTimersByTimeAsync(0)

            expect(list).toHaveBeenCalledTimes(2)
            expect(list.mock.calls[1]![2]).toMatchObject({ signal: expect.any(AbortSignal) })
            expect(ids('s1')).toEqual(idsOf(1, 5))
            expect(isMessageGapPending('s1')).toBe(false)
            unsub()
        })

        it('落定时还没重新订阅 → 不抢跑，留给订阅确认触发', async () => {
            vi.useFakeTimers()
            const unsub = render('s1')
            // 快照取于订阅登记之前；返回时连接仍断着
            noteConnectionGap()
            const { list, api, release } = deferredFirstPage(pageOf(rowsOf(1, 5)), [])

            const p = fetchLatestMessages(api, 's1')
            release()
            await p
            await vi.advanceTimersByTimeAsync(60_000)

            expect(list).toHaveBeenCalledTimes(1)
            expect(isMessageGapPending('s1')).toBe(true)
            unsub()
        })

        it('订阅内的成功拉取不欠账 → 不触发额外补拉', async () => {
            vi.useFakeTimers()
            const unsub = render('s1')
            const list = vi.fn().mockResolvedValue({ data: pageOf(rowsOf(1, 5)) })

            await fetchLatestMessages({ messages: { list } } as unknown as MobiApi, 's1')
            await vi.advanceTimersByTimeAsync(60_000)

            expect(list).toHaveBeenCalledTimes(1)
            expect(isMessageGapPending('s1')).toBe(false)
            unsub()
        })

        it('已有背书的窗口刷新失败：不欠账、不重排（内容未变，此前的连续性结论仍成立）', async () => {
            vi.useFakeTimers()
            const unsub = render('s1')
            await fetchLatestMessages(makeApi([pageOf(rowsOf(1, 5))]), 's1')
            const list = vi.fn().mockRejectedValue(new Error('network'))
            const api = { messages: { list } } as unknown as MobiApi

            await fetchLatestMessages(api, 's1')
            await vi.advanceTimersByTimeAsync(60_000)

            expect(list).toHaveBeenCalledTimes(1)
            expect(isMessageGapPending('s1')).toBe(false)
            expect(ids('s1')).toEqual(idsOf(1, 5))
            unsub()
        })
    })
})

/**
 * 首页拉取失败时的窗口状态。失败也置 hasFetchedLatest（防空会话循环），而窗口还没有服务端内容——
 * 页面据 latestLoadFailed 把「空会话」欢迎态换成失败提示 + 重试入口，不再看着像新对话 / 只有几条消息。
 */
describe('首页拉取失败的窗口状态（latestLoadFailed）', () => {
    beforeEach(() => {
        _resetForTest()
        noteSubscribed()
        vi.spyOn(console, 'error').mockImplementation(() => {})
    })
    afterEach(() => vi.useRealTimers())

    it('首拉失败 → 置位并通知订阅者；补齐后撤下', async () => {
        vi.useFakeTimers()
        const listener = vi.fn()
        const unsub = subscribeMessageWindow('s1', listener)
        const list = vi.fn()
            .mockRejectedValueOnce(new Error('HTTP 502'))
            .mockResolvedValueOnce({ data: pageOf(rowsOf(1, 5)) })

        await fetchLatestMessages({ messages: { list } } as unknown as MobiApi, 's1')
        expect(getMessageWindowState('s1')).toMatchObject({ latestLoadFailed: true, hasFetchedLatest: true })
        expect(listener).toHaveBeenCalled()

        // 失败即启动的补拉轮次成功 → 失败态撤下
        await vi.advanceTimersByTimeAsync(0)
        expect(getMessageWindowState('s1')).toMatchObject({ latestLoadFailed: false })
        expect(ids('s1')).toEqual(idsOf(1, 5))
        unsub()
    })

    it('窗口里只有零散实时行时首拉失败 → 同样置位（看着像只有几条消息，其实历史没到），实时行照常留着', async () => {
        vi.useFakeTimers()
        const unsub = render('s1')
        ingestRows('s1', 1, 2)
        const list = vi.fn().mockRejectedValue(new Error('HTTP 502'))

        await fetchLatestMessages({ messages: { list } } as unknown as MobiApi, 's1')
        await vi.advanceTimersByTimeAsync(0)

        expect(getMessageWindowState('s1').latestLoadFailed).toBe(true)
        expect(ids('s1')).toEqual(idsOf(1, 2))
        unsub()
    })

    it('空窗口重试进行中 isLoading 翻 true（重试按钮显示进行中）；手动重试复用在途请求不重复发；再失败则提示保留', async () => {
        vi.useFakeTimers()
        const unsub = render('s1')
        let rejectRetry: (e: Error) => void = () => {}
        const list = vi.fn()
            .mockRejectedValueOnce(new Error('HTTP 502'))
            .mockImplementationOnce(() => new Promise((_, reject) => { rejectRetry = reject }))
        const api = { messages: { list } } as unknown as MobiApi

        await fetchLatestMessages(api, 's1')
        // 失败即启动的补拉轮次：请求在途
        await vi.advanceTimersByTimeAsync(0)
        expect(getMessageWindowState('s1')).toMatchObject({ isLoading: true, latestLoadFailed: true })

        await fetchLatestMessages(api, 's1')
        expect(list).toHaveBeenCalledTimes(2)

        rejectRetry(new Error('HTTP 502'))
        await vi.advanceTimersByTimeAsync(0)
        expect(getMessageWindowState('s1')).toMatchObject({ isLoading: false, latestLoadFailed: true })
        unsub()
    })

    it('已有服务端内容的窗口：补拉失败 / 刷新失败都不置位（内容在屏幕上，重试归补拉轮次）', async () => {
        vi.useFakeTimers()
        const unsub = render('s1')
        await fetchLatestMessages(makeApi([pageOf(rowsOf(1, 5))]), 's1')
        noteConnectionGap()
        noteSubscribed()
        const list = vi.fn().mockRejectedValue(new Error('network'))
        const api = { messages: { list } } as unknown as MobiApi

        syncRenderedMessageGaps(api)
        await vi.advanceTimersByTimeAsync(0)
        await fetchLatestMessages(api, 's1')
        await vi.advanceTimersByTimeAsync(0)

        expect(getMessageWindowState('s1').latestLoadFailed).toBe(false)
        expect(ids('s1')).toEqual(idsOf(1, 5))
        unsub()
    })

    it('对账失败同样置位（与 loadLatest 同一规则）；clearMessageWindow 重置', async () => {
        vi.useFakeTimers()
        const unsub = render('s1')
        const api = { messages: { list: vi.fn().mockRejectedValue(new Error('network')) } } as unknown as MobiApi

        await reconcileLatestMessages(api, 's1')
        expect(getMessageWindowState('s1').latestLoadFailed).toBe(true)

        clearMessageWindow('s1')
        expect(getMessageWindowState('s1').latestLoadFailed).toBe(false)
        unsub()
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
        // 取消经转发到达请求（每页自带超时信号，传给 api 的不是调用方的 signal 本身）
        expect(list).toHaveBeenCalledWith('s1', { beforeSeq: 3 }, { signal: expect.any(AbortSignal) })
        expect(getMessageWindowState('s1').isLoadingMore).toBe(true)
        controller.abort()
        await fetching
        expect(getMessageWindowState('s1').isLoadingMore).toBe(false)
        expect(getMessageWindowState('s1').messages.map(m => m.id)).toEqual(['latest'])

        await fetchOlderMessages(makeApi([page]), 's1')
        expect(getMessageWindowState('s1').messages.map(m => m.id)).toEqual(['older', 'latest'])
    })

    it('上滚游标取时间线上最老一行的 seq：窗口含位置跳变行（seq 小、位置在尾部）时不取最小 seq', async () => {
        // 跳变行 j：排队时分的 seq 很小，被消费后 position 跳到队尾
        const jumped = { ...msg('j', 2), positionAt: 900, createdAt: 900 } as DecryptedMessage
        await fetchLatestMessages(makeApi([
            { messages: [msg('a', 5), msg('b', 6), jumped], page: { hasMore: true, nextBeforeSeq: 2 } },
        ]), 's1')
        expect(getMessageWindowState('s1').oldestSeq).toBe(5)

        // 以最小 seq（2）为游标，服务端返回的是 j 之前已经加载过的那一段——上滚永远翻不出更早的行
        const list = vi.fn().mockResolvedValue({ data: { messages: [msg('old', 4)], page: { hasMore: false, nextBeforeSeq: 4 } } })
        await fetchOlderMessages({ messages: { list } } as unknown as MobiApi, 's1')

        expect(list).toHaveBeenCalledWith('s1', { beforeSeq: 5 }, expect.anything())
        expect(getMessageWindowState('s1').messages.map(m => m.id)).toEqual(['old', 'a', 'b', 'j'])
        expect(getMessageWindowState('s1').oldestSeq).toBe(4)
    })

    it('上滚请求挂死 → 超时后归还分页锁，可再次上滚', async () => {
        vi.useFakeTimers()
        vi.spyOn(console, 'error').mockImplementation(() => {})
        await fetchLatestMessages(makeApi([
            { messages: [msg('latest', 3)], page: { hasMore: true, nextBeforeSeq: 3 } },
        ]), 's1')
        const hanging = {
            messages: {
                list: vi.fn((...args: unknown[]) => new Promise((_resolve, reject) => {
                    // 只在信号取消时落定：模拟连接已死但无人回 RST 的黑洞请求
                    const opts = args[2] as { signal?: AbortSignal } | undefined
                    opts?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
                })),
            },
        } as unknown as MobiApi

        const fetching = fetchOlderMessages(hanging, 's1')
        expect(getMessageWindowState('s1').isLoadingMore).toBe(true)
        await vi.advanceTimersByTimeAsync(PAGE_FETCH_TIMEOUT_MS - 1)
        expect(getMessageWindowState('s1').isLoadingMore).toBe(true)
        await vi.advanceTimersByTimeAsync(1)
        await fetching
        expect(getMessageWindowState('s1').isLoadingMore).toBe(false)

        await fetchOlderMessages(makeApi([{ messages: [msg('older', 2)], page: { hasMore: false, nextBeforeSeq: 2 } }]), 's1')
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

    /** 响应被扣住的 api：等到 release 才回页——期间可往窗口里灌实时行 */
    function heldApi() {
        let release!: (value: unknown) => void
        const api = { messages: { list: () => new Promise(resolve => { release = resolve }) } } as unknown as MobiApi
        const page = (messages: DecryptedMessage[]) => release({ data: { messages, page: { hasMore: false, nextBeforeSeq: null } } })
        return { api, page }
    }

    it('等待响应期间入窗的实时行不被整窗替换冲掉', async () => {
        _internal.updateState('s1', prev => _internal.buildState(prev, { messages: [msg('a', 3)], hasFetchedLatest: true }))
        const { api, page } = heldApi()
        const pending = reconcileLatestMessages(api, 's1')
        // 响应未回：rewind 之后的新回复经 SSE 到达
        ingestIncomingMessages('s1', [msg('live', 9)])
        page([msg('a', 3)])
        await pending

        expect(getMessageWindowState('s1').messages.map(m => m.id)).toEqual(['a', 'live'])
    })

    it('等待期间被实时更新过的行以本地为准（响应是发起那一刻的旧快照）', async () => {
        const fresh = { ...msg('a', 3), content: { role: 'agent', content: { type: 'text', text: 'fresh' } } } as DecryptedMessage
        _internal.updateState('s1', prev => _internal.buildState(prev, { messages: [msg('a', 3)], hasFetchedLatest: true }))
        const { api, page } = heldApi()
        const pending = reconcileLatestMessages(api, 's1')
        ingestIncomingMessages('s1', [fresh])
        page([msg('a', 3)])
        await pending

        expect(getMessageWindowState('s1').messages.map(m => m.content)).toEqual([fresh.content])
    })

    it('请求前就在窗口里、且等待期间没变过的行仍以响应为准（服务端已删的照样移除）', async () => {
        _internal.updateState('s1', prev => _internal.buildState(prev, { messages: [msg('a', 3), msg('stale', 4)], hasFetchedLatest: true }))
        const { api, page } = heldApi()
        const pending = reconcileLatestMessages(api, 's1')
        ingestIncomingMessages('s1', [msg('live', 9)])
        page([msg('a', 3)])
        await pending

        expect(getMessageWindowState('s1').messages.map(m => m.id)).toEqual(['a', 'live'])
    })

    it('非订阅确认下发起的对账：补记的欠账前沿取「响应顶部」，不被等待期间入窗的实时行推高', async () => {
        // beforeEach 只 reset：订阅未确认，对账快照盖不住之后的缺口 → 必须欠账
        _internal.updateState('s1', prev => _internal.buildState(prev, { messages: [msg('a', 3)], hasFetchedLatest: true }))
        const { api, page } = heldApi()
        const pending = reconcileLatestMessages(api, 's1')
        ingestIncomingMessages('s1', [msg('live', 9)])
        page([msg('a', 3), msg('b', 4)])
        await pending

        // 实时行到得比快照晚，它后面是连续的；没保证连续的是「快照顶部 → 实时行」之间
        expect(_internal.getState('s1').pendingGap?.anchorAt).toBe(4)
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
