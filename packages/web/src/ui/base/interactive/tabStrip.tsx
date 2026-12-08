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
 * TabStrip —— 自带键盘与无障碍契约的页签条（**自建件，无上游**，落 ui/base/，不登记 registry.json）。
 *
 * **观感与动效取自 uiarc 的 Tabs**（`uiarc.dev/r/tabs.json`：`tabs.tsx` + `tabs.module.css`），
 * 但我们不用它的组件：检查器需要的「可关闭 + 右侧 chrome 槽 + 切走不卸载」它都没有，
 * 且 `forceMount` 的语义（照常渲染 **且不隐藏**）与我们「非活动面板 `display:none`」相反。
 * 于是只把它那套**呈现**搬过来，能力仍由我们自己的契约承载（见下「契约」）。
 *
 * uiarc 的四条呈现特征，逐条对应到下面的实现：
 * 1. **分段控件外壳**（`.listShell`）：描边 + 轨道底色 + 内边距 + 圆角，页签是轨道里的块。
 *    外壳缺省按内容宽；`TabStripList fill` 时吃满行内余量（检查器页签条要的「轨道铺满整行」观感，
 *    页签本身不变宽，见该 prop 注释）
 * 2. **选中项是一块滑移的独立块**（`.selection` + motion 共享布局）：块自己从旧页签滑到新页签，
 *    而不是「每个页签各自换个底色」；`z-index:-1` 让它垫在文字下方，`isolate` 圈住层级
 * 3. **不收缩**（`.trigger { flex: 0 0 auto; min-width: 5.5rem }`）：空间不够时横向滚动，
 *    绝不把页签挤扁（曾实测：允许收缩时 9 个页签会各自压成 38–51px 只剩省略号）
 * 4. **溢出时两端渐隐**（`viewport` 的 `mask-image`）：滚到某端之外还有内容，该端淡出，
 *    暗示那边还有页签。选中项变化时 `reveal()` 把它滚进视口
 *
 * 短分段组（2–3 个无面板、不可关闭的直接页签）用 Expressive 外观：整组两端圆、当前项独立成丸；
 * 检查器等面板页签仍使用上述轨道和滑块。
 *
 * **不搬的两处**：
 * - 面板的入/出场动效（x 位移 + 高度 morph + 出界面板钉原位）：它靠 `AnimatePresence` + 面板卸载成立，
 *   而检查器面板是 `keepMounted` + `display:none`（终端不重连、文件树不回根），两者语义冲突
 * - uiarc 的两端**滚动按钮**：与渐隐同时出现是重复的提示，且按钮会盖住正在淡出的那段内容
 *   （渐隐因此看不见）。滚动交给视口本身——触摸拖动 / 触控板横滑 / 鼠标 Shift+滚轮都能滚。
 *
 * 契约（tests/ui/base/tabStrip.test.tsx 固化，改前先读）：
 * - 受控：无内部选中状态，`value` / `onValueChange` 由消费方持有
 * - 键盘：roving tabindex + ArrowLeft/Right/Home/End **自动激活**（移动焦点即选中），端点不循环。
 *   方向键在「页签」这一层移动，焦点落到某个页签内的关闭 × 上时算作它所在的那个页签；
 *   但 x 是原生 `<button>`，**自带停留点**——Tab 会走「选中页签 → 它的 × → 下一个页签的 × …」，
 *   不是「整条只停一次」（想只停一次就得把 × 移出 tab 序，代价是键盘用户没有关页签的入口）
 * - a11y：`role=tablist` / `role=tab` + `aria-controls` / `role=tabpanel` + `aria-labelledby` 全程串联；
 *   纯分段控件形态（内容不在 panel 里，见 `panelless`）省略 `aria-controls`——ARIA 允许
 *   tab 不带它，悬空引用反而比没有更糟
 * - 关闭：关非活动 tab 不动焦点与选中（关闭按钮的 click 不外冒）；关活动 tab 后焦点落到顶上来的那一项；
 *   消费方拦下这次关闭（tab 还在，如未保存文件的确认框）则待办作废，绝不抢焦点
 * - `fill`：外壳吃满行内余量（页签宽度不受影响；与右端槽位之间照常留出间距，不外扩到它身上）
 * - 拖拽滚动：鼠标 / 触屏笔按住横向拖；触摸走浏览器原生滚动（惯性 + 与页面纵向手势协商）；
 *   超过 4px 才算拖，算拖了就吞掉随后那一下 click（否则松手会顺手切页签）
 * - 页签菜单（`menu`）：PC 右键贴鼠标落点、触屏长按贴页签并压暗其余内容（本页签保持明亮）、
 *   键盘 ContextMenu 键贴页签。三种呼出都不改选中；菜单是页签的兄弟节点（同样不进 `role="tab"`）；
 *   长按后松手那一下 click 被吞（不切页签）；菜单把自己关掉后焦点落到选中的页签
 * - `extra` 槽在 tablist **之外**（同一 flex 行的兄弟）——绝不放任何 `role="tab"` 内部，
 *   否则其中的弹层触发器会被 tab 的焦点抢夺链路当场关掉（dropdown-menu 记过这条）
 * - `keepMounted` 面板首次激活后常驻；隐藏一律用 `display:none`，**不用 `hidden` 属性**——
 *   组件自身的 `display:flex` 会压过 UA 的 `[hidden]` 样式，藏不住（uiarc 面板踩过：只加
 *   `pointer-events:none` 同样藏不住）。**未激活的面板也渲染外壳**（只是空的 + `display:none`，
 *   内容一个字都不挂），好让每个页签的 `aria-controls` 都有落点
 */

