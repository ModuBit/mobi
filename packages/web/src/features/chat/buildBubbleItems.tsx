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

import type React from 'react'
import { Timer } from 'lucide-react'
import type { ChatBlock, CustomBlock, ToolCallBlock, AgentReasoningBlock, WakeupEvent, TurnResultEvent } from '@/domain/chat'
import { TURN_DIFF_EVENT, type WakeupSource, type NormalizedErrorEvent } from '@mobi/shared'
import { REWIND_COMMAND, isCompactStart } from '@/domain/chat/presentation'
import { getUserPlainText } from '@/domain/chat/userContent'
import type { ChatBlockContext } from './blocks/types'
import { groupCollapsibleToolCalls, type GroupedBlock, type IsActiveReasoning } from '@/domain/chat/groupToolCalls'
import { splitUserBodyAndAttachments } from '@/domain/chat/userContent'

export type BuildBubbleOptions = {
    /** context-cleared 分隔线的翻译文本 */
    contextResetLabel: string
    /** rewind 截断点「已回退至此」分隔线的翻译文本 */
    rewoundToHereLabel: string
    /** rewind 失败分隔线「回退失败」的翻译文本（error 存在时使用） */
    rewindFailedLabel: string
    /** rewind 失败分隔线的本地化原因文本（调用方经 rewindFailedReasonKey 由 error 映射；CLI error 英文串不直出） */
    rewindFailedReasonLabel: string
    /** skippedLinks>0 时显示的安全护栏跳过提示（{{count}} 插值） */
    skippedLinksLabel: string
    /** CC 内建自醒系统行文案（wakeup-source spec）：按 source 档位取文案（键单源 WakeupSource 枚举，新增档位漏键即编译错） */
    wakeupLabels: Record<WakeupSource, string>
    /**
     * 块渲染器（分层治理票 03 注入化破环：装配器不静态依赖渲染注册表 blocks/index，
     * 否则 blocks → tool-card → AgentDrawerContent → buildBubbleItems → blocks 成环；
     * 调用方传入 renderChatBlock）
     */
    renderBlock: (block: ChatBlock, ctx: ChatBlockContext) => React.ReactNode
    /** 工具组渲染器（调用方传入 ToolCallGroupRenderer） */
    renderToolGroup: (props: {
        blocks: Array<ToolCallBlock | AgentReasoningBlock>
        isActiveReasoning?: IsActiveReasoning
    } & ChatBlockContext) => React.ReactNode
}

const ASSISTANT_BLOCK_KINDS = new Set(['agent-text', 'agent-reasoning', 'tool-call', 'compact-summary'])

/** turn-diff 审核卡片（custom 消息携带 TURN_DIFF_EVENT 事件） */
function isTurnDiffCard(block: ChatBlock | GroupedBlock | undefined): block is CustomBlock {
    return block?.kind === 'custom' && block.blocks.some(
        (b) => b.type === 'custom-event' && b.name === TURN_DIFF_EVENT,
    )
}

/** turn-result 携带的错误分类结果（result 错误卡的卡片数据）；其余块返回 undefined */
function resultErrorOf(block: ChatBlock | GroupedBlock): NormalizedErrorEvent | undefined {
    // AgentEvent 末尾有 string 兜底成员，type 判别不收窄——经域类型 TurnResultEvent 取
    return block.kind === 'agent-event' && block.event.type === 'turn-result'
        ? (block.event as TurnResultEvent).errorDetail
        : undefined
}

/**
 * 展示序重排（展示序 ≠ 落库时间序，读 presentationRank 注册表）：低阶注脚让位给
 * 紧随其后的连续高阶块，整体换位、其余不动——与 groupCollapsibleToolCalls 同层的
 * 时间线展示变换，渲染循环保持单遍直推。无换位发生时原数组原样返回（引用稳定）。
 */
function orderForPresentation<T extends ChatBlock | GroupedBlock>(blocks: T[]): T[] {
    let changed = false
    const out: T[] = []
    for (let i = 0; i < blocks.length;) {
        const rank = presentationRank(blocks[i]!)
        if (rank === undefined || rank > 0) {
            out.push(blocks[i]!)
            i++
            continue
        }
        let j = i + 1
        while (j < blocks.length) {
            const next = presentationRank(blocks[j]!)
            if (next === undefined || next <= rank) break
            j++
        }
        if (j === i + 1) {
            out.push(blocks[i]!)
            i++
            continue
        }
        changed = true
        out.push(...blocks.slice(i + 1, j), blocks[i]!)
        i = j
    }
    return changed ? out : blocks
}

