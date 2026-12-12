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
 * 移动端底部 sheet（uiarc bottom-sheet 认领版，2026-10-13）。
 *
 * 底座：Radix Dialog（portal / 遮罩 / z-index 栈 / focus trap / 滚动锁 / Esc 只作用最上层
 * 都是它的）+ motion 自管位移。认领后即本地代码（registry.json 记 `adopted`），不再跟上游
 * 升级、也不维护「照单恢复」清单——改动直接写在下面。
 *
 * 与上游的差异（逐条都有理由，改前先读）：
 *  1. **内容自适应高度**：上游是「视口分数 detents + 折算出的固定盒高」，Mobi 的 sheet
 *     多是三五个按钮的矮面板，恒定 45dvh 会明显变形；改为 height:auto + maxHeight（默认
 *     85dvh，与旧底部抽屉同档）。上游那套按视口分数算的停靠点实现随之删除，**另按像素
 *     档位重建**（见第 7 条）：单一视口分数在矮面板上会把内容撑成空面板。
 *  2. **否决式关闭**：上游拖拽关闭是「先跑滑出动画、再 onClose」，父组件若否决（open 不
 *     翻转）sheet 就停在屏外且不可恢复。Mobi 有真消费者这么做（执行中的操作菜单、
 *     表单提交中等传 noop onClose）。这里改成「先通知后动画 + 两拍否决检测 + 沉降回原位」，
 *     与旧底部抽屉同一套时序（含连点防重入：宽限窗口内只保留最后一条检测链）。
 *  3. **手势返回哨兵**：Radix 没有 Android 返回键概念，用 useHistoryGuard 自接；哨兵存活期
 *     覆盖滑出动画窗口（关闭途中再返回仍被本 sheet 拦截而非穿透到路由），哨兵被消费但关闭
 *     被否决时重臂（guardEpoch），否则下一次返回会穿透。手势返回发起的正常关闭**不**重臂
 *     （见 useHistoryGuard 调用处：重臂会踩中 Chromium #330744614，真机表现为第二次返回退出 PWA）。
 *  4. **z-index 分层**：上游写死 overlay 50 / sheet 51，嵌套时子层遮罩压不住父层 sheet
 *     （父层 51 > 子层遮罩 50）。改为「打开时领号」：两元素各注入 --sheet-z / --sheet-z-top，
 *     号从 `ui/base/layout/overlayLayer` 的共享分配器领（**antd 原生浮层也用同一个分配器**，
 *     否则菜单里的 antd 操作菜单会压在菜单下面；基线 1080 见该文件）。
 *  5. **外壳形状对齐旧底部抽屉**（换掉组件不该换掉观感）：标题恒居中三栏 grid、新增
 *     extra 槽、可选关闭按钮（默认关——Mobi 的 sheet 靠下拉/点遮罩/返回关闭）、标题可传
 *     ReactNode 或省略、内容内衬归调用方（bodyStyle 透传）、文案走 i18n。
 *  6. 动效走 `ui/base/motion/presets` 的 spring（DESIGN.md 单源），不用上游 motionTokens
 *     自带的一套弹簧。
 *  7. **停靠点是像素档位**（票 04）：上游档位是视口分数（恒定 45dvh / 92dvh），矮面板会明显
 *     变形。这里改成「内容自适应 + 像素档位」：`full = min(内容高, maxHeight)`，peek 档位移
 *     `full − min(full, 45dvh)`；`full ≤ 45dvh` 时两档同值 → 退化成单档，矮面板观感与没有
 *     停靠点时完全一致。展开触发（滚内容 / 上推 / focus 到屏外元素 / 点把手）与落档判定
 *     （`resolveDetentRelease`：投影 + 快甩至少跨一档）都是 Mobi 版实现。
 *     **`peek={false}` 可整体关掉这条**（菜单、表单这类「一看就要看全」的面板：被裁掉的行对
 *     它们不是「还有更多」，是残缺）——peekY 恒为 0，与矮面板走同一条单档路径。
 *  8. **modal={false} 的代价写在明处**（换的是「不要 Radix 的滚动锁」，见 Root 处注释）：
 *     Radix 的 FocusScope 与背景 aria-hidden 都只在 modal 档跑，所以本组件**不做焦点陷阱**
 *     （Tab 可以从 sheet 走到页面其他元素）也**不给背景加 aria-hidden**。面板内不要依赖
 *     「焦点出不去」；背景的滚动由自建 bodyScrollLock 钉住（视觉与滚动上仍是模态）。
 *     要重拾焦点陷阱得自己接 FocusScope——当前无此需求，先记在这里而不是让读者去猜。
 *  9. **首次入场延迟起跳**：内容组件（AutoHeightHost 宿下的 pierre diff 等）挂载帧只有
 *     估计高度，照它起跳会在内容就绪后收缩+重定位——「弹出→消失→再弹出」（真机实锤，
 *     Edit 详情必闪）。首次入场等内容收敛（scrollHeight 稳定 + 无 HEIGHT_PENDING_ATTR
 *     标记）才屏外对齐起跳，机制与四轮迭代教训见 waitForContentSettle 及入场 effect 注释。
 */

import * as DialogPrimitive from '@radix-ui/react-dialog'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import { AnimatePresence, animate, motion, useMotionValue, usePresence, useReducedMotion, useTransform } from 'motion/react'
import { useTranslation } from 'react-i18next'
import { lockBodyScroll } from '@/ui/base/interactive/bodyScrollLock'
import { findScrollableInPath } from '@/ui/base/interactive/scrollableInPath'
import { spring } from '@/ui/base/motion/presets'
import { dragVelocity, DRAG_EXEMPT_SELECTOR, resolveDragDisposition, type DragSample } from '@/ui/base/interactive/resolveDragDisposition'
import { resolveDetentRelease } from '@/ui/base/interactive/resolveDetentRelease'
import { useVetoableClose } from '@/ui/base/interactive/useVetoableClose'
import { useHistoryGuard } from '@/core/hooks/useHistoryGuard'
import { hasPendingAutoHeight, MEASURE_TIMEOUT_MS } from '@/ui/base/layout/AutoHeightHost'
import { nextOverlayLayer, retainOverlayLayer } from '@/ui/base/layout/overlayLayer'
import { SheetClose, SheetGrabber, SheetHeader, sheetClass, sheetSurfaceClass } from '@/ui/base/layout/sheetSurface'
import styles from './bottom-sheet.module.css'

/** 屏下延伸段：向上拉伸时底缘不露缝（CSS 的 bottom/padding-bottom 都按它算） */
const EXTENSION = 160
/** 滑出后额外多走一点，把浮起投影一起藏掉 */
const CLOSED_GAP = 40
/** 上拉橡皮筋的渐近上限（px） */
const STRETCH = 120
/** peek 档占视口高的比例：长内容先只露这么多，滚动/上推/点把手再展开到上限。
 *  内容高不超这一档时两档重合，等于没有 peek（矮面板观感不变） */
