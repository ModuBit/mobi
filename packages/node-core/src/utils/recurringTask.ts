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
 * 进程内周期任务原语（pending #135 层 1，mcp-mgmt 票 06）——统一散落各处自管
 * setInterval 的三件事。~50 行工具，不是框架。
 *
 * 统一的三件事：
 * - unref() 纪律（缺省 true）：timer 不 hold 事件循环，进程可自然退出
 * - tick 抛错不掀翻进程：错误逐拍隔离，归因 name 记日志（或注入 onTickError 自定义）
 * - 注册皆可逆（#366）：句柄即 disposer，stop 幂等，停止后不再触发
 *
 * 明确不做的（防后人当框架扩张）：
 * - 不含 deadline/调度语义——到点判定留在调用方的事实源字段（IdleTimer 教训：
 *   事实源是字段不是 timer，timer 只做驱动）。本原语只把注入时钟的当前读数递给
 *   tick，比较与裁决都发生在调用方
 * - 不做 cron/持久化——那是 #130 自动化档位的持久化调度器（pending #135 层 2），
 *   它是本原语的消费者，不是被统一对象
 */

import { logger } from '../logger';

/** 周期任务选项 */
export interface RecurringTaskOptions {
    /** 任务名（日志归因维度） */
    name: string;
    /** 触发周期（毫秒）；注册后首拍在 intervalMs 之后，不立即执行 */
    intervalMs: number;
    /** 是否 unref（不 hold 事件循环，进程可自然退出）；缺省 true */
    unref?: boolean;
    /**
     * 每拍执行的回调。nowMs 为注入时钟的当前读数——调用方拿它与自己的事实源
     * 字段（如 expiresAt）比较做到点判定，本原语不做任何调度裁决
     */
    tick: (nowMs: number) => void;
    /** tick 抛错时的归因回调；缺省走 logger.warn（带 name） */
    onTickError?: (error: unknown, name: string) => void;
    /** 时间源注入（fake clock 测试口，SupervisorDeps.now 先例）；缺省 Date.now */
    now?: () => number;
}

/** 周期任务句柄（#366：句柄即 disposer） */
export interface RecurringTaskHandle {
    /** 幂等停止；停止后不再触发任何 tick */
    stop: () => void;
}

export function recurringTask(options: RecurringTaskOptions): RecurringTaskHandle {
    const { name, intervalMs, unref = true, tick, onTickError, now = Date.now } = options;

    // 默认错误出口：带 name 归因记 warn；调用方可注入 onTickError 自定义
    const reportError: (error: unknown, name: string) => void =
        onTickError ?? ((error) => logger.warn(`[recurringTask:${name}] tick 抛错（已隔离，下拍继续）`, error));

    const runTick = (): void => {
        try {
            tick(now());
        } catch (error) {
            // 逐拍隔离：本拍错误不终止后续周期（放任上抛会以 uncaughtException 掀翻进程）
            try {
                reportError(error, name);
            } catch (handlerError) {
                // onTickError 是调用方代码，自身抛错也不能打破「不掀翻进程」承诺
                logger.warn(`[recurringTask:${name}] onTickError 自身抛错（已隔离）`, handlerError);
            }
        }
    };

    const timer: ReturnType<typeof setInterval> = setInterval(runTick, intervalMs);
    // unref 未必在场（fake timers / 运行时差异），防御性调用
    if (unref) timer.unref?.();

    let stopped = false;
    return {
        stop: (): void => {
            if (stopped) return; // 幂等
            stopped = true;
            clearInterval(timer);
        },
    };
}