/**
 * 展示阶注册表（展示序 ≠ 落库时间序）：数值大者贴上，小者垫底；未注册 = 不参与重排。
 * 落库顺序是时间序权威（rewind/分页/审计依赖），展示诉求只在时间线变换层换位——
 * 新消息类型有同样诉求时在此注册一行，勿在重排逻辑里写类型特判。
 */
function presentationRank(block: ChatBlock | GroupedBlock | undefined): number | undefined {
    if (block?.kind === 'agent-event' && block.event.type === 'turn-result') return 0 // 概要行：收尾注脚
    if (isTurnDiffCard(block)) return 1 // 审核卡片：本轮主产物
    return undefined
}

export type BubbleItemBase = {
    key: string
    role: 'assistant' | 'user' | 'system' | 'divider'
    content: React.ReactNode
    typing?: boolean
    variant?: 'borderless'
    /** 气泡根类（布局语义显式声明，见 bubbleLayoutClass） */
    classNames?: { root?: string }
    /** 关联的原始 ChatBlock（divider 项可能为 undefined） */
    block?: ChatBlock
}

/**
 * 气泡根布局类：气泡内「有什么」由数据显式声明，不再让 CSS 用 `:has()` 反查。
 *
 * `:has()` 锚在 `.ant-bubble` 上时，流式每次 DOM 插入都会触发该锚点的 `:has()` 重判定，
 * 浏览器随即重算整个气泡子树——150 行表格实测单次 ~3400 元素、20–30ms，约 30% 帧掉出
 * 预算。类名不参与这种失效传播：插入只影响新增节点。规则见 styles/antd.css「气泡布局类」。
 */
function bubbleLayoutClass(block: ChatBlock | GroupedBlock): string | undefined {
    // 工具卡 / 工具组：气泡最小宽度 80%
    if (block.kind === 'tool-call-group' || block.kind === 'tool-call') return 'bubble-has-tool'
    // 事件行：覆盖 system 角色默认居中
    if (block.kind === 'agent-event') {
        const align = block.display?.align
        return align === 'left' || align === 'right' ? `bubble-event-align-${align}` : undefined
    }
    // system-notice 横幅（CC informational）/ custom 消息（fork 溯源等）：过程性系统行靠左，
    // 走 agent-event display.align 同一覆盖通道（title-changed / switch 仍居中）。
    // turn-diff 审核卡同为 custom kind，走下方 fullwidth 通道，不在此列
    if (block.kind === 'system-notice' || (block.kind === 'custom' && !isTurnDiffCard(block))) return 'bubble-event-align-left'
    // turn-diff 卡：内容链撑满气泡（borderless 内容默认 shrink-to-fit）
    if (isTurnDiffCard(block)) return 'bubble-turn-diff-fullwidth'
    return undefined
}

/**
 * 从 ChatBlock[] 构建气泡列表项
 * 统一处理角色判断、流式渲染、typing 动画
 */
