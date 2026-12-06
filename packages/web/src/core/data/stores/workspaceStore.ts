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

import { create } from 'zustand'
import { uuid } from '@/core/lib/uuid'
import { type SyncEvent } from '@mobi/shared'
import { basename } from '@/core/utils/path'

/** 每 session 终端数上限（与后端 DEFAULT_MAX_TERMINALS 对齐） */
export const MAX_TERMINALS_PER_SESSION = 3

/** 单个 tab：文件树视图、已打开的文件、终端或代码审查 */
export interface InspectorTabEntry {
    id: string
    mode: 'tree' | 'file' | 'terminal' | 'review'
    /** mode='file'：相对路径（去重 key + tooltip） */
    filePath?: string
    /** mode='file'：tab 显示名 */
    fileName?: string
    /** mode='terminal'：后端 PTY id（前端 uuid 生成） */
    terminalId?: string
    /** mode='terminal'：默认序号（终端 1/2/3，不重用） */
    terminalSeq?: number
    /** mode='terminal'：自定义名（双击重命名）；空则显示"终端 N" */
    title?: string
    /** mode='file'：待定位行号（mobi:// file/open 五形态携带 / ui-command 透传）。
     *  consume-once：FileContentView 揭示（滚动+当前行高亮）后经 consumeFileTabPendingLine
     *  清除——重开同文件不带 line 不重跳；切文件时随 openFileInTab 一并清空 */
    pendingLine?: number
    /**
     * 该 tab 的视图状态（切走再切回恢复）。挂 tab 上：closeTab 自动清；新类型只需扩字段。
     * 通用 scrollRatio（所有可滚动类型共用）+ 按需扩展（scale 仅可缩放类型如 PDF）。
     */
    viewState?: TabViewState
}

export interface ReviewExpansion {
    /** 展开的文件只属于这个审查目标，不能套用到另一个分支、轮次或暂存区。 */
    targetKey: string
    paths: string[]
}

/**
 * tab 视图状态：跨 session 切换恢复用。各类型按需扩展（PDF 加 scale；未来 markdown/代码复用 scrollRatio）。
 * 用比例（scrollRatio）而非绝对 scrollTop：scrollHeight 含缩放/换行变化，绝对像素会偏；比例稳定。
 */
export interface TabViewState {
    /** 滚动比例 scrollTop/scrollHeight（[0,1]），所有可滚动类型通用 */
    scrollRatio?: number
    /** 缩放（1=100%），仅可缩放类型（如 PDF） */
    scale?: number
    /** 审查目标持久化（DiffTarget 的 JSON 序列化键，票05） */
    reviewTarget?: string
    /** 审查 diff 布局（unified/split，审查重写票06） */
    reviewLayout?: 'unified' | 'split'
    /** 返回同一个审查 tab 时保留仍有效的 diff 展开状态。 */
    reviewExpansion?: ReviewExpansion | null
}

/** 单个 session 的检视面板状态 */
export interface SessionInspectorState {
    /** 检视面板是否展开 */
    expanded: boolean
    /**
     * 检查器目标宽度（px）：分栏静止且检查器展开时恒为此宽，聊天吃掉其余空间——侧栏开关、窗口缩放都不改它，
     * 收起再展开、占满再恢复都回到它。null = 用户还没显式调过，每次进入会话按对半起布局。
     * 只在用户显式调宽落定时写（拖拽落定、键盘调节、双击复位）；收起、恢复、窄窗让位、容器变化都不写。不跨刷新保存
     */
    inspectorWidth: number | null
    /** 检视面板是否最大化（聊天归零；仅桌面生效） */
    chatHidden: boolean
    /** 打开的 tab 列表（编辑器风格，按需新增） */
    tabs: InspectorTabEntry[]
    /** 当前激活的 tab id；无 tab 时为 null */
    activeTabId: string | null
    /** 终端序号计数器（只增不减，不重用，仿 VSCode） */
    nextTerminalSeq: number
}

