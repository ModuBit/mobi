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

// UIArc Toast Stack（https://uiarc.dev/r/toast-stack.json，2026-12-12），本地扩展见 registry.json。
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { PointerEvent } from 'react'
import { AnimatePresence, motion, useIsPresent, useReducedMotion } from 'motion/react'
import { CircleCheck, CircleX, Info, TriangleAlert, X } from 'lucide-react'
import { motionTokens } from '@/ui/base/motion/motionTokens'
import type { FeedbackItem, FeedbackType } from '@/core/feedback/feedback'
import { NotificationViewport, type NotificationPlacement } from '@/ui/base/layout/NotificationViewport'
import { readUsableViewport, subscribeViewportChange } from '@/ui/base/layout/usableViewport'
import styles from './toast-stack.module.css'

const PEEK = 14
const GAP = 12
const STEP = 0.05
const BORDER = 2
const VISIBLE_COUNT = 3
// 只够露一道边时不算展示；能容纳标题与内衬后，长卡片沿用原有滚动。
const MIN_READABLE_HEIGHT = 48
const ICONS = { success: CircleCheck, info: Info, warning: TriangleAlert, error: CircleX }
const FADE = { duration: motionTokens.duration.fast, ease: motionTokens.ease.standard }
const subscribeVisibility = (listener: () => void) => {
    document.addEventListener('visibilitychange', listener)
    return () => document.removeEventListener('visibilitychange', listener)
}
const isHidden = () => document.visibilityState === 'hidden'

interface ToastStackProps {
    /** 缺省跟随应用顶部通知栈；显式落点独立于页头与审批卡。 */
    placement?: NotificationPlacement
    items: readonly FeedbackItem[]
    label: string
    closeLabel: string
    typeLabels: Record<FeedbackType, string>
    onDismiss: (item: FeedbackItem) => void
    onAction: (item: FeedbackItem) => Promise<void>
}

interface ToastItemProps extends Pick<ToastStackProps, 'closeLabel' | 'onDismiss' | 'onAction'> {
    item: FeedbackItem
    typeLabel: string
    offset: number
    direction: 1 | -1
    scale: number
    tuckedHeight?: number
    front: boolean
    expanded: boolean
    paused: boolean
    reduced: boolean
    measure: (sequence: number, height: number | null) => void
    toggleTap: () => void
    handOff: (leaving: HTMLElement) => void
}

