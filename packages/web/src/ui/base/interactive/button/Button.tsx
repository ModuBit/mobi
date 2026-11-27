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

// uiarc button（registry 快照，自管件：深度本地化后脱离 registry，不登记 registry.json）。
// 本地修改：①motionTokens 改引 @/ui/base/motion/motionTokens（上游 ../lib/motion-tokens 不存在）
// ②arc foundation 变量消费 cssVars.ts :root 单源（UIARC_ALIAS_VARS）
// antd 迁移映射（spec：.scratch/button-migration/spec.md）：
// type="primary"→primary、default→secondary、text→ghost、danger→danger、loading→loading、
// size small/缺省/large→sm/md/lg、block→style 宽度、icon={<X/>}→children 内联。
// 本地行为 ③：loading 时 spinner 原位替换 children 的前置 icon（antd 是插在文案前），避免 icon+spinner 并排。
import { Children, forwardRef, isValidElement, useRef } from "react";
import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";
import { AnimatePresence, motion, useIsPresent, useReducedMotion } from "motion/react";
import type { TargetAndTransition } from "motion/react";
import { motionTokens } from "@/ui/base/motion/motionTokens";
// morph 基建（宽度 spring / glyph diff / 进出场常量）与 ActionButton/SplitButton/ButtonGroup 共享单源
import { fadeIn, fadeOut, iconEnter, iconIn, iconOut, labelKey, rest, textIn, textOut, useMorphWidth } from "../morphShared";
import styles from "./button.module.css";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onDrag" | "onDragEnd" | "onDragStart" | "onAnimationStart"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  /** 占满容器宽度（antd block 的等价 prop，替代散落的 style={{ width: '100%' }}） */
  block?: boolean;
  /** 宽度受限时让文案换行或单行省略；不传则保留原有布局和宽度 morph。 */
  labelOverflow?: "wrap" | "truncate";
  /** 不做按压缩放或变形；点击、颜色与触觉反馈照常。 */
  static?: boolean;
  /** 危险语义色：ghost 底红字（原 antd text danger 的落位，替代散落的 colorError 内联） */
  danger?: boolean;
}

// 轮廓、底面和文案沿用同一次 Motion 手势；原生按钮的命中盒不参与缩放。
const press: TargetAndTransition = {
  "--button-press": 1,
  transition: { duration: motionTokens.duration.instant, ease: [...motionTokens.ease.standard] },
};
const pressRest = { "--button-press": 0 };
// 响应式文案由 CSS 决定宽度；观察已钳制的内容再反写槽宽会锁住回宽。
const noWidthMeasurement = { current: null };

/**
 * 拆出 children 的前置 icon（首个非空白节点是元素即视为 icon，即「icon+文案内联」形态）。
 * 命中时返回 icon 与剩余内容（rest 为空表示纯 icon 钮）；无前置 icon 返回 null，loading 走文案前插入。
 */
function splitLeadingIcon(children: ReactNode): { icon: ReactNode; rest: ReactNode } | null {
  const nodes = Children.toArray(children);
  let start = 0;
  while (start < nodes.length && typeof nodes[start] === "string" && !/\S/.test(nodes[start] as string)) start++;
  if (start >= nodes.length || !isValidElement(nodes[start])) return null;
  const icon = nodes[start];
  const rest = [...nodes.slice(0, start), ...nodes.slice(start + 1)];
  return { icon, rest: rest.length > 0 ? rest : null };
}

/** loading spinner（reduced-motion 降级为淡入淡出）；icon 兑换与文案前插入两形态共用 */
function Loader({ reduced }: { reduced: boolean }) {
  return <motion.span key="loader" className={styles.loader} aria-hidden="true" initial={reduced ? { opacity: 0 } : { opacity: 0, scale: .6 }} animate={{ opacity: 1, scale: 1 }} exit={reduced ? fadeOut : { ...iconOut, scale: .8 }} transition={reduced ? { duration: motionTokens.duration.instant } : iconEnter}><span className={styles.spinner} /></motion.span>;
}