import {
    Children,
    createContext,
    isValidElement,
    useCallback,
    useContext,
    useEffect,
    useId,
    useMemo,
    useRef,
    useState,
    type CSSProperties,
    type KeyboardEvent,
    type MouseEvent,
    type PointerEvent,
    type ReactNode,
} from 'react'
import styled from '@emotion/styled'
import { ChevronLeft, ChevronRight, X } from 'lucide-react'
import { IconButton } from './IconButton'
import { LayoutGroup, motion, useReducedMotion, type Transition } from 'motion/react'
import { spring } from '@/ui/base/motion/presets'
import { nextFocusAfterClose, resolveTabNavKey } from './tabStripNavigation'
import { DropdownMenu, type DropdownMenuAnchor, type DropdownItem } from './dropdown-menu/DropdownMenu'
import { useLongPress } from '@/core/data/hooks/useLongPress'

/** 两端渐隐的宽度（与 Viewport 的 mask 同源） */
const EDGE_FADE_WIDTH = 35
/** 起拖阈值（px）：没超过它就还是「点」，超过才算拖——否则手抖一下就把点击吃了 */
const DRAG_THRESHOLD = 4

/** 长按呼出页签菜单的位移容差（px）：手指按住时难免微抖，没超过不算「在滑」。
 *  与原生触摸的滑移阈值同量级——手指滑到能让页签条滚起来时，必然已经超过它 */
const LONG_PRESS_SLOP = 8

/** 轨道与行右端槽位（extra）之间的呼吸间距。`fill` 时轨道吃满余量，但**不吃这道缝**——
 *  贴住「+」会显得是同一个控件（检查器页签条上试过），留一点才好读成「轨道到头了，右边是动作」 */
const TRACK_TO_EXTRA_GAP = 8

const Row = styled.div`
    display: flex;
    align-items: center;
    gap: ${TRACK_TO_EXTRA_GAP}px;
    /* 页签条是「头」，永远不参与压缩——空间不够时该让页签条内部滚，不该把它挤没 */
    flex: none;
    min-width: 0;
`

const TAB_HEIGHT = 28

/* 页签条外壳（uiarc .listShell）：常规页签保留轨道；短分段组只隐藏轨道、不改尺寸。 */
const Shell = styled.div<{ $fill: boolean; $segmented: boolean }>`
    position: relative;
    display: inline-flex;
    /* 缺省按内容宽（气泡等内联场景：控件多大就是多大）；$fill 时吃满所在行的余量，
       页签仍按自然宽左对齐，右侧那段由轨道底色填着（检查器页签条要的观感） */
    flex: ${(p) => (p.$fill ? '1 1 auto' : '0 1 auto')};
    max-width: 100%;
    min-width: 0;
    align-items: center;
    /* 圈住层级：选中块的 z-index:-1 只沉到轨道之下，不会穿到父级背景之后 */
    isolation: isolate;
    border: 1px solid ${(p) => (p.$segmented ? 'transparent' : 'var(--mobi-hairline)')};
    border-radius: var(--radius-control);
    background: ${(p) => (p.$segmented ? 'transparent' : 'var(--mobi-hover)')};
`

/* 滚动视口（uiarc .viewport）：滚的是它，外壳那道描边不跟着动 */
const Viewport = styled.div`
    min-width: 0;
    overflow-x: auto;
    overflow-y: hidden;
    border-radius: inherit;
    scrollbar-width: none;
    /* 页签条是 chrome，没有可选的文字；同时免掉拖拽滚动时选中一片标签 */
    user-select: none;
    &::-webkit-scrollbar {
        display: none;
    }
    /* 拖拽进行中给个抓手光标——只在真拖动时出现，平时不抢页签该有的手型 */
    &[data-dragging='true'] {
        cursor: grabbing;
    }

    /* 滚到某端之外还有内容时，该端渐隐（暗示还有页签）。emotion 不能跨组件插值当选择器
       （需 @emotion/babel-plugin 注入 target，本项目没装），故用父级属性选择器反向命中。
       -webkit- 前缀给 iOS PWA（WebKit 上 unprefixed 的 mask-image 从 15.4 起才有） */
    [data-left='true'] > & {
        -webkit-mask-image: linear-gradient(to right, transparent, black ${EDGE_FADE_WIDTH}px, black);
        mask-image: linear-gradient(to right, transparent, black ${EDGE_FADE_WIDTH}px, black);
    }
    [data-right='true'] > & {
        -webkit-mask-image: linear-gradient(to right, black, black calc(100% - ${EDGE_FADE_WIDTH}px), transparent);
        mask-image: linear-gradient(to right, black, black calc(100% - ${EDGE_FADE_WIDTH}px), transparent);
    }
    [data-left='true'][data-right='true'] > & {
        -webkit-mask-image: linear-gradient(
            to right,
            transparent,
            black ${EDGE_FADE_WIDTH}px,
            black calc(100% - ${EDGE_FADE_WIDTH}px),
            transparent
        );
        mask-image: linear-gradient(
            to right,
            transparent,
            black ${EDGE_FADE_WIDTH}px,
            black calc(100% - ${EDGE_FADE_WIDTH}px),
            transparent
        );
    }
`

/* 滚动按钮占渐隐区，不进入布局；显隐不改变滚动范围。 */
const ScrollButton = styled(IconButton)<{ $side: 'left' | 'right' }>`
    position: absolute;
    top: 50%;
    ${(p) => p.$side}: 2px;
    transform: translateY(-50%);
    z-index: 1;
    /* 键盘滚到端点时暂留控件和焦点，离开后才消隐；不能把焦点退回 body。 */
    &[aria-disabled='true'] {
        cursor: default;
    }
    &[aria-disabled='true']:not(:focus) {
        visibility: hidden;
    }
`