const PEEK_RATIO = 0.45

/** 首次入场的「内容收敛」检测步距（ms）：scrollHeight 连续两轮相同才起跳（见 waitForContentSettle） */
const ENTER_SETTLE_MS = 32
/** peek 档残留的遮罩强度：停在 peek 档时背景不亮到头（上游同值同义） */
const LOW_DIM = 0.78
/** 内容区手势的方向判定阈值（px）：累计位移不到它就不表态。
 *  判定一旦落在「拖 sheet」上，后续每个 touchmove 都会被 preventDefault——真机手指落点带
 *  1~3px 抖动，按首帧判方向会把整段横向滑动（diff 的横向滚动）一并吞掉（2026-10-13 实测：
 *  首帧 2px 横 / 3px 纵即锁定，之后横移 155px 仍被 preventDefault）。 */
const GESTURE_SLOP_PX = 8

/** 无动画的卸载必须离开本次 commit：进离场 effect 跑在 React 的 commit 阶段，此刻
 *  AnimatePresence 还没把子级切到 exiting，同步调 safeToRemove 会被忽略——sheet 停在
 *  屏外永远不卸载（reduced-motion 与「已甩出屏外直卸载」两条路都踩过）。
 *  有动画的滑出天然没这问题：卸载由动画落定回调触发，本就在 commit 之后 */
const deferUnmount = (safeToRemove: () => void) => {
    queueMicrotask(safeToRemove)
}

/** onExited 的兜底时限（ms）：后台标签页不跑 rAF，回调不能因此丢掉 */
const EXITED_FALLBACK_MS = 250

/**
 * 「已从 DOM 移除」之后才回调：safeToRemove 只是给 AnimatePresence 排一次 React 更新，
 * 同一同步块里元素还在文档里。下一帧（commit 已应用并画出去）才算真正离场——消费方按
 * onExited 的文档做测量、滚动复位或抢跑主线程工作时，读到的必须是「浮层已不在」的世界。
 */
function onNextPaint(callback: () => void): void {
    let done = false
    const run = () => {
        if (done) return
        done = true
        callback()
    }
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(run, 0))
    setTimeout(run, EXITED_FALLBACK_MS)
}

/** 手势返回 / 下拉关闭无真实 DOM 事件，构造最小事件对象，避免上层 onClose 读
 *  stopPropagation/preventDefault 时 TypeError（与旧底部抽屉一致） */
const createSyntheticCloseEvent = () =>
    ({ stopPropagation() {}, preventDefault() {} }) as unknown as React.MouseEvent

/** iOS 式阻尼：先跟手，再渐近 STRETCH */
const rubber = (distance: number) => (1 - 1 / (distance * 0.55 / STRETCH + 1)) * STRETCH
const unrubber = (stretch: number) => (1 / (1 - Math.min(stretch, STRETCH - 1) / STRETCH) - 1) * STRETCH / 0.55

/**
 * 首次入场的「内容收敛」等待：轮询 scrollHeight 连续两轮相同、**且**内容里没有「高度未量到」
 * 的标记即回调 onSettle。盯 scrollHeight 而不是盒高：估计高被 max-height 裁住时盒高恒定
 * 不变（曾因此假收敛失效），scrollHeight 才反映内容的真实需求高。
 *
 * 「高度未量到」由测量方 AutoHeightHost 自声明（hasPendingAutoHeight 查询其标记）——
 * 估计高阶段 scrollHeight 同样稳定，外部无法从布局区分「估计值的稳定」与「真实值的
 * 稳定」，只能由测量方显式声明。
 *
 * 兜底上限对齐测量方自己的放弃时限（MEASURE_TIMEOUT_MS）：生产者承诺 2000ms 内必摘标记，
 * 本兜底**不得抢先**——pending 未摘就起跳，「弹出→消失→再弹出」会在慢路径（大 diff /
 * 低端机，恰是 MEASURE_TIMEOUT_MS 存在的原因）原样回归。
 *
 * 返回清理函数（取消轮询与兜底、并让后续回调失效）。
 */
function waitForContentSettle(sheet: HTMLElement, onSettle: () => void): () => void {
    let done = false
    let pollTimer = 0
    let timeoutTimer = 0
    let lastContentHeight = -1
    const settle = () => {
        if (done) return
        done = true
        window.clearTimeout(pollTimer)
        window.clearTimeout(timeoutTimer)
        onSettle()
    }
    const poll = () => {
        if (done) return
        const contentHeight = sheet.scrollHeight
        // 高度变了必然未收敛，先短路：子树属性查询只在高度持平时才有意义
        if (contentHeight !== lastContentHeight) {
            lastContentHeight = contentHeight
            pollTimer = window.setTimeout(poll, ENTER_SETTLE_MS)
            return
        }
        if (!hasPendingAutoHeight(sheet)) {
            settle()
            return
        }
        pollTimer = window.setTimeout(poll, ENTER_SETTLE_MS)
    }
    poll()
    timeoutTimer = window.setTimeout(settle, MEASURE_TIMEOUT_MS)
    return () => {
        done = true
        window.clearTimeout(pollTimer)
        window.clearTimeout(timeoutTimer)
    }
}

/**
 * 量 sheet 的可见高 = 盒高 − 屏下延伸段，**下界钳到 0**。
 * 盒高量不到时（jsdom / 首帧尚未布局）这个差值会是负的，负高度会污染后续一切按高度算的
 * 判据——位移阈值退化成「任何位移都算关闭」（实测：-160 时拖 30px 就关闭），滑出目标也变负。
 * 调用方在拿到 0 时要自行回退（视口高 / 上次测得的值）
 */
function visibleHeightOf(sheet: HTMLElement): number {
    return Math.max(0, sheet.offsetHeight - EXTENSION)
}

/**
 * peek 档的位移 = 内容高超出 peek 可见高的那部分（y = 0 是内容全可见位）。
 * 内容高不超 peek 档时归 0——矮面板两档重合，等于没有 peek。
 * 提成纯函数是因为遮罩强度（motion 的 useTransform 回调）也要用同一个值：
 * 两处各写一份必然会漂。
 */
function peekOffsetOf(full: number): number {
    return Math.max(0, full - Math.min(full, PEEK_RATIO * window.innerHeight))
}

type Drag = { startY: number; origin: number; moved: boolean; samples: DragSample[] }

/** 指针捕获：jsdom 与老浏览器可能不实现这两个方法（缺失时当作未捕获，拖拽仍走 window 通道） */
function hasPointerCapture(el: Element, pointerId: number): boolean {
    return typeof el.hasPointerCapture === 'function' && el.hasPointerCapture(pointerId)
}
function setPointerCapture(el: Element, pointerId: number): void {
    if (typeof el.setPointerCapture !== 'function') return
    try {
        el.setPointerCapture(pointerId)
    } catch {
        /* 指针已经不在了 */
    }
}