/**
 * 默认状态：首次打开即收起，tabs 为空。
 * freeze 防止外部直接修改污染全局默认值。
 */
/** 同 filePath 的 file tab 去重激活（openFileInTab / openFileTab 共用规则）：
 * 已开未激活 → 切激活；已激活 → 返回原 state 短路（后续转换分支不得执行，否则
 * viewState 被误清）；未开 → 返回 null 表示继续走打开分支。改动只此一处。
 * line：带行号的重开刷新 pendingLine（同文件再次定位）；不带保持原值。 */
function dedupeToActiveFileTab(
    state: WorkspaceState,
    sessionId: string,
    cur: SessionInspectorState,
    filePath: string,
    line?: number,
): WorkspaceState | { sessions: Map<string, SessionInspectorState> } | null {
    const existed = cur.tabs.find((t) => t.mode === 'file' && t.filePath === filePath)
    if (!existed) return null
    const patched = line === undefined || existed.pendingLine === line
        ? existed
        : { ...existed, pendingLine: line }
    if (cur.activeTabId === existed.id && patched === existed) return state
    const next = new Map(state.sessions)
    next.set(sessionId, {
        ...cur,
        tabs: patched === existed ? cur.tabs : cur.tabs.map((t) => (t.id === existed.id ? patched : t)),
        activeTabId: existed.id,
    })
    return { sessions: next }
}

export const DEFAULT_INSPECTOR_STATE: Readonly<SessionInspectorState> = Object.freeze({
    expanded: false,
    inspectorWidth: null,
    chatHidden: false,
    tabs: [],
    activeTabId: null,
    nextTerminalSeq: 1,
})

interface WorkspaceState {
    sessions: Map<string, SessionInspectorState>
    getSession: (sessionId: string) => SessionInspectorState
    setExpanded: (sessionId: string, expanded: boolean) => void
    /** 记下检查器目标宽度（px）：只由会话页分栏在用户显式调宽落定时调用（语义见 SessionInspectorState.inspectorWidth） */
    setInspectorWidth: (sessionId: string, width: number) => void
    setChatHidden: (sessionId: string, chatHidden: boolean) => void
    /** 「文件」动作：新增一个文件树 tab 并激活 */
    openFileTreeTab: (sessionId: string) => void
    /**
     * 在某个 tab 内打开文件：
     * 若该 filePath 已存在于其它 tab → 仅切激活（去重）；
     * 否则把当前 tab 由 tree 转为 file。
     */
    openFileInTab: (sessionId: string, tabId: string, filePath: string, fileName: string) => void
    /**
     * 自足的「打开文件」入口（mobi://file/open 动作执行器消费，无调用方 tab 上下文）：
     * 同 filePath 已开的 file tab → 切激活（去重）；否则优先就地转换已有 tree tab，
     * 无 tree tab 才新建 file tab 并激活。
     */
    openFileTab: (sessionId: string, filePath: string, fileName: string, line?: number) => void
    /** 行定位已消费（编辑器揭示完成）→ 清 pendingLine；tab 非文件态或无待定位行时 no-op */
    consumeFileTabPendingLine: (sessionId: string, tabId: string) => void
    /** 「终端」动作：新建一个终端 tab 并激活；返回新 tab id */
    openTerminalTab: (sessionId: string) => string
    /** 重命名终端 tab（title 去空白后为空则回退默认"终端 N"） */
    renameTerminalTab: (sessionId: string, tabId: string, title: string) => void
    /** 关闭 tab；归空则收起 inspector；关的是 active 则激活相邻 */
    closeTab: (sessionId: string, tabId: string) => void
    /** 「审查」tab（git 审查视图）：全局唯一（同会话一个审查面板），已开则切激活 */
    openReviewTab: (sessionId: string, reviewTarget?: string) => void
    setActiveTab: (sessionId: string, tabId: string) => void
    /** 记住某 tab 的视图状态（滚动比例/缩放等）；patch 与现有值逐字段合并，同值短路 */
    setTabViewState: (sessionId: string, tabId: string, patch: Partial<TabViewState>) => void
    clearSession: (sessionId: string) => void
    clearAll: () => void
}

