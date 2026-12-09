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

import { randomUUID } from 'node:crypto'
import { EnhancedMode } from "./types";
import {
    startup,
    query,
    type Options,
    type Query,
    type WarmQuery,
    type SDKMessage,
    type SDKSystemMessage,
    type SDKUserMessage,
    type SDKUserMessageReplay,
    type SDKAssistantMessage,
    type SDKPartialAssistantMessage,
    type SDKResultMessage,
    type SDKCompactBoundaryMessage,
    type SDKConversationResetMessage,
    type McpServerConfig,
    type Settings,
    type ElicitationRequest,
    type ElicitationResult,
} from '@anthropic-ai/claude-agent-sdk'
import { formatPluginError } from "./utils/capabilityDiscovery";
import { claudeCheckSession } from "./utils/claudeCheckSession";
import { join } from 'node:path';
import { parseSpecialCommand, checkDangerousCommand } from "../parsers/specialCommands";
import { logger } from '@mobi/node-core/logger'
import { configuration } from '@mobi/node-core/configuration'
import { PushableAsyncIterable } from "@mobi/node-core/utils/PushableAsyncIterable";
import { resolveTranscriptPath } from "@mobi/node-core/claudeSdk/transcriptPath";
import { awaitFileExist } from "../modules/watcher/awaitFileExist";
import { buildAppendSystemPrompt } from "./utils/systemPrompt";
import type { PermissionResult } from "@mobi/node-core/claudeSdk/types";
import type { PermissionUpdate } from "@anthropic-ai/claude-agent-sdk";
import type { SDKUIHints } from "@mobi/shared";
import { isAbortedTerminalReason, isObject, isTimedShellTool, type CommandLifecycleState, type TaskExecutionDuration } from "@mobi/shared";
import { BUNDLED_PLUGINS, buildBundledPluginOptions } from "@mobi/node-core/runtime/bundledPlugins";
import { getClaudeExecutablePath } from "@mobi/node-core/claudeSdk/claudeExecutable";
import { wrapCommand, cleanupSandbox, spawnWithTimeout } from "../modules/sandbox/sandboxManager";
import { StreamSnapshotSender, type ContentBlock } from './utils/streamSnapshotSender'
import { AssistantPartialAssembler } from './utils/assistantPartialAssembler'
import { MOBI_CORE_SERVER_NAME } from '@mobi/shared'
import type { CacheStatus } from '@mobi/shared'
import type { FastModeDisabledReason, FastModeState } from '@mobi/shared'
import { buildClaudeFeatureEnv } from './featureFlags'
import { pushUserMessage } from './utils/pushUserMessage'
import type { PushOrigin } from './utils/stopAction'
import type { PromptPayload } from '@mobi/node-core/utils/promptBuilder'
import { StreamUsageCapture, injectUsageFromStream } from './utils/streamUsageCapture'
import { stripBunDebuggerEnv } from '@mobi/node-core/utils/spawnMobiCli'
import { isRewindRefusalError, extractRewindRefusalFromResult } from './utils/rewindRefusal'
import { buildCacheStatusFromSessionStart } from './utils/cacheStatus'
import type { ForkActivationPlan } from './utils/forkActivation'
import { observeCrossSessionDelivery } from './utils/crossSessionDelivery'
import type { CrossSessionDelivery } from '@mobi/shared'

/**
 * 特殊命令处理结果
 */
export type SpecialCommandResult = {
    /** 是否已处理（不需要继续发送给 SDK） */
    handled: boolean
    /** 是否需要退出（如 /clear） */
    shouldExit: boolean
    /** 是否是 /compact 命令 */
    isCompact: boolean
}

/**
 * 特殊命令处理上下文
 */
export type SpecialCommandContext = {
    onClear: () => void
    onCompactStart: () => void
    /** localIds：本批用户消息的 mobi localId，随 !cmd 注入文本一并绑定 native_id */
    executeBash: (cmd: string, localIds: string[]) => Promise<void>
    onReady: () => void
}

/**
 * 创建特殊命令处理上下文
 */
export function createSpecialCommandContext(
    opts: {
        onCompletionEvent?: (message: string) => void
        onContextCleared?: () => void
        onSessionReset?: () => void
        /** /compact 开始：转 launcher 幂等收口（与 system:status{compacting} 双源同汇） */
        onCompactStart?: () => void
        onReady: () => void
    },
    executeBash: (cmd: string, localIds: string[]) => Promise<void>
): SpecialCommandContext {
    return {
        onClear: () => {
            if (opts.onContextCleared) {
                opts.onContextCleared()
            } else {
                opts.onCompletionEvent?.('Context was reset')
            }
            opts.onSessionReset?.()
        },
        onCompactStart: () => {
            // 统一 started 信号：转 launcher 幂等收口（与 system:status{compacting} 双源同汇，
            // 同一次压缩只发一次 compact-started）。替代退役的 'Compaction started' 字符串事件。
            opts.onCompactStart?.()
        },
        executeBash,
        onReady: opts.onReady,
    }
}

/**
 * 统一处理特殊命令（/clear、/compact、!bash）
 * @param message 用户消息
 * @param context 处理上下文
 * @returns 处理结果
 */
export async function handleSpecialCommand(
    message: string,
    context: SpecialCommandContext,
    localIds: string[] = []
): Promise<SpecialCommandResult> {
    const special = parseSpecialCommand(message)

    // /clear: 重置 session，退出当前循环
    if (special.type === 'clear') {
        context.onClear()
        return { handled: true, shouldExit: true, isCompact: false }
    }

    // /compact: 标记为 compact 命令，继续发送给 SDK
    if (special.type === 'compact') {
        logger.debug('[claudeRemote] /compact command detected')
        context.onCompactStart()
        return { handled: true, shouldExit: false, isCompact: true }
    }

    // !bash: 本地执行，继续等待下一条消息
    if (special.type === 'bash' && special.command) {
        await context.executeBash(special.command, localIds)
        context.onReady()
        return { handled: true, shouldExit: false, isCompact: false }
    }

    // 普通消息，发送给 SDK
    return { handled: false, shouldExit: false, isCompact: false }
}

/** !bash 合成 tool call ID 的前缀 */
const BASH_TOOL_CALL_PREFIX = '!bash_'

// 仅填充 sdkToLogConverter/normalizeAgent 所需的 message.content，其余字段省略
function createBashToolUseMessage(toolCallId: string, command: string): SDKAssistantMessage {
    return {
        type: 'assistant',
        message: {
            role: 'assistant',
            content: [{ type: 'tool_use', id: toolCallId, name: 'Bash', input: { command } }],
        },
        parent_tool_use_id: null,
        session_id: '',
    } as unknown as SDKAssistantMessage
}

// 仅填充 sdkToLogConverter/normalizeAgent 所需的 message.content，其余字段省略
function createBashToolResultMessage(
    toolCallId: string,
    content: string,
    isError: boolean,
): SDKUserMessage {
    return {
        type: 'user',
        message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: toolCallId, content, is_error: isError }],
        },
        parent_tool_use_id: null,
        session_id: '',
    } as unknown as SDKUserMessage
}

/**
 * 转义 XML 特殊字符（& < >），避免 bash 输出里的尖括号破坏标签解析。
 * 仅用于注入文本的 stdout/stderr/命令体，标签名本身不转义。
 */