/* 页签列表（uiarc .list）：width:max-content —— 内容多宽就多宽，外壳负责裁切与滚动 */
const TabList = styled.div`
    display: inline-flex;
    width: max-content;
    align-items: center;
    gap: 2px;
    padding: 2px;
`

const TabDiv = styled.div<{ $selected: boolean; $disabled: boolean; $segmented: boolean; $menuOpen: boolean }>`
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    /* 不收缩：空间不够时由视口滚动解决，页签本身永远是可读的自然宽度 */
    flex: 0 0 auto;
    min-width: 5.5rem;
    min-height: ${TAB_HEIGHT}px;
    padding: 0 12px;
    border: 0;
    /* 与外框同心的内层档位（外框 control，内层收一档即 control-sm） */
    border-radius: var(--radius-control-sm);
    background: transparent;
    color: var(--mobi-ink-secondary);
    font-size: 14px;
    font-weight: 500;
    line-height: 1.4;
    white-space: nowrap;
    cursor: pointer;
    user-select: none;
    -webkit-tap-highlight-color: transparent;
    transition: color var(--mobi-duration-fast) var(--mobi-ease-out);

    /* hover / 按下只改文字色（uiarc 的做法）：底色留给选中块，避免和滑移的块打架 */
    @media (hover: hover) and (pointer: fine) {
        &:hover {
            color: var(--mobi-ink);
        }
    }
    &:active {
        color: var(--mobi-ink);
    }

    &:focus-visible {
        outline: 2px solid var(--mobi-primary);
        outline-offset: 1px;
    }

    @media (prefers-reduced-motion: reduce) {
        transition: none;
    }

    /* 选中：文字用最深一档墨。mobi 的强调色是**中性墨族**（primary 在暗档就等于 ink，
       在亮档还比 ink 浅一档——见 tokens.ts），所以「强调」在这里的正确表达是最重的墨，
       而不是某个色相；块的存在感交给下面那块滑移的面。 */
    ${(p) => p.$selected && `color: var(--mobi-ink);`}

    /* 页签菜单开着（触屏长按呼出）：其余内容被压暗层盖住，本页签在层上的「洞」里保持明亮。
       非选中页签平时是「轨道上的裸文字」，洞会连轨道一起露出来——给它与选中块同一副浮起面。
       阴影描边而非 border：多出 1px 边框会把这个页签挤宽、带得整条页签条抖一下 */
    ${(p) => p.$menuOpen && !p.$selected && `
        color: var(--mobi-ink);
        background: var(--mobi-elevated);
        box-shadow: inset 0 0 0 1px var(--mobi-hairline), var(--shadow-resting);
    `}

    ${(p) => p.$segmented && `
        /* 不改分段宽高；直接换底色并收展轮廓，不让滑块掠过其它段。 */
        --tab-round-end: ${TAB_HEIGHT / 2}px;
        background: var(--mobi-hover);
        border-radius: var(--radius-icon);
        transition: border-radius var(--mobi-duration-fast) var(--mobi-ease-out);

        &:first-child {
            border-start-start-radius: var(--tab-round-end);
            border-end-start-radius: var(--tab-round-end);
        }
        &:last-child {
            border-start-end-radius: var(--tab-round-end);
            border-end-end-radius: var(--tab-round-end);
        }
        &:focus-visible {
            outline-offset: -3px;
        }
        &[aria-selected='true'] {
            border-radius: var(--tab-round-end);
            background: var(--primary);
            color: var(--primary-foreground);
            outline-color: var(--primary-foreground);
        }
        @media (forced-colors: active) {
            /* 底色会被系统统一覆盖；选中描边独立于内侧焦点环，失焦仍可辨认。 */
            &[aria-selected='true']::after {
                content: '';
                position: absolute;
                inset: 0;
                border: 2px solid Highlight;
                border-radius: inherit;
                pointer-events: none;
            }
            &:focus-visible {
                outline-color: CanvasText;
            }
        }
        @media (prefers-reduced-motion: reduce) {
            transition: none;
        }
    `}

    ${(p) =>
        p.$disabled &&
        `
        cursor: not-allowed;
        opacity: 0.5;
    `}

    /* 关闭 ×：**常驻**，不藏到 hover 里（触屏没有 hover；指针用户也得先把每条页签划一遍
       才知道能关）。淡一档的墨色跟标签拉开层级，指针/键盘落到它身上才提回最重的墨。
       始终占位，切换可见性不会让布局抖 */
    & [data-tab-close] {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex: none;
        width: 16px;
        height: 16px;
        padding: 0;
        margin-inline-start: 2px;
        border: none;
        border-radius: var(--radius-square);
        background: transparent;
        /* 未选中页签文字是 ink-secondary，× 再淡一档（tertiary）才拉得开层级；
           选中页签文字是 ink，× 自然比它淡，无需另设 */
        color: var(--mobi-ink-tertiary);
        cursor: pointer;
        transition: color var(--mobi-duration-fast) ease;

        &:hover {
            background: var(--mobi-pressed);
            color: var(--mobi-ink);
        }

        &:focus-visible {
            color: var(--mobi-ink);
            outline: 2px solid var(--mobi-primary);
            outline-offset: 1px;
        }

        @media (prefers-reduced-motion: reduce) {
            transition: none;
        }
    }
`

/* 选中块（uiarc .selection）：垫在文字之下的一块浮起面，靠 motion 共享布局在页签间滑移 */
const Selection = styled(motion.span)`
    position: absolute;
    z-index: -1;
    inset: 0;
    border: 1px solid var(--mobi-hairline);
    border-radius: inherit;
    background: var(--mobi-elevated);
    box-shadow: var(--shadow-resting);
    will-change: transform;
`

const TabLabel = styled.span`
    position: relative;
    z-index: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
`

const PanelDiv = styled.div`
    min-width: 0;
`

interface TabStripContextValue {
    value: string
    setValue: (value: string) => void
    baseId: string
}