export interface BottomSheetProps {
    /** 受控开关（无内部状态：否决式父组件保持 true 即可拦住关闭） */
    open: boolean
    /** 关闭通知。**先通知后动画**：调用后父组件应同步决定是否关闭；
     *  不翻转 open = 否决，sheet 沉降回原位（不是卡在屏外） */
    onClose?: (event?: React.MouseEvent) => void
    /** 标题（可省；省略时只留视觉隐藏的可访问名） */
    title?: ReactNode
    /** 标题行右侧操作（如保存按钮） */
    extra?: ReactNode
    /** 打开时使用的固定遮罩层号；省略时按打开顺序领号。 */
    baseZIndex?: number
    /** 高度上限，默认 85dvh（内容更矮时按内容高） */
    maxHeight?: string
    /** 是否展示拖拽指示条，默认 true */
    showDragHandle?: boolean
    /** 是否展示右上关闭按钮，默认 false（Mobi 的 sheet 靠下拉/遮罩/手势返回关闭） */
    showClose?: boolean
    /**
     * 是否启用 peek 档（长内容先只露 45dvh，滚动/上推/点把手再展开），默认 true。
     * 传 false = 打开即到内容高（上限仍是 maxHeight）——「一看就要看全」的面板（菜单、表单）
     * 用它：被裁掉的行对它们不是「还有更多」，是纯粹的残缺。内容矮于 peek 档时两者等价。
     */
    peek?: boolean
    /** 关闭按钮 aria-label，缺省取 i18n 的 common.close */
    closeLabel?: string
    /** 内容区附加样式（内衬由调用方决定，组件默认不加 padding） */
    bodyStyle?: CSSProperties
    /** sheet 主体附加类 */
    className?: string
    /**
     * 完全离场后的回调：退出动画落定、DOM 已卸载且那一帧已画出去之后触发一次
     * （否决/重开不触发）。给「关掉浮层之后才该发生的事」用——典型是菜单内导航：
     * 等浮层离场再提交路由，否则目标页的渲染长任务会冻住还在半空的浮层
     * （见 features/layout/useMenuNavigate）。回调已自带帧对齐与兜底，消费方不要再包定时器。
     */
    onExited?: () => void
    children?: ReactNode
}

/**
 * 移动端底部 sheet。Radix Dialog 提供弹层语义，motion 自管位移；高度按内容自适应，
 * header 按下即可下拉关闭，遮罩随拖拽连续变暗。
 */
export function BottomSheet({
    open,
    onClose,
    title,
    extra,
    baseZIndex,
    maxHeight = '85dvh',
    showDragHandle = true,
    showClose = false,
    peek = true,
    closeLabel,
    bodyStyle,
    className,
    onExited,
    children,
}: BottomSheetProps) {
    const handleOpenChange = useCallback(
        (next: boolean) => {
            if (!next) requestCloseRef.current?.()
        },
        [],
    )

    // 关闭请求由内层 Sheet 实现（要读 motion 状态），Root 只负责把 Radix 的关闭意图
    // （Esc / 点遮罩 / Close 按钮）转给它。经 ref 中转避免每次渲染重建 Root 的回调
    const requestCloseRef = useRef<((velocity?: number) => void) | null>(null)

    return (
        // modal={false}：**不要 Radix 的滚动锁**（react-remove-scroll 用 document 级 touchmove
        // 判可滚性，只认浅 DOM，会 preventDefault 掉 shadow DOM 里的滚动区）。背景锁定由
        // Sheet 自己持有的 bodyScrollLock 承担；遮罩关闭、Esc、焦点都在本组件里显式接住
        <DialogPrimitive.Root open={open} onOpenChange={handleOpenChange} modal={false}>
            {/* 离场期间保持挂载（forceMount + AnimatePresence）：滑出动画播完才卸载，
                期间关闭被否决也能原地折返 */}
            <AnimatePresence>
                {open && (
                    <DialogPrimitive.Portal key="sheet" forceMount>
                        <Sheet
                            title={title}
                            extra={extra}
                            baseZIndex={baseZIndex}
                            maxHeight={maxHeight}
                            showDragHandle={showDragHandle}
                            showClose={showClose}
                            peek={peek}
                            closeLabel={closeLabel}
                            bodyStyle={bodyStyle}
                            className={className}
                            onClose={onClose}
                            onExited={onExited}
                            requestCloseRef={requestCloseRef}
                        >
                            {children}
                        </Sheet>
                    </DialogPrimitive.Portal>
                )}
            </AnimatePresence>
        </DialogPrimitive.Root>
    )
}

/** 停靠档位：peek = 长内容先露一截，top = 内容全可见（y = 0） */
type Detent = 'peek' | 'top'

type SheetProps = Omit<BottomSheetProps, 'open'> & {
    requestCloseRef: React.RefObject<((velocity?: number) => void) | null>
}

