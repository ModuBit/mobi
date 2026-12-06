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

// uiarc resizable-panels（registry 快照，tracked）。完整账本见 packages/web/registry.json，摘要：
// ① Apache 版权头  ② motion-tokens 单源接线  ③ 命令式句柄（collapse / restore；restore 无记忆宽时回落默认份额而非最小宽度）
// ④ 实时回调（onPreviewCollapseChange / onCollapsedChange / onResizeCommit）与自定义 onReset
// ⑤ restoreTab 开关、dividerVisibility="interactive" / "subtle" 两档握把短线分隔线、分栏组属性 handleHitArea（命中区偏置归各组根节点）、
//    面板级 hidden（连带隐藏相邻分隔线并移出无障碍树）
// ⑥ anchor 覆写与动画期锁宽裁剪（--panel-lock-width）；移除对 container-type/cqw 的依赖
// ⑦ pinWidth CSS 钉宽（静止由 CSS 恒定目标宽，让位不覆盖目标宽；恢复回到目标宽；aria 读数以屏幕为准）
// ⑧ 交互收尾鲁棒性：捕获失败/丢失按取消收尾、glide 与卸载统一停在途弹簧、新交互接管让位旧锁宽、onReset 预留邻居下限并上报意图宽
// ⑨ 双可收起分栏：命令式 collapse 遇对侧已收起时换边占满（对侧按占满宽上锁、不记恢复宽）、记忆宽只在两栏都展开时记录、
//    onReset 入参带分栏组可用宽、挂载即收起面板的初始份额按比例让给展开面板
// ⑩ 面板开合弹簧改用项目全局预设的「面板开合」默认档（spring.ui），拖拽追赶与追赶途中的松手落定用它的跟手形态
//    （spring.uiFollow，保留速度；追赶期间目标没变就不重启在途弹簧）——上游 smooth 档尾巴长、用户嫌拖沓；
//    方向键单步（snappy）与恢复小标签进出场仍用 motionTokens
// ⑪ 自记目标宽度（pinWidth="auto"）：面板首次以展开态落定时的像素宽即目标宽，之后只在用户显式调宽落定时更新；
//    单栏占满时不钉（占满的那栏照常占满整组）；恢复落点统一一处判定（本栏目标宽 → 对栏目标宽 → 回落值）
"use client";

import { Children, Fragment, isValidElement, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, ReactElement, ReactNode, Ref } from "react";
import { AnimatePresence, animate, motion, motionValue, useReducedMotion, useTransform } from "motion/react";
import type { AnimationPlaybackControls, MotionValue, TargetAndTransition, Transition } from "motion/react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { motionTokens } from "@/ui/base/motion/motionTokens";
import { spring } from "@/ui/base/motion/presets";
import styles from "./resizable-panels.module.css";

/** 命令式控制句柄：供外部按钮驱动非受控分栏 */
export interface ResizablePanelsHandle {
  /** 收起指定面板（须声明 collapsible）；已收起时幂等跳过 */
  collapse: (index: number) => void;
  /**
   * 展开指定面板；未传宽度时的落点依次取：面板的目标宽度（pinWidth）→ 对栏的目标宽度（对栏保持它的宽度、本栏吃剩余）、
   * 组件内部记忆宽（两栏都展开的最后一次布局里它的宽度）、默认份额折算宽
   */
  restore: (index: number, targetWidthPx?: number) => void;
}

/** One pane of a `ResizablePanels` group. It only carries configuration; the group renders it. */
export interface ResizablePanelProps {
  /** Stable id, also used by the dividers' `aria-controls`. */
  id: string;
  /** Names the pane for its divider, for example "Folders". */
  label: string;
  /** Starting share of the group. Shares are relative, so they need not add up to 100. */
  defaultSize: number;
  /** Width in px where the pane starts to resist. Its content never reflows below it; it clips and fades instead. */
  minSize?: number;
  maxSize?: number;
  /** Dragging well past the minimum, or flicking toward the edge, snaps the pane closed. Its divider then shows a restore tab. */
  collapsible?: boolean;
  defaultCollapsed?: boolean;
  /** 内容裁剪锚点；默认保留上游（首栏 end、其余 start），传 "start" 可实现收起/展开时贴左不动裁剪 */
  anchor?: "start" | "end";
  /**
   * 目标像素宽。分栏静止且面板展开时恒为此宽：窗口缩放由其余面板吸收，放不下时让位、拉宽后自动恢复
   * （让位不覆盖该值）。恢复类操作（按钮展开、键盘走出收起态、从收起态拖回）都回到该宽度。
   * - 数字：调用方持有目标宽度，只有用户显式调宽时才由调用方经 onResizeCommit 更新；
   * - "auto"：由组件自记——面板第一次以展开态落定时的屏幕像素宽即目标宽度（面板收起、宽为 0、动画在途、
   *   同组其余面板都已收起或隐藏时不记），之后只在用户显式调宽落定时更新（拖拽落定、键盘调节、双击复位）；
   *   容器缩放、让位、收起、展开恢复、换边占满都不改它。
   * 同组其余面板都已收起或隐藏（单栏占满）时目标宽度不生效：剩下的一栏照常占满整组，对栏重新展开后恢复。
   */
  pinWidth?: number | "auto";
  /** 隐藏该面板及与其相邻的分隔线（保持 DOM 挂载不断开子树状态，同时退出无障碍树、不计入钉宽让位保留空间） */
  hidden?: boolean;
  className?: string;
  children?: ReactNode;
}

/**
 * A horizontal split view whose panes people resize by dragging the dividers between them, the way a mail or code editor window works.
 * Use it when people need to trade space between side-by-side content for the task at hand. Dividers follow the pointer 1:1, resist past
 * a pane's limits, and snap collapsible panes closed. Each divider is a focusable separator: arrows resize, Home and End jump to the limits,
 * Enter hides or restores a collapsible pane, and a double-click resets the layout. The group needs a definite height.
 */
export interface ResizablePanelsProps {
  /** 命令式控制句柄（React 19 ref prop） */
  ref?: Ref<ResizablePanelsHandle>;
  /** Names the group for assistive technology. */
  label?: string;
  /** `ResizablePanel` elements, in order. The set of panes should stay the same for the life of the group. */
  children: ReactNode;
  /** Called with each pane's share in percent after a resize settles. */
  onLayoutChange?: (sizes: number[]) => void;
  /** 拖拽越过/退出收起线瞬间触发的预览收起数组（仅在值变化时调用） */
  onPreviewCollapseChange?: (collapsed: boolean[]) => void;
  /** 交互落定进入或退出收起态时立刻触发（不等弹簧动画 settle） */
  onCollapsedChange?: (collapsed: boolean[]) => void;
  /** 用户显式调宽落定（拖拽展开态 / 键盘调宽 / 双击重置）时报告目标像素宽 */
  onResizeCommit?: (sizesPx: number[]) => void;
  /**
   * 双击分隔线时的自定义像素重置目标；入参是分栏组当前的可用宽度（各面板宽之和），供按容器宽换算；
   * 返回 `(number | null)[]` 按像素重置（null 由相邻面板吸收剩余宽）
   */
  onReset?: (available: number) => (number | null)[] | void;
  /** 收起后是否展示恢复小标签并开启左缘点击/键盘恢复，默认 true 保留上游行为 */
  restoreTab?: boolean;
  /**
   * 展开态分隔线可见策略："always" 恒显 1px 线、悬停整条高亮（上游默认）；"interactive" 平时透明、仅 hover/拖拽/聚焦显现握把与短线；
   * "subtle" 平时恒显 1px 细线，交互态同 interactive——只出握把与短线、线本体不变色（两栏自身没有分界、需要一条常驻细线时用）
   */
  dividerVisibility?: DividerVisibility;
  /**
   * 分隔线抓手的左右命中宽度（px），默认各 6。写到分栏组自己的根节点上、只作用于本组——
   * 嵌套在面板里的其他分栏各用各的值，不会被外层的偏置带走
   */
  handleHitArea?: { before: number; after: number };
  className?: string;
}

