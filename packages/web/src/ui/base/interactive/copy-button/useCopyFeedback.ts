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

// uiarc 源码组件，2026-10-15 起全量自管（src/ui/base/interactive/，脱离 registry）。
// 本地修改：copy 走 copyTextToClipboard（保留 execCommand 降级），并透传可选 html
// （富文本槽——消息复制按浏览器原生语义写双格式，见 clipboard.ts 头注）。
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { copyTextToClipboard } from "@/core/utils/clipboard";
import { hapticTap } from "@/core/notifications/haptics";

export type CopyFeedbackState = "idle" | "copied" | "error";

/** 复制反馈复位时长（ms）：从「已复制」回到 idle 的停留时间 */
const COPY_FEEDBACK_RESET_MS = 1900;

/** Shared clipboard state for actions that render their own button or menu. */
export function useCopyFeedback(duration = COPY_FEEDBACK_RESET_MS) {
  const [state, setState] = useState<CopyFeedbackState>("idle");
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const timeout = useRef<ReturnType<typeof setTimeout> | null>(null);

  const reset = useCallback(() => {
    if (timeout.current) clearTimeout(timeout.current);
    timeout.current = null;
    setState("idle");
    setActiveKey(null);
  }, []);

  useEffect(() => () => {
    if (timeout.current) clearTimeout(timeout.current);
  }, []);

  const copy = useCallback(async (value: string, key = "default", html?: string) => {
    if (timeout.current) clearTimeout(timeout.current);
    setActiveKey(key);
    const ok = await copyTextToClipboard(value, html);
    // 复制结果本身不可见，轻震确认「已在剪贴板」（失败不震，错误态由图标呈现）
    if (ok) hapticTap();
    setState(ok ? "copied" : "error");
    timeout.current = setTimeout(reset, duration);
    return ok;
  }, [duration, reset]);

  return { state, activeKey, copy, reset };
}