function LabelPhase({ children, icon, reduced, ref }: { children: ReactNode; icon: boolean; reduced: boolean; ref?: Ref<HTMLSpanElement> }) {
  const present = useIsPresent();
  return <motion.span ref={ref} className={styles.labelPhase} aria-hidden={present ? undefined : true} initial={reduced ? fadeIn : icon ? iconIn : textIn} animate={rest} exit={reduced ? fadeOut : icon ? iconOut : textOut} transition={reduced ? { duration: motionTokens.duration.instant } : icon ? iconEnter : { duration: motionTokens.duration.standard, ease: [...motionTokens.ease.enter] }}>{children}</motion.span>;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant = "primary", size = "md", loading = false, block = false, labelOverflow, static: staticPress = false, danger = false, disabled, children, onClick,
    style: { background, backgroundColor, borderColor, boxShadow, ...style } = {}, ...props },
  ref,
) {
  const reduceMotion = useReducedMotion() ?? false;
  const contentRef = useRef<HTMLSpanElement>(null);
  const key = labelKey(children);
  const width = useMorphWidth(labelOverflow ? noWidthMeasurement : contentRef, key, reduceMotion);
  // Radix asChild 带入浮层锚点标记。锚点保留纯颜色反馈，不播放按压动效。
  const popup = props["aria-haspopup"];
  const anchorsLayer = (popup !== undefined && popup !== false && popup !== "false") || props.role === "combobox" || (props as Record<string, unknown>)["data-state"] !== undefined;
  // 前置 icon 拆分：loading 时 spinner 原位换 icon；无前置 icon 才走「文案前插入」
  const split = splitLeadingIcon(children);
  const labelNode = split ? split.rest : children;
  const inert = disabled || loading || props["aria-disabled"] === true || props["aria-disabled"] === "true";
  const canPress = !staticPress && !reduceMotion && !anchorsLayer && !inert;
  const overflowClass = labelOverflow === "wrap" ? styles.labelWrap : labelOverflow === "truncate" ? styles.labelTruncate : undefined;
  const classes = [styles.button, styles[variant], styles[size], block && styles.block, danger && styles.dangerTone, overflowClass, className].filter(Boolean).join(" ");

  return (
    <motion.button
      ref={ref}
      tabIndex={props.tabIndex ?? 0}
      className={classes}
      // 危险语义 → 触觉委托给 confirm 双脉冲（haptics.ts resolveHapticPattern），区别于普通 tap
      data-haptic={danger ? "confirm" : undefined}
      disabled={disabled}
      aria-busy={loading || undefined}
      style={{ ...pressRest, ...style }}
      whileTap={canPress ? press : undefined}
      transition={motionTokens.spring.snappy}
      {...props}
      // Loading keeps the button focusable (a disabled button would drop keyboard focus mid-action) and swallows presses instead.
      aria-disabled={loading || props["aria-disabled"] || undefined}
      onClick={loading ? event => event.preventDefault() : onClick}
      // 触觉反馈由 installHapticFeedback 全局委托承担（haptics.ts）——勿在组件层再挂，
      // 否则同一按下会双震
    >
      {/* 只缩放装饰面与文案。底色等绘制覆盖随面走；尺寸、布局、事件和 ref 仍属原生按钮。 */}
      <span className={styles.surface} data-button-surface aria-hidden="true" style={{ background, backgroundColor, borderColor, boxShadow, borderRadius: style.borderRadius }} />
      <span className={styles.content}>
        <motion.span className={styles.labelSlot} style={{ width: labelOverflow ? "auto" : width }}>
          <span ref={contentRef} className={styles.labelContent}>
            {split ? (
              // 前置 icon 独立占位，loading 时 spinner 原位换 icon，不并排
              <span className={styles.iconSlot}>
                <AnimatePresence initial={false}>
                  {loading ? <Loader reduced={reduceMotion} /> : (
                    <motion.span key="icon" className={styles.iconSwap} aria-hidden="true" initial={reduceMotion ? fadeIn : iconIn} animate={rest} exit={reduceMotion ? fadeOut : iconOut} transition={reduceMotion ? { duration: motionTokens.duration.instant } : iconEnter}>{split.icon}</motion.span>
                  )}
                </AnimatePresence>
              </span>
            ) : (
              <AnimatePresence initial={false}>
                {loading ? <Loader reduced={reduceMotion} /> : null}
              </AnimatePresence>
            )}
            {labelNode != null && (
              <AnimatePresence mode="popLayout" initial={false}>
                <LabelPhase key={key} icon={!/\S/.test(key.replace(/<[^>]*>/g, ""))} reduced={reduceMotion}>{labelNode}</LabelPhase>
              </AnimatePresence>
            )}
          </span>
        </motion.span>
      </span>
    </motion.button>
  );
});

Button.displayName = "Button";

export default Button;