interface TabStripListContextValue {
    segmented: boolean
    listRef: React.RefObject<HTMLDivElement | null>
    viewportRef: React.RefObject<HTMLDivElement | null>
    /** 关闭前登记：关活动 tab 才需要挪焦点，且此刻被关的 tab 还在 DOM 里（可就地算下标） */
    notifyClosed: (value: string, wasSelected: boolean) => void
    /** 页签自己把自己关掉后焦点无处可回（如从它的菜单里选「关闭」）：落到当前选中的页签上，没有页签就不动 */
    focusSelected: () => void
}

const TabStripContext = createContext<TabStripContextValue | null>(null)
const TabStripListContext = createContext<TabStripListContextValue | null>(null)

function useTabStripContext(component: string): TabStripContextValue {
    const ctx = useContext(TabStripContext)
    if (!ctx) throw new Error(`${component} 必须放在 <TabStrip> 内`)
    return ctx
}

function useTabStripListContext(component: string): TabStripListContextValue {
    const ctx = useContext(TabStripListContext)
    if (!ctx) throw new Error(`${component} 必须放在 <TabStripList> 内`)
    return ctx
}

export interface TabStripProps {
    value: string
    onValueChange: (value: string) => void
    children: ReactNode
    style?: CSSProperties
}

/** 根：只提供受控上下文（布局由消费方给——检查器要撑满高度、气泡内是内联块，诉求不同） */
export function TabStrip({ value, onValueChange, children, style }: TabStripProps) {
    // useId 的产物含 `:`、`«` 一类字符（各 React 版本不同），拼进 id 前先收成标识符安全集
    const baseId = useId().replace(/[^a-zA-Z0-9]/g, '')
    const ctx = useMemo<TabStripContextValue>(() => ({ value, setValue: onValueChange, baseId }), [value, onValueChange, baseId])
    return (
        <TabStripContext.Provider value={ctx}>
            {/* LayoutGroup 按实例隔离：选中块只在同一条页签条内滑移，不会从另一组页签"飞"过来 */}
            <LayoutGroup id={baseId}>
                <div style={style}>{children}</div>
            </LayoutGroup>
        </TabStripContext.Provider>
    )
}

export interface TabStripListProps {
    /** tablist 的无障碍名称（读屏进入页签条时朗读） */
    ariaLabel: string
    /** 行右端槽位（新建 / 收起一类操作）；**不是** tab 的一部分，不会被 tab 的键盘与焦点链路牵动 */
    extra?: ReactNode
    /** 外壳吃满行内余量（页签仍自然宽、左对齐，右段由轨道底色填着），检查器页签条用；
     *  缺省按内容宽（内联场景：控件多大就多大）。两种形态与右端槽位之间都留 `TRACK_TO_EXTRA_GAP` */
    fill?: boolean
    /** 可选的两端滚动按钮与文字；不传时沿用原有拖动和渐隐提示。 */
    overflowLabels?: { left: string; right: string }
    /** 已有端点循环契约的消费方可保留；默认方向键到边缘就停。 */
    wrapNavigation?: boolean
    children: ReactNode
    /** 外层行（页签条整条）的样式：内边距、安全区一类归这里 */
    style?: CSSProperties
}

function isShortSegmentedGroup(children: ReactNode): boolean {
    const tabs = Children.toArray(children)
    // 在列表接缝读 React props，不观察 DOM、不按 label 文案或消费方的 class 猜用途。
    return tabs.length >= 2 && tabs.length <= 3 && tabs.every(tab =>
        isValidElement<TabStripTabProps>(tab) && tab.type === TabStripTab && tab.props.panelless && !tab.props.onClose,
    )
}