type Mode = "open" | "before" | "after";
/** 展开态分隔线可见策略，取值语义见 ResizablePanelsProps.dividerVisibility */
type DividerVisibility = "always" | "interactive" | "subtle";
/** Chase：一次在途追赶——目标宽（左面板 px）与它启动的那对弹簧；没有在途追赶为 null */
type Chase = { size: number; controls: AnimationPlaybackControls[] };
type Drag = { handle: number; pointer: number; startX: number; a0: number; b0: number; pair: number; lo: number; hi: number; mode: Mode; startMode: Mode; moved: boolean; catching: boolean; chase: Chase | null; samples: [number, number][] };

const DEFAULT_MIN = 80;
/** 分隔线抓手的默认命中宽度：左右各 6px（与上游 13px 居中抓手一致） */
const DEFAULT_HIT_AREA = { before: 6, after: 6 };
/** How far in px a pane can be pulled past a limit before it stops giving. */
const STRETCH = 44;
/** Keyboard steps in px; Shift takes the larger one. */
const STEP = 16, BIG_STEP = 64;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
/** Past a limit every pixel costs more, like pulling against elastic. */
const rubber = (overshoot: number) => overshoot * STRETCH * .55 / (STRETCH + .55 * overshoot);
const band = (value: number, lo: number, hi: number) => value < lo ? lo - rubber(lo - value) : value > hi ? hi + rubber(value - hi) : value;
/** A collapsible pane snaps closed once the pointer is this far below its minimum. */
const collapseAt = (min: number) => min - Math.max(min * .5, 40);
/** Short momentum projection, used only to decide whether a flick collapses or restores a pane. */
const project = (velocity: number, rate = .99) => velocity / 1000 * rate / (1 - rate);
const toShares = (values: number[]) => { const total = values.reduce((sum, value) => sum + value, 0) || 1; return values.map(value => value / total * 100); };
const sameBoolArray = (a: boolean[], b: boolean[]) => a.length === b.length && a.every((v, i) => v === b[i]);
const sameShares = (a: number[], b: number[]) => a.length === b.length && a.every((value, index) => Math.abs(value - b[index]!) < .01);
/** 分隔线位置 ↔ 该侧面板宽：after 侧是两栏总宽的补数 */
const widthOfSide = (side: "before" | "after", boundary: number, pair: number) => side === "before" ? boundary : pair - boundary;
/** 把「该侧面板的期望宽」换算成分隔线位置，并钳进调宽范围 [lo, hi] */
const clampBoundaryOfSide = (side: "before" | "after", width: number, pair: number, lo: number, hi: number) => clamp(side === "before" ? width : pair - width, lo, hi);
/** 面板宽先按侧换算成分隔线位置、钳位，再换算回该侧的落点宽 */
const clampWidthOfSide = (side: "before" | "after", width: number, pair: number, lo: number, hi: number) => widthOfSide(side, clampBoundaryOfSide(side, width, pair, lo, hi), pair);
const startsCollapsed = (config: ResizablePanelProps) => Boolean(config.collapsible && config.defaultCollapsed);

/**
 * 首次交互前各面板的 flex 因子：展开的面板按默认份额占位；挂载即收起的面板不占位，份额按比例让给展开的面板。
 * flex 只在因子之和 ≥ 1 时把容器分完，和小于 1 时只分配「空闲空间 × 因子和」（CSS Flexbox §9.7）——
 * 份额是相对值，收起一个面板后余下面板的因子和可能小于 1，不匀过来展开的面板就占不满容器
 */
function initialFactors(configs: ResizablePanelProps[]): number[] {
  const total = configs.reduce((sum, config) => sum + config.defaultSize, 0);
  const seated = configs.reduce((sum, config) => startsCollapsed(config) ? sum : sum + config.defaultSize, 0);
  // 没有占位的面板（或份额和为 0）时无从匀，保持默认份额
  if (seated <= 0) return configs.map(config => startsCollapsed(config) ? 0 : config.defaultSize);
  return configs.map(config => startsCollapsed(config) ? 0 : config.defaultSize * (total / seated));
}

const tabIn: TargetAndTransition = { opacity: 0, scale: .6, filter: `blur(${motionTokens.blur.subtle}px)` };
const tabRest: TargetAndTransition = { opacity: 1, scale: 1, filter: "blur(0px)" };
const tabOut: TargetAndTransition = { ...tabIn, transition: { duration: motionTokens.duration.fast, ease: [...motionTokens.ease.standard] } };
const tabEnter = { ...motionTokens.spring.snappy, opacity: { duration: motionTokens.duration.fast, ease: [...motionTokens.ease.enter] }, filter: { duration: motionTokens.duration.fast, ease: [...motionTokens.ease.enter] } } as const;

/**
 * 面板开合（收起 / 展开 / 恢复 / 松手落定 / 键盘 Home·End）的弹簧：
 * 项目全局预设的「面板开合」默认档，与全站其它开合同一节奏。
 * 不用上游的 motionTokens.spring.smooth：那一档按「看起来 0.4 秒走完」定义，但临界阻尼的尾巴长——主体约 300ms 走完，
 * 离终点 0.5px 以内却要 700ms，这段时间面板一直由 JS 逐帧驱动、内容处于锁宽裁剪态，用户嫌拖沓。
 *
 * 拖拽追赶（越过收起线的预览收起、拖回的弹开）与追赶途中的松手落定用同一档的跟手形态：
 * 追赶期间每个指针事件都改一次目标，时长定义的弹簧改目标即零速重启——指针越线后还在动，预览收起会被一路拖慢，
 * 拖回时面板被指针越甩越远，松手瞬间还要顿一下。跟手形态是同一条弹簧，只是保留速度。
 * 方向键单步调宽（snappy）与恢复小标签的进出场不在其列，仍用 motionTokens
 */
const openCloseSpring: Transition = spring.ui;
const chaseSpring: Transition = spring.uiFollow;

function velocityOf(samples: [number, number][], now: number) {
  const recent = samples.filter(([time]) => now - time <= 90);
  const first = recent[0], last = recent[recent.length - 1];
  if (!first || !last || recent.length < 2 || now - last[0] > 50) return 0;
  const [firstTime, firstX] = first, [lastTime, lastX] = last;
  return lastTime > firstTime ? (lastX - firstX) / ((lastTime - firstTime) / 1000) : 0;
}

/** Carries a pane's configuration into `ResizablePanels`. Rendered on its own it shows its children unchanged. */
export function ResizablePanel({ children }: ResizablePanelProps) {
  return <>{children}</>;
}

