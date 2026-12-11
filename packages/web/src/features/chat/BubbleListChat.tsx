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

import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Bubble } from '@ant-design/x'
import { BUBBLE_ROLES } from '@/ui/base/display/bubbleRoles'
import type { BubbleItemBase } from './buildBubbleItems'
import { HistoryLoadingRow } from './ChatMessagesSkeleton'
import { useChatViewport, type ChatReadingPosition } from './useChatViewport'
import { VISIBLE_WINDOW, EXPAND_WINDOW } from '@/core/data/stores/messageWindowStore'

/** 装饰后的 bubble item 类型（buildBubbleItems 产出 + header/footer/装饰字段） */
export type ChatBubbleItem = BubbleItemBase & {
    header?: ReactNode
    footer?: ReactNode
    footerPlacement?: 'inner-start' | 'inner-end' | 'outer-start' | 'outer-end'
}

/** 对外暴露的命令式 handle（与 VirtuosoChatList 同接口，ChatContainer 无感切换） */
export interface BubbleListChatHandle {
    scrollToBottom: (behavior?: 'auto' | 'smooth') => void
    /** 停止贴底跟随（引用定位跳转前调用，防流式钉底与跳转争抢 scrollTop） */
    stopFollow: () => void
}

/** 上次离开的视口及当时已拉取的历史边界。游标用于找回被数据窗口裁掉的锚点。 */
export interface SavedChatReadingPosition {
    anchors: ChatReadingPosition
    oldestSeq: number | null
}

interface BubbleListChatProps {
    items: ChatBubbleItem[]
    /** 是否还有更旧的历史页（驱动「滚到顶加载」与 fill 级联） */
    hasNextPage: boolean
    /** 正在加载更旧的历史页（顶部渲染历史加载行，fill 级联期间不显示） */
    isFetchingNextPage: boolean
    /** 首页历史仍在拉取（SSE 先到的内容已可看）：顶部渲染历史加载行 */
    historyLoading?: boolean
    /** 当前数据窗口的历史分页游标；不同于下方 DOM 窗口的起点。 */
    oldestSeq?: number | null
    /** 加载更旧历史；自动恢复持有可取消请求，手动上滚不传 signal。 */
    onLoadMore: (signal?: AbortSignal) => Promise<void> | void
    /** 阅读状态变化：true 表示用户在上滚看历史（驱动「滚到底」按钮 + 窗口裁剪暂停） */
    onReadingChange?: (reading: boolean) => void
    /** 上一次离开时的阅读位置，仅在列表首挂载时使用。 */
    initialPosition?: SavedChatReadingPosition
    onLeavePosition?: (position: ChatReadingPosition | null) => void
    /** 仅接管直接落在聊天栏背景的滚轮，保留子元素的原生滚动。 */
    wheelBackground?: HTMLElement | null
}

/** 滚到顶部多少像素内触发历史加载 */
const HISTORY_PREFETCH_DISTANCE = 200
/** 自动恢复的等待上限（含首拉/在途请求），不重试失败或没有推进游标的页。 */
const HISTORY_RESTORE_TIMEOUT_MS = 5_000
const HISTORY_RESTORE_MAX_PAGES = 32

/**
 * fill 级联判据：内容是否未撑满视口（几何语义）。
 *
 * fill 的设计语义是「初始加载内容未溢出时连续拉页」——补的是**视口**，不是消息数：
 * 启动条件必须与停止条件（scrollHeight > clientHeight 停，见 fill effect）对称，都按几何判定。
 * 严禁用「renderItems < VISIBLE_WINDOW」之类数量条件做启动判据——bubble 与消息不是 1:1
 * （tool-heavy 会话 ~6 消息/bubble），数量启动 + 几何停止的不对称会形成循环拉取，
 * 直到凑够 400 bubble（实测 28 请求 / 82% 会话历史；更低的 bubble 比则全量加载）。
 * clientHeight=0（容器隐藏/未布局）不触发，避免隐藏态误拉。
 */
function isViewportUnfilled(scrollBox: HTMLElement): boolean {
    return scrollBox.clientHeight > 0 && scrollBox.scrollHeight <= scrollBox.clientHeight
}