export function TabStripList({ ariaLabel, extra, fill = false, overflowLabels, wrapNavigation, children, style }: TabStripListProps) {
    const { value: selectedValue, setValue } = useTabStripContext('TabStripList')
    const listRef = useRef<HTMLDivElement | null>(null)
    const viewportRef = useRef<HTMLDivElement | null>(null)
    const pendingCloseRef = useRef<{ closedValue: string; closedIndex: number } | null>(null)
    const reduced = useReducedMotion() ?? false
    const edges = useStripScroll(viewportRef, listRef, selectedValue, reduced)
    const segmented = isShortSegmentedGroup(children)

    const listCtx = useMemo<TabStripListContextValue>(
        () => ({
            segmented,
            listRef,
            viewportRef,
            notifyClosed(value, wasSelected) {
                // 非活动 tab 关闭：焦点与选中都不动（契约）
                if (!wasSelected) return
                const index = collectTabs(listRef.current).findIndex((t) => t.value === value)
                if (index >= 0) pendingCloseRef.current = { closedValue: value, closedIndex: index }
            },
            focusSelected() {
                collectTabs(listRef.current).find((t) => t.el.getAttribute('aria-selected') === 'true')?.el.focus()
            },
        }),
        [segmented],
    )

    // 关活动 tab 后的焦点落点：等消费方换完选中的那一帧再定——
    // 首选它选中的 tab，消费方没换（value 指向已删的 tab）时按「顶上来的那一项」兜底。
    // 先认一下「关没关成」：消费方可能拦下这次关闭（未保存文件的确认框），那被关的 tab 还在，
    // 此时待办就地作废——否则下一次渲染会冷不丁把焦点从用户手上抢到页签上
    useEffect(() => {
        const pending = pendingCloseRef.current
        if (!pending) return
        pendingCloseRef.current = null
        const tabs = collectTabs(listRef.current)
        if (tabs.some((t) => t.value === pending.closedValue)) return
        const target = tabs.find((t) => t.value === selectedValue) ?? tabs[nextFocusAfterClose(pending.closedIndex, tabs) ?? -1]
        target?.el.focus()
    })

    /**
     * 拖拽滚动（鼠标 / 触屏笔）。**触摸不在这里**——浏览器原生的横向拖动有惯性和边缘回弹，
     * 还能和页面纵向滚动协商（横向手势归它、纵向手势冒给页面），自己实现只会更差。
     * 鼠标没有「拖内容」这个原生行为，视口又把滚动条藏了，不补就只能 Shift+滚轮。
     */
    const dragRef = useRef<{ pointerId: number; startX: number; startScrollLeft: number } | null>(null)
    // 拖动过就吞掉紧随其后那个 click（否则松手会顺手切页签）。要活到 click 之后，故与 dragRef 分开
    const draggedRef = useRef(false)
    const [dragging, setDragging] = useState(false)

    const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
        // 只认落在视口里的按下。页签菜单的面板 portal 在 body 下，事件却沿 React 树冒泡回这里——
        // 在菜单项上「按住拖动再松手」是选菜单项的手势，不是拖页签条：记下它会点亮拖动态、
        // 把指针抓到视口上，松手那一下 click 就落不到菜单项了
        if (!event.currentTarget.contains(event.target as Node)) return
        draggedRef.current = false
        if (event.pointerType === 'touch' || event.button !== 0) return
        dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startScrollLeft: event.currentTarget.scrollLeft }
    }

    const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
        const drag = dragRef.current
        if (!drag || drag.pointerId !== event.pointerId) return
        // 按键已松开却还在收 move：说明那一下 pointerup 落在视口之外（没超阈值就没抓指针，
        // 收不到）。这条 drag 已经作废，就地清掉——否则下一次「只是划过」会被当成拖动，
        // 页签条自己滚起来还挂着抓手光标
        if (event.buttons === 0) {
            dragRef.current = null
            return
        }
        const delta = event.clientX - drag.startX
        if (!draggedRef.current) {
            if (Math.abs(delta) < DRAG_THRESHOLD) return
            draggedRef.current = true
            setDragging(true)
            // 起拖才抓指针：一上来就抓会把页签的 hover / click 链路整个改道
            event.currentTarget.setPointerCapture?.(event.pointerId)
        }
        event.currentTarget.scrollLeft = drag.startScrollLeft - delta
    }

    const handlePointerEnd = (event: PointerEvent<HTMLDivElement>) => {
        const drag = dragRef.current
        if (!drag || drag.pointerId !== event.pointerId) return
        dragRef.current = null
        if (draggedRef.current) {
            event.currentTarget.releasePointerCapture?.(event.pointerId)
            setDragging(false)
        }
    }

    const scrollTrack = (direction: -1 | 1) => {
        viewportRef.current?.scrollBy?.({ left: direction * 120, behavior: reduced ? 'instant' : 'smooth' })
    }

    const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        const tabs = collectTabs(listRef.current)
        // 焦点在关闭按钮上时算作它所在的那个 tab——否则方向键在这一格失灵
        const current = tabs.findIndex((t) => t.el === document.activeElement || t.el.contains(document.activeElement))
        if (current < 0) return
        const target = resolveTabNavKey(event.key, current, tabs, wrapNavigation)
        if (target === null) return
        event.preventDefault()
        tabs[target].el.focus()
        setValue(tabs[target].value)
    }

    return (
        <Row style={style} data-tab-strip-row="">
            <TabStripListContext.Provider value={listCtx}>
                <Shell data-left={edges.left} data-right={edges.right} $fill={fill} $segmented={segmented}>
                    <Viewport
                        ref={viewportRef}
                        data-dragging={dragging}
                        onPointerDown={handlePointerDown}
                        onPointerMove={handlePointerMove}
                        onPointerUp={handlePointerEnd}
                        onPointerCancel={handlePointerEnd}
                        /* 拖过之后那一下 click 落在某个页签上，捕获阶段就掐掉，别让它切了页签 */
                        onClickCapture={(event) => {
                            if (!draggedRef.current) return
                            draggedRef.current = false
                            event.preventDefault()
                            event.stopPropagation()
                        }}
                        /* 焦点进入页签（键盘 Tab 或方向键落到某个页签）时同样把它带进视口 */
                        onFocusCapture={(event) => {
                            if (event.target instanceof HTMLElement && event.target.getAttribute('role') === 'tab') {
                                revealTab(viewportRef.current, listRef.current, event.target, reduced)
                            }
                        }}
                    >
                        <TabList
                            ref={listRef}
                            role="tablist"
                            aria-orientation="horizontal"
                            aria-label={ariaLabel}
                            data-tab-appearance={segmented ? 'segmented' : undefined}
                            onKeyDown={handleKeyDown}
                        >
                            {children}
                        </TabList>
                    </Viewport>
                    {overflowLabels && (['left', 'right'] as const).map(side => (
                        <ScrollButton
                            key={side}
                            $side={side}
                            type="button"
                            size={28}
                            circle
                            variant="default"
                            aria-label={overflowLabels[side]}
                            aria-disabled={!edges[side] || undefined}
                            tabIndex={edges[side] ? 0 : -1}
                            icon={side === 'left' ? <ChevronLeft size={14} /> : <ChevronRight size={14} />}
                            // 鼠标/触屏只是浏览轨道，不抢页签焦点；键盘仍可 Tab 到按钮。
                            onMouseDown={event => event.preventDefault()}
                            onClick={() => { if (edges[side]) scrollTrack(side === 'left' ? -1 : 1) }}
                        />
                    ))}
                </Shell>
            </TabStripListContext.Provider>
            {/* extra 恒占行的右端，且**不参与压缩**（flex:none）——行有余量时自动外边距把它推到最右，
                余量不足时由 Shell（flex:0 1 auto + min-width:0）先缩、内部横向滚动。
                于是页签可用宽度的上界 = 行宽 − extra 宽，extra 永远不会被页签挤走或压变形
                （行宽等于内容宽时 marginLeft:auto 无效，extra 仍紧跟 Shell，语义不变） */}
            {extra && (
                <div style={{ marginLeft: 'auto', flex: 'none', display: 'flex', alignItems: 'center' }}>
                    {extra}
                </div>
            )}
        </Row>
    )
}