export function ResizablePanels({
  ref,
  label,
  children,
  onLayoutChange,
  onPreviewCollapseChange,
  onCollapsedChange,
  onResizeCommit,
  onReset,
  restoreTab = true,
  dividerVisibility = "always",
  handleHitArea = DEFAULT_HIT_AREA,
  className,
}: ResizablePanelsProps) {
  const configs = Children.toArray(children).filter((child): child is ReactElement<ResizablePanelProps> => isValidElement(child)).map(child => child.props);
  const count = configs.length;
  const reduced = useReducedMotion() ?? false;
  // Sizes are flex-grow factors: the default shares before the first interaction, then px. Flex keeps them proportional as the group resizes.
  const [sizes] = useState(() => initialFactors(configs).map(factor => motionValue(factor)));
  const [fades] = useState(() => configs.map(config => motionValue(startsCollapsed(config) ? 0 : 1)));
  const [collapsed, setCollapsed] = useState(() => configs.map(startsCollapsed));
  const [free, setFree] = useState(() => configs.map(() => false));
  // 自记目标宽度（pinWidth="auto" 的面板）：首次展开态落定时记下，之后只在用户显式调宽落定时更新（见 reportResize）
  const [autoPins, setAutoPins] = useState<(number | null)[]>(() => configs.map(() => null));
  const [lockedWidths, setLockedWidths] = useState<(number | null)[]>(() => configs.map(() => null));
  const [resizing, setResizing] = useState<number | null>(null);
  const [shares, setShares] = useState(() => toShares(configs.map(config => startsCollapsed(config) ? 0 : config.defaultSize)));
  const [available, setAvailable] = useState(0);
  // 分栏组自身的内容宽（含可见分隔线）；minOf 用它判断「组窄到所有下限之和都放不下」，不能用各面板宽度之和——
  // 面板被 CSS 下限顶住时求和恒 ≥ 下限和，那个分支永远进不去（review 2026-12-06）
  const [groupWidth, setGroupWidth] = useState(0);
  const groupRef = useRef<HTMLDivElement>(null);
  const panelRefs = useRef<(HTMLDivElement | null)[]>([]);
  const handleRefs = useRef<(HTMLDivElement | null)[]>([]);
  /** 尺寸现在是首次交互前的「相对份额」还是交互后的像素宽；只有份额模式才需要做钉宽归一 */
  const factorMode = useRef<"share" | "px">("share");
  const collapsedRef = useRef(collapsed);
  const previewCollapsedRef = useRef(collapsed);
  const restoreSizes = useRef<(number | null)[]>(configs.map(() => null));
  const running = useRef<AnimationPlaybackControls[]>([]);
  const token = useRef(0);
  const goals = useRef<number[] | null>(null);
  const stale = useRef(true);
  const drag = useRef<Drag | null>(null);
  const callbacksRef = useRef({ onLayoutChange, onPreviewCollapseChange, onCollapsedChange, onResizeCommit, onReset });
  callbacksRef.current = { onLayoutChange, onPreviewCollapseChange, onCollapsedChange, onResizeCommit, onReset };

  // A group narrower than every minimum together scales the minimums down in proportion, the same floor the CSS applies,
  // so the panes fill the group instead of overflowing it and a press never re-lays them out.
  const minTotal = configs.reduce((sum, config) => sum + (config.minSize ?? DEFAULT_MIN), 0);
  const handleHidden = (handle: number) => Boolean(configs[handle]?.hidden || configs[handle + 1]?.hidden);
  const visibleGaps = configs.reduce((sum, _, index) => index > 0 && !handleHidden(index - 1) ? sum + 1 : sum, 0);
  // 面板可分到的宽度 = 分栏组内容宽 − 可见分隔线。未测量到分栏组宽前（首帧 / jsdom）不缩放
  const panelSpace = groupWidth > 0 ? Math.max(0, groupWidth - visibleGaps) : 0;
  const crowded = panelSpace > 0 && panelSpace < minTotal;
  const minOf = (index: number) => { const min = configs[index]?.minSize ?? DEFAULT_MIN; return crowded ? min * panelSpace / minTotal : min; };
  const maxOf = (index: number) => configs[index]?.maxSize ?? Infinity;
  // 钉宽分栏（任一面板声明 pinWidth）：静止且展开时像素布局归 CSS，内部尺寸可能与屏幕脱节——见 begin 与下方 aria 读数同步
  const pinned = configs.some(config => config.pinWidth !== undefined);
  /** 面板的有效目标宽（px）：数字声明原样返回；自记的返回已记的值（尚未记为 undefined）；未声明为 undefined */
  const pinOf = (index: number) => { const declared = configs[index]?.pinWidth; return declared === "auto" ? autoPins[index] ?? undefined : declared; };
  /** 单栏占满：同组其余面板都已收起或隐藏——此时目标宽度不生效，剩下的一栏占满整组 */
  const soloOf = (index: number) => configs.every((config, other) => other === index || collapsed[other] || config.hidden);
  /** 钉宽面板让位时其余可见面板必须占住的宽度：相邻未收起且未隐藏面板下限之和 + 可见分隔线（每条 1px），对应 CSS 的 calc(100% - var(--panel-pin-rest)) */
  const pinRestOf = (index: number) => configs.reduce((sum, config, other) => other === index || collapsed[other] || config.hidden ? sum : sum + minOf(other), 0) + visibleGaps;
  /**
   * 份额模式下钉宽面板的 flex-grow 被 CSS 冻结为 0，其余面板的因子和若小于 1，分栏组只分配「空闲空间 × 因子和」，
   * 余下的一段就是空白（CSS Flexbox §9.7）。把其余面板的因子整体放大到和为 1；交互后尺寸是像素宽（和远大于 1）不需要归一。
   * 必须在渲染期算：自记目标宽度记下后「钉住」才成立，setAutoPins 触发重渲染时与钉宽样式一起生效
   */
  const shareScale = (() => {
    if (factorMode.current !== "share" || !pinned) return 1;
    const flexible = configs.reduce((sum, config, index) => {
      const frozen = pinOf(index) !== undefined && !soloOf(index) && !collapsed[index] && !config.hidden;
      return frozen || collapsed[index] || config.hidden ? sum : sum + sizes[index]!.get();
    }, 0);
    return flexible > 0 && flexible < 1 ? 1 / flexible : 1;
  })();

  /** 停止组件启动的全部在途弹簧并作废旧 token，确保已打断、已取消或已卸载的动画不会再拉偏面板或触发 commit */
  const stopAnimations = useCallback(() => {
    token.current += 1;
    running.current.forEach(controls => controls.stop());
    running.current = [];
  }, []);

  // 卸载清理：motion-dom 目前会在 MotionValue 最后一个 change 监听退订后的下一帧隐式停掉该值上的动画，
  // 但那是库的内部行为、不属于公开契约——自己启动的动画由自己收尾，保证已卸载后不再触发 commit / onLayoutChange
  useEffect(() => stopAnimations, [stopAnimations]);

  // Content fades as a pane is squeezed below its minimum, so a collapsing pane dissolves rather than crushes.
  const minKey = configs.map((_, index) => minOf(index)).join();
  useEffect(() => {
    const mins = minKey.split(",").map(Number);
    const stops = sizes.map((size, index) => size.on("change", value => fades[index]?.set(clamp(value / Math.max(1, mins[index] ?? DEFAULT_MIN), 0, 1))));
    return () => stops.forEach(stop => stop());
  }, [sizes, fades, minKey]);

  useEffect(() => {
    const group = groupRef.current;
    if (!group || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      stale.current = true;
      // 组本身无内衬 / 描边，contentRect 与 getBoundingClientRect 等值；用观察条目省一次同步测量，拿不到时回退
      setGroupWidth(entries[0]?.contentRect.width ?? group.getBoundingClientRect().width);
      setAvailable(panelRefs.current.reduce((sum, node) => sum + (node?.getBoundingClientRect().width ?? 0), 0));
    });
    observer.observe(group);
    return () => observer.disconnect();
  }, []);

  // 钉宽分栏静止时的像素布局归 CSS（钉宽、放不下让位、窗口缩放、面板隐藏切换都会改屏幕宽度），分隔线的读数以屏幕为准——
  // 否则这些变化之后 aria-valuenow 仍停在落定那一刻的份额。交互与动画期间由 glide / commit 报告目标，不读屏幕
  const layoutKey = configs.map((config, index) => `${pinOf(index) ?? ""}:${config.hidden ? 1 : 0}`).join("|");
  useLayoutEffect(() => {
    if (!pinned || free.some(Boolean)) return;
    const widths = panelRefs.current.slice(0, count).map(node => node?.getBoundingClientRect().width ?? 0);
    // 整组不可见（如容器 display: none）时测量无意义，保留上次读数
    if (!widths.some(width => width > 0)) return;
    const measured = toShares(widths);
    setShares(current => current.length === measured.length && current.every((value, index) => Math.abs(value - measured[index]!) < .01) ? current : measured);
    // 自记目标宽度：自记且尚未记、展开、非单栏占满、宽 > 0 的面板，记下此刻屏幕上的像素宽（动画在途不记——只认静止态）
    if (sizes.some(size => size.isAnimating())) return;
    const fresh = configs.map((config, index) => config.pinWidth === "auto" && autoPins[index] == null && !collapsed[index] && !config.hidden && !soloOf(index) && widths[index]! > 0);
    if (fresh.some(Boolean)) setAutoPins(current => current.map((pin, index) => fresh[index] ? widths[index]! : pin));
  }, [pinned, free, count, available, layoutKey, autoPins, collapsed]);

  /** 测量各面板在屏幕上的真实像素宽（jsdom 零宽环境回落到当前 motionValue） */
  function measureWidths() {
    const measured = panelRefs.current.slice(0, count).map(node => node?.getBoundingClientRect().width ?? 0);
    const totalMeasured = measured.reduce((sum, w) => sum + w, 0);
    if (totalMeasured > 0) return measured;
    return sizes.map(size => size.get());
  }

  function emitPreview(next: boolean[]) {
    if (sameBoolArray(previewCollapsedRef.current, next)) return;
    previewCollapsedRef.current = next;
    callbacksRef.current.onPreviewCollapseChange?.(next);
  }

  function applyCollapsed(next: boolean[], notify: boolean) {
    const changed = !sameBoolArray(collapsedRef.current, next);
    const previous = collapsedRef.current;
    collapsedRef.current = next;
    setCollapsed(next);
    emitPreview(next);
    if (notify && changed) callbacksRef.current.onCollapsedChange?.(next);
    if (changed) retireFocus(previous, next);
  }

  /**
   * 刚收起一栏时把焦点从退出无障碍树的元素上挪开：
   * restoreTab=false 的分隔线收起后不再是 separator（tabIndex -1、aria-hidden），焦点若还停在它上面就落在了一个
   * 对辅助技术不可见的元素上；收起栏内的内容同时被 inert，浏览器会把焦点打回 body，键盘用户等于丢失位置。
   * 焦点交给留存的一栏（程序化聚焦，面板本身不可 Tab 到；样式只画出内嵌焦点环）。必须在状态提交前读 activeElement——
   * 重渲染把 inert 挂上之后，焦点已经被浏览器移走了
   */
  function retireFocus(previous: boolean[], next: boolean[]) {
    if (restoreTab) return;
    const pane = next.findIndex((collapsed, index) => collapsed && !previous[index]);
    if (pane < 0) return;
    const active = document.activeElement as HTMLElement | null;
    const handle = pane === 0 ? 0 : pane - 1;
    const handleNode = handleRefs.current[handle];
    const paneNode = panelRefs.current[pane];
    if (!active || (active !== handleNode && !paneNode?.contains(active))) return;
    // 收起的是分隔线左侧（pane === handle）→ 焦点交给右侧，否则交给左侧
    panelRefs.current[pane === handle ? handle + 1 : handle]?.focus({ preventScroll: true });
  }

  function nextCollapsedPair(handle: number, mode: Mode) {
    return collapsedRef.current.map((value, index) => index === handle ? mode === "before" : index === handle + 1 ? mode === "after" : value);
  }

  /**
   * 收起 / 展开动画期间锁定单侧内层内容宽度：面板从静止宽度收到下限这一段不重排，只被裁剪。
   * 仅用于从静止态发起的收起/展开（命令式、键盘、点击分隔线）；拖拽落定不锁——那时面板已在
   * 下限附近，锁到拖前宽度反而会让内容在松手瞬间横跳。
   */
  function lockPane(pane: number, width: number) {
    const locked = Math.max(minOf(pane), width);
    setLockedWidths(current => current[pane] === locked ? current : current.map((value, index) => index === pane ? locked : value));
  }

  /** 清除涉及面板上残留的旧动画锁宽（collapse / restore / restoreTo 随后按需重新上锁） */
  function releaseLocks(involved: number[]) {
    setLockedWidths(current => current.some((value, index) => value !== null && involved.includes(index))
      ? current.map((value, index) => involved.includes(index) ? null : value)
      : current);
  }

  /** 为分隔线两侧面板构造 glide 目标数组（其余面板传 null 保持不动） */
  const pairTargets = (handle: number, size: number, pair: number) =>
    sizes.map((_, index): number | null => index === handle ? size : index === handle + 1 ? pair - size : null);

  /**
   * Starts an interaction: stops anything in flight and makes sure the sizes are the px widths on screen, so nothing moves.
   * 旧动画的锁宽同时让位：键盘调节、双击重置随即改写面板宽，内容必须跟随，而不是被旧锁宽撑到落定再突跳。
   * 指针交互传 keepLocks，拖到首次移动才让位（见 onPointerMove）
   */
  function begin(involved: number[], keepLocks = false) {
    // 一旦开始交互，尺寸就从「相对份额」换成「像素宽」，钉宽归一不再适用
    factorMode.current = "px";
    // 钉宽分栏的例外：静止时（无在途弹簧）屏幕宽度归 CSS，钉宽 / 让位 / 窗口缩放都可能已让它脱离内部尺寸，回到交互一律按屏幕重读
    const gliding = sizes.some(size => size.isAnimating());
    stopAnimations();
    if (!keepLocks) releaseLocks(involved);
    // Only a group resize (or the first interaction) can put the sizes out of step with the screen; otherwise they are the truth,
    // even before a jump has painted.
    if (stale.current || (pinned && !gliding)) {
      stale.current = false;
      const widths = measureWidths();
      if (widths.some((width, index) => Math.abs(width - sizes[index]!.get()) > .5)) widths.forEach((width, index) => sizes[index]!.jump(width));
    }
    // Freed panes drop their CSS limits while JS owns them, so rubber-banding and collapsing can go past them.
    if (involved.some(index => !free[index])) setFree(current => current.map((value, index) => value || involved.includes(index)));
    return sizes.map(size => size.get());
  }

  function commit() {
    const values = sizes.map(size => size.get());
    setFree(configs.map(() => false));
    // 动画落定、CSS 限值接管后释放全部锁宽：此后内容宽度就是面板宽度。
    // 已收起的可恢复面板例外：它锁在恢复落点上（见 restoreLockOf）。
    // 锁宽先在更新函数外算好（restoreLockOf 可能经 openLimits 量屏幕），再按值比较决定是否换数组
    const locked = configs.map((config, index) => config.collapsible && !config.hidden && collapsedRef.current[index] ? restoreLockOf(index) : null);
    setLockedWidths(current => locked.every((width, index) => width === current[index]) ? current : locked);
    const shares = toShares(values);
    setShares(current => sameShares(current, shares) ? current : shares);
    callbacksRef.current.onLayoutChange?.(shares);
  }

  /**
   * 收起落定那一刻，已收起面板该锁住的宽度 = 它下次展开的落点。
   * 面板宽为 0，内容层多宽都看不见，却决定下次展开要不要重排：掉回下限宽的话，展开的第一帧内容要从下限宽重排到落点宽，
   * 靠观察尺寸排版的内容（如终端）要晚几帧才坐定——面板滑得越快，那几帧露出来的就越多。锁在落点上，展开时内容宽度不变
   */
  function restoreLockOf(index: number) {
    const shown = collapsedRef.current;
    // 它与相邻一栏「恰好一收一开」才谈得上恢复；两边同态（都收起 / 都展开）不留锁
    const pair = index > 0 && shown[index - 1] !== shown[index] ? { handle: index - 1, side: "after" as const }
      : index + 1 < count && shown[index] !== shown[index + 1] ? { handle: index, side: "before" as const } : null;
    if (!pair) return null;
    const { pair: total, lo, hi } = openLimits(pair.handle, sizes.map(size => size.get()));
    const desired = restoreWidthOf(pair.handle, pair.side, total);
    // 落点先按分隔线位置钳位，再换算成被收起那一栏的宽度（after 侧是两栏总宽的补数）
    return Math.max(minOf(index), clampWidthOfSide(pair.side, desired, total, lo, hi));
  }

  /**
   * Springs panes to new widths from wherever they are, then hands the limits back to CSS.
   * 默认的开合档不继承速度（从当前值零速起跑）；要接着面板当前的速度走（追赶途中松手）就传跟手形态
   */
  function glide(targets: (number | null)[], transition: Transition = openCloseSpring) {
    // 先清掉在途弹簧（例如拖拽期 moveBoundary 挂上的追赶弹簧），避免落点恰好接近当前值而同步 commit 时旧弹簧继续拉偏面板
    stopAnimations();
    const mine = token.current;
    const finals = targets.map((target, index) => target ?? sizes[index]!.get());
    goals.current = finals;
    // Assistive technology hears the destination right away rather than after the spring's tail settles.
    const shares = toShares(finals);
    setShares(current => sameShares(current, shares) ? current : shares);
    const moving = targets.flatMap((target, index) => target === null || Math.abs(target - sizes[index]!.get()) < .01 ? [] : [[index, target] as const]);
    let pending = moving.length;
    // 全部落定后清掉动画引用：已完成的控件带着 onComplete → done → commit 的闭包，挂在 ref 上等于保活最后一次渲染作用域
    const done = () => { if (token.current === mine) { running.current = []; commit(); } };
    if (reduced || !pending) { moving.forEach(([index, target]) => sizes[index]!.jump(target)); done(); return; }
    running.current = moving.map(([index, target]) => animate(sizes[index], target, { ...transition, onComplete: () => { pending -= 1; if (!pending) done(); } }));
  }

  /** 用户显式调宽落定：把各面板目标像素宽报给调用方（收起/恢复/撤销不属于调宽，不报） */
  function reportResize(targets: (number | null)[]) {
    const widths = targets.map((target, index) => target ?? sizes[index]!.get());
    // 自记目标宽度只在这里更新：本函数只在用户显式调宽落定时被调用（拖拽落定、键盘调节、双击复位），
    // 容器缩放、让位、收起、展开恢复、换边占满都不经过这里。只更新本次真正参与调宽的面板（targets 为 null 的保持不动），
    // 被收起（宽 0）的面板不记
    setAutoPins(current => {
      const next = current.map((pin, index) => targets[index] !== null && configs[index]?.pinWidth === "auto" && widths[index]! > 0 ? widths[index]! : pin);
      return next.every((pin, index) => pin === current[index]) ? current : next;
    });
    callbacksRef.current.onResizeCommit?.(widths);
  }

  /** 钉宽面板因窄窗处于临时让位态（可用上限 < pinWidth），且本次落点与意图均顶在临时上限时，不视为用户主动调宽 */
  function restsOnYieldLimit(paneWidth: number, rawPaneWidth: number, pin: number | undefined, limit: number) {
    return pin !== undefined && limit < pin - .5 && paneWidth >= limit - .5 && rawPaneWidth >= limit - .5;
  }

  /**
   * 判定本次展开态调节是否应当上报为「更新目标宽度」：
   * 1. 无有效位移（例如已在上限再按 ArrowRight / End）不重复上报；
   * 2. 任一侧钉宽面板处于窄窗临时让位态且用户试图加宽或拖入阻力区后落回临时上限时，不能把让位宽写回去覆盖目标宽；
   *    显式拖窄/按窄仍正常上报。
   */
  function shouldReportResize(handle: number, startA: number, finalA: number, rawA: number, pair: number, lo: number, hi: number) {
    if (Math.abs(finalA - startA) < .5) return false;
    if (restsOnYieldLimit(finalA, rawA, pinOf(handle), hi)) return false;
    if (restsOnYieldLimit(pair - finalA, pair - rawA, pinOf(handle + 1), pair - lo)) return false;
    return true;
  }

  /**
   * 恢复类操作的落点（分隔线位置 = 左面板宽），按钮展开、Enter、从收起态拖回、键盘走出收起态共用：
   * 被恢复的一栏有目标宽 → 按它换算；否则对栏有目标宽 → 对栏回到它的目标宽、被恢复的一栏吃剩余；都没有回落 fallback
   */
  function restoreBoundaryForSide(handle: number, side: "before" | "after", pair: number, lo: number, hi: number, fallback: number) {
    const own = pinOf(side === "before" ? handle : handle + 1), neighbor = pinOf(side === "before" ? handle + 1 : handle);
    const left = own !== undefined ? (side === "before" ? own : pair - own) : neighbor !== undefined ? (side === "before" ? pair - neighbor : neighbor) : fallback;
    return clamp(left, lo, hi);
  }

  function limits(handle: number, a: number, b: number) {
    const pair = a + b;
    let lo = Math.max(minOf(handle), pair - maxOf(handle + 1)), hi = Math.min(maxOf(handle), pair - minOf(handle + 1));
    // A group too narrow for every minimum may already hold a pane below it; never yank it to the limit on grab.
    if (a > 0 && b > 0) { lo = Math.min(lo, a); hi = Math.max(hi, a); }
    if (lo > hi) lo = hi = clamp((lo + hi) / 2, 0, pair);
    return { pair, lo: clamp(lo, 0, pair), hi: clamp(hi, 0, pair) };
  }

  function resolve(handle: number, raw: number, pair: number, lo: number, hi: number): { mode: Mode; size: number } {
    if (configs[handle]!.collapsible && raw < collapseAt(minOf(handle))) return { mode: "before", size: 0 };
    if (configs[handle + 1]!.collapsible && pair - raw < collapseAt(minOf(handle + 1))) return { mode: "after", size: pair };
    return { mode: "open", size: band(raw, lo, hi) };
  }

  /**
   * 记下恢复宽：两栏的宽度都取自「都展开」时的布局，之后还原任何一栏都回到这份布局。
   * 从收起态换边（对侧已收起）时被收起的一栏是单栏占满宽，不是可恢复的布局——两栏宽度不都大于 0 就不记
   */
  function remember(handle: number, a: number, b: number) {
    if (a <= 0 || b <= 0) return
    restoreSizes.current[handle] = a
    restoreSizes.current[handle + 1] = b
  }

  function modeOf(handle: number): Mode {
    return collapsedRef.current[handle] ? "before" : collapsedRef.current[handle + 1] ? "after" : "open";
  }

  /**
   * Sets a pane pair to a new boundary. Any change of collapse state springs; everything else moves with the pointer.
   * 追赶弹簧只在目标变了时重启：每重启一次速度都要重新估一遍（motion 取上一帧的平均速度）、时间起点也归零，
   * 指针越线后还在动时连着重启会一路偏离同一条曲线。目标没变就是在途弹簧正朝着它跑，让它继续
   */
  function moveBoundary(current: Drag, size: number) {
    const [a, b] = [sizes[current.handle]!, sizes[current.handle + 1]!];
    if (current.catching && !reduced) {
      if (Math.abs(a.get() - size) < .75) { current.catching = false; current.chase = null; running.current.forEach(controls => controls.stop()); running.current = []; }
      else {
        // 目标没变、且在途的正是这次追赶启动的那两个弹簧（没被 glide 之类换掉）：让它继续跑
        if (!current.chase || current.chase.size !== size || current.chase.controls !== running.current) {
          const controls = [animate(a, size, chaseSpring), animate(b, current.pair - size, chaseSpring)];
          current.chase = { size, controls };
          running.current = controls;
        }
        return;
      }
    }
    a.set(size);
    b.set(current.pair - size);
  }

  function onPointerDown(handle: number, event: ReactPointerEvent<HTMLDivElement>) {
    if (handleHidden(handle)) return;
    const mode = modeOf(handle);
    if (mode !== "open" && !restoreTab) return;
    if (drag.current || (event.pointerType === "mouse" && event.button !== 0)) return;
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      return;
    }
    const values = begin([handle, handle + 1], true);
    const { pair, lo, hi } = limits(handle, values[handle]!, values[handle + 1]!);
    drag.current = { handle, pointer: event.pointerId, startX: event.clientX, a0: values[handle]!, b0: values[handle + 1]!, pair, lo, hi, mode, startMode: mode, moved: false, catching: false, chase: null, samples: [[event.timeStamp, event.clientX]] };
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    const dx = event.clientX - current.startX;
    if (!current.moved) {
      if (Math.abs(dx) < 2) return;
      current.moved = true;
      // 拖拽真正开始（与 data-resizing 同一时刻）旧动画的锁宽才让位：按下未移动期间内容保持动画里的裁剪态，
      // 单击（按下即松开）不会先把内容挤到中途宽度、松手又弹回
      releaseLocks([current.handle, current.handle + 1]);
      setResizing(current.handle);
    }
    const next = resolve(current.handle, current.a0 + dx, current.pair, current.lo, current.hi);
    if (next.mode !== current.mode) {
      current.mode = next.mode;
      current.catching = true;
      emitPreview(nextCollapsedPair(current.handle, next.mode));
    }
    moveBoundary(current, next.size);
    current.samples.push([event.timeStamp, event.clientX]);
    if (current.samples.length > 16) current.samples.shift();
  }

  function finish(event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    drag.current = null;
    setResizing(null);
    const { handle, pair, lo, hi } = current;
    if (!current.moved) {
      // A press on a divider that hides a pane brings it back.
      if (current.startMode !== "open" && !cancelled && restoreTab) restore(handle, current.startMode, undefined, true);
      else commit();
      return;
    }
    const raw = current.a0 + event.clientX - current.startX;
    const velocity = cancelled ? 0 : velocityOf(current.samples, event.timeStamp);
    const flung = resolve(handle, raw + project(velocity), pair, lo, hi);
    // A flick toward an edge collapses; a flick back out restores. Otherwise the divider stays where it was let go, inside its limits.
    const mode = cancelled ? current.startMode : flung.mode !== "open" ? flung.mode : "open";
    // 钉宽面板从收起态拖回（左/右侧各自按对应面板换算）：松手后回到目标宽，而不是停在松手处
    const settle = current.startMode !== "open"
      ? restoreBoundaryForSide(handle, current.startMode, pair, lo, hi, clamp(raw, lo, hi))
      : clamp(raw, lo, hi);
    const size = mode === "before" ? 0 : mode === "after" ? pair : cancelled ? current.a0 : settle;
    if (!cancelled && mode !== "open") remember(handle, current.a0, current.b0);
    applyCollapsed(nextCollapsedPair(handle, mode), true);
    const targets = pairTargets(handle, size, pair);
    // 追赶途中松手：面板正带着速度跑，落定沿用跟手形态接着跑完；其余情况从落点按开合档走
    glide(targets, current.catching ? chaseSpring : openCloseSpring);
    // 从展开态拖拽、落定仍在展开态且不属于窄窗让位顶上限 = 一次显式调宽；收起、拖回恢复、取消都不算
    if (!cancelled && mode === "open" && current.startMode === "open" && shouldReportResize(handle, current.a0, size, raw, pair, lo, hi)) {
      reportResize(targets);
    }
  }

  /** 把收起面板展开到已算好的分隔线位置（锁宽 → 解除收起态 → 弹簧落定）；属于恢复而非调宽，不报 onResizeCommit */
  function restoreTo(handle: number, side: "before" | "after", size: number, pair: number, notify = true) {
    const paneIndex = side === "before" ? handle : handle + 1;
    lockPane(paneIndex, widthOfSide(side, size, pair));
    applyCollapsed(nextCollapsedPair(handle, "open"), notify);
    glide(pairTargets(handle, size, pair));
  }

  /**
   * 面板没有目标宽、钉宽、记忆宽可回时的展开宽度：它的默认份额在自己与相邻面板两人当中的占比 × 两栏当前总宽。
   * 只有「挂载即收起、从未展开过」的面板会走到这里——首次展开因此落在默认布局的位置，而不是被压在最小宽度
   */
  function defaultWidthOf(handle: number, side: "before" | "after", pair: number) {
    const paneIndex = side === "before" ? handle : handle + 1, neighborIndex = side === "before" ? handle + 1 : handle;
    const own = configs[paneIndex]?.defaultSize ?? 0, neighbor = configs[neighborIndex]?.defaultSize ?? 0;
    return own + neighbor > 0 ? own / (own + neighbor) * pair : minOf(paneIndex);
  }

  /**
   * 恢复落点所在的布局是「两栏都展开」——返回这一对面板在该布局里的宽度与调宽范围。
   * 收起态的分隔线不占宽（restoreTab=false）：单栏占满的那一栏此刻比两栏都展开时宽出这 1px，而内部尺寸有时已同步到屏幕、
   * 有时仍停在展开态的数值上，所以直接量屏幕再把它减掉。不减的话，从占满恢复出来的那一栏会比落定后的屏幕宽多 1px，
   * 锁着的内容在落定那一下要跳。
   * 从收起态拖回、键盘走出只在 restoreTab=true 下可达——那时收起态分隔线照常占宽，不需要换算
   */
  function openLimits(handle: number, values: number[]) {
    if (restoreTab || collapsedRef.current[handle] === collapsedRef.current[handle + 1]) return limits(handle, values[handle]!, values[handle + 1]!);
    const screen = measureWidths();
    const soloLeft = screen[handle]! >= screen[handle + 1]!;
    return limits(handle, Math.max(0, screen[handle]! - (soloLeft ? 1 : 0)), Math.max(0, screen[handle + 1]! - (soloLeft ? 0 : 1)));
  }

  /**
   * 展开某一栏时它该落的宽度（钳位前）。落点优先级：显式传入的目标宽 → 本栏目标宽 → 对栏目标宽（对栏保持它的宽度、本栏吃剩余）
   * → 记忆宽 → 默认份额折算宽
   */
  function restoreWidthOf(handle: number, side: "before" | "after", pair: number, targetWidthPx?: number) {
    const paneIndex = side === "before" ? handle : handle + 1;
    const neighborPin = pinOf(side === "before" ? handle + 1 : handle);
    return targetWidthPx ?? pinOf(paneIndex) ?? (neighborPin === undefined ? undefined : pair - neighborPin) ?? restoreSizes.current[paneIndex] ?? defaultWidthOf(handle, side, pair);
  }

  function restore(handle: number, side: "before" | "after", targetWidthPx?: number, notify = true) {
    const values = begin([handle, handle + 1]);
    const { pair, lo, hi } = openLimits(handle, values);
    const desired = restoreWidthOf(handle, side, pair, targetWidthPx);
    // 这里的落点是分隔线位置（restoreTo / glide 都按它走），不是面板宽
    const size = clampBoundaryOfSide(side, desired, pair, lo, hi);
    restoreTo(handle, side, size, pair, notify);
  }

  function collapse(handle: number, side: "before" | "after", notify = true) {
    const values = begin([handle, handle + 1]);
    const pair = values[handle]! + values[handle + 1]!;
    const paneIndex = side === "before" ? handle : handle + 1;
    const other = side === "before" ? handle + 1 : handle;
    // 对侧已收起：这一步是换边占满（对侧随之展开）。不记恢复宽——被收起的一栏此刻是单栏占满宽，两栏仍回到之前都展开时的布局；
    // 对侧内容按占满宽上锁，变宽过程中只被裁剪淡入，不逐帧重排
    if (collapsedRef.current[other]) lockPane(other, pair);
    else remember(handle, values[handle]!, values[handle + 1]!);
    lockPane(paneIndex, values[paneIndex]!);
    applyCollapsed(nextCollapsedPair(handle, side), notify);
    glide(pairTargets(handle, side === "before" ? 0 : pair, pair));
  }

  /**
   * 弹性槽按 [minOf, maxOf] 迭代收敛分配剩余宽：每轮把余量按权重分给未冻结的槽，越界槽钳到边界并冻结后重来。
   * weightOf 决定各槽的权重——默认份额按各自份额，自定义复位布局等分。
   */
  function fitFlexSlots(targets: number[], frozen: boolean[], total: number, weightOf: (index: number) => number) {
    for (let pass = 0; pass < count; pass++) {
      const allocated = targets.reduce((sum, value, index) => frozen[index] ? sum + value : sum, 0);
      const weightTotal = targets.reduce((sum, _, index) => frozen[index] ? sum : sum + weightOf(index), 0);
      let violated = false;
      targets.forEach((_, index) => {
        if (frozen[index]) return;
        const size = weightTotal ? Math.max(0, total - allocated) * weightOf(index) / weightTotal : 0;
        const bounded = clamp(size, minOf(index), maxOf(index));
        targets[index] = size;
        if (bounded !== size) { targets[index] = bounded; frozen[index] = true; violated = true; }
      });
      if (!violated) break;
    }
  }

  /** Resets to the default shares, fitted to the current width so every pane respects its limits. */
  function reset(handle: number) {
    if (handleHidden(handle) || (modeOf(handle) !== "open" && !restoreTab)) return;
    const values = begin(configs.map((_, index) => index));
    const total = values.reduce((sum, value) => sum + value, 0);
    const custom = callbacksRef.current.onReset?.(total);
    if (custom && custom.length === count) {
      const collapsing = custom.map((value, index) => value !== null && value <= 0 && Boolean(configs[index]?.collapsible));
      // 所有不收起的面板（固定像素槽 + 弹性槽）都要预留最小宽度，防止前置固定槽在窄容器里挤破后续面板的 minSize
      let reservedMin = custom.reduce<number>((sum, _, index) => collapsing[index] ? sum : sum + minOf(index), 0);
      const targets = custom.map(() => 0);
      const frozen = custom.map(value => value !== null);
      let fixed = 0;
      custom.forEach((value, index) => {
        if (value === null) return;
        if (collapsing[index]) { targets[index] = 0; return; }
        const ownMin = minOf(index);
        reservedMin -= ownMin;
        const maxAllowed = Math.max(ownMin, Math.min(maxOf(index), total - fixed - reservedMin));
        const bounded = clamp(value, ownMin, maxAllowed);
        targets[index] = bounded;
        fixed += bounded;
      });
      // 弹性槽按 [minOf, maxOf] 迭代收敛分配剩余宽度（自定义布局各槽等分）
      fitFlexSlots(targets, frozen, total, () => 1);
      applyCollapsed(targets.map((width, index) => Boolean(configs[index]?.collapsible && width <= .5)), true);
      glide(targets);
      // 窄容器下固定槽可能为后续面板临时让位：上报的是重置意图宽（按自身 [minSize, maxSize] 钳位），避免让位覆盖用户的目标宽度
      reportResize(custom.map((value, index) => value !== null && !collapsing[index] ? clamp(value, configs[index]?.minSize ?? DEFAULT_MIN, maxOf(index)) : targets[index]!));
      return;
    }
    const wanted = configs.map(config => startsCollapsed(config) ? 0 : config.defaultSize);
    const targets = [...wanted];
    const frozen = wanted.map(value => value === 0);
    fitFlexSlots(targets, frozen, total, index => wanted[index]!);
    applyCollapsed(configs.map(startsCollapsed), true);
    glide(targets);
    reportResize(targets);
  }

  useImperativeHandle(ref, () => ({
    collapse(index: number) {
      if (index < 0 || index >= count || !configs[index]?.collapsible || collapsedRef.current[index]) return;
      const handle = index === 0 ? 0 : index - 1;
      const side = index === 0 ? "before" : "after";
      collapse(handle, side, false);
    },
    restore(index: number, targetWidthPx?: number) {
      if (index < 0 || index >= count || !collapsedRef.current[index]) return;
      const handle = index === 0 ? 0 : index - 1;
      const side = index === 0 ? "before" : "after";
      restore(handle, side, targetWidthPx, false);
    },
  }));

  function onKeyDown(handle: number, event: ReactKeyboardEvent<HTMLDivElement>) {
    if (handleHidden(handle)) return;
    const current = drag.current;
    if (event.key === "Escape" && current) {
      // Escape during a drag puts the divider back where it started（glide 入口会统一停掉拖拽期追赶弹簧）
      event.preventDefault();
      drag.current = null;
      setResizing(null);
      applyCollapsed(nextCollapsedPair(handle, current.startMode), true);
      glide(pairTargets(handle, current.a0, current.pair));
      return;
    }
    if (current || !["ArrowLeft", "ArrowRight", "Home", "End", "Enter"].includes(event.key)) return;
    const mode = modeOf(handle);
    if (mode !== "open" && !restoreTab) return;
    event.preventDefault();
    const canCollapseBefore = Boolean(configs[handle]!.collapsible), canCollapseAfter = Boolean(configs[handle + 1]!.collapsible);
    if (event.key === "Enter") {
      if (mode !== "open") restore(handle, mode, undefined, true);
      else if (canCollapseBefore) collapse(handle, "before", true);
      else if (canCollapseAfter) collapse(handle, "after", true);
      return;
    }
    // Repeated presses build on where the divider is heading, not on where the spring happens to be this frame.
    const heading = goals.current && (sizes[handle]!.isAnimating() || sizes[handle + 1]!.isAnimating()) ? goals.current : null;
    const values = begin([handle, handle + 1]);
    const pair = values[handle]! + values[handle + 1]!;
    const a = heading ? clamp(heading[handle]!, 0, pair) : values[handle]!, step = event.shiftKey ? BIG_STEP : STEP;
    const { lo, hi } = limits(handle, a, pair - a);
    // Arrows walk out of a collapsed pane at its minimum, and past a limit into collapse when the pane allows it.
    // 钉宽面板是例外：走出收起态按对应侧直接回到目标宽
    if (event.key === "ArrowLeft" && mode === "after") return restoreTo(handle, "after", restoreBoundaryForSide(handle, "after", pair, lo, hi, hi), pair);
    if (event.key === "ArrowRight" && mode === "before") return restoreTo(handle, "before", restoreBoundaryForSide(handle, "before", pair, lo, hi, lo), pair);
    if (event.key === "ArrowLeft" && a <= lo + .5 && canCollapseBefore && mode === "open") return collapse(handle, "before", true);
    if (event.key === "ArrowRight" && a >= hi - .5 && canCollapseAfter && mode === "open") return collapse(handle, "after", true);
    if (mode !== "open") return;
    const raw = event.key === "Home" ? lo : event.key === "End" ? hi : a + (event.key === "ArrowLeft" ? -step : step);
    const size = clamp(raw, lo, hi);
    const targets = pairTargets(handle, size, pair);
    glide(targets, event.key.startsWith("Arrow") ? motionTokens.spring.snappy : openCloseSpring);
    if (shouldReportResize(handle, a, size, raw, pair, lo, hi)) reportResize(targets);
  }

  // 命中区偏置写在本组根节点上：每组恒带自己的值，嵌套分栏不继承外层
  const hitAreaStyle = { "--handle-hit-before": `${handleHitArea.before}px`, "--handle-hit-after": `${handleHitArea.after}px` } as CSSProperties;
  return <div ref={groupRef} className={[styles.group, className].filter(Boolean).join(" ")} style={hitAreaStyle} role="group" aria-label={label} data-resizing={resizing !== null || undefined}>
    {configs.map((config, index) => <Fragment key={config.id}>
      {index > 0 && <Handle before={configs[index - 1]!} after={config} share={shares[index - 1]!} available={available} limits={available ? limits(index - 1, shares[index - 1]! / 100 * available, shares[index]! / 100 * available) : null}
        mode={collapsed[index - 1] ? "before" : collapsed[index] ? "after" : "open"} active={resizing === index - 1} reduced={reduced} restoreTab={restoreTab} dividerVisibility={dividerVisibility} hidden={handleHidden(index - 1)}
        onPointerDown={event => onPointerDown(index - 1, event)} onPointerMove={onPointerMove} onPointerUp={event => finish(event, false)} onPointerCancel={event => finish(event, true)}
        onLostPointerCapture={event => finish(event, true)} onKeyDown={event => onKeyDown(index - 1, event)} onDoubleClick={() => reset(index - 1)}
        nodeRef={node => { handleRefs.current[index - 1] = node; }} />}
      <Pane config={config} size={sizes[index]!} scale={shareScale} fade={fades[index]!} collapsed={collapsed[index]!} free={free[index]!} lockedWidth={lockedWidths[index] ?? null} solo={soloOf(index)}
        pin={pinOf(index) === undefined ? null : { width: pinOf(index)!, rest: pinRestOf(index) }}
        anchor={config.anchor ?? "start"} effectiveMin={minOf(index)} available={available} minTotal={minTotal} gaps={visibleGaps} paneRef={node => { panelRefs.current[index] = node; }} />
    </Fragment>)}
  </div>;
}