/** 内部辅助：按 session 合并补丁并做值相等短路（仅对 primitive 字段短路）。 */
function applyPatch<K extends keyof SessionInspectorState>(
    state: WorkspaceState,
    sessionId: string,
    patch: Pick<SessionInspectorState, K>,
): WorkspaceState | { sessions: Map<string, SessionInspectorState> } {
    const cur = state.sessions.get(sessionId)
    if (cur) {
        let unchanged = true
        for (const key in patch) {
            if (cur[key] !== patch[key]) {
                unchanged = false
                break
            }
        }
        if (unchanged) return state
    }
    const next = new Map(state.sessions)
    next.set(sessionId, { ...(cur ?? DEFAULT_INSPECTOR_STATE), ...patch })
    return { sessions: next }
}

/** 「同型 tab 唯一」动作的共用不变量：已有匹配 tab → 切激活（已激活则原样返回，省一次
 *  Map 复制）；否则追加新 tab 并激活。tree / review 两个动作同构，「先查重、
 *  再激活/创建」只此一处 */
function activateOrCreateTab(
    state: WorkspaceState,
    sessionId: string,
    match: (t: InspectorTabEntry) => boolean,
    create: () => InspectorTabEntry,
): WorkspaceState | { sessions: Map<string, SessionInspectorState> } {
    const cur = state.sessions.get(sessionId) ?? DEFAULT_INSPECTOR_STATE
    const existed = cur.tabs.find(match)
    if (existed) {
        if (cur.activeTabId === existed.id) return state
        const next = new Map(state.sessions)
        next.set(sessionId, { ...cur, activeTabId: existed.id })
        return { sessions: next }
    }
    const entry = create()
    const next = new Map(state.sessions)
    next.set(sessionId, { ...cur, tabs: [...cur.tabs, entry], activeTabId: entry.id })
    return { sessions: next }
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
    sessions: new Map(),

    getSession: (sessionId) => get().sessions.get(sessionId) ?? DEFAULT_INSPECTOR_STATE,

    setExpanded: (sessionId, expanded) => set((state) => applyPatch(state, sessionId, { expanded })),

    setInspectorWidth: (sessionId, inspectorWidth) => set((state) => applyPatch(state, sessionId, { inspectorWidth })),

    setChatHidden: (sessionId, chatHidden) => set((state) => applyPatch(state, sessionId, { chatHidden })),

    /** 「文件」动作：新增一个文件树 tab 并激活；已有 tree tab 则直接激活（全局唯一） */
    openFileTreeTab: (sessionId) =>
        set((state) => activateOrCreateTab(state, sessionId, (t) => t.mode === 'tree', () => ({ id: uuid(), mode: 'tree' }))),

    openFileInTab: (sessionId, tabId, filePath, fileName) =>
        set((state) => {
            const cur = state.sessions.get(sessionId) ?? DEFAULT_INSPECTOR_STATE
            // 去重：同 filePath 已存在 → 切激活
            const deduped = dedupeToActiveFileTab(state, sessionId, cur, filePath)
            if (deduped) return deduped
            // 转换：把 tabId 指向的 tab 转为 file（tree→file 或 file→换文件）。
            // 关键：换文件时必须清旧 viewState——viewState 属于上一个文件的内容（缩放/滚动），
            // 同 tab 切到新文件（含 pdf↔pdf、pdf↔非pdf、非pdf↔非pdf）旧值已失效，
            // 残留会导致新文件继承旧文件的缩放/滚动位置。pendingLine 同理：旧文件的
            // 待定位行对新文件无意义，切文件即清（行定位只属于触发它的那个文件）。
            const tabs = cur.tabs.map((t) =>
                t.id === tabId ? { ...t, mode: 'file' as const, filePath, fileName, viewState: undefined, pendingLine: undefined } : t,
            )
            const next = new Map(state.sessions)
            next.set(sessionId, { ...cur, tabs, activeTabId: tabId })
            return { sessions: next }
        }),

    openFileTab: (sessionId, filePath, fileName, line) =>
        set((state) => {
            const cur = state.sessions.get(sessionId) ?? DEFAULT_INSPECTOR_STATE
            // 去重：同 filePath 已存在 → 切激活并刷新待定位行（line 语义见 dedupeToActiveFileTab）
            const deduped = dedupeToActiveFileTab(state, sessionId, cur, filePath, line)
            if (deduped) return deduped
            // 优先就地转换已有 tree tab（保留其位置）；无 tree tab 才新建
            const treeTab = cur.tabs.find((t) => t.mode === 'tree')
            const fileFields = {
                mode: 'file' as const,
                filePath,
                fileName,
                viewState: undefined,
                ...(line !== undefined && { pendingLine: line }),
            }
            const tabs = treeTab
                ? cur.tabs.map((t) => (t.id === treeTab.id ? { ...t, ...fileFields } : t))
                : [...cur.tabs, { id: uuid(), ...fileFields }]
            const next = new Map(state.sessions)
            next.set(sessionId, { ...cur, tabs, activeTabId: treeTab?.id ?? tabs[tabs.length - 1].id })
            return { sessions: next }
        }),

    consumeFileTabPendingLine: (sessionId, tabId) =>
        set((state) => {
            const cur = state.sessions.get(sessionId)
            const tab = cur?.tabs.find((t) => t.id === tabId)
            if (!cur || !tab || tab.mode !== 'file' || tab.pendingLine === undefined) return state
            const next = new Map(state.sessions)
            next.set(sessionId, {
                ...cur,
                tabs: cur.tabs.map((t) => (t.id === tabId ? { ...t, pendingLine: undefined } : t)),
            })
            return { sessions: next }
        }),

    openTerminalTab: (sessionId) => {
        // 先生成 tab id，便于 set 后返回（闭包变量）
        const newTabId = uuid()
        set((state) => {
            const cur = state.sessions.get(sessionId) ?? DEFAULT_INSPECTOR_STATE
            const entry: InspectorTabEntry = {
                id: newTabId,
                mode: 'terminal',
                terminalId: uuid(),
                terminalSeq: cur.nextTerminalSeq,
            }
            const tabs = [...cur.tabs, entry]
            const next = new Map(state.sessions)
            next.set(sessionId, {
                ...cur,
                tabs,
                activeTabId: entry.id,
                nextTerminalSeq: cur.nextTerminalSeq + 1,
            })
            return { sessions: next }
        })
        return newTabId
    },

    renameTerminalTab: (sessionId, tabId, title) =>
        set((state) => {
            const cur = state.sessions.get(sessionId) ?? DEFAULT_INSPECTOR_STATE
            const idx = cur.tabs.findIndex((t) => t.id === tabId && t.mode === 'terminal')
            if (idx === -1) return state
            const trimmed = title.trim()
            const nextTitle = trimmed.length > 0 ? trimmed : undefined
            // 同值短路（避免高频双击重命名触发订阅组件无谓 re-render）
            if (cur.tabs[idx].title === nextTitle) return state
            const tabs = cur.tabs.slice()
            tabs[idx] = { ...tabs[idx], title: nextTitle }
            const next = new Map(state.sessions)
            next.set(sessionId, { ...cur, tabs })
            return { sessions: next }
        }),

    /** 「审查」动作：全局唯一 review tab（同 tree 去重纪律），已开则切激活。
     *  reviewTarget（DiffTarget 序列化键）可选：传入时新建即带、已开则覆盖——
     *  轮次变更卡入口语义是「跳到指定档」，不带参的调用（inspector 侧按钮）不动档位 */
    openReviewTab: (sessionId, reviewTarget) => {
        set((state) => activateOrCreateTab(
            state, sessionId,
            (t) => t.mode === 'review',
            () => ({ id: uuid(), mode: 'review', viewState: reviewTarget ? { reviewTarget } : undefined }),
        ))
        // 已有 review tab 的路径：activateOrCreateTab 只切激活，目标档在这里补落（同值短路由 setTabViewState 内部兜）
        if (!reviewTarget) return
        const tab = get().sessions.get(sessionId)?.tabs.find((t) => t.mode === 'review')
        if (tab) get().setTabViewState(sessionId, tab.id, { reviewTarget })
    },

    closeTab: (sessionId, tabId) =>
        set((state) => {
            const cur = state.sessions.get(sessionId) ?? DEFAULT_INSPECTOR_STATE
            const idx = cur.tabs.findIndex((t) => t.id === tabId)
            if (idx === -1) return state
            const tabs = cur.tabs.filter((t) => t.id !== tabId)

            // 归空：收起 inspector，清 active
            if (tabs.length === 0) {
                const next = new Map(state.sessions)
                next.set(sessionId, { ...cur, tabs, activeTabId: null, expanded: false })
                return { sessions: next }
            }
            // active 切相邻
            let activeTabId = cur.activeTabId
            if (cur.activeTabId === tabId) {
                activeTabId = tabs[Math.min(idx, tabs.length - 1)].id
            }
            const next = new Map(state.sessions)
            next.set(sessionId, { ...cur, tabs, activeTabId })
            return { sessions: next }
        }),

    setActiveTab: (sessionId, tabId) =>
        set((state) => applyPatch(state, sessionId, { activeTabId: tabId })),

    setTabViewState: (sessionId, tabId, patch) =>
        set((state) => {
            const cur = state.sessions.get(sessionId) ?? DEFAULT_INSPECTOR_STATE
            const idx = cur.tabs.findIndex((t) => t.id === tabId)
            if (idx === -1) return state
            const tab = cur.tabs[idx]
            const prev = tab.viewState ?? {}
            // 逐字段同值短路（避免高频写入触发订阅组件 re-render）
            const same = Object.keys(patch).every(
                (k) => (prev as Record<string, unknown>)[k] === (patch as Record<string, unknown>)[k],
            )
            if (same) return state
            const tabs = cur.tabs.slice()
            tabs[idx] = { ...tab, viewState: { ...prev, ...patch } }
            const next = new Map(state.sessions)
            next.set(sessionId, { ...cur, tabs })
            return { sessions: next }
        }),

    clearSession: (sessionId) =>
        set((state) => {
            if (!state.sessions.has(sessionId)) return state
            const next = new Map(state.sessions)
            next.delete(sessionId)
            return { sessions: next }
        }),

    clearAll: () => set({ sessions: new Map() }),
}))