/** 按 UTF-16 码元编码，保留孤立代理项的区别，也不会像 URI 编码那样抛错。 */
function encodeTabValue(value: string): string {
    return value.split('').map(unit => unit.charCodeAt(0).toString(16).padStart(4, '0')).join('')
}

export interface TabStripTabProps {
    value: string
    children: ReactNode
    disabled?: boolean
    /** 给出即渲染关闭 ×；关活动 tab 时焦点由 TabStripList 接管 */
    onClose?: () => void
    /** 关闭按钮的无障碍名称（形如「关闭 终端 1」——光一个 × 读屏读不出来） */
    closeLabel?: string
    /** 无面板页签（纯分段控件：内容恒渲染在页签条外，如 ScopeTabbedSection 的 scope
     *  切换）——省略 aria-controls 而非指向不存在的元素。别为凑 aria-controls 渲染
     *  空壳 TabStripPanel（那只是把悬空引用换成 display:none 的死元素） */
    panelless?: boolean
    /**
     * 页签菜单：给出即启用（右键 / 触屏长按 / 键盘 ContextMenu 键呼出）。菜单说的是「这个页签」，
     * 项由消费方给；三种呼出都不改选中
     */
    menu?: DropdownItem[]
    /** 菜单的无障碍名称（如「终端 1 的页签菜单」）：没有触发器按钮可供读屏念出，名字只能由它给 */
    menuLabel?: string
    className?: string
    style?: CSSProperties
}

/** 页签菜单的一次呼出：锚点 + 形态（触屏长按来的要压暗其余内容、只留本页签明亮） */
interface TabMenuState {
    anchor: DropdownMenuAnchor
    pressAndHold: boolean
}

export function TabStripTab({ value, children, disabled, onClose, closeLabel, panelless, menu, menuLabel, className, style }: TabStripTabProps) {
    const { value: selectedValue, setValue, baseId } = useTabStripContext('TabStripTab')
    const { notifyClosed, segmented, focusSelected } = useTabStripListContext('TabStripTab')
    const selected = selectedValue === value
    const encoded = encodeTabValue(value)
    const reduced = useReducedMotion() ?? false

    const tabRef = useRef<HTMLDivElement | null>(null)
    // 最近一次按在页签上的是不是手指。浏览器在触屏长按时也会派发 contextmenu（还可能抢在计时器前头），
    // 菜单的形态得跟着输入来源走，不能见 contextmenu 就当成鼠标右键
    const touchedRef = useRef(false)
    // 菜单开着时的锚点与形态。收起后不清：离场动画期间 DropdownMenu 还得留着，关完（onClosed）再卸
    const [menuState, setMenuState] = useState<TabMenuState | null>(null)
    const [menuOpen, setMenuOpen] = useState(false)
    const openMenu = useCallback((pressAndHold: boolean, point?: { x: number; y: number }) => {
        const element = tabRef.current
        if (!element) return
        setMenuState({ pressAndHold, anchor: { element, point, onElementGone: focusSelected } })
        setMenuOpen(true)
    }, [focusSelected])
    const longPress = useLongPress(() => openMenu(true), { slop: LONG_PRESS_SLOP })
    const activate = () => {
        if (!disabled) setValue(value)
    }
    const menuHandlers = menu && !disabled ? {
        onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
            touchedRef.current = event.pointerType === 'touch'
        },
        onTouchStart: longPress.onTouchStart,
        onTouchEnd: longPress.onTouchEnd,
        onTouchMove: longPress.onTouchMove,
        onTouchCancel: longPress.onTouchCancel,
        // 松手时浏览器补发的 mousedown 不改焦点：菜单开着时焦点正在菜单里，挪回页签它就关了
        onMouseDown: longPress.onMouseDown,
        onContextMenu: (event: MouseEvent<HTMLDivElement>) => {
            // 只认落在页签自身上的：菜单面板 portal 在 body 下，但事件沿 React 树冒泡到这里
            if (!event.currentTarget.contains(event.target as Node)) return
            // 浏览器自带的右键菜单一律不弹（含触屏长按触发的那个）
            event.preventDefault()
            // 手指：菜单贴页签（长按形态）；鼠标：菜单贴落点
            openMenu(touchedRef.current, touchedRef.current ? undefined : { x: event.clientX, y: event.clientY })
        },
    } : {}
    const menuHeld = menuOpen && !!menuState?.pressAndHold

    return (
        <>
        <TabDiv
            ref={tabRef}
            role="tab"
            id={`${baseId}-tab-${encoded}`}
            aria-selected={selected}
            // 有面板才指；panelless（分段控件）不渲染——见文件头 a11y 契约
            aria-controls={panelless ? undefined : `${baseId}-panel-${encoded}`}
            aria-disabled={disabled || undefined}
            // roving tabindex：整条页签只留一个 Tab 停留点（选中的那个）
            tabIndex={selected ? 0 : -1}
            data-tab-value={value}
            $selected={selected}
            $disabled={!!disabled}
            $segmented={segmented}
            $menuOpen={menuHeld}
            data-menu-open={menuHeld ? '' : undefined}
            aria-haspopup={menu ? 'menu' : undefined}
            className={className}
            style={style}
            // 有菜单时长按会呼出菜单：松手那一下 click 得吞掉，否则顺手把页签切了
            onClick={menu ? longPress.withClickGuard(activate) : activate}
            onKeyDown={(event) => {
                // 键盘呼出菜单：ContextMenu 键（或 Shift+F10），与系统右键菜单同一组按键
                if (menu && !disabled && event.target === event.currentTarget && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
                    event.preventDefault()
                    openMenu(false)
                    return
                }
                // div 没有原生按钮语义（页签里要能放真正的关闭按钮，`<button>` 套 `<button>` 不合法），
                // 故 Enter/Space 自己补；焦点在关闭按钮上时交给它自己处理
                if ((event.key === 'Enter' || event.key === ' ') && event.target === event.currentTarget && !disabled) {
                    event.preventDefault()
                    setValue(value)
                }
            }}
            {...menuHandlers}
        >
            {selected && !segmented && (
                <Selection
                    data-tab-selection=""
                    aria-hidden
                    layoutId="selection"
                    /* uiarc 同款做法：reduced-motion 下不是不渲染，而是把时长归零（动效降级而非结构分叉）。
                       弹簧用全局预设 spring.ui（DESIGN.md 的口径：组件不许自带第二套缓动语言） */
                    transition={reduced ? { duration: 0 } : (spring.ui as Transition)}
                />
            )}
            <TabLabel>{children}</TabLabel>
            {onClose && (
                <button
                    type="button"
                    data-tab-close=""
                    aria-label={closeLabel}
                    onClick={(event) => {
                        // 不让点击冒泡成一次选中切换（关非活动 tab 时选中必须原地不动）
                        event.stopPropagation()
                        notifyClosed(value, selected)
                        onClose()
                    }}
                >
                    <X size={12} />
                </button>
            )}
        </TabDiv>
        {menu && menuState && (
            <TabContextMenu
                state={menuState}
                open={menuOpen}
                items={menu}
                label={menuLabel}
                onClose={() => setMenuOpen(false)}
                onClosed={() => setMenuState(null)}
            />
        )}
        </>
    )
}