function Pane({ config, size, scale, fade, collapsed, free, lockedWidth, pin, solo, anchor, effectiveMin, available, minTotal, gaps, paneRef }: { config: ResizablePanelProps; size: MotionValue<number>; scale: number; fade: MotionValue<number>; collapsed: boolean; free: boolean; lockedWidth: number | null; pin: { width: number; rest: number } | null; solo: boolean; anchor: "start" | "end"; effectiveMin: number; available: number; minTotal: number; gaps: number; paneRef: (node: HTMLDivElement | null) => void }) {
  // scale 只在份额模式且存在钉宽面板时不为 1（见 shareScale）；useTransform 在每次渲染时同步重算，scale 一变即生效
  const grow = useTransform(size, value => Math.max(0, value * scale));
  const min = config.minSize ?? DEFAULT_MIN;
  // 已移除 container-type: inline-size；测量后直接写缩放后的 px 下限，首帧未测前用 100vw 兜底
  const panelMin = available > 0 ? `${effectiveMin}px` : `min(${min}px, (100vw - ${gaps}px) * ${+(min / Math.max(1, minTotal)).toFixed(5)})`;
  // 钉宽仅在静止、展开、非单栏占满时生效（data-pinned）；拖拽与收起/展开动画期间由 JS 份额驱动，
  // 单栏占满（solo）时按普通弹性面板自然占满整组
  const pinned = pin !== null && !solo && !free && !collapsed;
  const style = {
    flexGrow: grow,
    "--panel-min": panelMin,
    "--panel-max": config.maxSize ? `${config.maxSize}px` : "none",
    ...(pin ? { "--panel-pin-width": `${pin.width}px`, "--panel-pin-rest": `${pin.rest}px`, "--panel-pin-max": config.maxSize ? `${config.maxSize}px` : "100%" } : {}),
    ...(lockedWidth !== null ? { "--panel-lock-width": `${lockedWidth}px` } : {}),
  } as unknown as CSSProperties;
  return <motion.div ref={paneRef} id={config.id} tabIndex={-1} className={[styles.panel, config.className].filter(Boolean).join(" ")} style={style} data-collapsed={collapsed || undefined} data-free={free || undefined} data-pinned={pinned || undefined} data-hidden={config.hidden || undefined} data-anchor={anchor}>
    <motion.div className={styles.content} style={{ opacity: fade }} inert={collapsed || Boolean(config.hidden)}>{config.children}</motion.div>
  </motion.div>;
}