/** ui-command 事件是否由本 store 消费（SSEProvider 分发用） */
export function ingestUiCommandEvent(event: SyncEvent): boolean {
    if (event.type !== 'ui-command') return false

    // 红线（D10）：本函数是 workspace 打开动作的唯一入口，只允许被 SSE 事件监听路径调用——
    // 禁止进 ToolCallBlock 渲染/effect，否则刷新页面重渲染消息气泡时会重复执行。
    // 瞬态事件不落库不进快照，刷新后 tab 消失为预期（D9）。
    // 信封 sessionId 由 daemon 盖章；缺省（会话无关动作）不路由 inspector。
    // 未知 action / target（未来 A 类扩展）静默跳过。
    // 展开语义对齐 ActionLink file/open 默认行为：agent 意图是"展示给用户"，
    // inspector 折叠时只开 tab 等于没做
    if (!event.sessionId || event.action?.action !== 'open_in_mobi') return true

    const workspace = useWorkspaceStore.getState()
    const payload = event.action.payload
    if (payload.type === 'file') {
        // line：open_in_mobi target 的可选定位行（shared OpenInMobiTargetSchema），透传给 tab
        workspace.openFileTab(event.sessionId, payload.path, basename(payload.path), payload.line)
    } else if (payload.type === 'terminal') {
        workspace.openTerminalTab(event.sessionId)
    } else {
        return true
    }
    workspace.setExpanded(event.sessionId, true)
    return true
}