/**
 * 全量渲染的聊天列表（antdx Bubble.List）。
 *
 * ## 为什么不用 react-virtuoso
 *
 * 虚拟化路径（react-virtuoso）已废弃——估高→RO 实测异步修正导致 prepend 后上滚跳动，
 * 且 maxHeight 组件 / group 折叠态 / 代码块·工具卡的高度与字符数无关，估高启发式无解。
 * 全量渲染无估高、无测量修正、无跳动；代价是 DOM 随消息量增长，由第二步「数据层窗口化」钳制。
 * 虚拟化代码留存于 tag `chat-list-virtualized`，踩坑记录见 memory（virtuoso-* 系列）。
 *
 * ## 贴底跟随
 *
 * 复用 useStickToBottom（虚拟化期间修好的产物：手势 stop / 几何 re-follow 延时 /
 * smooth 门闩 / pointerDown 守卫）。Bubble.List 的 scroller 是 scrollBoxNativeElement，
 * 内容层是 `.ant-bubble-list-scroll-content`，useStickToBottom 据此观测 + pin。
 *
 * ## prepend 历史维持视口
 *
 * 锚点补偿（拍「视口内可见项」快照、按残差补偿 scrollTop）归 chatViewport 模块
 *（`useChatViewport`）——本组件只在 items 变化时调 `notifyLayoutChanged`、
 * 触发加载前调 `captureViewportNow`。fill 补页完成后不钉底（钉底会把正在看的
 * 内容瞬移到最新处）；初始历史到位同理——历史在上方 prepend，保持用户视线。
 *
 * `autoScroll={false}`：禁用 antdx 内置 autoScroll（它用 column-reverse + enforceScrollLock
 * 独立管理视口，与手动 restore 时序冲突），改由 useChatViewport + 本组件自管。
 */