type HandleProps = {
  before: ResizablePanelProps; after: ResizablePanelProps; share: number; available: number; limits: { lo: number; hi: number } | null; mode: Mode; active: boolean; reduced: boolean;
  restoreTab: boolean; dividerVisibility: DividerVisibility; hidden: boolean;
  onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void; onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void; onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => void; onLostPointerCapture: (event: ReactPointerEvent<HTMLDivElement>) => void; onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void; onDoubleClick: () => void;
  nodeRef: (node: HTMLDivElement | null) => void;
};

/** A one pixel divider with a wider grab area. It shows a grip while hovered or dragged, and a restore tab once a neighbouring pane is hidden. */
function Handle({ before, after, share, available, limits, mode, active, reduced, restoreTab, dividerVisibility, hidden, onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onLostPointerCapture, onKeyDown, onDoubleClick, nodeRef }: HandleProps) {
  const now = Math.round(share);
  const min = limits && available ? Math.round(limits.lo / available * 100) : 0;
  const max = limits && available ? Math.round(limits.hi / available * 100) : 100;
  const collapsedLabel = mode === "before" ? before.label : mode === "after" ? after.label : null;
  const restoreDisabled = mode !== "open" && !restoreTab;
  const inactive = hidden || restoreDisabled;
  return <div ref={nodeRef} role={inactive ? undefined : "separator"} tabIndex={inactive ? -1 : 0} aria-hidden={inactive || undefined}
    aria-orientation={inactive ? undefined : "vertical"} aria-controls={inactive ? undefined : before.id} aria-label={inactive ? undefined : before.label}
    aria-valuenow={inactive ? undefined : now} aria-valuemin={inactive ? undefined : Math.min(min, now)} aria-valuemax={inactive ? undefined : Math.max(max, now)}
    aria-valuetext={inactive ? undefined : (collapsedLabel ? `${collapsedLabel} hidden, press Enter to show` : `${now}%`)}
    className={styles.handle} data-collapsed={mode === "open" ? undefined : mode} data-active={active || undefined}
    data-visibility={dividerVisibility} data-restore-disabled={restoreDisabled || undefined} data-hidden={hidden || undefined}
    onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerCancel} onLostPointerCapture={onLostPointerCapture} onKeyDown={onKeyDown} onDoubleClick={onDoubleClick}>
    <span className={styles.grip} aria-hidden="true" />
    <AnimatePresence initial={false}>
      {mode !== "open" && restoreTab && <motion.span key={mode} className={styles.restore} data-side={mode} aria-hidden="true" initial={reduced ? { opacity: 0 } : tabIn} animate={tabRest} exit={reduced ? { opacity: 0, transition: { duration: motionTokens.duration.instant } } : tabOut} transition={reduced ? { duration: motionTokens.duration.instant } : tabEnter}>
        {mode === "before" ? <ChevronRight size={14} strokeWidth={1.75} /> : <ChevronLeft size={14} strokeWidth={1.75} />}
      </motion.span>}
    </AnimatePresence>
  </div>;
}

export default ResizablePanels;