function Sheet({
    title,
    extra,
    baseZIndex,
    maxHeight = '85dvh',
    showDragHandle = true,
    showClose = false,
    peek = true,
    closeLabel,
    bodyStyle,
    className,
    onClose,
    onExited,
    requestCloseRef,
    children,
}: SheetProps) {
    const { t } = useTranslation()
    const reduced = useReducedMotion() ?? false
    // 「在场」由 AnimatePresence 驱动：open 翻 false → isPresent 翻 false → 本组件启动
    // 滑出，落定后调 safeToRemove 才真正卸载
    const [isPresent, safeToRemove] = usePresence()
    // 层号随本次在场固定；只有动态领号的 sheet 才计入共享浮层租约。
    const [{ layerZ, usesDynamicLayer }] = useState(() => ({
        layerZ: baseZIndex ?? nextOverlayLayer(),
        usesDynamicLayer: baseZIndex === undefined,
    }))
    useLayoutEffect(() => usesDynamicLayer ? retainOverlayLayer() : undefined, [usesDynamicLayer])
    // 背景滚动锁（自建，见 bodyScrollLock.ts）：挂载期间持有，覆盖进场/离场全程；
    // 嵌套 sheet 靠引用计数，最后一个卸载才恢复
    useEffect(() => lockBodyScroll(), [])
    // 初始焦点落在 sheet 本体（而不是第一个按钮）：读屏先读面板名，滚动位置也不跳。
    // modal={false} 下 Radix 不再自动聚焦（FocusScope 只在 modal 档跑），这里显式补上。
    // 内容里的 autoFocus 已先落位（表单输入框）时让给它——抢过来会收起移动端键盘
    useEffect(() => {
        const sheet = sheetRef.current
        if (!sheet) return
        if (sheet.contains(document.activeElement)) return
        sheet.focus({ preventScroll: true })
    }, [])

    const sheetRef = useRef<HTMLDivElement>(null)
    const bodyRef = useRef<HTMLDivElement>(null)
    /** 相对「全开位」的位移：0 = 全开，height + CLOSED_GAP = 出屏。
     *  起点远在屏下，首帧不会闪现 */
    const y = useMotionValue(4000)
    /** 可见高度（盒高 − 屏下延伸段）：位移与遮罩都按它算 */
    const height = useMotionValue(0)
    const presence = useMotionValue(1)

    const drag = useRef<Drag | null>(null)
    const mountedRef = useRef(false)
    /** 首次入场是否已起跳：收敛等待只该发生在第一次；起跳前的内容收缩不得触发 RO
     *  重定位（见 RO 回调注释） */
    const enterDoneRef = useRef(false)
    /** 入场是否已落位（弹入动画到达档位）：呈现途中的外部点按不得关闭——sheet 上升
     *  的零点几秒里，用户瞄准的条目还没被盖住，点按暂时落在遮罩上，此刻关掉面板
     *  就是「点了会话，菜单却收走了」（2026-10-30 移动端菜单导航丢失的主因）。 */
    const presentedRef = useRef(false)
    /** 入场落位标记（弹入动画的 onArrive；reduced-motion 路径直接置真） */
    const markPresented = useCallback(() => {
        presentedRef.current = true
    }, [])
    const onCloseRef = useRef(onClose)
    onCloseRef.current = onClose
    const onExitedRef = useRef(onExited)
    onExitedRef.current = onExited

    /** 卸载收尾（三条退场路径的唯一出口）：先摘 DOM，**下一帧**再通知调用方。
     *  时序承诺由组件自己兑现，消费方不需要再补 rAF/兜底计时（见 onExited 的文档） */
    const finishExit = useCallback(() => {
        safeToRemove?.()
        onNextPaint(() => onExitedRef.current?.())
    }, [safeToRemove])

    /** 真人在场时刻（presence 变化点）：离场途中落在触发按钮上的点按不得再把 sheet 关一次 */
    const presenceChange = useRef({ present: isPresent, at: 0 })
    useLayoutEffect(() => {
        presenceChange.current = { present: isPresent, at: performance.now() }
    }, [isPresent])

    const closedY = useCallback(() => height.get() + CLOSED_GAP, [height])

    /** 档位：peek（长内容先露一截）→ top（内容全可见，y = 0）。
     *  两档重合时（peekY = 0，矮面板或 peek={false}）行为与单档完全一致 */
    const [detent, setDetent] = useState<Detent>('peek')
    const detentRef = useRef<Detent>('peek')
    /** peek 档位移（矮面板 / 关闭 peek 时为 0 → 打开即全开位） */
    const peekY = useCallback(() => (peek ? peekOffsetOf(height.get()) : 0), [height, peek])
    const detentY = useCallback((stop: Detent) => (stop === 'peek' ? peekY() : 0), [peekY])
    /** 是否真有 peek 档（内容高超出 peek 可见高）。渲染要走它：矮面板的把手不做交互开关，
     *  免得 aria-expanded 在两档同值时空转 */
    const [hasPeek, setHasPeek] = useState(false)

    /** 位移动画的唯一出口：reduced-motion 下直接跳 */
    const go = useCallback(
        (target: number, velocity?: number, onArrive?: () => void) => {
            if (reduced) {
                y.jump(target)
                onArrive?.()
                return undefined
            }
            const anim = animate(y, target, velocity === undefined ? spring.momentum : { ...spring.momentum, velocity })
            if (onArrive) {
                // motion 13 实测：动画视觉到位（y 稳定）后 promise 偶发永不 settle——挂在
                // anim.then 上的回调（弹入 presentedRef / 离场 finishExit）就永不执行，
                // 表现为「点遮罩关不掉 / sheet 永不卸载」。到点兜底（momentum 0.3s + 余量），
                // 与 promise 回调竞速、只触发一次。
                let fired = false
                const arrive = () => {
                    if (fired) return
                    fired = true
                    window.clearTimeout(fallback)
                    onArrive()
                }
                const fallback = window.setTimeout(arrive, 1000)
                anim.then(arrive, arrive)
            }
            return anim
        },
        [reduced, y],
    )

    /** 入场起跳：位移 + 「到位即呈现」判定。到位判据走 y 的帧级逼近（差值 < 2px），
     *  不押在动画 promise 上（motion 13 偶发不 settle——视觉到位后回调 3s+ 不触发，
     *  presentedRef 卡 false → 点遮罩关不掉）；go 内的 1s 兜底是第二道保险 */
    const enterTowards = useCallback(
        (target: number) => {
            const unsub = y.on('change', (v) => {
                if (Math.abs(v - target) < 2) {
                    unsub()
                    markPresented()
                }
            })
            go(target, undefined, markPresented)
        },
        [go, markPresented, y],
    )

    /** 落档：先切档位状态再跑位移——`data-scroll-locked`（决定内容区可否滚动）与读屏播报
     *  必须立刻生效，等动画落定才切会让展开途中的内容闪一下 */
    const rest = useCallback(
        (next: Detent, velocity?: number) => {
            detentRef.current = next
            setDetent(next)
            go(detentY(next), velocity)
        },
        [detentY, go],
    )

    /** 展开到上限档（内容不超 peek 档时两档同值，等于空操作）。
     *  首次入场的收敛等待期内忽略：sheet 还在屏下，此刻展开（Tab 聚焦屏外元素 / 滚轮）
     *  会按估计高把它拉起，随后 startEnter 的 y.jump(closedY()) 又拽回屏下重放——
     *  「弹起→消失→再弹出」换个入口复发 */
    const expand = useCallback(() => {
        if (!enterDoneRef.current) return
        if (detentRef.current !== 'top') rest('top')
    }, [rest])

    /** 把手开关：在 peek / top 之间切换 */
    const toggleDetent = useCallback(() => {
        rest(detentRef.current === 'top' ? 'peek' : 'top')
    }, [rest])

    /**
     * 拖后把手 click 的抑制时刻（performance.now）：拖完松手浏览器仍会派发 click
     * （down/up 都落在把手上），不能让它再切一次档。只拦紧随 pointerup 的那一下
     * （100ms 窗，endDrag 与 click 同任务链间隔 <10ms）；touch 拖动浏览器本就不派发
     * click，窗口自然过期，之后的键盘 Enter 切档不受残留影响
     */
    const grabberDragClickAt = useRef(0)

    /** 把手 click 入口：拖动序列收尾的 click 不切档（判据见 grabberDragClickAt） */
    const handleGrabberClick = useCallback(() => {
        if (performance.now() - grabberDragClickAt.current < 100) return
        toggleDetent()
    }, [toggleDetent])

    /** peek 档下内容区不可滚，滚动意图（滚轮下滚）即展开；用 4px 死区滤掉触控板的抖动 */
    const handleBodyWheel = useCallback(
        (event: React.WheelEvent<HTMLDivElement>) => {
            if (event.deltaY > 4) expand()
        },
        [expand],
    )

    /** peek 档下 focus 到「还在屏幕外」的元素（Tab / 键盘）也应当把 sheet 展开，
     *  否则焦点落在看不见的地方。已在 top 档的空转交给 expand（切档判据只此一处） */
    const handleBodyFocus = useCallback(
        (event: React.FocusEvent<HTMLDivElement>) => {
            const target = event.target
            if (!(target instanceof Element)) return
            if (target.getBoundingClientRect().bottom > window.innerHeight - 8) expand()
        },
        [expand],
    )

    // 遮罩强度是 sheet 位置的函数：拖拽中背景随之变亮/变暗，而不是按定时器淡入淡出。
    // 两段线性、在 peek 档处接续：y=0（全开）→ 1，到 peek 档 → LOW_DIM，再到滑出位 → 0。
    // 矮面板 peekY = 0 时退化成单段 1 → 0（观感与没有 peek 时一致）。
    // 两段必须首尾相接：上游把 peek 档折成 0 后照搬，首帧就从 1 跳到 LOW_DIM，拖拽一动手
    // 遮罩就亮一截（票 02 实测的亮度台阶）
    const backdrop = useTransform([y, height, presence], ([offsetY = 0, full = 0, shown = 0]: number[]) => {
        if (!full) return 0
        const low = peek ? peekOffsetOf(full) : 0
        const closed = full + CLOSED_GAP
        // 没有 peek 档（矮面板）时只有一段斜坡，起点必须是 1——否则又变成首帧台阶
        const dim =
            low <= 0
                ? 1 - offsetY / closed
                : offsetY <= low
                  ? 1 - (1 - LOW_DIM) * (offsetY / low)
                  : LOW_DIM * (1 - (offsetY - low) / (closed - low))
        return Math.min(1, Math.max(0, dim)) * shown
    })

    /** 沉降回**当前档**（否决 / 未跨档的拖拽释放共用）。不是「回 0」：从展开档
     *  下拉被否决时要回到 peek，跳到展开位会显得「弹回去了」。
     *  首次入场的收敛等待期内忽略：sheet 本就停在屏下起点（closedY），这就是它的
     *  「沉降位」；照常 rest() 反而会按估计高拉起，等 startEnter 再拽回重放 */
    const settleBack = useCallback(
        (velocity?: number) => {
            if (!enterDoneRef.current) return
            rest(detentRef.current, velocity)
        },
        [rest],
    )

    // 否决检测 / 连点防重入 / 哨兵重臂的记账全在 useVetoableClose（关闭契约的单一实现：
    // 两拍检测、宽限窗口、重臂条件都只有一处）；本层只提供「被否决时沉到哪」——
    // 沉回**当前档**（不是回 0：从展开档下拉被否决时要回 peek）
    const { request: requestVeto, markGuardConsumed, takeVelocity, guardEpoch } = useVetoableClose({
        open: isPresent,
        onVetoed: settleBack,
    })

    /** 统一关闭入口：**先通知后动画**——立即 onClose，父组件翻转 open 后由滑出接管。
     *  倒转时序的原因与旧底部抽屉相同：否决式消费者（onClose 传 noop）在旧时序下会
     *  让 sheet 滑出屏后被拦下、停在屏外永不回来。
     *  速度先记账再通知：onClose 的 setState 可能在同一拍里就驱动退场读取它 */
    const requestClose = useCallback((velocity?: number) => {
        requestVeto(velocity)
        onCloseRef.current?.(createSyntheticCloseEvent())
    }, [requestVeto])
    requestCloseRef.current = requestClose

    // 手势返回（iOS 边缘滑动 / Android 返回键 / 浏览器 back）关闭本 sheet 而非穿透到
    // 路由层。哨兵存活期 = **在场期（isPresent）**：离场一开始（open=false、滑出起手）就弹掉，
    // 不等卸载——卸载要等滑出动画 + onExited 链，而菜单的延迟导航恰在 onExited 才 push：
    // disposer 的 back()（微任务）与导航 push（onNextPaint）之间隔着浏览器回退遍历的落地，
    // 遍历若晚于 push 落地，会把刚 push 的会话 entry 留在未来位置、当前位置弹回原页——
    // 真机表现「URL 已变、页面弹回原页」（2026-10-31 nav-diag 日志实锤的 committed 震荡）。
    // 离场即摘哨兵后，push 落在干净栈上，无遍历可竞态。
    // markGuardConsumed 记「本次关闭由手势返回发起」（哨兵已被 popstate 消费），供否决检测
    // 决定是否重臂。
    //
    // **为什么不做「滑出窗口重臂」（2026-10-13 删）**：早期实现于此在滑出起手再 push 一条
    // 哨兵覆盖动画窗口。真机上这踩中 Chromium #330744614——popstate 里再补 history entry，
    // 下一次返回既不来 popstate 也不来 navigate（真机 Navigation API 观测 `idx=4 hl=6`
    // 却零事件），浏览器直接把应用关掉。删掉后不需要它：按落点整段对齐的记账本就让第二次
    // 返回落到下一层哨兵并收起对应覆盖物（见 drawerHistoryGuard 文件头）。
    // 离场途中重开（isPresent 翻回 true）：effect 重跑自动重推新哨兵，折返的覆盖物仍有拦截。
    useHistoryGuard(
        isPresent,
        () => {
            markGuardConsumed()
            requestCloseRef.current?.()
        },
        guardEpoch,
    )

    // 卸载清理：摘掉交给 Root 的关闭入口（防卸载后仍被 onOpenChange 调到、对已分离的
    // MotionValue 起动画）。否决检测定时器由 useVetoableClose 自己作废
    useEffect(
        () => () => {
            requestCloseRef.current = null
        },
        [requestCloseRef],
    )

    // 进场 / 离场 / 离场途中重开：都重定向同一个 motion value，从当前位置续上
    useLayoutEffect(() => {
        const sheet = sheetRef.current
        if (!sheet) return undefined

        if (!mountedRef.current) {
            mountedRef.current = true
            const measured = visibleHeightOf(sheet)
            height.set(measured)
            y.jump(closedY())
            setHasPeek(peek && peekOffsetOf(measured) > 0)
            if (reduced) presence.jump(0)
        }

        if (isPresent) {
            if (reduced) {
                // reduced-motion 直接跳、没有收敛等待：入场即视作完成。不置位的话 RO 的
                // 「起跳前不重定位」门（enterDoneRef）会永远关着，内容收缩 / 旋转后 sheet
                // 停在按旧高度算出的错位上
                enterDoneRef.current = true
                presentedRef.current = true
                y.jump(detentY(detentRef.current))
                animate(presence, 1, { duration: 0.16 })
                return undefined
            }
            presence.jump(1)
            // 进场不继承速度（父直调重开时暂存的甩动速度不得复用）
            takeVelocity()
            // 进场落**初始档**：长内容开在 peek（先露一截），矮面板 peekY = 0 即全开位。
            //
            // **首次入场等内容高度收敛再起跳**：内容组件（AutoHeightHost 宿下的 pierre diff
            // 等）先以估计高度（1600px）渲染、挂载后才异步量到真实高再收缩——挂载帧的测高
            // 不是最终值，照它起跳会在内容就绪后收缩+重定位，「先按错误高度升起、再收缩
            // 下沉」观感就是「弹出→消失→再弹出」（真机实锤，Edit 详情必闪；Bash 详情内容
            // 同步渲染，挂载帧即最终值，所以从不闪）。
            // 盯 **scrollHeight** 而不是盒高：估计高被 max-height 裁住时盒高恒定不变
            // （上一版因此假收敛失效），scrollHeight 才反映内容的真实需求高。
            // 父直调重开（已起跳过）立即起跳——收敛等待已走过，高度早已稳定。
            if (enterDoneRef.current) {
                y.jump(closedY())
                enterTowards(detentY(detentRef.current))
                return undefined
            }
            const startEnter = () => {
                enterDoneRef.current = true
                y.jump(closedY())
                enterTowards(detentY(detentRef.current))
            }
            return waitForContentSettle(sheet, startEnter)
        }

        // 离场：屏内则带速度滑出，落定卸载；已在屏外（拖拽已把 sheet 甩出去）直卸载。
        // 高度实测为准（内容可能已变，如虚拟按键编辑器），测不到再退回挂载时缓存的值、
        // 最后兜底视口高——保证 y 能滑出屏外而不是滞留在屏内
        const measured = visibleHeightOf(sheet)
        const visible = measured || height.get()
        if (y.get() < visible - 8) {
            // 取走手势释放速度：滑出继承释放动量（哨兵消费标记由 useVetoableClose 在
            // 观察到「关闭被接受」时自行复位——**不在滑出起手重臂**，见 useHistoryGuard
            // 调用处的说明：滑出窗口内的第二次返回由按落点对齐的记账处理）
            const v = takeVelocity()
            const target = (visible || window.innerHeight) + CLOSED_GAP
            if (reduced) {
                y.jump(target)
                deferUnmount(finishExit)
                return undefined
            }
            const anim = go(target, v ?? undefined, finishExit)
            return () => anim?.stop()
        }

        // 已出屏：直卸载。暂存速度一并清空——本分支不消费速度，残留会被下次父直调关闭
        // 误继承（旧甩动速度 → sheet 暴速滑出）
        takeVelocity()
        deferUnmount(finishExit)
        return undefined
    }, [closedY, detentY, finishExit, go, height, isPresent, markPresented, presence, reduced, takeVelocity, y])

    // 视口变化（旋转 / 移动端工具栏收起 / 内容增减）后重测高度，并把 sheet 重新对齐到
    // **当前档**——档位是像素值，内容一变 peekY 就变了，不重定位会停在半截位置
    useEffect(() => {
        const sheet = sheetRef.current
        if (!sheet || typeof ResizeObserver === 'undefined') return undefined
        const observer = new ResizeObserver(() => {
            const next = visibleHeightOf(sheet)
            if (next === height.get()) return
            const wasAtTop = detentRef.current === 'top'
            height.set(next)
            setHasPeek(peek && peekOffsetOf(next) > 0)
            if (drag.current || !isPresent) return
            // **首次入场起跳前不重定位档位，但屏下起点必须跟着重算**：sheet 底边锚定
            // 不动、顶边随盒高上移——收敛等待期间内容增高（skill 详情的骨架 → 正文
            // 整段替换，真机三段实锤）时，按旧高度算的起点不够深，sheet 会被撑出屏
            // 半截、静止到 settle 才被 startEnter 的 jump 拽回，观感就是「先弹出半截
            // → 缩回 → 再弹出」。height/hasPeek 已更新，startEnter 的定位即最终档。
            if (!enterDoneRef.current) {
                const closed = closedY()
                y.jump(closed)
                // **必须同步写 style**：y.jump 只更新 motion value，transform 的落 DOM
                // 走 motion 自己的帧循环（下一帧才写）。RO 当帧 paint 的还是露头布局，
                // 生产冷态下正文渲染的长任务把这一帧拉长成上百毫秒的静止闪烁（2026-11-22
                // 用户强刷实锤「更明显了」）。值相同，motion 下一帧按自己的模板覆写无害
                sheet.style.transform = `translateY(${closed}px)`
                return
            }
            // 展开档固定在 0，不需要动；peek 档要按新高度重算（内容变短到两档重合时归位）
            if (!wasAtTop) go(peekY())
        })
        observer.observe(sheet)
        return () => observer.disconnect()
    }, [closedY, go, height, isPresent, peekY])

    const beginDrag = useCallback(
        (clientY: number, time: number) => {
            // 抓在当前位置（动画途中也能抓住）；已拉伸的负位移换算回手指距离，避免跳变
            y.stop()
            grabberDragClickAt.current = 0
            const current = y.get()
            drag.current = {
                startY: clientY,
                origin: current < 0 ? -unrubber(-current) : current,
                moved: false,
                samples: [{ t: time, y: clientY }],
            }
        },
        [y],
    )

    const moveDrag = useCallback(
        (clientY: number, time: number) => {
            const state = drag.current
            if (!state) return
            const delta = clientY - state.startY
            if (!state.moved) {
                if (Math.abs(delta) < 3) return
                state.moved = true
                sheetRef.current?.setAttribute('data-dragging', '')
            }
            const raw = state.origin + delta
            // 下拖 1:1 跟手（可以甩出去关闭）；上拉无停靠点，只给阻尼
            y.set(raw < 0 ? -rubber(-raw) : raw)
            state.samples.push({ t: time, y: clientY })
            if (state.samples.length > 12) state.samples.shift()
        },
        [y],
    )

    const endDrag = useCallback(
        (time: number) => {
            const state = drag.current
            drag.current = null
            sheetRef.current?.removeAttribute('data-dragging')
            if (!state) return
            // 拖动过的序列：拦下紧随的把手 click（见 grabberDragClickAt）；未拖动置 0，
            // 点按收尾的 click 照常切档
            grabberDragClickAt.current = state.moved ? performance.now() : 0
            if (!state.moved) {
                settleBack()
                return
            }
            const current = y.get()
            // 已拉伸（负位移）的释放不继承速度，免得弹簧把 sheet 弹过拉伸极限
            const velocity = current < 0 ? 0 : dragVelocity(state.samples, time)
            // 手指真实行程（起手档到当前位置）：「快甩」判据的成立门槛之一——高瞬时
            // 速度可能是抖动点按的收尾，行程不足不得借速度关面板（见 MIN_FLICK_TRAVEL_PX）
            const travel = current - state.origin
            const full = height.get()
            const peekOffset = peekY()
            if (!full || peekOffset <= 0) {
                // 两档判定：高度不可测（首帧，防「任何位移都算关闭」）或**单档形态**
                // （peek=false / 内容矮于 peek 档）。后者不能走下面的三档表：peek 槽与
                // top 重合会让投影把「过 1/3 高的慢拖」判回 top 档弹回（拖 500、表
                // [0,0,1080] 时 500 距 0 比 1080 近）——「等价于两档判定」只对回位成立，
                // 对关闭不成立。快甩关 / 上推回位 / 慢拖过 height/3 关，判据回归两档版
                const disposition = resolveDragDisposition({ offset: current, velocity, height: full || window.innerHeight, travel })
                if (disposition === 'close') {
                    requestCloseRef.current?.(velocity)
                    return
                }
                settleBack(velocity)
                return
            }
            // 真两档：top(0) → peek → closed 三档表，按投影落档
            const detents = [0, peekOffset, closedY()]
            const from = detentRef.current === 'top' ? 0 : 1
            const landed = resolveDetentRelease({ offset: current, velocity, detents, from, travel })
            if (landed === detents.length - 1) {
                requestCloseRef.current?.(velocity)
                return
            }
            const next: Detent = landed === 0 ? 'top' : 'peek'
            // 落档顺序有意为之：先切档位状态（data-scroll-locked / 播报），再跑位移
            rest(next, velocity)
        },
        [closedY, height, peekY, rest, settleBack, y],
    )

    // 内容区手势仲裁：**落点的事件路径上还有可滚的容器**就把手势交给浏览器，否则拖动 sheet。
    // 判据走 `findScrollableInPath`（唯一的可滚性实现，穿透 shadow DOM，见该文件），不能只看
    // 内容区自己：工具卡里的 diff / 终端各自带一层小滚动区，内容区装得下它们时只看内容区会把
    // 手势抢走并 preventDefault——真机「工具详情里 diff / bash 输出横竖都滚不动」。
    // 锁滚档（peek，见 CSS 的 data-scroll-locked）是例外：那一档内容区纵向锁死（CSS 层也是
    // touch-action: pan-x），纵向上推＝展开、下拉＝回落/关闭，一律归 sheet；横向照常交回浏览器。
    useEffect(() => {
        const body = bodyRef.current
        if (!body) return undefined
        let gesture: { x: number; y: number; mode: 'pending' | 'sheet' | 'native' } | null = null
        const start = (event: TouchEvent) => {
            const touch = event.touches[0]
            gesture = event.touches.length === 1 && touch ? { x: touch.clientX, y: touch.clientY, mode: 'pending' } : null
        }
        const move = (event: TouchEvent) => {
            const touch = event.touches[0]
            if (!gesture || !touch || event.touches.length !== 1) return
            const dx = touch.clientX - gesture.x
            const dy = touch.clientY - gesture.y
            if (gesture.mode === 'pending') {
                // 位移不够不表态：按首帧判方向会被落点抖动带偏（见 GESTURE_SLOP_PX）
                if (Math.hypot(dx, dy) < GESTURE_SLOP_PX) return
                const locked = sheetRef.current?.hasAttribute('data-scroll-locked') ?? false
                const scrollable = locked ? null : findScrollableInPath(event.composedPath(), 'y', dy, body)
                gesture.mode = Math.abs(dy) >= Math.abs(dx) && !scrollable ? 'sheet' : 'native'
                if (gesture.mode === 'sheet') beginDrag(touch.clientY, event.timeStamp)
            }
            if (gesture.mode !== 'sheet') return
            if (event.cancelable) event.preventDefault()
            moveDrag(touch.clientY, event.timeStamp)
        }
        const end = (event: TouchEvent) => {
            if (gesture?.mode === 'sheet') endDrag(event.timeStamp)
            gesture = null
        }
        body.addEventListener('touchstart', start, { passive: true })
        body.addEventListener('touchmove', move, { passive: false })
        body.addEventListener('touchend', end)
        body.addEventListener('touchcancel', end)
        return () => {
            body.removeEventListener('touchstart', start)
            body.removeEventListener('touchmove', move)
            body.removeEventListener('touchend', end)
            body.removeEventListener('touchcancel', end)
        }
    }, [beginDrag, endDrag, moveDrag])

    // 滚动发丝线直接改属性，不进 React 状态（滚动不触发重渲染）
    useEffect(() => {
        const body = bodyRef.current
        const sheet = sheetRef.current
        if (!body || !sheet) return undefined
        const update = () => sheet.toggleAttribute('data-scrolled', body.scrollTop > 1)
        body.addEventListener('scroll', update, { passive: true })
        return () => body.removeEventListener('scroll', update)
    }, [])

    /** header 按下即拖动；落在按钮/链接/输入上时不接管（extra 槽与关闭按钮要能点） */
    function headerDown(event: ReactPointerEvent<HTMLDivElement>) {
        const target = event.target instanceof Element ? event.target : null
        // 把手豁免于控件豁免：它是拖拽 affordance 而非功能控件——用户直觉就是抓它拖，
        // 而 button 命中下面的豁免表会整段跳过，把手成了拖拽死区（真机实锤：圈着把手拖
        // 无反应）。无位移的点按 click 照常派发走切档；拖后 click 由抑制窗拦下
        if (target?.closest(DRAG_EXEMPT_SELECTOR) && !target.closest('[data-grabber]')) return
        if (event.button !== 0 || !event.isPrimary) return
        beginDrag(event.clientY, event.timeStamp)
        // 快速甩动可能在第一帧 move 落地前就离开 header：未捕获指针前由 window 接管，
        // 捕获后交回 header 自己的处理器
        const header = event.currentTarget
        const id = event.pointerId
        const outside = (next: PointerEvent) => next.pointerId === id && !(next.target instanceof Node && header.contains(next.target))
        const move = (next: PointerEvent) => {
            if (!outside(next) || !drag.current) return
            moveDrag(next.clientY, next.timeStamp)
            if (drag.current?.moved && !hasPointerCapture(header, id)) setPointerCapture(header, id)
        }
        const up = (next: PointerEvent) => {
            if (next.pointerId !== id) return
            window.removeEventListener('pointermove', move)
            window.removeEventListener('pointerup', up)
            window.removeEventListener('pointercancel', up)
            if (outside(next)) endDrag(next.timeStamp)
        }
        window.addEventListener('pointermove', move)
        window.addEventListener('pointerup', up)
        window.addEventListener('pointercancel', up)
    }

    function headerMove(event: ReactPointerEvent<HTMLDivElement>) {
        if (!drag.current) return
        if (event.pointerType === 'mouse' && event.buttons === 0) {
            endDrag(event.timeStamp)
            return
        }
        moveDrag(event.clientY, event.timeStamp)
        if (drag.current.moved && !hasPointerCapture(event.currentTarget, event.pointerId)) {
            setPointerCapture(event.currentTarget, event.pointerId)
        }
    }

    function headerUp(event: ReactPointerEvent<HTMLDivElement>) {
        if (hasPointerCapture(event.currentTarget, event.pointerId) && typeof event.currentTarget.releasePointerCapture === 'function') {
            event.currentTarget.releasePointerCapture(event.pointerId)
        }
        endDrag(event.timeStamp)
    }

    // 标题恒居中三栏 grid；无标题时也渲染 Title（视觉隐藏）——Radix 要求 Content 内
    // 存在 Title 元素，否则报无障碍警告且读屏拿不到面板名
    const titleNode = title ?? <span className={sheetClass.srOnly}>{t('common.panel')}</span>

    return (
        <>
            {/* 遮罩自己渲染：Radix 的 Overlay 在 modal={false} 下**根本不渲染**（源码里
                `context.modal ? <DialogOverlayImpl/> : null`），而遮罩的视觉、层级、随位移变暗
                本来就全归本组件。关闭**自己绑在 mask 上**：Radix 的 pointerDownOutside 在
                dialog 1.3.x 的 deferPointerDownOutside 机制下会落到 click 再派发，而 click 的
                capture 记账（handleInteractionCapture）发现 target 不在 dismissableSurfaces
                （我们的 mask 没注册进去——Radix Overlay 不渲染）就把 dispatch 吞掉，点遮罩
                从此永远关不掉（真机实锤：handlePointerDown 被调、pointerDownOutside 零派发）。
                守卫与 onPointerDownOutside 一致：在场时刻 / 呈现途中不关，统一走 requestClose。
                data-state 自己写：Radix 那套 data-state 随 Overlay 一起没了，而 CSS 的
                「离场途中不拦截指针事件」正是按它判的（不写就整段滑出动画挡着下层点不到） */}
            <motion.div
                data-testid="bottom-sheet-overlay"
                data-state={isPresent ? 'open' : 'closed'}
                className={[sheetClass.mask, styles.mask].join(' ')}
                style={{ opacity: backdrop, ['--sheet-z' as string]: layerZ } as unknown as CSSProperties}
                onClick={(event) => {
                    const { present, at } = presenceChange.current
                    // 重开竞态（离场途中落在触发按钮上的点按会先重开 sheet）不关；
                    // 弹入途中也关：click 的 target 就是 mask 本体（下层收不到事件，
                    // 无「瞄准下层条目误关」歧义），PC 上点遮罩几乎总是明确关闭意图
                    if (!present || event.timeStamp < at) return
                    requestCloseRef.current?.()
                }}
            />
            <DialogPrimitive.Content
                asChild
                forceMount
                // 本组件不渲染 Description：显式声明让 Radix 不再要求（面板名由 Title 承担）
                aria-describedby={undefined}
                // Esc 走统一关闭路径（否决可拦）
                onEscapeKeyDown={(event) => {
                    event.preventDefault()
                    requestCloseRef.current?.()
                }}
                // 点遮罩同理。Radix 判定「点在外部」要等 click 落地：离场途中落在触发按钮上
                // 的那一下会先重开 sheet，那一下不应再把它关掉（presence 时间戳判定）
                onPointerDownOutside={(event) => {
                    event.preventDefault()
                    const { present, at } = presenceChange.current
                    if (!present || event.detail.originalEvent.timeStamp < at) return
                    // 呈现途中（屏下收敛等待 + 弹入上升）不关：sheet 还没「到位」，点按
                    // 落在遮罩上只是差了零点几秒，用户瞄准的是即将盖住的条目。收敛等待
                    // 最长 2s，误关窗口同倍放大
                    if (!presentedRef.current) return
                    requestCloseRef.current?.()
                }}
            >
                <motion.div
                    ref={sheetRef}
                    data-testid="bottom-sheet-surface"
                    // 区域标注：dev-only layout-shift 归因观测器（core/lib/layoutShiftObserver）消费
                    data-perf-region="drawer"
                    // 内容区锁滚：只在「有两档且停在 peek 档」时锁（CSS 关掉 overflow 与
                    // touch-action），触摸只用来改档——两档共用一套 DOM，靠这个属性切换。
                    // **单档 sheet（矮内容 / peek={false}）不锁**：没有「下面还有内容」这回事，
                    // 锁了就变成「长菜单拉一下才能滚」（真机踩过）
                    data-scroll-locked={hasPeek && detent !== 'top' ? '' : undefined}
                    // 面（形状/描边/底色/阴影/字体/裁切）来自共享壳，定位与状态由本组件的样式表给
                    className={[sheetSurfaceClass('bottom'), styles.sheet, className].filter(Boolean).join(' ')}
                    style={
                        {
                            y,
                            opacity: presence,
                            '--sheet-extension': `${EXTENSION}px`,
                            '--sheet-max-height': maxHeight,
                            '--sheet-z-top': layerZ + 1,
                        } as unknown as CSSProperties
                    }
                    tabIndex={-1}
                >
                    <SheetHeader
                        layout="title"
                        /* 头部恒可拖（抓取光标与 touch-action 由壳的 data-draggable 一支给） */
                        data-draggable=""
                        onPointerDown={headerDown}
                        onPointerMove={headerMove}
                        onPointerUp={headerUp}
                        onPointerCancel={headerUp}
                        grabber={
                            showDragHandle && (
                                // 有 peek 档时把手是真控件：点一下在两档间切换（键盘也可）；
                                // 矮面板两档重合：只是视觉提示，不做交互开关
                                <SheetGrabber
                                    interactive={hasPeek}
                                    expanded={detent === 'top'}
                                    label={detent === 'top' ? t('common.collapseSheet') : t('common.expandSheet')}
                                    onClick={handleGrabberClick}
                                />
                            )
                        }
                        title={<DialogPrimitive.Title className={sheetClass.title}>{titleNode}</DialogPrimitive.Title>}
                        trailing={
                            <>
                                {extra}
                                {showClose && (
                                    <DialogPrimitive.Close asChild>
                                        <SheetClose label={closeLabel ?? t('common.close')} />
                                    </DialogPrimitive.Close>
                                )}
                            </>
                        }
                    />
                    <div
                        ref={bodyRef}
                        data-sheet-body=""
                        className={sheetClass.body}
                        style={bodyStyle}
                        onWheel={handleBodyWheel}
                        onFocus={handleBodyFocus}
                    >
                        {children}
                    </div>
                    {/* 档位变化的读屏播报（视觉上不可见）。矮面板没有档位可播，保持空 */}
                    <span className={sheetClass.srOnly} role="status" aria-live="polite">
                        {hasPeek ? (detent === 'top' ? t('common.sheetExpanded') : t('common.sheetCollapsed')) : ''}
                    </span>
                </motion.div>
            </DialogPrimitive.Content>
        </>
    )
}

export default BottomSheet