function ToastItem({ item, typeLabel, offset, direction, scale, tuckedHeight, front, expanded, paused, reduced, measure, closeLabel, onDismiss, onAction, toggleTap, handOff }: ToastItemProps) {
    const present = useIsPresent()
    const titleId = useId()
    const nodeRef = useRef<HTMLLIElement>(null)
    const contentRef = useRef<HTMLDivElement>(null)
    const closeRef = useRef<HTMLButtonElement>(null)
    const budget = useRef({ item, remaining: item.durationMs })
    const [performing, setPerforming] = useState(false)
    const performingRef = useRef(false)
    const pointer = useRef<{ id: number; x: number; y: number; captured: boolean } | null>(null)
    const suppressTap = useRef(false)
    const [swipe, setSwipe] = useState(0)
    const swiping = swipe > 0
    const visible = front || expanded

    useLayoutEffect(() => {
        const node = contentRef.current
        if (!node) return
        const report = () => measure(item.sequence, node.offsetHeight + BORDER)
        report()
        const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(report)
        observer?.observe(node)
        return () => { observer?.disconnect(); measure(item.sequence, null) }
    }, [item.sequence, measure])

    // 展开时沿用交互暂停；收拢时只有真正露出内容的首条消耗预算。
    // 更新开始新预算，暂停/恢复只从同一版预算扣除经过的时间。
    useEffect(() => {
        if (budget.current.item !== item) budget.current = { item, remaining: item.durationMs }
        const clock = budget.current
        if (!present || !front || paused || performing || swiping || !Number.isFinite(item.durationMs) || item.durationMs <= 0) return
        const started = performance.now()
        const timer = window.setTimeout(() => onDismiss(item), Math.max(0, clock.remaining))
        return () => { window.clearTimeout(timer); clock.remaining -= performance.now() - started }
    }, [item, onDismiss, front, paused, performing, present, swiping])

    useLayoutEffect(() => {
        const node = nodeRef.current
        if (!present && node) {
            if (node.contains(document.activeElement)) handOff(node)
            node.inert = true
        }
    }, [handOff, present])

    useLayoutEffect(() => {
        if (item.action || !performingRef.current) return
        // 同 ID 的操作结果移除了按钮时，让键盘焦点留在这条提示。
        if (document.activeElement === document.body) closeRef.current?.focus()
    }, [item.action])

    async function runAction() {
        if (performingRef.current) return
        performingRef.current = true
        setPerforming(true)
        try {
            await onAction(item)
        } catch (error) {
            // 动作拒绝时不假装成功收起：留原动作给用户重试。
            console.error('页面反馈动作未完成', error)
        } finally {
            performingRef.current = false
            setPerforming(false)
        }
    }

    function onPointerDown(event: PointerEvent<HTMLDivElement>) {
        suppressTap.current = false
        if (event.button !== 0 || !visible || (event.target as Element).closest('button, a')) return
        pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY, captured: false }
    }

    function onPointerMove(event: PointerEvent<HTMLDivElement>) {
        const start = pointer.current
        if (!start || start.id !== event.pointerId) return
        const x = event.clientX - start.x
        const y = event.clientY - start.y
        if (!start.captured) {
            if (Math.abs(y) > 8 && Math.abs(y) >= Math.abs(x)) { pointer.current = null; return }
            if (x <= 8) return
            try { event.currentTarget.setPointerCapture(event.pointerId) } catch { pointer.current = null; return }
            start.captured = true
            suppressTap.current = true
        }
        setSwipe(Math.max(0, x))
    }

    function finishSwipe(event: PointerEvent<HTMLDivElement>, cancelled: boolean) {
        const start = pointer.current
        if (!start || start.id !== event.pointerId) return
        pointer.current = null
        if (!cancelled && start.captured && event.clientX - start.x > 90) onDismiss(item)
        else setSwipe(0)
    }

    const Icon = item.type === 'loading' ? null : ICONS[item.type]
    return (
        <motion.li
            ref={nodeRef}
            className={styles.item}
            data-front={front}
            data-expanded={expanded}
            inert={!visible}
            aria-hidden={!present || !visible}
            aria-labelledby={titleId}
            style={{ zIndex: item.sequence }}
            initial={reduced ? false : { y: -10 * direction, opacity: 0 }}
            animate={{ y: offset * direction, scale, opacity: 1 }}
            exit={reduced ? { opacity: 0 } : {
                y: (offset - 8) * direction, opacity: 0, scale: scale * 0.98,
                transition: { duration: motionTokens.duration.exit, ease: [...motionTokens.ease.inOut] },
            }}
            transition={reduced ? { duration: 0 } : { ...motionTokens.spring.smooth, opacity: FADE }}
            onKeyDown={event => {
                if (event.key !== 'Escape') return
                event.stopPropagation()
                onDismiss(item)
            }}
        >
            <motion.div
                className={styles.card}
                style={{ height: tuckedHeight }}
                data-dragging={swiping || undefined}
                animate={{ x: swipe, opacity: 1 - Math.min(swipe / 280, 1) * 0.75 }}
                transition={swipe || reduced ? { duration: 0 } : motionTokens.spring.smooth}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={event => finishSwipe(event, false)}
                onPointerCancel={event => finishSwipe(event, true)}
                onLostPointerCapture={event => finishSwipe(event, true)}
                onClick={event => {
                    if (!suppressTap.current && !window.matchMedia('(hover: hover) and (pointer: fine)').matches && !(event.target as Element).closest('button, a')) toggleTap()
                }}
            >
                <div className={styles.content} ref={contentRef}>
                    <span className={styles.icon} data-type={item.type} aria-hidden="true">
                        <span className={styles.glyph}>{Icon ? <Icon size={18} strokeWidth={1.75} /> : <span className={styles.spinner} />}</span>
                    </span>
                    <div className={styles.copy}>
                        <span className={styles.srOnly}>{typeLabel}: </span>
                        <span className={styles.title} id={titleId}>{item.title}</span>
                        {item.description && <span className={styles.description}>{item.description}</span>}
                    </div>
                    {item.action && (
                        <div className={styles.actionSlot}>
                            <button type="button" className={styles.action} aria-busy={performing} onClick={() => { void runAction() }}>{item.action.label}</button>
                        </div>
                    )}
                    <button ref={closeRef} type="button" className={styles.close} aria-label={closeLabel} onClick={() => onDismiss(item)}>
                        <X size={16} strokeWidth={1.75} aria-hidden="true" />
                    </button>
                </div>
            </motion.div>
        </motion.li>
    )
}