export function buildChatBubbleItems(
    blocks: ChatBlock[],
    ctx: ChatBlockContext,
    isRunning: boolean,
    options: BuildBubbleOptions,
): BubbleItemBase[] {
    // 先基于原始 blocks 算最后一个 assistant block —— 既要驱动 typing/isThinking，
    // 也要判定「活跃 reasoning」（正在思考），后者传给折叠组渲染器（组头动态标题 + 组内 thinking 展开态）
    let lastAssistantBlockKey: string | null = null
    for (let i = blocks.length - 1; i >= 0; i--) {
        const block = blocks[i]
        if (block.kind === 'agent-text' || block.kind === 'agent-reasoning' || block.kind === 'tool-call') {
            lastAssistantBlockKey = block.id
            break
        }
    }

    // 活跃 reasoning（正在思考）= 最后一块 + turn running + 未打点 done：传入组渲染器，
    // 驱动组头「正在思考」动态标题与组内 thinking 块的展开态（成组不再区分活跃/落定）
    const isActiveReasoning = (b: { kind: 'agent-reasoning'; id: string; done?: boolean }): boolean =>
        isRunning && b.id === lastAssistantBlockKey && !b.done

    const grouped = orderForPresentation(groupCollapsibleToolCalls(blocks))

    const items: BubbleItemBase[] = []

    for (const block of grouped) {
        const layoutClass = bubbleLayoutClass(block)

        // 折叠组
        if (block.kind === 'tool-call-group') {
            items.push({
                key: block.id,
                role: 'assistant',
                content: options.renderToolGroup({ blocks: block.blocks, isActiveReasoning, ...ctx }),
                variant: 'borderless',
                classNames: layoutClass ? { root: layoutClass } : undefined,
            })
            continue
        }

        // context-cleared 事件渲染为分隔线
        if (block.kind === 'agent-event' && block.event.type === 'context-cleared') {
            items.push({
                key: block.id,
                role: 'divider',
                content: <span style={{ fontSize: 12, color: 'var(--ant-color-text-tertiary)' }}>{options.contextResetLabel}</span>,
                block,
            })
            continue
        }

        // rewind-completed 事件渲染为「已回退至此」分隔线（对齐 context-cleared 分隔线形态，spec §4.4）；
        // 同时它是 isRewindInProgress 的完成标志（纯状态信号，此处承担视觉呈现）；
        // isFailed 基于 error 是否非空（F2 修复）：filesRestored 表示文件回滚状态而非整体 rewind 成功，
        // refusal 路径文件可能已回滚成功（filesRestored=true）但截断失败（error 存在）→ 仍显失败；
        // 无 error 时即使 filesRestored=false 也显成功（filesRestored 语义为文件状态，非 rewind 成败）；
        // 失败原因渲染本地化文案（rewindFailedReasonLabel），CLI 原始英文 error 串不直出；
        // skippedLinks>0 时始终追加跳过提示（无论成功/失败），文件回滚成功但截断失败的中间态也需展示
        if (block.kind === 'agent-event' && block.event.type === 'rewind-completed') {
            const ev = block.event as { filesRestored?: boolean; error?: string; skippedLinks?: number }
            const isFailed = typeof ev.error === 'string' && ev.error.length > 0
            const skippedLinks = ev.skippedLinks
            items.push({
                key: block.id,
                role: 'divider',
                content: (
                    <span style={{ fontSize: 12, color: 'var(--ant-color-text-tertiary)' }}>
                        {isFailed ? options.rewindFailedLabel : options.rewoundToHereLabel}
                        {isFailed && options.rewindFailedReasonLabel ? ` · ${options.rewindFailedReasonLabel}` : ''}
                        {skippedLinks && skippedLinks > 0
                            ? ` · ${options.skippedLinksLabel.replace('{{count}}', String(skippedLinks))}`
                            : ''}
                    </span>
                ),
                block,
            })
            continue
        }

        // CC 内建自醒系统行（wakeup-source spec）：system 行靠左（bubble-event-align-left
        // 布局类，与 agent-event 的 display.align 同一覆盖通道），统一 Timer 图标——
        // 「倒计时到点触发」与自醒语义贴合，循环/定时两档同图标；文案区分档位。
        // 唤醒是「为什么这个回合开始了」的事件说明，非 context-cleared 式内容截断线。
        if (block.kind === 'agent-event' && block.event.type === 'wakeup') {
            // AgentEvent 末尾有 string 兜底成员，type 判别不收窄——经域类型 WakeupEvent 取 source
            const source = (block.event as WakeupEvent).source
            items.push({
                key: block.id,
                role: 'system',
                classNames: { root: 'bubble-event-align-left' },
                content: (
                    <span
                        style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 6,
                            paddingBlock: 2,
                            fontSize: 13,
                            color: 'var(--ant-color-text-tertiary)',
                        }}
                    >
                        <Timer size={14} aria-hidden="true" />
                        {/* 未知 source（CC 未来扩展、web 未升级窗口）回落定时任务档——开放集合兜底 */}
                        {options.wakeupLabels[source] ?? options.wakeupLabels.schedule_wakeup}
                    </span>
                ),
                block,
            })
            continue
        }

        // compact-completed 是纯完成信号（供 isCompressing 退出压缩态），不渲染气泡：
        // 成功路径已有 compact-summary 反馈压缩统计，失败路径已有 assistant 回复说明原因
        if (block.kind === 'agent-event' && block.event.type === 'compact-completed') {
            continue
        }

        // compact-started 是纯开始信号（供 isCompressing 进入压缩态，手动/自动统一），
        // 不渲染气泡：压缩中视觉由 isCompressing 驱动的 CommandProgressBubble 承担。
        // 谓词复用 presentation 单点（completed 分支不可复用 isCompactCompletion——
        // 那会连 compact-summary / boundary 统计气泡一起吞掉，纯信号语义更窄）
        if (isCompactStart(block)) {
            continue
        }

        // rewind 起点合成行（ChatContainer 本地插入的 REWIND_COMMAND 标记，非真实消息）：
        // 仅驱动 isRewindInProgress 禁用 sender，不渲染气泡
        if (block.kind === 'user-text' && getUserPlainText(block.blocks).trim() === REWIND_COMMAND) {
            continue
        }

        const isLastRunningBlock = block.id === lastAssistantBlockKey && isRunning
        const isSnapshot = (block.kind === 'agent-text' || block.kind === 'agent-reasoning') && block.isSnapshot

        const blockCtx: ChatBlockContext = {
            ...ctx,
            // done 由 content_block_stop 打点（仅 remote）：思考已完成的 reasoning 不再显示「思考中」，
            // 消除「thinking 流完→text 开头」误判窗口。local 无 done（undefined）→ 退化为现有逻辑。
            // 判定直接复用 isActiveReasoning（同一谓词驱动组内组外 reasoning 状态，防口径漂移）
            isThinking: block.kind === 'agent-reasoning' && isActiveReasoning(block),
        }

        // result 错误卡拆气泡：错误卡独立成气泡，排在概要气泡之前。
        // 气泡是 shrink-to-fit 的宽度单元——borderless 内容链按最宽子级定宽，其余块级子级被
        // 拉伸到同一宽度。错误卡与概要同气泡时，长原文的错误卡会把概要撑宽、详情行 label 与
        // value 被推到两端（2026-11-24 用户报）；拆开后各按自身内容定宽。
        // 错误卡气泡与独立 error 事件同为过程性系统行；两项同源同一块（装饰层按 block 取
        // 上下文 / 操作组）。概要气泡保持块 id 作 key；错误卡气泡取 `:error` 派生 key
        //（同 agent 文本块 `:idx` 的派生约定，消息 id 不以该后缀结尾，不与真实块 id 撞 key）
        const resultError = resultErrorOf(block)
        if (resultError) {
            const errorContent = options.renderBlock(block, { ...blockCtx, part: 'error' })
            if (errorContent !== null) {
                items.push({
                    key: `${block.id}:error`,
                    role: 'system',
                    content: errorContent,
                    variant: 'borderless',
                    classNames: layoutClass ? { root: layoutClass } : undefined,
                    block,
                })
            }
        }

        // 流式 snapshot 块（未落库）逐字揭示，不依赖 turn running 状态：
        // snapshot 到达时 isRunning/isLastRunningBlock 可能尚未就绪（尤其首批），
        // 导致 isStreaming=false 全显。只要是未落库的 snapshot 就应逐字回放。
        // 依赖 messageCache 在 full message 到达时及时清理 snapshot（替换为 full），
        // 否则残留的旧 snapshot block 会被逐字回放（messageCache 正常路径保证不残留）
        const content = options.renderBlock(
            isSnapshot
                ? { ...block, isStreaming: true }
                : block,
            resultError ? { ...blockCtx, part: 'summary' } : blockCtx,
        )
        if (content === null) continue

        let role: 'assistant' | 'user' | 'system' = 'user'
        if (ASSISTANT_BLOCK_KINDS.has(block.kind)) {
            role = 'assistant'
        } else if (block.kind === 'agent-event') {
            // turn-result 事件映射为 assistant 角色（独立 bubble）
            // 其他事件仍为 system 角色（无边框系统行）
            role = block.event.type === 'turn-result' ? 'assistant' : 'system'
        } else if (block.kind === 'cli-output') {
            role = block.source === 'assistant' ? 'assistant' : 'user'
        } else if (block.kind === 'custom' || block.kind === 'system-notice') {
            // 自定义消息（ADR 0002，如 fork 溯源）→ 无边框系统行；
            // system-notice 横幅自带配色与左边条，同为无边框系统行
            role = 'system'
        }

        const isTyping = role === 'assistant' &&
            (block.kind === 'agent-text' || block.kind === 'agent-reasoning') &&
            isLastRunningBlock

        items.push({
            key: block.id,
            role,
            content,
            typing: isTyping,
            variant: bubbleVariant(role, block),
            classNames: layoutClass ? { root: layoutClass } : undefined,
            block,
        })
    }

    return items
}

/**
 * 气泡壳形态：system/assistant 恒无边框；user 消息在「正文无文本、只有附件」时也走
 * borderless——附件（图片/引用 chip）挂在 header 槽，正文 content 为空壳，带背景的
 * 空气泡只会把附件包成一个空盒子。有正文文本（非全空白）时保持常规气泡背景。
 */
function bubbleVariant(role: 'assistant' | 'user' | 'system', block: ChatBlock): 'borderless' | undefined {
    if (role !== 'user') return 'borderless'
    if (block.kind !== 'user-text') return undefined
    const { body, hasAttachments } = splitUserBodyAndAttachments(block.blocks)
    const hasBodyText = getUserPlainText(body) !== ''
    if (!hasBodyText && hasAttachments) return 'borderless'
    return undefined
}