export const BubbleListChat = forwardRef<BubbleListChatHandle, BubbleListChatProps>(function BubbleListChat(
    { items, hasNextPage, isFetchingNextPage, historyLoading = false, oldestSeq = null, onLoadMore, onReadingChange, initialPosition, onLeavePosition, wheelBackground },
    ref,
) {
    // 外层容器 ref：用 querySelector 找 Bubble.List 内部 scrollBox，不依赖 BubbleListRef.scrollBoxNativeElement
    //（后者在 antx 内部 effect 后才赋值，晚于本组件 useLayoutEffect，会读 null）
    const scrollContainerRef = useRef<HTMLDivElement | null>(null)
    const scrollBoxRef = useRef<HTMLDivElement | null>(null)
    // fill 级联：初始加载内容未溢出时连续拉页，期间不显示 loading（避免高度来回跳动）
    const isFillingRef = useRef(false)

    // 把最新 props 同步到 ref，让 scroll listener / effect 闭包读到最新值而不重建
    const itemsLengthRef = useRef(items.length)
    itemsLengthRef.current = items.length
    const hasNextPageRef = useRef(hasNextPage)
    hasNextPageRef.current = hasNextPage
    const isFetchingNextPageRef = useRef(isFetchingNextPage)
    isFetchingNextPageRef.current = isFetchingNextPage
    const onLoadMoreRef = useRef(onLoadMore)
    onLoadMoreRef.current = onLoadMore

    // window 状态机：贴末尾模式（含最新）vs 滑动模式（老位置，不含最新）。
    // reading=false → 贴末尾 slice(-VISIBLE_WINDOW)；reading=true → slice(-N) 动态增长到 EXPAND_WINDOW。
    // null = 贴末尾模式；数字 = 滑动模式 start（用户上滚到 N=800 后继续上滚，start 偏移，不含最新）
    const windowStartRef = useRef<number | null>(null)
    // 贴末尾模式动态 N（上滚 prepend 增长，cap EXPAND_WINDOW）
    const windowSizeRef = useRef(VISIBLE_WINDOW)
    // window ref 变更不触发 re-render，用 windowTick 显式触发（window prepend / 滑动模式切换后 +1）
    const [windowTick, setWindowTick] = useState(0)

    // 视口不变量（贴底跟随 + 锚点补偿 + 结算窗口）归 chatViewport 模块。
    // 结算窗口结束经 onSettled 回调本组件的 handleScroll（见下方 ref 接线，
    // 避免模块与 handleScroll 的循环定义）。
    const handleScrollRef = useRef<() => void>(() => {})
    const [pendingPosition, setPendingPosition] = useState(initialPosition)
    const pendingPositionRef = useRef(pendingPosition)
    pendingPositionRef.current = pendingPosition
    const needsInitialPin = useRef(!initialPosition)
    const matchingAnchorIndex = useMemo(() => {
        if (!pendingPosition) return -1
        const savedKeys = new Set(pendingPosition.anchors.map(({ key }) => key))
        const indexes = new Map<string, number>()
        items.forEach(({ key }, index) => {
            if (savedKeys.has(key)) indexes.set(key, index)
        })
        const anchor = pendingPosition.anchors.find(({ key }) => indexes.has(key))
        return anchor ? indexes.get(anchor.key) ?? -1 : -1
    }, [items, pendingPosition])
    const isLatestWindow = useCallback(() => !pendingPositionRef.current && (windowStartRef.current === null
        || windowStartRef.current + EXPAND_WINDOW >= itemsLengthRef.current), [])
    const viewport = useChatViewport(items.length > 0, {
        onSettled: () => handleScrollRef.current(),
        initiallyReading: !!initialPosition,
        isLatestWindow,
    })
    const { attach, reading, stopFollow, scrollToBottom, notifyLayoutChanged, captureViewportNow,
        isSettling, readPosition, restorePosition } = viewport
    // reading 同步到 ref：fill 块/effect 闭包读最新值（防 fill 级联钉底瞬移上滚看历史的用户）
    const readingRef = useRef(reading)
    readingRef.current = reading

    // Bubble.List 挂载后拿 scrollBoxNativeElement 交给 chatViewport 观测 / pin。
    // useLayoutEffect 先于 chatViewport 的 useEffect（scroll 监听 / RO）跑，故 scroller 已就位。
    useLayoutEffect(() => {
        const scrollBox = scrollContainerRef.current?.querySelector('.ant-bubble-list-scroll-box') as HTMLDivElement | null
        if (!scrollBox) return
        scrollBoxRef.current = scrollBox
        attach(scrollBox)
    }, [items.length > 0, attach])

    // 阅读状态上抛（驱动「滚到底」按钮 + 窗口裁剪暂停）；回到贴底时重置 window 到贴末尾模式
    useEffect(() => {
        if (!reading) {
            // 点按钮/滚回底部：重置贴末尾模式
            windowStartRef.current = null
            windowSizeRef.current = VISIBLE_WINDOW
        }
        onReadingChange?.(reading)
    }, [reading, onReadingChange])

    const [restoreExpired, setRestoreExpired] = useState(false)
    const [lastRestorePage, setLastRestorePage] = useState<{ cursor: number; count: number }>()
    const restorePageInFlight = useRef(false)
    // 同一视口可能跨页：先找到的次选锚点不能抢在仍可补回的首选锚点之前。
    const primaryAnchorMissing = pendingPosition && items[matchingAnchorIndex]?.key !== pendingPosition.anchors[0]?.key
    const canPageForAnchor = primaryAnchorMissing && !restoreExpired && !historyLoading
        && hasNextPage && oldestSeq !== null && pendingPosition.oldestSeq !== null && oldestSeq > pendingPosition.oldestSeq
        && (!lastRestorePage || (oldestSeq < lastRestorePage.cursor && lastRestorePage.count < HISTORY_RESTORE_MAX_PAGES))
    const waitingForAnchor = primaryAnchorMissing && !restoreExpired
        && (historyLoading || isFetchingNextPage || restorePageInFlight.current || canPageForAnchor)
    const anchorIndex = waitingForAnchor ? -1 : matchingAnchorIndex

    const restoreController = useRef<AbortController | null>(null)
    useEffect(() => {
        if (!pendingPosition) return
        const controller = new AbortController()
        restoreController.current = controller
        const timer = setTimeout(() => setRestoreExpired(true), HISTORY_RESTORE_TIMEOUT_MS)
        return () => {
            clearTimeout(timer)
            restoreController.current = null
            restorePageInFlight.current = false
            controller.abort()
        }
    }, [pendingPosition])

    // 沿当前窗口的游标补齐连续历史。不能直接跳老游标合并一页：那会在窗口中制造缺口。
    useEffect(() => {
        const controller = restoreController.current
        if (!controller || !canPageForAnchor || oldestSeq === null || isFetchingNextPage || restorePageInFlight.current) return
        restorePageInFlight.current = true
        const complete = () => {
            if (restoreController.current !== controller) return
            restorePageInFlight.current = false
            setLastRestorePage(previous => ({ cursor: oldestSeq, count: (previous?.count ?? 0) + 1 }))
        }
        void Promise.resolve(onLoadMoreRef.current(controller.signal)).then(complete, complete)
    }, [canPageForAnchor, oldestSeq, isFetchingNextPage, lastRestorePage])

    // 匹配到存活锚点后在同一帧复位；等待期间只显示历史占位。
    useLayoutEffect(() => {
        if (!scrollBoxRef.current) return
        if (pendingPosition) {
            if (anchorIndex !== -1 && restorePosition(pendingPosition.anchors)) {
                setPendingPosition(undefined)
                return
            }
            if (waitingForAnchor) return
            // 原历史范围内没有存活锚点，或补页无法继续且没有可用次选项。先提交末尾窗口，再钉底。
            needsInitialPin.current = true
            setPendingPosition(undefined)
            return
        }
        if (needsInitialPin.current && items.length > 0) {
            needsInitialPin.current = false
            scrollToBottom('auto')
            captureViewportNow()
        }
    }, [pendingPosition, anchorIndex, waitingForAnchor,
        items.length, windowTick, restorePosition, scrollToBottom, captureViewportNow])

    // layout cleanup 时节点和未裁剪的窗口仍在；若中途离开，不能用占位帧覆盖原记录。
    useLayoutEffect(() => () => {
        if (!onLeavePosition || pendingPositionRef.current) return
        const position = readPosition()
        if (position !== undefined) onLeavePosition(position)
    }, [onLeavePosition, readPosition])

    // scroll listener：滚到顶 prefetch 历史 + 视口变化 fill 检测。
    // 贴底跟随与锚点快照归 chatViewport 模块（自己的 scroll 监听 + RO），此处只管
    // 「向上加载」相关，不写 scrollTop。
    const handleScroll = useCallback(() => {
        if (isSettling() || pendingPositionRef.current) return
        const scrollBox = scrollBoxRef.current
        if (!scrollBox) return
        const { scrollTop } = scrollBox

        // 滚到顶 prefetch：window 滑动 + 滑动模式置位 + store 顶 fetchNextPage
        if (scrollTop < HISTORY_PREFETCH_DISTANCE && !isFetchingNextPageRef.current) {
            // 即将触发加载：以此刻的视口重拍锚点快照——补偿基准必须是「用户此刻看到的内容」。
            captureViewportNow()
            const inSlidingMode = windowStartRef.current !== null
            const inTailMode = !inSlidingMode
            // store 中是否还有比当前 window 更旧的 item
            const windowHasOlderInStore = inSlidingMode
                ? windowStartRef.current! > 0
                : itemsLengthRef.current > windowSizeRef.current

            if (inTailMode && windowSizeRef.current >= EXPAND_WINDOW && windowHasOlderInStore) {
                // 贴末尾 N=800 + store 还有更旧 → 转滑动模式（DOM 不变，后续上滚走滑动 prepend）
                windowStartRef.current = itemsLengthRef.current - EXPAND_WINDOW
                setWindowTick(v => v + 1)
                return
            }
            if (windowHasOlderInStore) {
                // store 已有更旧：window prepend（不 fetch，仅扩窗口）
                if (inSlidingMode) {
                    // 滑动模式：start 前移 50（prepend + append 裁）
                    windowStartRef.current = Math.max(0, windowStartRef.current! - 50)
                } else {
                    // 贴末尾模式：N 增长 50（只 prepend 不裁，cap 800）
                    windowSizeRef.current = Math.min(windowSizeRef.current + 50, EXPAND_WINDOW)
                }
                setWindowTick(v => v + 1)
                return
            }
            // store 全量也到顶：fetchNextPage（拉新页扩展 store）
            if (hasNextPageRef.current) {
                onLoadMoreRef.current()
            }
            return
        }

        // fill：内容未撑满视口 + 还有历史 + 仍在贴底（非阅读状态） → 主动加载。
        // 判据见 isViewportUnfilled（几何语义，与停止条件对称）；
        // gate reading：用户上滚看历史时不 fill，避免 fill effect 钉底瞬移用户
        if (isViewportUnfilled(scrollBox) && hasNextPageRef.current && !isFetchingNextPageRef.current && !readingRef.current) {
            isFillingRef.current = true
            onLoadMoreRef.current()
        }
    }, [captureViewportNow, isSettling])
    handleScrollRef.current = handleScroll

    useEffect(() => {
        const scrollBox = scrollBoxRef.current
        if (!scrollBox) return
        scrollBox.addEventListener('scroll', handleScroll, { passive: true })
        // 挂载即检查 overflow（初始内容未溢出时启动 fill）
        handleScroll()
        return () => scrollBox.removeEventListener('scroll', handleScroll)
    }, [handleScroll])

    // 两侧留白只提供额外输入，不扩大滚动视口，也不接管前插补偿。
    // 实际滚动仍发生在原 scrollBox 上，由既有 scroll 监听结算锚点、跟随和分页。
    useEffect(() => {
        if (!wheelBackground) return
        const onWheel = (event: WheelEvent) => {
            // 只认裸背景；气泡、输入框、浮层和自己可滚的内容都保留原行为。
            if (event.target !== wheelBackground || event.defaultPrevented
                || event.ctrlKey || event.metaKey || event.shiftKey
                || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return
            const box = scrollBoxRef.current
            if (!box || box.clientHeight === 0) return
            const top = box.scrollTop
            const limit = box.scrollHeight - box.clientHeight
            if (limit <= 0 || (event.deltaY < 0 ? top <= 0 : top >= limit)) return
            const unit = event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? box.clientHeight
                : event.deltaMode === WheelEvent.DOM_DELTA_LINE ? parseFloat(getComputedStyle(box).lineHeight) || 16
                    : 1
            if (event.deltaY < 0) stopFollow()
            box.scrollTop = Math.max(0, Math.min(limit, top + event.deltaY * unit))
            event.preventDefault()
        }
        wheelBackground.addEventListener('wheel', onWheel, { passive: false })
        return () => wheelBackground.removeEventListener('wheel', onWheel)
    }, [wheelBackground, stopFollow])

    // items 变化（加载完成 / window prepend / 加载行增删 / 首拉历史到位）→ 结算式锚点补偿。
    // 内容层高度变化（流式增量等）由 chatViewport 内部 RO 自动接住，无需在此转发。
    useLayoutEffect(() => {
        if (!pendingPosition) notifyLayoutChanged()
    }, [items.length, isFetchingNextPage, windowTick, historyLoading, pendingPosition, notifyLayoutChanged])

    // fill 级联：未溢出视口且仍有历史则连续拉页；溢出后停 fill（不钉底，见内注释）。
    useEffect(() => {
        const scrollBox = scrollBoxRef.current
        if (!scrollBox || pendingPositionRef.current) return
        // rewind 截断后内容不足视口：主动启动 fill 补足（清除行不产生 scroll 事件，
        // startReached 路径不会自然触发；判据与 handleScroll 的 fill 分支一致，见 isViewportUnfilled）
        if (!isFillingRef.current
            && isViewportUnfilled(scrollBox)
            && hasNextPageRef.current && !isFetchingNextPageRef.current && !readingRef.current) {
            isFillingRef.current = true
            onLoadMoreRef.current()
            return
        }
        if (!isFillingRef.current) return
        if (!hasNextPageRef.current || isFetchingNextPageRef.current) return
        const { scrollHeight, clientHeight } = scrollBox
        if (scrollHeight <= clientHeight) {
            onLoadMoreRef.current()
        } else {
            // 停 fill。溢出后不主动钉底：fill 拉的是更旧内容（prepend 在上方），
            // 锚点补偿已保证用户视线不动；钉底会把正在看的内容瞬移到最新处
            //（2026-11-17 用户反馈「加载完成后内容被上移」的根因之一）
            isFillingRef.current = false
        }
    }, [items.length, isFetchingNextPage])

    useImperativeHandle(ref, (): BubbleListChatHandle => ({
        scrollToBottom: (behavior) => {
            if (isLatestWindow()) {
                scrollToBottom(behavior)
                return
            }
            // 滑动窗口不含真正的尾部：提交末尾窗口后才定位，不能对旧窗口做 smooth。
            needsInitialPin.current = true
            setPendingPosition(undefined)
            setWindowTick(v => v + 1)
        },
        stopFollow,
    }), [isLatestWindow, scrollToBottom, stopFollow])

    // renderItems：window slice + 顶部 loading。
    //
    // window 状态机（spec §6.2）：
    // - reading=false（贴底看最新）：items.slice(-VISIBLE_WINDOW=400)，SSE 增长裁顶保 400
    // - reading=true + 贴末尾模式（N<800）：items.slice(-N)，N 动态增长（上滚 prepend 增，cap 800）
    // - reading=true + 滑动模式（N=800 后继续上滚）：items.slice(start, start+800)，不含最新
    //
    // data-bubble-key 由上游 reconcileBubbleItems 在复用/新建时挂上（不在本层 spread，
    // 以免给 400-800 个 windowed item 造新对象击穿 reconcileBubbleItems 的结构化共享）。
    const renderItems = useMemo<ChatBubbleItem[]>(() => {
        let windowed: ChatBubbleItem[]
        if (pendingPosition && anchorIndex === -1) {
            // 不先绘制错误的历史/最新窗口，避免分页期间一帧跳底/跳顶。
            return [{ key: '__restoring-position__', role: 'system', content: <HistoryLoadingRow /> }]
        }
        if (pendingPosition) {
            // 先把锚点装进 DOM 再测量；旧锚点也服从原窗口上限，不渲染整段历史。
            windowStartRef.current = anchorIndex < items.length - VISIBLE_WINDOW
                ? Math.max(0, Math.min(anchorIndex - Math.floor(EXPAND_WINDOW / 2), items.length - EXPAND_WINDOW))
                : null
        }
        if (!reading || needsInitialPin.current) {
            // 贴末尾：最新 VISIBLE_WINDOW
            windowStartRef.current = null
            windowSizeRef.current = VISIBLE_WINDOW
            windowed = items.slice(-VISIBLE_WINDOW)
        } else if (windowStartRef.current !== null) {
            // 滑动模式：固定 start + EXPAND_WINDOW（不含最新）
            const start = windowStartRef.current
            windowed = items.slice(start, start + EXPAND_WINDOW)
        } else {
            // 贴末尾模式 + reading=true：动态 N（上滚 prepend 增长，cap EXPAND_WINDOW）
            const n = Math.min(windowSizeRef.current, EXPAND_WINDOW)
            windowed = items.slice(-n)
        }
        // 顶部加载行（顺序：首页历史拉取中 → 用户滚到顶拉更旧）：
        // - historyLoading：首页历史未到位但已有实时内容（SSE 先到）——历史行表达「上面还有内容在路上」；
        // - __loading-more__：用户主动滚到顶加载；fill 级联期间不显示（高度来回跳动致抖动）。
        // 两行同一形态（MobiLogo + 文案）——都用高度稳定的品牌动效而非骨架：历史页内容形状
        // 未知，骨架行在真数据替换时会从 1 行跳到几十个 bubble，锚在顶部的用户直接看到跳动。
        const topRows: ChatBubbleItem[] = []
        if (historyLoading) {
            topRows.push({
                key: '__history-loading__',
                role: 'system' as const,
                content: <HistoryLoadingRow />,
            })
        }
        if (isFetchingNextPage && !isFillingRef.current) {
            topRows.push({
                key: '__loading-more__',
                role: 'system' as const,
                content: <HistoryLoadingRow />,
            })
        }
        return topRows.length > 0 ? [...topRows, ...windowed] : windowed
    }, [items, reading, isFetchingNextPage, windowTick, historyLoading, pendingPosition, anchorIndex])

    return (
        <div ref={scrollContainerRef} style={{ height: '100%' }}>
            <Bubble.List
                items={renderItems}
                role={BUBBLE_ROLES}
                autoScroll={false}
                style={{ height: '100%' }}
            />
        </div>
    )
})