/**
 * 页签菜单本体：TabDiv 的兄弟节点——不落进 `role="tab"`（文件头「extra 槽」那条的同一个原因），
 * 面板照常 portal 到 body。首次呼出才挂载，离场动画走完（onClosed）即卸载。
 */
function TabContextMenu({ state, open, items, label, onClose, onClosed }: {
    state: TabMenuState
    open: boolean
    items: DropdownItem[]
    label?: string
    onClose: () => void
    onClosed: () => void
}) {
    return (
        <DropdownMenu
            anchor={state.anchor}
            label={label}
            items={items}
            // 贴页签：从页签下方、与页签左缘对齐处弹出（空间不够由菜单自己翻转 / 贴边）
            side="bottom"
            align="start"
            open={open}
            onOpenChange={(next) => { if (!next) onClose() }}
            onClosed={onClosed}
            pressAndHold={state.pressAndHold}
            // 菜单开着、焦点在菜单里时再按呼出键：菜单已经有了，不漏给浏览器——
            // 漏出去会在它上面再盖一层浏览器自带的右键菜单（与页签自身的呼出键处理对称）
            onPanelKeyDown={(event) => {
                if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) event.preventDefault()
            }}
        />
    )
}

export interface TabStripPanelProps {
    value: string
    children: ReactNode
    /** 首次激活后常驻（切走只隐藏不卸载）；缺省按普通页签——切走即卸载 */
    keepMounted?: boolean
    className?: string
    style?: CSSProperties
}

export function TabStripPanel({ value, children, keepMounted, className, style }: TabStripPanelProps) {
    const { value: selectedValue, baseId } = useTabStripContext('TabStripPanel')
    const selected = selectedValue === value
    // 「首次激活即常驻」这份记忆只服务 keepMounted（React 官方的 render 期调整 state 写法：
    // 同值短路，不额外渲染）。非 keepMounted 的面板即选即挂、切走即卸，没人读它，不写
    const [everSelected, setEverSelected] = useState(selected)
    if (keepMounted && selected && !everSelected) setEverSelected(true)
    // 内容挂不挂载（keepMounted）与外壳显不显示（只看选没选中）是两件事，别混成一个判断
    const mounted = selected || (keepMounted && everSelected)

    const encoded = encodeTabValue(value)
    return (
        <PanelDiv
            role="tabpanel"
            id={`${baseId}-panel-${encoded}`}
            aria-labelledby={`${baseId}-tab-${encoded}`}
            tabIndex={0}
            className={className}
            // 未激活的面板**照样渲染外壳**（内容不挂载，外壳 display:none）：页签的 aria-controls
            // 恒指向真实存在的元素，读屏不会拿到悬空引用（懒挂载面板的常见破绽）。
            // 隐藏走 display:none（即从无障碍树移除），不用 hidden 属性——见文件头注释
            style={selected ? style : { ...style, display: 'none' }}
        >
            {mounted ? children : null}
        </PanelDiv>
    )
}

interface TabEntry {
    el: HTMLElement
    value: string
    disabled: boolean
}

/** 把容器里的 tab 摊成数组——顺序即 DOM 顺序（渲染顺序的权威），不另建注册表 */
function collectTabs(container: HTMLElement | null): TabEntry[] {
    if (!container) return []
    return Array.from(container.querySelectorAll<HTMLElement>('[role="tab"]')).map((el) => ({
        el,
        value: el.dataset.tabValue ?? '',
        disabled: el.getAttribute('aria-disabled') === 'true',
    }))
}