function escapeXml(s: string): string {
    return s.replace(/[&<>]/g, c => c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;')
}

/**
 * 构造「!bash 输出注入 SDK context」的 user 消息文本。
 * 对齐 Claude CLI 的 processBashCommand 原生格式：用模型训练即识别的结构化标签
 * bash-input / bash-stdout / bash-stderr 包裹命令与输出（stdout/stderr 分离、同行），
 * 比自然语言更省 token、解析更稳。CLI 本还在前面加一条 local-command-caveat
 * （「DO NOT respond…」），那是配合 shouldQuery:false 用的——mobi 走 A 路（注入即响应），
 * 故改用一句简短的「已执行、无需重复执行」框定，既防止模型再用 Bash 工具重跑，
 * 又不与「期待模型响应」的语义冲突。
 */
export function buildBashInjectionText(command: string, stdout: string, stderr: string, hasError: boolean): string {
    const status = hasError ? '（执行失败/有错误输出）' : ''
    const out = stdout.trim()
    const err = stderr.trim()
    const stdoutTag = `<bash-stdout>${escapeXml(out)}</bash-stdout>`
    const stderrTag = `<bash-stderr>${escapeXml(err)}</bash-stderr>`
    return [
        `用户在本地用 ! 前缀执行了以下 bash 命令${status}（已执行，无需重复执行）：`,
        `<bash-input>${escapeXml(command)}</bash-input>`,
        `${stdoutTag}${stderrTag}`,
    ].join('\n')
}

/**
 * 对用户消息进行预处理：
 * 将 $...$ 替换为 \(...\)，避免触发 Claude API 的 prompt injection 过滤器。
 * \( ... \) 与 $ ... $ 是等价的 LaTeX 行内公式语法。
 */
export function sanitizeUserMessage(message: string): string {
    // 匹配成对的 $（排除已转义的 \$ 和块级 $$...$$），中间不含换行或另一对 $
    return message.replace(/(?<!\\)\$(?!\$)([^$\n]+?)(?<!\$)\$(?!\$)/g, '\\($1\\)')
}

/** 对双形态 prompt 产物统一做 $...$ → \(...\) 转义：
 *  string 原样转义；数组形态仅对 text 元素的文本逐个应用同一转义，
 *  image 元素（base64 源）原样保留、元素顺序不变——保证「同句正文带图与否」行为一致 */
export const sanitizePayload = (p: PromptPayload): PromptPayload =>
    typeof p === 'string'
        ? sanitizeUserMessage(p)
        : p.map(el => el.type === 'text' ? { ...el, text: sanitizeUserMessage(el.text) } : el)

/** 特殊命令（/clear /compact !bash）只可能出现在 string 形态 payload（命令均以纯文本入队）；
 *  数组 payload 恒为普通消息，返回空串走 handleSpecialCommand 的「普通消息」分支 */
const asCommandText = (p: PromptPayload): string =>
    typeof p === 'string' ? p : ''

/** 判别 isReplay 回显消息（CC 接收确认信号，nativeAckAt 数据源）。
 *  回显 uuid = 当初 push 时预设的 nativeId；launcher onMessage 据此拦截并转 ack 上报。 */
export function isReplayUserMessage(message: SDKMessage): message is SDKUserMessageReplay {
    return message.type === 'user' && (message as SDKUserMessageReplay).isReplay === true
}

/** 本 turn 是否已产出「模型输出」（撤回复验判据，批次 A §5.3）：
 *  stream_event/assistant 为准；result/system/user/replay 不算（user 含 isReplay 回显）。 */
export function shouldCountAsTurnOutput(message: SDKMessage): boolean {
    return message.type === 'stream_event' || message.type === 'assistant'
}

/** turn 追踪状态（批次 A 撤回，launcher 持有）。均为单值标量（spec D10 内存纪律）：
 *  - hasOutput：本 turn 是否已产出模型输出，sdkOutputLoop 的 onTurnOutput 置位、result 复位；
 *  - lastPushedNativeId：最近一次 push 用户消息的 nativeId（丢失只降级为不撤回，不会误删）。 */
export interface TurnTrackingState {
    hasOutput: boolean
    lastPushedNativeId: string | null
}

/** command_lifecycle 帧 → lifecycle fact 的状态映射。
 *  CC 对排队消息（push 时预设的 command_uuid = nativeId）的生命周期回执：
 *  started → processing、completed → done、cancelled / discarded / refused 直传；
 *  terminal_reason 开放透传（上游 Open set，U-13，转 fact 的 terminalReason 供 web 标注）；
 *  queued 不上报（daemon 已有初始排队态），非法/缺字段返回 null。 */
export function commandLifecycleToFact(
    message: unknown
): { nativeId: string; state: CommandLifecycleState; terminalReason?: string } | null {
    if (typeof message !== 'object' || message === null) return null
    const m = message as { type?: unknown; command_uuid?: unknown; state?: unknown; terminal_reason?: unknown }
    if (m.type !== 'command_lifecycle') return null
    if (typeof m.command_uuid !== 'string' || m.command_uuid.length === 0) return null
    const s = m.state
    let state: CommandLifecycleState
    if (s === 'started') state = 'processing'
    else if (s === 'completed') state = 'done'
    else if (s === 'cancelled' || s === 'discarded' || s === 'refused') state = s
    else return null
    // terminal_reason 开放透传（上游 Open set，U-13）
    return typeof m.terminal_reason === 'string' && m.terminal_reason.length > 0
        ? { nativeId: m.command_uuid, state, terminalReason: m.terminal_reason }
        : { nativeId: m.command_uuid, state }
}

function readResumeSessionId(claudeArgs: string[] | undefined): string | null {
    if (!claudeArgs) return null;

    for (let i = 0; i < claudeArgs.length; i++) {
        if (claudeArgs[i] !== '--resume' && claudeArgs[i] !== '-r') continue;

        const nextArg = claudeArgs[i + 1];
        if (nextArg && !nextArg.startsWith('-') && nextArg.includes('-')) return nextArg;

        logger.debug('[claudeRemote] Found --resume without session ID - not supported in remote mode');
        return null;
    }

    return null;
}

/**
 * fork 激活轮的 SDK 启动三值（fork-session spec §5.2，纯函数便于单测锁定契约）：
 * forkSession 恒 true（SDK 约束 sessionId+resume 组合必须携带）、
 * resumeSessionAt 指分叉锚点、sessionId 指预生成 fork id。
 * resume 起点不经此处——resolveStartupTarget 恒取 forkFrom.parentNativeId（绕过守卫）。
 */
export function buildForkStartupFields(plan: ForkActivationPlan): {
    forkSession: true
    resumeSessionAt: string
    sessionId: string
} {
    return {
        forkSession: true,
        resumeSessionAt: plan.anchorNativeId,
        sessionId: plan.forkNativeId,
    }
}

/**
 * 解析本轮 query 的 resume 起点（纯函数便于单测）：
 * - fork 激活轮：恒取 forkFrom.parentNativeId，**完全绕过 claudeCheckSession 守卫**——
 *   守卫检查的是 mobi 行自身的 nativeSessionId（fork 预生成 id 无 transcript，必判失败
 *   → startFrom=null → 退化成新会话而非 fork）。fork 激活的权威数据是 forkFrom 簿记，
 *   不依赖 claudeArgs 里的 --resume（该值是 daemon spawn 时传的 fork 行预生成 id，
 *   只用于 bootstrapSession 绑定 mobi 行，激活不消费它）
 * - 普通轮：优先恢复已绑定的记录，其次尝试显式 --resume；都不存在才新开，并保留缺失事实。
 */
export function resolveStartupTarget(opts: {
    forkActivation?: ForkActivationPlan | null
    sessionId: string | null
    path: string
    claudeArgs?: string[]
    rewind?: RemoteRewindPlan
}): { resume: string | null; historyUnavailable: boolean } {
    if (opts.forkActivation) return { resume: opts.forkActivation.parentNativeId, historyUnavailable: false }
    // 截断必须由 SDK 对原记录执行或明确拒绝，不能在一个新会话里回报截断成功。
    if (opts.rewind && opts.sessionId) return { resume: opts.sessionId, historyUnavailable: false }
    if (opts.sessionId && claudeCheckSession(opts.sessionId, opts.path)) {
        return { resume: opts.sessionId, historyUnavailable: false }
    }
    const explicitResume = readResumeSessionId(opts.claudeArgs)
    if (explicitResume && explicitResume !== opts.sessionId && claudeCheckSession(explicitResume, opts.path)) {
        return { resume: explicitResume, historyUnavailable: false }
    }
    return { resume: null, historyUnavailable: Boolean(opts.sessionId || explicitResume) }
}

/** SDK 握手或迭代抛出的结构化启动失败；不从 stderr/异常文案猜测。 */
export function sdkStartupFailureReason(error: unknown): string | undefined {
    if (isObject(error) && error.errorClass === 'error_result' && typeof error.startupFailureReason === 'string') {
        return error.startupFailureReason
    }
    return undefined
}

function handleStreamEvent(
    message: SDKPartialAssistantMessage,
    snapshotSender: StreamSnapshotSender,
    fallbackModel?: string,
): void {
    const event = message.event;
    const parentToolUseId = message.parent_tool_use_id;
    const sdkUuid = message.uuid;

    if (event.type === 'message_start') {
        snapshotSender.clearBuffers();
        snapshotSender.setSnapshotOpts({
            parentToolUseId: parentToolUseId || undefined,
            model: event.message.model || fallbackModel,
            sdkUuid,
            // Anthropic 为本条 message 分配的 id：snapshot 写入 message.id，前端 resolveMessageCache
            // 据此精确清理同 id 的 snapshot（取代脆弱的 parentUuid 关联——见 streaming.md 坑 2）。
            // SDKPartialAssistantMessage 的 parent_tool_use_id 总是 null（官方文档），故 snapshot 永远
            // 走主链 lastUuid，而 full 走各自 parent_tool_use_id 路径，parentUuid 必然漂移。
            messageId: event.message.id,
        });
    } else if (event.type === 'message_stop') {
        snapshotSender.flush();
    } else if (event.type === 'content_block_start') {
        // narrow 后 event.index 必为 number
        const block = event.content_block;
        if (block?.type === 'text') {
            snapshotSender.startBlock(event.index, 'text');
        } else if (block?.type === 'thinking') {
            snapshotSender.startBlock(event.index, 'thinking');
        } else if (block?.type === 'tool_use') {
            // tool_use 的 id/name 在 content_block_start 齐全；input 随 input_json_delta 累积，
            // content_block_stop 后随 snapshot 下发 → 前端建 running block（不等 type:'assistant' 完整消息）
            snapshotSender.startBlock(event.index, 'tool_use', { id: block.id, name: block.name });
        }
    } else if (event.type === 'content_block_delta') {
        const delta = event.delta;
        if (delta?.type === 'text_delta') {
            snapshotSender.append(event.index, delta.text);
        } else if (delta?.type === 'thinking_delta') {
            snapshotSender.append(event.index, delta.thinking);
        } else if (delta?.type === 'input_json_delta') {
            // tool_use 的 input 分片流式，累积到完整 JSON（content_block_stop 后才进 snapshot）
            // typeof 校验字段名：SDK 类型对 input_json_delta 未严格导出，防止字段名差异致 undefined 混入
            const chunk = delta.partial_json;
            if (typeof chunk === 'string' && chunk) snapshotSender.append(event.index, chunk);
        }
    } else if (event.type === 'content_block_stop') {
        snapshotSender.endBlock(event.index);
    }
}

/**
 * 将 Promise 与 AbortSignal 竞争，signal abort 时返回 fallback
 */
function abortable<T>(promise: Promise<T>, signal: AbortSignal, fallback: T): Promise<T> {
    if (signal.aborted) return Promise.resolve(fallback)
    return Promise.race([
        promise,
        new Promise<T>((resolve) => {
            signal.addEventListener('abort', () => resolve(fallback), { once: true })
        }),
    ])
}

/**
 * 双循环共享上下文，用于 sdkOutputLoop 和 userInputLoop 之间通信
 */
export interface LoopContext {
    /** 是否为 /compact 命令（sdkOutputLoop 读取后重置） */
    isCompactCommand: boolean
    /**
     * 是否已有输入 push。提前激活（spec 2026-08-28）后 query attach 早于首条消息，
     * 启动 init 不再代表 turn 运行——init 仅在 hasInput 时置 running=true，
     * 否则无 turn 即无 result 复位，web 会永久显示「运行中」。
     */
    hasInput: boolean
    /**
     * 首条消息的模型名（stream_event 缺 model 时 snapshot 标注兜底）。
     * 提前激活后循环先于 initial 启动，构造参数不可得——由 claudeRemote 在
     * initial 处理完成后回填（handleStreamEvent 读取本字段，不再走 opts.initialModel）。
     */
    initialModel?: string
    /**
     * 本 turn 是否出现过压缩活动（system:status{compacting}，手动/自动都置位）。
     * result 时与 isCompactCommand 一起触发 onCompactCompleted 兜底——auto 压缩被中止
     * （Stop/断连）时无 compact_boundary 也无 isCompactCommand，缺此标志 web 端
     * compact-started 扫不到任何终态，sender 永久禁用。消费处重置。
     */
    compactStarted: boolean
}

/**
 * SDK 输出循环：持续拉取 SDK 消息并分发
 * 不再阻塞等待用户输入，后台任务产生的消息可被即时处理
 */
export async function sdkOutputLoop(
    response: Query,
    ctx: LoopContext,
    opts: {
        path: string
        onMessage: (message: SDKMessage) => void
        snapshotSender: StreamSnapshotSender
        /**
         * snapshot 发射口（full/delta/stream-end 三类出口），launcher 映射到 socket 协议。
         * stream-end 由本循环在 markFullDelivered 后发（见上方 assistant 分支注释）。
         */
        onSnapshot: (out: import('./utils/streamSnapshotSender').SnapshotOut) => void
        onSessionFound: (id: string) => void
        onReady: () => void
        onRunningChange: (running: boolean) => void
        onCompletionEvent?: (message: string) => void
        /**
         * compact 结束（result 到达）时触发，无论成功失败。
         * 发结构化 compact-completed 事件，作为 web 端退出压缩态的兜底完成信号——
         * 失败路径（如 "Not enough messages to compact."）无 compact_summary，靠此解禁输入。
         */
        onCompactCompleted?: () => void
        /**
         * compact 开始信号（统一手动/自动两条路径的 started 源）：
         * SDK `system:status {status:'compacting'}` 到达时触发（2026-09-05 实测，0.3.259）。
         * 手动 /compact 另有 specialCommand 路径提前触发，双源幂等收口在 launcher（CompactStartGate）。
         * 注意：实测该消息可先于 init 到达，处理不得依赖 init。
         */
        onCompactStart?: () => void
        /** 中止信号，外部调用 abort() 时停止迭代 */
        signal?: AbortSignal
        /**
         * 迭代结束（含 abort/异常）时若当前 message 的完整 full 未下发且有累积内容，触发补全落库。
         * pending 内容由调用方 convertSnapshot 成 RawJSONLines 后 sendClaudeSessionMessage 下发。
         */
        onAbortFlush?: (pending: { blocks: ContentBlock[]; model?: string; parentToolUseId?: string; messageId?: string }) => void
        /**
         * 上下文用量上报触发（每轮 result 一次，零额外 API）。launcher 从 resultMsg 的
         * usage / modelUsage / total_cost_usd 本地组装 ContextUsage。**不调用** SDK getContextUsage
         * （其内部 count_tokens / Haiku 兜底请求会撑爆限流）。
         *
         * compact 的 result 跳过此回调（其 usage 是「压缩这一步」的调用，不反映压缩后占用），
         * 改由 onCompactBoundary 用 post_tokens 上报压缩后真实占用。
         */
        onContextUsage?: (resultMsg: SDKResultMessage, isCompact: boolean) => void
        /** 快速模式执行态（result 帧的 SDK 权威值，与 turn 完成与否无关） */
        onFastModeState?: (state: FastModeState | undefined, reason: FastModeDisabledReason | undefined) => void
        /**
         * compact_boundary 到达时触发，携带压缩后 token（compact_metadata.post_tokens）。
         * launcher 用它 + 上次记忆的 maxTokens/costUsd 组装 ContextUsage 上报。
         * post_tokens 为可选字段（失败时缺失）→ 传入 undefined，launcher 保持上一轮读数。
         */
        onCompactBoundary?: (postTokens: number | undefined) => void
        /**
         * conversation_reset 帧到达时触发（/clear、plan 退出清除上下文、fresh session、
         * onboarding 四种流）。SDK 指引「无论 trigger 是什么都应 reset」——CC 侧对话树
         * 已重置，不清则水位/记忆从此失真。launcher 接线与 onContextCleared 同一收口
         * （applyContextReset 幂等，mobi 自身 /clear 走 specialCommand 拦截不产生本帧，
         * 双路径天然无重复）。trigger/user_message_uuid/timestamp 仅 informational，
         * 不参与判定。
         */
        onConversationReset?: (info: { trigger?: string; newConversationId: string }) => void
        /**
         * 已合成横幅的 plugin_errors 内容签名（会话级去重）：query 重启（output style
         * 切换/模式切换/resume）init 重带相同错误，不拦则横幅随重启次数线性堆叠。
         * 由外层会话作用域持有并跨输出循环传入
         */
        synthesizedPluginErrorContents?: Set<string>
        /**
         * turn 输出观测（批次 A 撤回复验判据）：本 turn 一旦有模型输出即触发。
         * launcher 置位 turnTracking.hasOutput，stopKind='turn' 停止时据此区分撤回与中断。
         */
        onTurnOutput?: () => void
        /**
         * rewind refusal 检测（路径 B，spec E1）：startup 成功但首个 result 是
         * error_during_execution 且 message 以 refusal 前缀开头时触发。
         * launcher 做 corrective 回报（emitRewindCompleted(false, refused)）。
         */
        onRewindRefusal?: (msg: string) => void
    },
): Promise<void> {
    let queryStarted = false;

    /**
     * native 会话文件 → onSessionFound 收口（init 与 conversation_reset 共用）：
     * 文件可能尚未落盘（提前激活 / CC 刚切换对话文件），awaitFileExist 等待（超时 10s）
     * 后异步上报，不阻塞输出循环。消费方幂等（launcher 的 applySessionIdBinding 同 id
     * 不重复触发；scanner 首启 vs onNewSession 分流）
     */
    const trackSessionFile = (sessionId: string): void => {
        logger.debug(`[sdkOutputLoop] Waiting for session file: ${sessionId}`);
        const resolved = resolveTranscriptPath(sessionId, opts.path);
        if (!resolved.ok) {
            logger.debug(`[sdkOutputLoop] Cannot resolve transcript path (${resolved.reason}): ${sessionId}`);
            return;
        }
        void awaitFileExist(resolved.path)
            .then((found) => {
                logger.debug(`[sdkOutputLoop] Session file found: ${sessionId} ${found}`);
                opts.onSessionFound(sessionId);
            })
            .catch((e) => {
                logger.debug(`[sdkOutputLoop] Session file wait failed: ${sessionId}`, e);
            });
    };

    // 装配 SDK includePartialMessages 拆分的 assistant partial（同 message.id 的多 block）
    // 为一条完整消息后再分发：snapshot 是 message 级（一条累积所有 block），full 也必须是
    // message 级（一条），二者 1-vs-1 才能让前端 parentUuid 清理可靠（不漂移）。
    // 用 template.uuid（= body.uuid，SDK 分配、写进 .jsonl）作 localId，resume 去重安全；
    // 不复用 sdkUuid——那是 stream_event 的临时 uuid，不在 .jsonl，会破坏 resume。
    // usage 跨通道摆渡：message_start 捕获真实 usage（message_delta 补 output），
    // 装配 flush 时注入——assistant 消息 envelope 的 usage 是 {0,0} 占位，不注入则落库即丢
    const usageCapture = new StreamUsageCapture();
    const assembler = new AssistantPartialAssembler((msg) => {
        // full 下发前注入 thinking 的 durationMs/done：snapshot→full 是替换关系，
        // full 若不重新携带，思考完成后「思考了 X 秒」会在 full 到达时丢失（injectThinkingMeta 按
        // content 数组下标匹配 buffers 中已 done 的 thinking block）
        if (msg.type === 'assistant' && (msg as SDKAssistantMessage).message?.id) {
            opts.snapshotSender.injectThinkingMeta(msg as SDKAssistantMessage);
            injectUsageFromStream(msg as SDKAssistantMessage, usageCapture);
        }
        opts.onMessage(msg);
        // assembler 聚合输出完整 full（同 message.id 的所有 block 拼回一条，带 message.id）→
        // 标记该 message 的 snapshot 已被 full 取代，abort 时 consumePendingFull 不再补全（避免重复）。
        // 守卫 message.id：只对聚合 full（有 id）置位；透传的缺 id assistant（异常路径）不置位，
        // 让 snapshot 补全仍能处理它，避免误跳过导致内容丢失。
        // 同时发 stream-end：full 的 localId（jsonl uuid）≠ 流 sdkUuid，daemon 无法自行映射，
        // 需信号才能精确清缓存与订阅游标（否则缓存滞留 TTL、resync 误补发 → 幽灵重复气泡）
        if (msg.type === 'assistant' && (msg as SDKAssistantMessage).message?.id) {
            opts.snapshotSender.markFullDelivered();
            const streamLocalId = opts.snapshotSender.currentStreamLocalId();
            if (streamLocalId) opts.onSnapshot({ kind: 'stream-end', localId: streamLocalId });
        }
    });

    for await (const message of response) {
        // 外部中止时立即退出迭代
        if (opts.signal?.aborted) break

        if (!queryStarted) {
            queryStarted = true;
            logger.debug(`[sdkOutputLoop] First message received from SDK: ${message.type}/${('subtype' in message ? (message as { subtype: string }).subtype : '-')}`);
        }
        logger.debugLargeJson(`[sdkOutputLoop] Message ${message.type}`, message);

        // 撤回复验判据：本 turn 一旦有任何模型输出即置位（launcher 持有状态，见 TurnTrackingState）
        if (opts.onTurnOutput && shouldCountAsTurnOutput(message)) opts.onTurnOutput()

        // 处理流式事件：累积 delta 到 snapshot sender + 捕获 usage（供装配注入）
        if (message.type === 'stream_event') {
            usageCapture.capture(message);
            handleStreamEvent(message, opts.snapshotSender, ctx.initialModel);
            continue;
        }

        // 收到完整 assistant 消息时刷新快照（snapshot 通道：发当前累积的预览）
        if (message.type === 'assistant') {
            opts.snapshotSender.flush();
        }

        // 分发消息（assistant 经 assembler 聚合成一条，非 assistant 透传并触发上一个 message flush）
        assembler.submit(message);

        // 处理 system/init 消息
        if (message.type === 'system' && message.subtype === 'init') {
            // 提前激活：attach 早于首条消息，启动 init 不代表 turn 运行（见 LoopContext.hasInput）
            if (ctx.hasInput) {
                opts.onRunningChange(true);
            }

            const systemInit = message as SDKSystemMessage;

            // 等待 session 文件写入磁盘。非阻塞：提前激活后 init 到达时 jsonl 往往尚未落盘，
            // await 会阻塞输出循环最长 10s（awaitFileExist 超时），窗口内旁路流量全部积压——
            // 改为文件就绪后异步上报。消费方均对时序不敏感：handleSessionFound 仅更新
            // converter 的 sessionId（纯内存）；scanner 首次启动即在本回调内触发，
            // 其 findSessionFiles 自发现文件、readSessionLog 对缺失文件容错返回空，
            // 文件晚于 scanner 启动出现也会被 interval 重扫捕获
            if (systemInit.session_id) {
                trackSessionFile(systemInit.session_id);
            }

            // 插件加载失败可观测（SDK 0.3.283，init.plugin_errors）：此前 headless host 完全
            // 看不到，「/ 面板没命令」无法区分未安装与加载失败。合成一条 warning 级
            // informational 落库——复用 informational 渲染管线（web warning 判据横幅）。
            // CC 对 remote-worker 形态恒省略该键（省略即静默，与历史行为一致）；
            // content 多行明文（横幅 pre-wrap 渲染）。会话级按内容去重：query 重启
            // （output style 切换/模式切换/resume）init 会重带相同错误，不拦则横幅线性堆叠
            const pluginErrors = systemInit.plugin_errors;
            if (Array.isArray(pluginErrors) && pluginErrors.length > 0) {
                const content = pluginErrors.map(formatPluginError).join('\n');
                if (!opts.synthesizedPluginErrorContents?.has(content)) {
                    opts.synthesizedPluginErrorContents?.add(content);
                    logger.warn(`[sdkOutputLoop] plugin load errors:\n${content}`);
                    opts.onMessage({
                        type: 'system',
                        subtype: 'informational',
                        content,
                        level: 'warning',
                        uuid: randomUUID(),
                        session_id: systemInit.session_id ?? '',
                    } as unknown as SDKMessage);
                }
            }

            // bundled plugin 注入核对（mods-goal-channel 票 05 可观测性）：tap 信号链路
            // 依赖 bundled plugin 的 hooks 模块在 claude 进程内运行——plugins 列表缺任一
            // 必装 plugin（注入失败/CLI 过旧）时对应观测静默失效，warn 一次（含会话标识）
            // 供排查。每 launch 一次（query 重启重新 init），per-launch 幂等足够。
            // 列表元素是对象（{name, path, source}，init 实测形状），兼容字符串形态；
            // 名单单源 = node-core BUNDLED_PLUGINS（仅必装；optional 缺席合法），新增
            // bundled 插件零新增代码
            const loadedPlugins = (systemInit as { plugins?: unknown }).plugins;
            if (Array.isArray(loadedPlugins)) {
                const loadedNames = loadedPlugins.map((p) =>
                    typeof p === 'string' ? p : (p as { name?: unknown } | null)?.name,
                );
                const missing = BUNDLED_PLUGINS.filter(
                    // 精确匹配：`includes` 会让 'mobi' 被 'mobi-forked-tap' 误判为已加载
                    (name) => !loadedNames.some((n) => n === name),
                );
                if (missing.length > 0) {
                    logger.warn(`[sdkOutputLoop] bundled plugins missing from loaded plugins, transcript tap unavailable: missing=${missing.join(',')} session=${systemInit.session_id ?? 'unknown'} plugins=${JSON.stringify(loadedPlugins)}`);
                }
            }
        }

        // 处理 system/status：压缩开始信号（status:'compacting'），统一手动/自动两条路径的
        // started 源。status 消息本身 ephemeral 不透传，只转信号给 launcher 幂等收口。
        // 注意：实测该消息可先于 init 到达，处理不得依赖 init。
        if (message.type === 'system' && message.subtype === 'status') {
            if ((message as { status?: string }).status === 'compacting') {
                ctx.compactStarted = true;
                opts.onCompactStart?.();
            }
        }

        // 处理 compact_boundary：提取压缩后 token，上报压缩后真实占用。
        // 压缩这一步的 result.usage 不反映压缩后占用（见下方 result 处理跳过），故从此消息取
        // post_tokens。microcompact_boundary 无 post_tokens，不在此处理（保持现状）。
        if (message.type === 'system' && message.subtype === 'compact_boundary') {
            const meta = (message as SDKCompactBoundaryMessage).compact_metadata;
            const postTokens = typeof meta?.post_tokens === 'number' ? meta.post_tokens : undefined;
            opts.onCompactBoundary?.(postTokens);
        }

        // 处理 conversation_reset：SDK 0.3.281 起带 trigger 字段，且 sdk.d.ts 明确指引
        // 「无论 trigger 是什么都应 reset」——旧注释「不处理」的前提（三流无法区分）
        // 已失效，且不 reset 的代价是 plan 退出等 CC 侧重置后水位/记忆失真（旧占用数字
        // 挂在已清空的上下文上）。清空动作与 /clear 的 specialCommand 路径同汇
        // applyContextReset（幂等）；mobi 自身 /clear 被拦截不发给 SDK，不产生本帧，
        // 双路径无重复。trigger/user_message_uuid/timestamp 仅 informational 不判定。
        // transcript 挂接（sdk.d.ts 要求「mount a fresh transcript under new_conversation_id
        // 并重置缓存标题」）：CC 切到新对话文件后 converter/scanner 仍按旧 id 走——
        // 复用 init 的文件等待 + onSessionFound 收口（launcher 侧幂等绑定 + daemon 补行 +
        // scanner.onNewSession 切监听文件），resume 才不会丢 reset 之后的对话历史
        if (message.type === 'conversation_reset') {
            const resetMsg = message as SDKConversationResetMessage;
            logger.debug(`[sdkOutputLoop] conversation_reset trigger=${resetMsg.trigger ?? '-'}`);
            opts.onConversationReset?.({
                trigger: resetMsg.trigger,
                newConversationId: resetMsg.new_conversation_id,
            });
            trackSessionFile(resetMsg.new_conversation_id);
        }

        // 处理 result 消息：不阻塞，直接继续拉取后台消息
        if (message.type === 'result') {
            opts.onRunningChange(false);
            const resultMsg = message as SDKResultMessage;

            // rewind refusal 检测（路径 B，spec E1）：startup 成功但首个 result 是
            // error_during_execution，message 以 refusal 前缀开头。触发 onRewindRefusal
            // 让 launcher 做 corrective 回报，并短路——refusal 是 deterministic 错误，
            // 不走正常 turn 收尾（onReady/onContextUsage 处理 refusal error result 无意义）。
            // 门控于 opts.onRewindRefusal 已定义（F3 修复）：非 rewind 轮不传 onRewindRefusal，
            // 若 result 碰巧以 refusal 前缀开头也不 continue——避免跳过 onReady/onContextUsage
            // 致 UI 卡 running 态
            const refusalMsg = extractRewindRefusalFromResult(resultMsg)
            if (refusalMsg && opts.onRewindRefusal) {
                logger.warn('[sdkOutputLoop] rewind refused in result', refusalMsg)
                opts.onRewindRefusal(refusalMsg)
                continue
            }

            const { terminal_reason } = resultMsg;
            const isInterrupt = isAbortedTerminalReason(terminal_reason);

            if (isInterrupt) {
                logger.debug('[sdkOutputLoop] Interrupted');
            } else {
                logger.debug('[sdkOutputLoop] Result received');
            }

            // 读取并重置压缩标志：发结构化完成事件，web 据此退出压缩态（成功失败都发）。
            // isCompactCommand=手动 /compact；compactStarted=本 turn 出现过压缩活动（含 auto、
            // 含中止）——auto 压缩被中止时无 boundary 也无 isCompactCommand，缺此兜底
            // web 端 compact-started 扫不到终态，sender 永久禁用。
            const wasCompact = ctx.isCompactCommand
            if (ctx.isCompactCommand || ctx.compactStarted) {
                logger.debug('[sdkOutputLoop] Compaction completed');
                opts.onCompactCompleted?.();
                ctx.isCompactCommand = false;
                ctx.compactStarted = false;
            }

            // 通知就绪
            opts.onReady();

            // 快速模式执行态：result 帧携带 SDK 权威值（off/cooldown/on + 不可用原因），
            // 与 turn 是否完成无关，无条件上报（中断帧同样带）。
            opts.onFastModeState?.(resultMsg.fast_mode_state, resultMsg.fast_mode_disabled_reason);

            // 上下文用量上报：launcher 从 resultMsg 本地组装。
            // - 中断（aborted_*）：turn 未完成，usage 可能缺失/不完整，跳过，UI 保留上一轮读数。
            // - compact：用量由 compact_boundary 的 post_tokens 上报（见 onCompactBoundary），此处
            //   仍回调（isCompact=true）让 launcher 回填累计成本（compact 的 total_cost_usd），
            //   避免连续 /compact 期间 lastCostUsd 冻结。
            if (!isInterrupt) {
                opts.onContextUsage?.(message as SDKResultMessage, wasCompact);
            }
        }
    }

    // 迭代结束：snapshot 补全优先于 assembler flush，避免重复落库。
    // - 有 pending（assembler 未聚合输出完整 full，即 markFullDelivered 未置位）：用 snapshotSender
    //   的累积（stream_event 实时累积，最完整）走 onAbortFlush 补全；assembler 的 pending 是不完整
    //   partial，丢弃（不调 assembler.flush），避免与 snapshot 补全重复落库。
    // - 无 pending（full 已 delivered）：assembler.flush 输出最后一条 message 的完整聚合 full。
    //   （assistant 经 assembler 在中途遇不同 message.id / 非 assistant 时已 flush；这里兜底最后一条）
    const pendingFull = opts.snapshotSender.consumePendingFull();
    if (pendingFull) {
        opts.onAbortFlush?.(pendingFull);
    } else {
        assembler.flushAll();
    }

    logger.debug(`[sdkOutputLoop] Response iteration ended normally. queryStarted=${queryStarted}`);
}

/**
 * 用户输入循环：独立等待用户消息并推送到 PushableAsyncIterable
 * 与 sdkOutputLoop 并行运行，互不阻塞
 */
export async function userInputLoop(
    messages: PushableAsyncIterable<SDKUserMessage>,
    ctx: LoopContext,
    opts: {
        nextMessage: (signal?: AbortSignal) => Promise<{ message: PromptPayload, mode: EnhancedMode, localIds: string[] } | null>
        specialCommandCtx: SpecialCommandContext
        /** 中止信号，外部调用 abort() 时退出循环 */
        signal?: AbortSignal
        /** agent 是否正在运行（门控：运行时暂缓拉消息） */
        isRunning?: () => boolean
        /** 等待 agent 闲置（running 翻 false / result 时 resolve） */
        waitForIdle?: () => Promise<void>
        /** 用户消息 push 给 SDK 后上报 (localIds → nativeId) 绑定 */
        onBound?: (binding: { localIds: string[]; nativeId: string }) => void
        /** 输入 push 前回调：置 LoopContext.hasInput 并立即置 running（提前激活后 init 不再驱动 running） */
        markInputPushed: () => void
        /**
         * 已 collect 消息的丢弃防线（pending #94）：nextMessage 返回的消息已被 collectBatch
         * shift（pushed fact 已发、daemon lifecycle 已推进），若此刻轮次 abort 已触发，静默丢弃
         * 即永久悬空。此回调把消息交回投递方（launcher 暂存 pending，下轮原样投递）
         */
        onCollectedMessageAbandoned?: (message: { message: PromptPayload; mode: EnhancedMode; localIds: string[] }) => void
    },
): Promise<void> {
    while (!opts.signal?.aborted) {
        // 门控：agent 在跑就先等到 result（idle）；agent 闲置时直接拉
        if (opts.isRunning?.()) {
            const waitIdle = opts.waitForIdle ?? (() => Promise.resolve())
            if (opts.signal) {
                await abortable(waitIdle(), opts.signal, undefined)
            } else {
                await waitIdle()
            }
            // abort 后立即退出
            if (opts.signal?.aborted) { messages.end(); return }
        }

        // nextMessage 自身感知 abort 信号（队列等待在 abort 时返回 null，不再需要外层竞争——
        // abortable 竞争会在信号触发时丢弃一个仍在途、随后被 shift 的消息，见 pending #94）
        const next = await opts.nextMessage(opts.signal)

        if (!next) {
            messages.end();
            return;
        }

        // 消息已 collect（lifecycle 已推进），abort 后不得再推入垂死的输入流：
        // 交回投递方暂存到下一轮，否则永久悬空（pending #94）
        if (opts.signal?.aborted) {
            opts.onCollectedMessageAbandoned?.(next);
            messages.end();
            return;
        }

        const result = await handleSpecialCommand(asCommandText(next.message), opts.specialCommandCtx, next.localIds);

        // 需要退出（如 /clear）
        if (result.shouldExit) {
            messages.end();
            return;
        }

        // /compact 命令：设置标记并继续发送给 SDK
        if (result.isCompact) {
            ctx.isCompactCommand = true;
        }

        // 已处理但非 compact（即 bash），继续等待下一条
        if (result.handled && !result.isCompact) {
            continue;
        }

        // 普通消息或 compact，推送到 messages（预设 uuid 并上报 localIds → nativeId 绑定）
        opts.markInputPushed();
        pushUserMessage(messages, sanitizePayload(next.message), { localIds: next.localIds, onBound: opts.onBound });
    }
}

/**
 * 启动期 flag 注入的共用实现：SDK Options 没有 outputStyle / fastMode 这类顶层字段
 * （outputStyle 只在 Settings 里，而 Options.settings 槽位已被 hookSettings 占用，
 * string|Settings 二选一不可叠加），改为 query 建立后经 applyFlagSettings 注入
 * session 级 flag layer。
 *
 * 容错与 runClaude.ts 的动态配置（setModel / effortLevel）一致：失败仅 debug 日志，
 * 退化为 SDK 默认值，**不阻塞会话启动**。
 */
async function applyStartupFlag(response: Query, flags: Record<string, unknown>, label: string): Promise<void> {
    try {
        await response.applyFlagSettings(flags);
    } catch (e) {
        logger.debug(`[claudeRemote] applyFlagSettings(${label}) failed, keeping SDK default:`, e);
    }
}

/** 快速模式接线（时序同 {@link applyStartupOutputStyle}：caller 须在首条用户消息 push 前 await） */
export async function applyStartupFastMode(response: Query, fastMode: boolean | undefined): Promise<void> {
    // false 是有效值（显式关闭）：只有 undefined = 未指定才跳过
    if (fastMode === undefined) {
        return;
    }
    await applyStartupFlag(response, { fastMode }, `fastMode=${fastMode}`);
}

/**
 * 启动期 output style 接线。
 *
 * 时序：caller 须在首条用户消息 push 进 SDK input stream 之前 await（attach 点紧后调用），
 * 保证首轮 prompt 即带 style。空值不调用（CC 读 settings 默认）。
 */
export async function applyStartupOutputStyle(response: Query, outputStyle: string | undefined): Promise<void> {
    if (!outputStyle) {
        return;
    }
    await applyStartupFlag(response, { outputStyle }, `outputStyle=${outputStyle}`);
}

/**
 * rewind 截断轮计划（深化候选④票①）：四件套同生共死，只在截断轮存在——
 * 收成子对象让「截断轮」成为显式概念（forkActivation 子对象先例）。
 */
export interface RemoteRewindPlan {
    /**
     * rewind 截断轮保留锚（锚点用户消息前最近一条 user/assistant entry uuid，见 transcriptChain 的 analyzeRewindTarget）：
     * 携带时本轮为截断轮——startup 预热 boot 时按 resume 加载历史到锚点即截断，
     * 截断确认后经 onTruncated 回报（先截断后软删除），再等用户消息
     */
    resumeAt: string
    /**
     * 配对护栏（spec E1）：声明截断要丢弃的 turn 的 prompt UUID（= rewind 目标 user msg nativeId）。
     * 仅丢弃区间恰好单轮时携带（受理侧区间分析决定）：SDK 校验截断区间全部归因该 turn，
     * 含其他则 refusal（error_during_execution，消息前缀 "Resume rejected by --resume-drops-turn:"）。
     * 区间跨多轮时省略（CLI 守卫只接受单轮，必拒）——退化为未校验截断，多轮回退照常成功
     * （rewind-remediation 票 01）。
     */
    dropsTurn?: string
    /** rewind 截断完成后（startup 预热 boot 加载历史到锚点）立即回调，做两段回报 */
    onTruncated: () => Promise<void>
    /**
     * rewind refusal 恢复（spec E1）：SDK 拒绝截断（startup 抛错或首个 result is_error）时触发。
     * launcher 应完成当前 restart 请求 + plain resume（不带截断点，保留证据）+ emitRewindCompleted(false)。
     * refusal 是 deterministic，重发必败——host 不应 retry，而是放弃截断回到 plain resume。
     */
    onRefusal: (msg: string) => Promise<void> | void
}

/**
 * 单轮 query 的装配输入（深化候选④票①）：SDK options 组装所需的轮次参数与装配依赖。
 * 每轮随 restart 语义变化（rewind / fork 字段只在该轮存在）。
 */
export interface RemoteRoundParams {
    sessionId: string | null
    path: string
    /** rewind 截断轮计划（携带时本轮为截断轮，不提前激活） */
    rewind?: RemoteRewindPlan
    /**
     * output style（prompt 组装期决策）：session 当前值，undefined = CC 读 settings 默认。
     * 不走 sdkOptions（Options 无顶层字段且 settings 槽位被占）——query attach 后经
     * applyStartupOutputStyle → applyFlagSettings 注入 session 级 flag layer
     */
    outputStyle?: string
    /** 快速模式（session 当前值）：query attach 后经 applyStartupFastMode 注入 flag 层 */
    fastMode?: boolean
    /**
     * fork 激活计划（fork-session spec §5.2）：待激活分叉会话的首条消息触发轮携带。
     * 携带时 resume 权威值取 forkFrom.parentNativeId（绕过 claudeCheckSession 守卫，
     * 见 resolveStartupTarget），sdkOptions 追加 forkSession/resumeSessionAt/sessionId，
     * 首条消息 turn 开始时 CC 物化 fork transcript 并以预生成 id 返回 init。
     */
    forkActivation?: ForkActivationPlan
    mcpServers?: Record<string, McpServerConfig>
    claudeEnvVars?: Record<string, string>
    claudeArgs?: string[]
    allowedTools: string[]
    hookSettings: Settings
    /** 工作区冻结的额外工作目录（创建时来自工作区 folders，resume 时回放 metadata） */
    additionalDirectories?: string[]
    /**
     * 已合成 plugin_errors 横幅的内容签名（会话级去重 Set，launcher 持有、每轮传同一
     * 实例）：query 重启 init 重带相同错误时不再重复落库横幅。缺省时运行层自建
     * （降级为轮内去重，仅测试/旧签名适配路径）
     */
    pluginErrorDedup?: Set<string>
    getSessionConfig: () => EnhancedMode
    flushConfig?: () => void
    canCallTool: (toolName: string, input: unknown, options: { signal: AbortSignal; suggestions?: PermissionUpdate[]; toolUseID?: string } & SDKUIHints) => Promise<PermissionResult>
    /** MCP elicitation 受理（批次 C）：form 走审批链路，url decline 兜底 */
    onElicitation: (request: ElicitationRequest, options: { signal: AbortSignal; requestId: string }) => Promise<ElicitationResult | null>
}

/**
 * 消息源（深化候选④票①）：本轮待投递用户消息的拉取与交回。
 * 独立成组的意义是测试面——事件汇 fake + 假消息源可直接驱动双循环（attach 编舞测试）。
 */
export interface MessageSource {
    /**
     * 拉取下一条用户消息。signal 用于轮次收尾时中止队列等待（不 shift、消息留队）；
     * 若消息已 shift 且轮次 abort 已触发，调用方经 onCollectedMessageAbandoned 交回
     * 暂存（pending #94 存活不变量）
     */
    nextMessage: (signal?: AbortSignal) => Promise<{ message: PromptPayload, mode: EnhancedMode, localIds: string[] } | null>
    /**
     * 已 collect 消息的丢弃防线（pending #94）：initial / inputLoop 消费的消息在 push 进
     * SDK input stream 前因轮次中止或异常无法投递时，经此回调交回投递方暂存到下一轮。
     * 消息此刻 lifecycle 已推进为 pushed，静默丢弃即永久悬空
     */
    onCollectedMessageAbandoned?: (message: { message: PromptPayload; mode: EnhancedMode; localIds: string[] }) => void
}

/**
 * 事件汇（深化候选④票①）：module → launcher 的全部回调（含能力回投），单一 listener 对象
 * 取代原 43 字段 opts 里的 ~24 个散回调。字段名与原回调名一致（零翻译），
 * 可选性原样保留——可选性是调用契约的一部分（如 onRewindRefusal 缺省 = 非 rewind 轮语义门控）。
 */
export interface RemoteSessionEvents {
    onSessionFound: (id: string) => void
    /** 旧记录无法加载，普通会话将以新的原生对话继续；不是 /clear 边界。 */
    onResumeHistoryUnavailable?: () => void
    onRunningChange?: (running: boolean) => void
    onMessage: (message: SDKMessage) => void
    /** Snapshot 发送输出（delta 协议）：全量帧携带完整消息，增量帧只携带 op */
    onSnapshot: (out: import('./utils/streamSnapshotSender').SnapshotOut) => void
    /** 注册 snapshot 流重基线回调（socket 重连时触发发送器重发全量帧）；缺省不注册 */
    registerSnapshotReset?: (fn: () => void) => void
    /** 流式快照发送器工厂（深化候选④票③：converter 归转换链 runtime 所有，
     *  运行层不再经 getConverter 借用——sender 构造收进 runtime 一处） */
    createSnapshotSender: (onSnapshot: (out: import('./utils/streamSnapshotSender').SnapshotOut) => void) => import('./utils/streamSnapshotSender').StreamSnapshotSender
    onCompletionEvent?: (message: string) => void
    /** compact 结束（result）时触发，发结构化完成事件给 web 作压缩态退出信号（成功失败都发） */
    onCompactCompleted?: () => void
    /** compact 开始（system:status{compacting}）时触发，launcher 幂等收口后发 compact-started 事件 */
    onCompactStart?: () => void
    onContextCleared?: () => void
    /** CC 侧 conversation_reset（plan 退出清除上下文等；mobi 自身 /clear 不产生本帧）。
     *  launcher 接线与 onContextCleared 同一收口 applyContextReset（幂等），见 sdkOutputLoop */
    onConversationReset?: (info: { trigger?: string; newConversationId: string }) => void
    /** 流式期间 abort/中断时，把已累积但 full 未到的内容补全落库（由 launcher 实现 convert+send） */
    onAbortFlush?: (pending: { blocks: ContentBlock[]; model?: string; parentToolUseId?: string; messageId?: string }) => void
    onSessionReset?: () => void
    /** 上下文用量上报触发（result 时；launcher 从 resultMsg 本地组装，零额外 API）。
     *  isCompact=true 表示这是 compact 的 result：用量改由 compact_boundary 上报，launcher 只回填成本 */
    onContextUsage?: (resultMsg: SDKResultMessage, isCompact: boolean) => void
    /** 快速模式执行态（result 帧的 SDK 权威值，与 turn 完成与否无关） */
    onFastModeState?: (state: FastModeState | undefined, reason: FastModeDisabledReason | undefined) => void
    /** compact_boundary 到达：post_tokens 为压缩后 token（失败时 undefined），launcher 据此上报压缩后占用 */
    onCompactBoundary?: (postTokens: number | undefined) => void
    /** turn 输出观测（批次 A 撤回复验判据，透传给 sdkOutputLoop，见 TurnTrackingState） */
    onTurnOutput?: () => void
    // Query 就绪回调，用于外部获取 Query 引用（interrupt/close）
    onQueryReady?: (query: Query, meta: { isResume: boolean }) => void
    // steer sink 就绪回调：传入把文本 push 进 SDK input stream 的方法，用于 steer 已排队消息
    // push 携带可选 localId：steal 路径的消息同样预设 uuid 并上报绑定
    onSteerSinkReady?: (push: (payload: PromptPayload, localId?: string) => boolean) => void
    /** 跨会话消息 sink 就绪回调：把**别的会话投来**的消息 push 进 SDK input stream。
     *  与 steer sink 分开是因为入参不同——这条不经投递队列，因此不传 localId、不绑定 native_id */
    onAgentMessageSinkReady?: (push: (payload: PromptPayload) => boolean) => void
    /** UserPromptSubmit hook 观测回调：入站 prompt（含跨会话 peer 消息）直达 wrapper，
     *  由 launcher 甄别落库。恒同步调用、不阻塞 SDK 主流程（回调内部自行兜错） */
    onInboundPrompt?: (input: { prompt: string; source?: string }) => void
    /** 已和原生记录对账的原生 SendMessage 发送端通知。 */
    onCrossSessionDelivery?: (receipt: CrossSessionDelivery) => void
    /** SessionStart(resume/fork) 缓存过期观测回调（null = 无需上报，见 buildCacheStatusFromSessionStart）。
     *  恒同步调用、不阻塞 SDK 主流程；launcher 转 reportCacheStatus 上报 daemon */
    onCacheStatus?: (status: CacheStatus | null) => void
    /** 已退出的前台 Shell 实测耗时；转后台的最终值只认任务结束通知。 */
    onForegroundShellDuration?: (timing: TaskExecutionDuration) => void
    /** 用户消息 push 给 SDK 后上报 (localId → nativeId) 绑定。
     *  origin 标注 push 来源（批次 A 撤回语义）：'turn' = 新 turn 首 push（缺省），
     *  'steer' = turn 运行中的 steer sink push——launcher 据此决定是否复位 hasOutput（C1） */
    onMessagesBound: (bindings: { localId: string; nativeId: string }[], origin?: PushOrigin) => void
    onReady: () => void
}

/**
 * 会话单轮运行（深化候选④票①收口）：interface 收窄为「轮次装配参数 + 消息源 + 事件汇」三分组，
 * 取代原 43 字段扁平 opts 的回调交换机形态。launcher 是唯一调用方；票②拆 launcher 侧装配，
 * 票③收口转换链（converter/snapshot）归属。
 */
export async function claudeRemote(
    params: RemoteRoundParams,
    source: MessageSource,
    events: RemoteSessionEvents,
) {


    // pushUserMessage 的绑定回调适配：localIds 批展开为逐条 (localId, nativeId) 上报
    // （origin 透传：normal/bash 注入不标 = 'turn'；steer sink 用带 'steer' 的包装）
    // 已合成横幅的 plugin_errors 内容签名：会话作用域（launcher 持有跨轮传入；
    // 缺省自建 = 轮内去重），每次 init 重带相同错误时不重复落库横幅，见 sdkOutputLoop 消费处注释
    const synthesizedPluginErrorContents = params.pluginErrorDedup ?? new Set<string>()

    const onBound = (binding: { localIds: string[]; nativeId: string }, origin?: PushOrigin) => {
        events.onMessagesBound(binding.localIds.map(localId => ({ localId, nativeId: binding.nativeId })), origin)
    }

    const forkFields = params.forkActivation ? buildForkStartupFields(params.forkActivation) : null
    const target = resolveStartupTarget(params)
    let historyUnavailable = target.historyUnavailable

    // Set environment variables for Claude Code SDK
    if (params.claudeEnvVars) {
        Object.entries(params.claudeEnvVars).forEach(([key, value]) => {
            process.env[key] = value;
        });
    }
    process.env.DISABLE_AUTOUPDATER = '1';

    // 清理 IDE 调试器环境变量，避免 SDK spawn 的 claude 子进程继承后冲突
    stripBunDebuggerEnv(process.env as Record<string, string | undefined>);

    // 预生成并立即绑定 native ID；冷启动与预热须使用同一 ID。
    const allocateSessionId = () => {
        const id = randomUUID()
        logger.debug(`[claudeRemote] Pregenerated session ID: ${id}`)
        events.onSessionFound(id)
        return id
    }
    const pregeneratedSessionId = target.resume ? undefined : allocateSessionId()

    // !bash 输出注入 sink：把「命令+输出」作为隐藏 user 消息 push 进 SDK input stream。
    // 在 messages + query 就绪后（下方 wiring）才接通；接通前为 null，
    // 故「首条消息即 !cmd」（query 尚未启动，函数会在 handleSpecialCommand 后 return）时不注入，
    // 退化为纯本地执行——符合预期。注入消息不调 onMessage，SDK 也不回放 user 文本，UI 看不到。
    let bashInjectSink: ((text: string, localIds?: string[]) => boolean) | null = null

    // !bash: 本地执行 shell 命令，不走 SDK，生成 tool_use/tool_result 消息对。
    // localIds：触发本条 !cmd 的用户消息批 localId，注入时绑定到注入消息的 native_id
    const executeBashCommand = async (command: string, localIds: string[] = []): Promise<void> => {
        logger.debug(`[claudeRemote] Bash command detected: ${command}`)

        const toolCallId = `${BASH_TOOL_CALL_PREFIX}${randomUUID()}`

        // 高危命令拦截
        const dangerCheck = checkDangerousCommand(command)
        if (dangerCheck.isDangerous) {
            logger.warn(`[claudeRemote] Dangerous command blocked: ${command} (${dangerCheck.reason})`)
            events.onMessage(createBashToolUseMessage(toolCallId, command))
            events.onMessage(createBashToolResultMessage(
                toolCallId,
                `⚠ 命令已拦截：${dangerCheck.reason}`,
                true,
            ))
            return
        }

        events.onRunningChange?.(true)
        events.onMessage(createBashToolUseMessage(toolCallId, command))

        // 在用户工作目录下执行命令（沙箱隔离 + 超时控制）
        let stdout = ''
        let stderr: string
        let hasError = false
        try {
            const sandboxedCommand = await wrapCommand(command)
            const result = await spawnWithTimeout(sandboxedCommand, {
                cwd: params.path,
                timeout: 30000,
            })
            stdout = result.stdout
            stderr = result.stderr
            if (result.timedOut) {
                hasError = true
                stderr += (stderr ? '\n' : '') + '命令执行超时（30s）'
            }
        } catch (error) {
            hasError = true
            stderr = error instanceof Error ? error.message : String(error)
        } finally {
            cleanupSandbox()
        }

        const output = stdout && stderr
            ? `${stdout}\n${stderr}`
            : stdout || stderr

        events.onMessage(createBashToolResultMessage(toolCallId, output, hasError))

        // 注入输出到 SDK context（默认开启，settings.cli.json 的 bashInjectContext 可关）。
        // 模型据此感知并响应；注入本身不回显（见 sink 注释）。高危拦截路径已 return，不会走到这。
        // sink 未接通（首条消息即 !cmd，query 未启动）时 push 无意义，按未注入处理。
        // 注入文本不经 sanitizeUserMessage：它是 XML 标签包裹的结构化命令/输出（非用户自由文本），
        // LaTeX 化 $…$→\(…\) 会把 bash 输出里的货币/数学串（如 $5$）篡改成 \(5\)，让模型读到错误数据。
        // sink 返回 push 是否被接纳，据此判断注入是否真的会触发模型轮次。
        const injected = configuration.bashInjectContext && Boolean(bashInjectSink)
        const turnStarted = injected
            ? bashInjectSink!(buildBashInjectionText(command, stdout, stderr, hasError), localIds)
            : false

        // running 复位策略：
        // - turnStarted（push 被活着的 messages 接纳 → 必触发模型轮次）：由 SDK 的 system/init→result
        //   驱动复位，不在此手动复位——否则「复位 false」会先于异步「init true」落地，制造 running=false
        //   窗口，userInputLoop 的 idle 门控可能在窗口内误放行下一条用户消息，导致 turn 串扰。
        // - !turnStarted（注入关 / sink 未接通 / messages 已关闭不会触发轮次）：必须手动复位，
        //   否则 running 永久卡 true（query 退出后 push 被丢弃即此情形）。
        if (!turnStarted) {
            events.onRunningChange?.(false)
        }
    }

    // 预热子进程；常规轮 startup 成功即「提前激活」（spec 2026-08-28 ①）——不等首条消息
    // 就 attach query 并启动输出循环，跨会话等 SDK 旁路流量从会话第一秒起被消费落库。
    // 首条消息的消费路径（nextMessage → handleSpecialCommand → push）原样后移，语义零变化。
    let warmRef: WarmQuery | null = null

    const baseConfig = params.getSessionConfig()
    // 先解析 claude 可执行路径（dev 模式返回 undefined，由 SDK 自动 require.resolve）
    const claudeExecutable = await getClaudeExecutablePath()
    // 后台工具的这个回调只量到交接；最终耗时来自后续 task_notification。
    const observeForegroundShellDuration: import('@anthropic-ai/claude-agent-sdk').HookCallback = async (input) => {
        if (input.hook_event_name !== 'PostToolUse' && input.hook_event_name !== 'PostToolUseFailure') return {}
        if (!isTimedShellTool(input.tool_name) || !input.tool_use_id) return {}
        if (input.hook_event_name === 'PostToolUse' && isObject(input.tool_response) && input.tool_response.backgroundTaskId) return {}
        const durationMs = input.duration_ms
        if (typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= 0) {
            events.onForegroundShellDuration?.({ toolUseId: input.tool_use_id, durationMs })
        }
        return {}
    }
    // SDK 输入、输出与旁路观测共享同一轮的取消边界。
    const loopAbort = new AbortController()
    let sdkOptions: Options = {
        cwd: params.path,
        // 开启后 SDK 会把同一 Anthropic message 的多个 content block 作为独立的
        // SDKAssistantMessage emit（共享 message.id、各自独立 uuid——SDK 文档明确行为）。
        // mobi 直接透传每条消息、用各自 uuid 作 localId，daemon 去重天然正确；前端
        // resolveMessageCache 按 parentUuid 清理 snapshot，不依赖 full.id == snapshot.id。
        includePartialMessages: true,
        agentProgressSummaries: true,
        // 开启后 SDK 每轮 result 后 emit 一条 prompt_suggestion（预测的下一轮用户 prompt）。
        // mobi 分类器已把 prompt_suggestion 归为 ephemeral（落 DB + SSE 实时推 + 历史过滤），
        // sdkToLogConverter default 分支透传——只需开此 option，后续链路即通。
        promptSuggestions: true,
        // 停止只中断当前 turn，后台任务由『全部停止』档显式终止（spec D2）
        perTaskStopAffordance: true,
        // 子代理 text/thinking 全文转发（批次 B，spec D4）：以带 parent_tool_use_id 的整条消息
        // 到达（非流式增量），走既有落库/广播/归组链路进 Agent drawer。SSE 压力评估见 spec §3 D4
        forwardSubagentText: true,
        resume: target.resume ?? undefined,
        // rewind 截断：resume 时只加载到该 uuid（锚点前最近一条 assistant message）为止。
        // 与 resume 配合由 startup 预热在 boot 时生效，不走空 prompt——空 prompt 会被
        // 模型当成「空消息」触发一轮无意义回复。rewind 轮取 params.rewind.resumeAt；
        // fork 激活轮取分叉锚点（fork 直接用 agent 回复 uuid，无需向前换算，spec §6），
        // 两者互斥（fork 不占 rewind 的重启单槽，走正常消息触发路径）
        resumeSessionAt: forkFields?.resumeSessionAt ?? params.rewind?.resumeAt,
        // fork 激活（fork-session spec §5.2）：resume+forkSession+resumeSessionAt 三字段
        // 独立可选、组合成立（spec §3 PoC 实证）。仅 fork 激活轮有值
        forkSession: forkFields?.forkSession,
        // output style 不走 sdkOptions：Options 无顶层字段、settings 槽位已被
        // hookSettings 占用——query attach 后经 applyStartupOutputStyle 注入
        // 配对护栏（spec E1）：声明截断要丢弃的 turn 的 prompt UUID（= rewind 目标 user msg nativeId）。
        // SDK fork 时校验截断区间只含该 turn；含其他则 refusal。refusal 检测/recovery 在 T4。
        resumeDropsTurn: params.rewind?.dropsTurn,
        // 新会话轮：预生成的 nativeSessionId；fork 激活轮：预生成 id 来自 forkFrom 簿记
        // （forkNativeId，spec §5.2——SDK sessionId option 语义保证 CC 采用）；
        // resume 轮：undefined
        sessionId: forkFields?.sessionId ?? pregeneratedSessionId,
        mcpServers: params.mcpServers,
        // 内置插件挂载（inline-artifacts ticket 05）：visualize 等随二进制分发的 local plugin。
        // 编译态路径指向 runtime 解包目录（ensureRuntimeAssets 启动时已保证就绪），开发态指向
        // 仓库源目录。SDK 自动把 plugins 转成 claude 进程的 --plugin-dir，无需手工拼 flag
        plugins: buildBundledPluginOptions(),
        // CC 2.1.283 起 bypassPermissions 必须搭配 allowDangerouslySkipPermissions: true
        // （sdk.d.ts: "Must be set to true when using permissionMode: 'bypassPermissions'"——
        // 确保 bypass 是调用方的显式意图）。缺失时 CC 置 isBypassPermissionsModeAvailable=false：
        // ① 运行中 permission_mode 重放（compact/restart 后重新协商）被 CC 守卫静默拒绝，
        //    会话掉回 default——表现为 YOLO 会话不停弹权限审批（非 allow 规则 + 非只读的命令）；
        // ② 运行中切到 YOLO 同样被静默丢弃。
        // 无条件携带：mobi 产品层本就允许选 YOLO 和运行中切换，「意图声明」在产品侧成立；
        // flag 本身无副作用，bypass 是否激活仍完全由 permissionMode 决定。
        allowDangerouslySkipPermissions: true,
        permissionMode: baseConfig.permissionMode,
        model: baseConfig.model,
        // effort 依赖 thinking 默认值 { type: 'adaptive' } 才能生效，SDK 默认即为 adaptive
        effort: baseConfig.effort,
        fallbackModel: baseConfig.fallbackModel,
        // 设置文件层级显式全加载（sdk-options-hygiene spec A2）：user（~/.claude）+
        // project（仓库 .claude，含 CLAUDE.md 加载前提）+ local（settings.local）。
        // 与 SDK/CLI 缺省行为一致——显式声明是把它从「默认值巧合」变成明示契约：
        // mobi 是 personal agent，用户开自己的仓库，与终端 Claude Code 行为一致
        // 优先于防第三方仓库注入（那要靠将来的 workspace 信任开关，另行立项）。
        // 对照：Claude Desktop 恒 ['user']（它程序化注入 settings，不让仓库配置进来）。
        settingSources: ['user', 'project', 'local'],
        // systemPrompt 统一走 preset + append：customSystemPrompt 与 appendSystemPrompt
        // 都作为追加内容拼在 claude_code 默认 prompt 之后（详见 buildAppendSystemPrompt），
        // 不再用纯字符串整体替换——那会丢掉 claude_code 默认 prompt。
        // snapshot: true（SDK 0.3.259，官方推荐值）：首录 prompt 记进 session transcript，
        // resume 原样复用——mobi 每轮重新 launch query，不开 snapshot 时每次都重新渲染
        // prompt（CC 升级/CLAUDE.md/settings 变化致漂移），开启后 API prompt-cache 前缀稳定。
        // 会话期 append 无修改通道（仅来自启动参数 message.meta），锁死首录无副作用；
        // output style 切换走 /clear 语义新 session，按新 session 重新记录，天然无冲突
        systemPrompt: {
            type: 'preset' as const,
            preset: 'claude_code' as const,
            append: buildAppendSystemPrompt(baseConfig),
            snapshot: true,
        },
        // rewind 文件回滚依赖 file checkpoint（Query.rewindFiles 的前置条件，
        // SDK 类型注明 "Requires file checkpointing to be enabled"）
        enableFileCheckpointing: true,
        // isReplay 回显：CC 把 stdin 用户消息回显（带预设 uuid），CLI 拦截后作接收确认
        // （nativeAckAt 数据源，rewind 锚点可靠性）。必须与 launcher onMessage 拦截同一 PR 上线，
        // 否则回显会重复落库。
        extraArgs: { 'replay-user-messages': null },
        allowedTools: baseConfig.allowedTools ? baseConfig.allowedTools.concat(params.allowedTools) : params.allowedTools,
        disallowedTools: baseConfig.disallowedTools,
        // web 工具替换（常驻注入）：模型 emit WebSearch/WebFetch → 执行层重定向到
        // mobi-core in-process 工具（web_search/web_fetch 执行载体）。
        // 无可用 provider 时 handler 返回明确错误（国内环境内置本就不可用，无回退损失）。
        toolAliases: {
            WebSearch: `mcp__${MOBI_CORE_SERVER_NAME}__web_search`,
            WebFetch: `mcp__${MOBI_CORE_SERVER_NAME}__web_fetch`,
        },
        canUseTool: async (toolName, input, options) => {
            const result = await params.canCallTool(toolName, input, options);
            return result;
        },
        // MCP elicitation 受理（批次 C，spec D1/D2）：form 走审批链路，url decline 兜底。
        // opts 类型声明 onElicitation 非可选（唯一 caller launcher 恒绑定），无需守卫
        onElicitation: params.onElicitation,
        // U-20：实时捕获 claude 进程 stderr 落 debug 日志。退出错误已由 SDK formatStderrTail
        // 自动追加到错误 message（launcher catch 透传）；此处覆盖「hang 不退出」的诊断场景——
        // stderr 实时可见进程卡在哪（spec 批次 G）。chunk 截断防病态输出挤占 ringBuffer 配额
        stderr: (data: string) => {
            const MAX_STDERR_CHUNK = 4096;
            const truncated = data.length > MAX_STDERR_CHUNK
                ? `${data.slice(0, MAX_STDERR_CHUNK)}…[truncated]`
                : data;
            logger.debug('[claude stderr]', truncated);
        },
        pathToClaudeCodeExecutable: claudeExecutable,
        settings: params.hookSettings,
        // env 会整体替换子进程环境（不与 process.env 合并），故必须自行展开，
        // 否则 PATH / HOME / ANTHROPIC_API_KEY 等继承变量会丢失
        env: { ...process.env, ...buildClaudeFeatureEnv() } as Record<string, string>,
        // .mobi 目录（附件访问）+ 工作区冻结的额外工作目录（创建时来自工作区 folders，resume 时回放）
        additionalDirectories: [join(params.path, '.mobi'), ...(params.additionalDirectories ?? [])],
        toolConfig: {
            askUserQuestion: { previewFormat: 'markdown' }
        },
        // 入站跨会话消息观测（spec 2026-08-28 ②）：SDK 进程内 hook 回调，
        // 事件直达 wrapper——无需 shell 命令/端口/token。只观测不干预，恒放行。
        hooks: {
            UserPromptSubmit: [{
                hooks: [async (input) => {
                    if (input.hook_event_name === 'UserPromptSubmit') {
                        // 任何 prompt 提交都代表 turn 开始（hook 对所有 prompt 触发，含跨会话
                        // peer 消息触发的 turn）。提前激活后 init 不驱动 running，peer turn
                        // 不经 markInputPushed 则 running 恒 false——用户消息会 mid-turn 穿过
                        // idle 门控造成 turn 串扰，result 还会把用户 turn 误显示为空闲。
                        // 自己的 push 先行调用过，此处幂等无妨。
                        markInputPushed();
                        events.onInboundPrompt?.({ prompt: input.prompt, source: input.source })
                        if (events.onCrossSessionDelivery) {
                            // 必须先让 hook 返回，Claude Code 才能继续写原生记录。
                            void observeCrossSessionDelivery(input, loopAbort.signal).then((receipt) => {
                                if (receipt && !loopAbort.signal.aborted) events.onCrossSessionDelivery?.(receipt)
                            }).catch((error) => logger.debug('[CROSS_SESSION_DELIVERY] 上报通知失败', error))
                        }
                    }
                    return { continue: true }
                }],
            }],
            // remote 模式 SessionStart 进程内回调（ADR 0001，替代 local 的 HTTP Hook Server）：
            // sessionId 绑定走同一 onSessionFound 通道（守卫收口于 claudeRemoteLauncher 的
            // applySessionIdBinding），与 systemInit 源共用幂等语义。只观测不干预，恒放行。
            SessionStart: [{
                hooks: [async (input) => {
                    if (input.hook_event_name === 'SessionStart' && input.session_id) {
                        events.onSessionFound(input.session_id)
                    }
                    // 恢复场景缓存信号观测（upstream-suggestions ①）：SDK 0.3.268 hook input 携带
                    // prompt_cache_likely_expired 等，组装载荷交 launcher 上报 daemon（null 不报）。
                    // 探针日志供 cache-miss-after-resume 调查 grep（上游 TTL 判定的权威观测点）
                    if (input.hook_event_name === 'SessionStart') {
                        const cacheStatus = buildCacheStatusFromSessionStart(input)
                        logger.info(`[cache-probe] source=${input.source} likelyExpired=${input.prompt_cache_likely_expired} contextTokens=${input.context_tokens} secondsSinceLastResponse=${input.seconds_since_last_response} reported=${cacheStatus !== null}`)
                        events.onCacheStatus?.(cacheStatus)
                    }
                    return { continue: true }
                }],
            }],
            PostToolUse: [{
                matcher: 'Bash|PowerShell',
                hooks: [observeForegroundShellDuration],
            }],
            PostToolUseFailure: [{
                matcher: 'Bash|PowerShell',
                hooks: [observeForegroundShellDuration],
            }],
            // 只记录 Claude Code 的归因：source=user 也可能是 SDK 发起，不代表用户点击。
            Interrupt: [{
                hooks: [async (input) => {
                    if (input.hook_event_name === 'Interrupt') {
                        const { source, reason, via } = input;
                        logger.info(`[interrupt] claude-code.observed source=${source} reason=${reason}${via ? ` via=${via}` : ''}`);
                    }
                    return {};
                }],
            }],
        },
    }

    // running 跟踪 + idle gate（先于 messages/bashInjectSink 声明，消除 TDZ 阅读歧义）：
    // running 翻 false（result）时 resolve，供 userInputLoop 等待
    // 保证消息只在 agent 闲置时才被拉取并推送，避免 turn 串扰
    let running = false;
    let idleResolver: (() => void) | null = null
    const waitForIdle = (): Promise<void> =>
        new Promise<void>(resolve => { idleResolver = resolve })
    const resolveIdle = (): void => {
        const r = idleResolver
        idleResolver = null
        r?.()
    }

    const updateRunning = (newRunning: boolean) => {
        if (running !== newRunning) {
            running = newRunning;
            logger.debug(`[claudeRemote] Running state changed to: ${running}`);
            // result → 放行 userInputLoop 门控
            if (!newRunning) resolveIdle()
            if (events.onRunningChange) {
                events.onRunningChange(running);
            }
        }
    };

    // 双循环共享上下文：hasInput 门控 init→running；initialModel 由 initial 处理后回填
    const loopCtx: LoopContext = { isCompactCommand: false, compactStarted: false, hasInput: false }

    /** 输入 push 统一前置：标记已有输入并立即置 running（提前激活后 init 不再驱动 running） */
    const markInputPushed = (): void => {
        loopCtx.hasInput = true
        updateRunning(true)
    }

    // 创建 messages 并接通 !bash 注入 sink：提前激活时随 attach 一同接通。query 尚未启动，
    // PushableAsyncIterable 会缓冲，query 消费时即触发模型响应。
    const messages = new PushableAsyncIterable<SDKUserMessage>();
    // 返回 push 是否被接纳：messages 已关闭（query 退出）时 push 会抛错，捕获返回 false，
    // 供 executeBashCommand 判断「注入不会触发模型轮次」并据此复位 running。
    bashInjectSink = (text: string, localIds: string[] = []): boolean => {
        if (messages.done) return false;
        try {
            markInputPushed();
            pushUserMessage(messages, text, { localIds, onBound });
            return true;
        } catch {
            return false;
        }
    };

    // 跨会话消息 sink：与 bashInjectSink 同一时机接通（**早于 query 与首条用户消息**），
    // 同样靠 PushableAsyncIterable 的缓冲——query attach 那一刻消费，不需要本会话先有过消息。
    //
    // 时机为什么要这么早：本 sink 是「别的会话投来的消息」的唯一入口，而**新建的会话
    // 从没有过消息**（create_session 建出来的就是空会话，D11「建完即可发消息」）。若等到
    // 首条用户消息之后才接通（steer sink 的位置），那么正是本特性最重要的那条链路
    // ——A 建出 B、紧接着给 B 发消息——会被判成「目标不收消息」而失败。等价的代价是
    // 「query 最终没起来时消息只停留在缓冲里」，与 bash 注入共用同一取舍。
    //
    // 与 steer sink 的关键差别：**不碰投递队列**，消息从外面来，目标侧从没排过队，
    // 所以不传 localIds（也就不会绑定 native_id）。markInputPushed 照常调：消息一旦进
    // input stream 就会驱动处理——会话空闲时立刻起一轮，忙时被当前 turn 在下一个工具
    // 结果处吸收，两种情况下 running 都该如实置位。
    if (events.onAgentMessageSinkReady) {
        events.onAgentMessageSinkReady((payload: PromptPayload) => {
            if (messages.done) return false;
            try {
                markInputPushed();
                pushUserMessage(messages, sanitizePayload(payload));
                return true;
            } catch (e) {
                logger.debug('[claudeRemote] 跨会话消息 push 失败:', e);
                return false;
            }
        });
    }

    // —— attach 产物：提前激活 / fallback attach / finally 清理三方共享，统一声明
    let warmConsumed = false
    let response: Query | null = null
    let snapshotSender: StreamSnapshotSender | null = null
    let outputLoopError: unknown = null
    let outputLoopPromise: Promise<void> | null = null

    /** attach 完成后启动流式快照发送器与输出循环（提前激活与 fallback attach 共用） */
    const startOutputLoop = (q: Query): void => {
        // 流式输出：Snapshot 发送器（构造归转换链 runtime，见事件汇 createSnapshotSender）
        snapshotSender = events.createSnapshotSender(events.onSnapshot);
        snapshotSender.start();
        // socket 重连重基线：断线期间增量帧已丢，重连后立即重发全量帧重建 daemon 侧基线
        events.registerSnapshotReset?.(() => snapshotSender?.forceFullFlush());
        outputLoopPromise = sdkOutputLoop(q, loopCtx, {
            path: params.path,
            onMessage: events.onMessage,
            onSnapshot: events.onSnapshot,
            onAbortFlush: events.onAbortFlush,
            snapshotSender,
            onSessionFound: events.onSessionFound,
            onReady: events.onReady,
            onRunningChange: updateRunning,
            onCompletionEvent: events.onCompletionEvent,
            onCompactCompleted: events.onCompactCompleted,
            onCompactStart: events.onCompactStart,
            onContextUsage: events.onContextUsage,
            onFastModeState: events.onFastModeState,
            onCompactBoundary: events.onCompactBoundary,
            onConversationReset: events.onConversationReset,
            synthesizedPluginErrorContents,
            onTurnOutput: events.onTurnOutput,
            onRewindRefusal: params.rewind?.onRefusal,
            signal: loopAbort.signal,
        }).catch((e) => { outputLoopError = e })
        // 防首条消息等待窗口的未处理 rejection：race 接管前先挂 no-op catch
        outputLoopPromise.catch(() => {})
    }

    // 下面的 early return（等不到首条消息 / 首条特殊命令退出 / 首条 !bash 注入关）
    // 都可能发生在提前激活之后——统一由 finally 清理 attach 产物（abort 输出循环、
    // 关闭 query、销毁 snapshotSender、复位 running、未消费的 warm 补关）。
    // 已 collect 未投递的 initial（pending #94 存活不变量）：须声明在 try 外——catch 子句
    // 与 try 块是兄弟作用域，try 内 let 对 catch 不可见；push 进 SDK input stream 或被特殊
    // 命令接管（含本地 bash）即清空，仍非空时轮次异常经 onCollectedMessageAbandoned 交回暂存
    // ---- attach 编舞共用段（三路径仅 query 来源不同，深化候选④后的 /simplify 收敛）----

    /** attach 后统一段：标记消费 → output style 注入（须先于任何用户消息 push，见
     *  applyStartupOutputStyle 时序注释）→ onQueryReady 交出 interrupt/close 引用 → 启动
     *  输出循环。async 保持调用方 await 链——onQueryReady 先于任何 push 的顺序不可变；
     *  也先于本进程任何 SDK 消息的转发（launcher 在其中上报 SDK 进程边界，见 onQueryReady 接线） */
    const attachAndStart = async (q: Query): Promise<void> => {
        response = q
        warmConsumed = true
        await applyStartupOutputStyle(q, params.outputStyle)
        await applyStartupFastMode(q, params.fastMode)
        if (historyUnavailable) events.onResumeHistoryUnavailable?.()
        events.onQueryReady?.(q, { isResume: sdkOptions.resume != null })
        startOutputLoop(q)
    }

    /** collect 首条消息并守卫：空流退出（null）；已 collect 但轮次已中止则交回暂存
     *  （pending #94 存活不变量）并退出 */
    const collectInitial = async () => {
        const msg = await source.nextMessage(loopAbort.signal)
        if (!msg) return null
        if (loopAbort.signal.aborted) {
            source.onCollectedMessageAbandoned?.(msg)
            return null
        }
        return msg
    }

    let unpushedInitial: { message: PromptPayload; mode: EnhancedMode; localIds: string[] } | null = null;
    try {
        // rewind 截断由 startup 预热承载：sdkOptions 已带 resumeSessionAt（resume 时只加载到
        // 锚点 uuid 为止），startup 在 boot 时加载历史即完成截断。
        let initial: { message: PromptPayload; mode: EnhancedMode; localIds: string[] };
        if (params.rewind) {
            // 截断轮：串行 startup 截断 → 回报 → 等用户消息。回报必须落在 nextMessage 之前——
            // 用户消息依赖 Web 回填（rewind-completed），回填依赖回报，若等 nextMessage 再回报会死锁。
            // 截断轮不提前激活（截断本身就是要丢历史，窗口内无旁路流量价值），行为与现状一致。
            // startup 失败（进程 spawn 失败）向上抛，由 launcher catch 补发 completed { error }；
            // 但 refusal（SDK 拒绝截断）走 onRewindRefusal recovery（spec E1），不向上抛。
            try {
                warmRef = await startup({ options: sdkOptions })
            } catch (e) {
                // 门控 onRewindRefusal 已定义才走 recovery（与 sdkOutputLoop result 路径的 F3 门控一致）：
                // 未定义（防御：非 rewind 轮误现 refusal 前缀）时按普通 startup 失败向上抛，
                // 由 launcher catch 补发 completed { error }，不静默 return 丢错误
                if (isRewindRefusalError(e) && params.rewind?.onRefusal) {
                    // recovery（spec E1）：clear pending + plain resume（不带截断点）保留证据 + 报错。
                    // refusal 是 deterministic，重发必败——不 retry 截断，让 launcher 完成 restart 请求
                    // 后 while 循环自然以常规轮重启（plain resume，保留全部历史证据）。
                    logger.warn('[claudeRemote] rewind refused, falling back to plain resume', e)
                    await params.rewind?.onRefusal?.(e instanceof Error ? e.message : String(e))
                    return  // 由 onRewindRefusal 触发 clear + 终态回报，while 循环继续 plain resume
                }
                // 非 refusal 的 startup 失败仍向上抛，由 launcher catch 补发 completed { error }
                throw e
            }
            await params.rewind?.onTruncated?.()
            const msg = await collectInitial()
            if (!msg) {
                return
            }
            initial = msg
        } else {
            try {
                try {
                    warmRef = await startup({ options: sdkOptions })
                } catch (e) {
                    if (!sdkOptions.resume || params.forkActivation || sdkStartupFailureReason(e) !== 'resume_target_not_found') throw e
                    // 本地检查后记录仍可能消失。此时尚无 Query/sink、未消费首条消息，
                    // 可以换一个原生 ID 重启一次；冷启动也沿用新选定的参数，不会再次恢复旧记录。
                    historyUnavailable = true
                    sdkOptions = { ...sdkOptions, resume: undefined, sessionId: allocateSessionId() }
                    warmRef = await startup({ options: sdkOptions })
                }
            } catch (e) {
                // 其他预热失败沿用既有路径：等首条消息到达后冷启动，让 SDK 交付结构化结果。
                logger.debug(`[claudeRemote] startup failed, deferring attach to first message:`, e)
            }
            if (warmRef) {
                // 提前激活核心（spec 2026-08-28 ①）：不等首条消息即 attach + 启动输出循环，
                // 首条消息等待窗口内的旁路流量（跨会话等 SDK 注入）被即时消费落库
                await attachAndStart(warmRef.query(messages))
            }
            const msg = await collectInitial()
            if (!msg) {
                return
            }
            initial = msg
        }

        // initial 获取后立即回填模型名（stream_event 缺 model 时的快照兜底，见
        // LoopContext.initialModel）：必须在 handleSpecialCommand 之前——首条即 !cmd 时
        // 注入文本由此处触发 turn，其 stream_event 先于后面的 attach 段流动，晚回填快照缺 model
        loopCtx.initialModel = initial.mode.model

        // 已 collect 未投递的 initial 开始追踪（声明在 try 外，见其注释）
        unpushedInitial = initial;

        const specialCommandCtx = createSpecialCommandContext(events, executeBashCommand)
        const initialResult = await handleSpecialCommand(asCommandText(initial.message), specialCommandCtx, initial.localIds)

        if (initialResult.shouldExit) {
            unpushedInitial = null;
            return
        }

        // 首条即 bash：注入开 → 注入已入 messages、由已启动的循环消费触发模型轮次；注入关 → 纯本地、退出。
        const isBashInitial = initialResult.handled && !initialResult.isCompact
        if (isBashInitial) {
            // bash 路径已由 executeBashCommand 接管（注入开 push 注入文本 / 注入关本地执行），原文不再投递
            unpushedInitial = null;
            if (!configuration.bashInjectContext) {
                return
            }
        }

        loopCtx.isCompactCommand = initialResult.isCompact;

        if (!warmConsumed && warmRef) {
            // 截断轮（resumeSessionAt）复用预热进程：startup 预热已完成 resume+截断加载，
            // 直接 attach，不重新 spawn 冷启动。截断轮仍不提前激活（保持现状），
            // 只是 attach 时复用；常规轮已提前激活（warmConsumed=true）不进此分支
            // 截断轮 attach 前特殊命令处理（bash 注入）已可能 push 进 messages，
            // attach 后立即补注 output style（见 attachAndStart 时序注释）
            await attachAndStart(warmRef.query(messages))
        } else if (!warmConsumed) {
            // fallback attach（startup 失败路径，行为同现状）：首条消息到了再冷启动 attach
            const fallbackConfig = params.getSessionConfig()
            const fallbackOptions: Options = {
                ...sdkOptions,
                // allowDangerouslySkipPermissions 由 sdkOptions 展开继承（无条件携带，见上方注释）
                permissionMode: fallbackConfig.permissionMode,
                model: fallbackConfig.model,
                effort: fallbackConfig.effort,
            }
            await attachAndStart(query({ prompt: messages, options: fallbackOptions }))
        }

        // initial 处理完成，回填模型名的逻辑已上移到 handleSpecialCommand 之前（见上方注释）

        // 注入 steer sink：把仍排队的消息 payload push 进 SDK input stream，返回 true。
        // 由 launcher 的 steer-queued-message RPC 调用，把已排队消息提前提交给 SDK。
        // localId 携带时同样预设 uuid 并上报绑定（steal 路径单条消息）。
        if (events.onSteerSinkReady) {
            events.onSteerSinkReady((payload: PromptPayload, localId?: string) => {
                try {
                    markInputPushed();
                    // origin='steer'：turn 运行中的插队 push——launcher 不得据此复位 hasOutput（C1）
                    pushUserMessage(messages, sanitizePayload(payload), {
                        localIds: localId ? [localId] : [],
                        onBound: (binding) => onBound(binding, 'steer'),
                    });
                    return true;
                } catch (e) {
                    logger.debug('[claudeRemote] steer push 失败，消息将 pushBack 恢复排队:', e);
                    return false;
                }
            });
        }

        // Push initial message
        // 首条即 bash 且注入开时，executeBashCommand 已把注入 push 进 messages，不再 push 原始 !cmd 文本；
        // 其余（普通消息 / compact）push 原文（预设 uuid 并上报 localIds → nativeId 绑定）。
        if (!isBashInitial) {
            markInputPushed();
            pushUserMessage(messages, sanitizePayload(initial.message), { localIds: initial.localIds, onBound });
        }
        unpushedInitial = null;

        // —— 输入循环：initial 已被外层消费，此刻才安全启动（避免双消费者竞争绕过特殊命令处理）；
        // 输出循环已在提前激活 / fallback attach 时启动
        const inputLoopPromise = userInputLoop(messages, loopCtx, {
            nextMessage: source.nextMessage,
            specialCommandCtx,
            isRunning: () => running,
            waitForIdle,
            onBound,
            markInputPushed,
            signal: loopAbort.signal,
            onCollectedMessageAbandoned: source.onCollectedMessageAbandoned,
        })

        await Promise.race([outputLoopPromise!, inputLoopPromise])
        if (outputLoopError !== null) throw outputLoopError
    } catch (e) {
        // initial 已 collect 未投递且轮次异常：交回投递方暂存，否则随局部变量永久悬空（pending #94）
        if (unpushedInitial) {
            source.onCollectedMessageAbandoned?.(unpushedInitial);
        }
        // 增强错误日志：捕获 SDK 抛出的非标准错误对象。
        // 保持 debug 级：此处 re-throw，错误最终由 claudeRemoteLauncher 的终态 catch
        // 以 error 级落盘（含 SDK 自带的 stderr tail）；这里提级会与 launcher 双写。
        const errorInfo = e instanceof Error
            ? { name: e.name, message: e.message, stack: e.stack?.substring(0, 500) }
            : { type: typeof e, value: String(e), keys: typeof e === 'object' && e !== null ? Object.keys(e) : [] };
        logger.debug(`[claudeRemote] Error iterating response:`, errorInfo);
        throw e;
    } finally {
        // 通知未退出的循环终止
        loopAbort.abort()
        // 关闭 SDK 输出，确保 sdkOutputLoop 停止迭代
        // response 仅在 attachAndStart 闭包内赋值，TS 流分析在此收窄为 never，显式还原
        if (response) {
            try { (response as Query).close() } catch (e) {
                logger.debug(`[claudeRemote] Error closing response:`, e)
            }
        }
        // snapshotSender 仅在 startOutputLoop 闭包内赋值，TS 流分析在此收窄为 never，显式还原
        (snapshotSender as StreamSnapshotSender | null)?.destroy();
        updateRunning(false);
        if (!warmConsumed) warmRef?.close();
    }
}