/** 源自 UIArc 顶端镜像：只卡片可命中，收拢后仅首条可操作。 */
export function ToastStack({ items, label, closeLabel, typeLabels, onDismiss, onAction, placement }: ToastStackProps) {
    const opensUp = placement?.startsWith('bottom-') ?? false
    const reduced = !!useReducedMotion()
    const hidden = useSyncExternalStore(subscribeVisibility, isHidden, () => false)
    const [hovered, setHovered] = useState(false)
    const [focused, setFocused] = useState(false)
    const [tapped, setTapped] = useState(false)
    const [heights, setHeights] = useState<Record<number, number>>({})
    const [hasRoom, setHasRoom] = useState(true)
    const region = useRef<HTMLDivElement>(null)
    const list = useRef<HTMLOListElement>(null)
    const priorFocus = useRef<HTMLElement | null>(null)
    const visible = items.slice(0, VISIBLE_COUNT)
    const hasLiveCards = visible.length > 0
    const expanded = hovered || focused || tapped

    const measureRoom = useCallback(() => {
        const node = region.current
        const stackList = list.current
        // 只判断待展示的首条。最后一条离队后列表高度归零，但其退出动画仍需可见。
        if (!hasLiveCards || !node || !stackList) return
        const viewport = readUsableViewport()
        const inset = `${Math.max(0, window.innerHeight - viewport.bottom)}px`
        if (node.style.getPropertyValue('--toast-viewport-inset') !== inset) {
            node.style.setProperty('--toast-viewport-inset', inset)
        }
        // 只量首条从堆叠起点能露出的空间。用布局偏移，不把列表滚动量误算成可用高度变化。
        const box = node.getBoundingClientRect()
        if (box.width === 0) return
        const top = box.top + stackList.offsetTop
        const bottom = top + stackList.offsetHeight
        const enough = opensUp
            ? bottom <= viewport.bottom && bottom - Math.max(box.top, viewport.top) >= MIN_READABLE_HEIGHT
            : top >= viewport.top && Math.min(box.bottom, viewport.bottom) - top >= MIN_READABLE_HEIGHT
        if (!enough && node.contains(document.activeElement) && priorFocus.current?.isConnected) {
            priorFocus.current.focus({ preventScroll: true })
        }
        setHasRoom(enough)
    }, [hasLiveCards, opensUp])

    useLayoutEffect(() => {
        const node = region.current
        if (!hasLiveCards || !node) return
        const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measureRoom)
        observer?.observe(node)
        const unsubscribe = subscribeViewportChange(measureRoom)
        return () => { observer?.disconnect(); unsubscribe() }
    }, [hasLiveCards, measureRoom])

    // 不用透明 DOM 面捕获指针。展开时监听实际列表框，以便跨过空隙仍保持打开，点击可穿透。
    useEffect(() => {
        if (!hovered) return
        const onMove = (event: globalThis.PointerEvent) => {
            const box = region.current?.getBoundingClientRect()
            if (!box || event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) setHovered(false)
        }
        document.addEventListener('pointermove', onMove)
        return () => document.removeEventListener('pointermove', onMove)
    }, [hovered])

    useEffect(() => {
        if (!tapped) return
        const onDown = (event: globalThis.PointerEvent) => {
            if (!region.current?.contains(event.target as Node)) setTapped(false)
        }
        document.addEventListener('pointerdown', onDown)
        return () => document.removeEventListener('pointerdown', onDown)
    }, [tapped])

    const measure = useRef((sequence: number, height: number | null) => {
        setHeights(current => {
            if (height !== null) return current[sequence] === height ? current : { ...current, [sequence]: height }
            if (current[sequence] === undefined) return current
            const next = { ...current }
            delete next[sequence]
            return next
        })
    }).current

    const handOff = useRef((leaving: HTMLElement) => {
        // 离场项不会接收一次新的焦点；下一条也不存在时还给入栈前的控件。
        const live = Array.from(region.current?.querySelectorAll<HTMLElement>('li[aria-hidden="false"]') ?? [])
        const next = live.find(node => node !== leaving)?.querySelector<HTMLElement>('button')
        if (next) next.focus()
        else if (priorFocus.current?.isConnected) priorFocus.current.focus({ preventScroll: true })
    }).current

    const sizes = visible.map(item => heights[item.sequence] ?? 0)
    const offsets = sizes.map((_, i) => expanded ? sizes.slice(0, i).reduce((sum, height) => sum + height + GAP, 0) : i * PEEK)
    const stackHeight = expanded
        ? sizes.reduce((sum, height) => sum + height, 0) + Math.max(0, visible.length - 1) * GAP
        : (sizes[0] ?? 0) + PEEK * Math.max(0, sizes.length - 1)

    // 新条目或换档时赶在绘制前重测；其余尺寸变化由 ResizeObserver 兜住。
    useLayoutEffect(() => { measureRoom() }, [measureRoom, placement, stackHeight])

    return (
        <NotificationViewport
            ref={region}
            placement={placement}
            role="region"
            className={`${styles.viewport} ${styles['bottom-center']}`}
            data-empty={visible.length === 0}
            aria-label={label}
            aria-live="polite"
            aria-relevant="additions text"
            onTransitionEnd={event => {
                // 键盘动画只改位置、不一定改尺寸；底部落定后重新确认首条可读。
                if (opensUp && event.target === event.currentTarget && event.propertyName === 'bottom') measureRoom()
            }}
            onFocus={event => {
                if (!event.currentTarget.contains(event.relatedTarget)) priorFocus.current = event.relatedTarget instanceof HTMLElement ? event.relatedTarget : null
                setFocused(true)
            }}
            onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false) }}
        >
            <ol
                ref={list}
                className={styles.list}
                style={{ height: stackHeight, visibility: hasRoom ? undefined : 'hidden' }}
                inert={!hasRoom}
                aria-hidden={!hasRoom}
                onPointerOver={event => { if (event.pointerType === 'mouse') setHovered(true) }}
            >
                <AnimatePresence initial={false} onExitComplete={() => {
                    if (items.length === 0) { setTapped(false); setHovered(false); setFocused(false) }
                }}>
                    {visible.map((item, index) => (
                        <ToastItem
                            key={item.sequence}
                            item={item}
                            typeLabel={typeLabels[item.type]}
                            closeLabel={closeLabel}
                            offset={offsets[index]}
                            direction={opensUp ? -1 : 1}
                            scale={expanded ? 1 : 1 - index * STEP}
                            tuckedHeight={!expanded && index > 0 ? sizes[0] : undefined}
                            front={index === 0}
                            expanded={expanded}
                            paused={!hasRoom || expanded || hidden}
                            reduced={reduced}
                            onDismiss={onDismiss}
                            onAction={onAction}
                            measure={measure}
                            toggleTap={() => setTapped(open => !open)}
                            handOff={handOff}
                        />
                    ))}
                </AnimatePresence>
            </ol>
        </NotificationViewport>
    )
}