/**
 * 把某页签滚进视口（uiarc `reveal`）：只在**渐隐区之外**判可见——两端那 35px 是留给
 * 「还有内容」的暗示，落进去的页签会被蒙上一层淡出，选中的那个尤其不能。
 * `scrollBy` 在 jsdom 里不存在，故可选调用（浏览器里才有实际行为）。
 * 返回它是否已经落定（本来就在可视区内 = 无位移可做）；滚到尽头时该端不再渐隐（`data-right` 为假），
 * 所以「在尽头」也算落定。
 *
 * 手算而不用 `scroll-padding-inline` + `scrollIntoView`：后者会把**祖先滚动容器**一并滚
 * （气泡里的页签条切页签会顺手把聊天滚一下），这里只需要动视口自己。
 */

/**
 * 视口还能往右滚多少——按页签列表的**排版盒**算，不看 `scrollWidth`。
 * 滚动溢出区会把后代身上的 transform 一并算进去，而选中块换位置时是带着位移在飞的（FLIP）：
 * 关掉选中项左边的页签，它从老位置飞到新位置，那一瞬间 `scrollWidth` 被撑大一截。按撑大的值判
 * 「右边还有内容」，右端渐隐会闪一下，带进视口的揭示还会把末尾页签往外滚一圈再被弹回
 * （页签菜单关掉页签后焦点回到选中项，带进视口正好撞在这段飞行里）。页签条多宽只由页签的排版决定。
 */
function scrollRange(viewport: HTMLDivElement, list: HTMLElement | null): number {
    if (!list) return 0
    // offsetWidth / clientWidth 都是排版度量（取整、不带 transform）：弹层缩放入场期间祖先带着 scale，矩形会跟着缩
    return Math.max(0, list.offsetWidth - viewport.clientWidth)
}
function revealTab(viewport: HTMLDivElement | null, list: HTMLElement | null, tab: HTMLElement | undefined, reduced: boolean): boolean {
    if (!viewport || !tab) return true
    const frame = viewport.getBoundingClientRect()
    const item = tab.getBoundingClientRect()
    const max = scrollRange(viewport, list)
    const left = frame.left + (viewport.scrollLeft > 1 ? EDGE_FADE_WIDTH : 0)
    const right = frame.right - (viewport.scrollLeft < max - 1 ? EDGE_FADE_WIDTH : 0)
    const delta = item.left < left ? item.left - left : item.right > right ? item.right - right : 0
    if (!delta) return true
    // 已到尽头还够不着（末尾页签比可视区还长的那几 px）——无处可滚了
    if ((delta < 0 && viewport.scrollLeft <= 1) || (delta > 0 && viewport.scrollLeft >= max - 1)) return true
    viewport.scrollBy?.({ left: delta, behavior: reduced ? 'instant' : 'smooth' })
    return false
}

/** 视口两端之外还有内容（决定该端是否渐隐） */
interface ScrollEdges {
    left: boolean
    right: boolean
}

const NO_EDGES: ScrollEdges = { left: false, right: false }

/**
 * 视口两端的可滚状态（决定两端渐隐的显隐）+「把选中项带进视口」。
 * ResizeObserver 在 jsdom 里不存在——守卫后使用，测试环境下恒为「两端不渐隐」，不影响其它断言。
 *
 * 下面两个 effect 刻意分开：**订阅**（ResizeObserver / scroll 监听）只装一次，
 * 与「选中了哪个」无关；选中变化只翻一下待办标记再量一次。
 *
 * 揭示（reveal）**不能只算一次**：新建页签那一帧它的宽度往往还没定稿（先按占位标题摆一道，
 * 再换成真标题），此刻量出的可达滚动范围偏小，滚动就此停在「新页签仍被右侧挡住」的位置不动了
 * （2026-10-13 实测：选中项右缘超出视口 48px 定格）。于是把「带进视口」当成一项**待办的布局义务**：
 * 选中变化时挂起，此后每次尺寸变化复核一遍，直到它真的落在视口里（或已在尽头）才算完。
 * 滚动事件只更新两端状态、绝不触发滚动本身，避免互相打架。
 */
function useStripScroll(
    viewportRef: React.RefObject<HTMLDivElement | null>,
    listRef: React.RefObject<HTMLDivElement | null>,
    selectedValue: string,
    reduced: boolean,
): ScrollEdges {
    const [edges, setEdges] = useState<ScrollEdges>(NO_EDGES)
    const revealPendingRef = useRef(false)
    // 订阅 effect 不随选中重建，故当前选中值经 ref 传进去（`measure` 读它比读 DOM 的 aria-selected 直接）
    const selectedRef = useRef(selectedValue)
    const measureRef = useRef<() => void>(() => {})

    useEffect(() => {
        const scroll = viewportRef.current
        const container = listRef.current
        if (!scroll || !container) return

        const syncEdges = () => {
            const max = scrollRange(scroll, container)
            const next: ScrollEdges = {
                // 1px 容差吸收亚像素
                left: scroll.scrollLeft > 1,
                right: scroll.scrollLeft < max - 1,
            }
            setEdges((prev) => (prev.left === next.left && prev.right === next.right ? prev : next))
        }
        const measure = () => {
            syncEdges()
            if (!revealPendingRef.current) return
            const selected = collectTabs(container).find((t) => t.value === selectedRef.current)
            if (revealTab(scroll, container, selected?.el, reduced)) revealPendingRef.current = false
        }
        measureRef.current = measure

        const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
        observer?.observe(scroll)
        observer?.observe(container)
        scroll.addEventListener('scroll', syncEdges, { passive: true })
        measure()
        return () => {
            observer?.disconnect()
            scroll.removeEventListener('scroll', syncEdges)
            measureRef.current = () => {}
        }
    }, [reduced, viewportRef, listRef])

    // 选中变化：登记待办，立刻量一次（宽度没定稿的部分留给上面的 ResizeObserver 复核）
    useEffect(() => {
        selectedRef.current = selectedValue
        revealPendingRef.current = true
        measureRef.current()
    }, [selectedValue])

    return edges
}
