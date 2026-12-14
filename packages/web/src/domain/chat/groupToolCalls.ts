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

import type { AgentReasoningBlock, ChatBlock, ToolCallBlock } from '@/domain/chat'
import type { Translate } from '@/core/config/i18n/translate'
import { capitalize } from '@/core/utils/sessionUtils'
import { parseMCPToolName, formatMCPServerDisplay, getFileToolTarget, getInputString, truncate } from '@/core/lib/toolInputUtils'

type ToolCategory = 'shell' | 'read' | 'glob' | 'grep' | 'webfetch' | 'websearch' | 'write' | 'edit'

const TOOL_CATEGORY_MAP: Record<string, ToolCategory> = {
  Bash: 'shell',
  shell_command: 'shell',
  Read: 'read',
  Glob: 'glob',
  Grep: 'grep',
  WebFetch: 'webfetch',
  WebSearch: 'websearch',
  Write: 'write',
  Edit: 'edit',
  MultiEdit: 'edit',
}

const COLLAPSIBLE_TOOL_NAMES = new Set(Object.keys(TOOL_CATEGORY_MAP))

/** 可折叠块：可折叠工具 + reasoning（thinking） */
type CollapsibleBlock = ToolCallBlock | AgentReasoningBlock

/** 工具调用折叠组 */
export type ToolCallGroup = {
  kind: 'tool-call-group'
  id: string
  blocks: CollapsibleBlock[]
}

/** 分组后的消息块 */
export type GroupedBlock = ChatBlock | ToolCallGroup

/** 判断 reasoning 是否活跃（正在思考）—— 由调用方（buildBubbleItems）构造，供组头动态标题与组内 thinking 展开态使用 */
export type IsActiveReasoning = (block: AgentReasoningBlock) => boolean

/**
 * 工具是否活跃（运行中/待审批）—— 组头「正在 xxx」动态标题与运行指示（静默告警抑制）
 * 共用同一口径：口径只改这里一处。
 */
export function isActiveTool(block: ToolCallBlock): boolean {
  return block.tool.state === 'running' || block.tool.state === 'pending'
}

/** 父块位置不是子工具的时间线。并行分支按活动时间比较；同刻保留靠后、更具体的候选。 */
export function findCurrentActiveTool(blocks: readonly ChatBlock[]): ToolCallBlock | null {
  let latest: ToolCallBlock | null = null
  let latestAt = -Infinity
  function consider(block: ToolCallBlock): void {
    const at = block.tool.startedAt ?? block.tool.createdAt
    if (at <= latestAt) return
    latestAt = at
    latest = block
  }
  function visit(branch: readonly ChatBlock[]): void {
    for (let i = branch.length - 1; i >= 0; i -= 1) {
      const block = branch[i]
      if (block.kind === 'agent-event' && (block.event.type === 'turn-result' || block.event.type === 'aborted')) break
      // 历史轮或已结束的调用下，缺 tool_result 的孤儿块不再参与。
      if (block.kind !== 'tool-call' || !isActiveTool(block)) continue
      visit(block.children)
      consider(block)
    }
  }
  visit(blocks)
  return latest
}

/**
 * 组内失败工具数（state=error 的 tool-call；reasoning 不计）。
 * 组头红角标（hasError）的判定来源——失败提示只走图标小红点，标题不带失败计数后缀。
 */
export function countFailedInGroup(blocks: CollapsibleBlock[]): number {
  return blocks.filter(b => b.kind === 'tool-call' && b.tool.state === 'error').length
}

/**
 * 类别元数据单源：非文件目标的 input 字段 + 计数语义。
 * 标题 i18n key 由类别名派生（chat.group.<cat> / chat.group.running.<cat>），不另设平行表。
 * countBy：文件操作类按「去重目标数」计数（同文件多次读/写/编辑计 1 个文件），
 * 其余类别语义即次数、按调用次数计。新增类别只改此表一处。
 */
type CategoryMeta =
  | { inputKey: null; countBy: 'unique-target' }
  | { inputKey: string; countBy: 'calls' }

const CATEGORY_META: Record<ToolCategory, CategoryMeta> = {
  shell: { inputKey: 'command', countBy: 'calls' },
  read: { inputKey: null, countBy: 'unique-target' },
  glob: { inputKey: 'pattern', countBy: 'calls' },
  grep: { inputKey: 'pattern', countBy: 'calls' },
  webfetch: { inputKey: 'url', countBy: 'calls' },
  websearch: { inputKey: 'query', countBy: 'calls' },
  write: { inputKey: null, countBy: 'unique-target' },
  edit: { inputKey: null, countBy: 'unique-target' },
}

/** 运行态尾随目标内容的长度上限 */
const ACTIVE_TARGET_MAX = 24

/** 文件名在路径末尾；从左省略目录，过长的文件名仍保留结尾和扩展名。 */
function shortenActiveFilePath(path: string): string {
  if (path.length <= ACTIVE_TARGET_MAX) return path
  const chars = Array.from(path)
  return chars.length <= ACTIVE_TARGET_MAX ? path : `...${chars.slice(3 - ACTIVE_TARGET_MAX).join('')}`
}

/** 提取类别目标内容原始值（不截断/不取首行）；拿不到（缺失/空串）返回 null */
function targetOf(category: ToolCategory, input: unknown): string | null {
  const meta = CATEGORY_META[category]
  return meta.countBy === 'unique-target'
    ? getFileToolTarget(input)
    : getInputString(input, meta.inputKey) || null
}

/**
 * 提取运行中工具的尾随目标内容，拿不到返回空串（组头退回类别文案）。
 * 优先 CLI 生成的人话描述（description，如 Bash 的意图摘要），比原始命令/路径更可读；
 * 无描述再按类别从 input 提取：文件目标从左省略，其余目标从右省略，多行命令仅取首行。
 */
function extractActiveTarget(name: string, input: unknown, description: string | null): string {
  const category = TOOL_CATEGORY_MAP[name]
  // MCP 工具：目标即 server 显示名（从工具名必然可解析，无 input 依赖）
  if (!category) {
    const parsed = parseMCPToolName(name)
    return parsed ? formatMCPServerDisplay(parsed.server) : ''
  }
  if (description) return truncate(description.split('\n')[0], ACTIVE_TARGET_MAX)
  const raw = targetOf(category, input)
  if (raw == null) return ''
  if (CATEGORY_META[category].inputKey === null) return shortenActiveFilePath(raw)
  const display = category === 'shell' ? raw.split('\n')[0] : raw
  return truncate(display, ACTIVE_TARGET_MAX)
}

/** 思考时长的最小可展示值（ms）：低于它 toFixed(1) 归到「0.0 秒」，视同无时长兜底「思考」。
 *  数值与 ReasoningBlock 的 (durationMs/1000).toFixed(1) 显示精度耦合，改精度须同步 */
const THINK_MIN_DISPLAY_MS = 50

/**
 * 格式化折叠组标题（汇总形态：全部落定或无活跃内容时）。
 * thinking 部分：组内 reasoning 的 durationMs 求和 —— 有（remote）展示「思考 X.X 秒」，全无（local/历史）兜底「思考」。
 * tool 部分：文件操作按去重目标计数，其余按调用次数。只有成功的写入/编辑才算文件修改。
 * 文案经 i18n（t 由组件层传入 useTranslation 的 t）。
 */
export function formatGroupTitle(
  blocks: CollapsibleBlock[],
  t: Translate,
): string {
  // thinking 总时长（仅 remote 打点的 durationMs；local/历史为 undefined → 求和得 0）。
  const reasoningBlocks = blocks.filter((b): b is AgentReasoningBlock => b.kind === 'agent-reasoning')
  const totalThinkMs = reasoningBlocks.reduce((sum, b) => sum + (b.durationMs ?? 0), 0)
  const hasThinkDuration = reasoningBlocks.some(b => b.durationMs != null) && totalThinkMs >= THINK_MIN_DISPLAY_MS

  // tool 计数：单次遍历同时累计调用次数、去重目标集合、无目标块数，读取端按计数语义取值
  const buckets = new Map<ToolCategory, { targets: Set<string>; unknown: number; calls: number }>()
  const mcpCounts: Record<string, number> = {}
  let hasUncompletedFileChanges = false
  for (const block of blocks) {
    if (block.kind === 'agent-reasoning') continue
    const cat = TOOL_CATEGORY_MAP[block.tool.name]
    if ((cat === 'write' || cat === 'edit') && block.tool.state !== 'completed') {
      hasUncompletedFileChanges = true
      continue
    }
    if (cat) {
      const bucket = buckets.get(cat) ?? { targets: new Set<string>(), unknown: 0, calls: 0 }
      bucket.calls++
      const target = targetOf(cat, block.tool.input)
      if (target == null) bucket.unknown++
      else bucket.targets.add(target)
      buckets.set(cat, bucket)
    } else {
      const parsed = parseMCPToolName(block.tool.name)
      if (parsed) {
        mcpCounts[parsed.server] = (mcpCounts[parsed.server] ?? 0) + 1
      }
    }
  }

  const parts: string[] = []
  // thinking 置首（思考在工具之前，符合时序）
  if (reasoningBlocks.length > 0) {
    parts.push(hasThinkDuration
      ? t('chat.group.thoughtDuration', { secs: (totalThinkMs / 1000).toFixed(1) })
      : t('chat.group.thought'))
  }
  // Object.keys 按 meta 表定义序输出（与既有时序文案顺序一致）
  for (const cat of Object.keys(CATEGORY_META) as ToolCategory[]) {
    const bucket = buckets.get(cat)
    if (!bucket) continue
    const meta = CATEGORY_META[cat]
    const n = meta.countBy === 'unique-target' ? bucket.targets.size + bucket.unknown : bucket.calls
    if (n) parts.push(t(`chat.group.${cat}`, { count: n }))
  }
  for (const [server, n] of Object.entries(mcpCounts)) {
    parts.push(t('chat.group.mcp', { server: formatMCPServerDisplay(server), count: n }))
  }

  if (parts.length === 0 && hasUncompletedFileChanges) return t('chat.group.fileChangeRequests')
  return capitalize(parts.join(t('chat.group.separator')))
}

/**
 * 组活跃时组头应展示的工具名（与 formatGroupActiveTitle 的动态标题同源选块）：
 * 从组尾回溯第一个活跃块——是 tool-call 返回其工具名（组头 icon 换成该工具的图标，
 * 与「正在 xxx」标题互证）；回溯先命中活跃 reasoning（思考中）或无活跃块返回 null
 * （组头回退 Layers 图标——思考没有工具图标可借）。
 */
export function activeGroupToolName(
  blocks: CollapsibleBlock[],
  opts: { isActiveReasoning?: IsActiveReasoning } = {},
): string | null {
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i]
    if (block.kind === 'agent-reasoning') {
      if (opts.isActiveReasoning?.(block)) return null
      continue
    }
    if (isActiveTool(block)) return block.tool.name
  }
  return null
}

/**
 * 格式化折叠组标题（动态形态：有活跃块时展示「正在 xxx」/「等待确认」）。
 * 多个活跃块取时序最新的一个（数组序最后）；无活跃块返回 null（调用方回退汇总形态）。
 * 尾随目标内容拿不到时退回类别文案（如 Write 运行中尚未拿到文件目标 → 「正在写入文件」）。
 */
export function formatGroupActiveTitle(
  blocks: CollapsibleBlock[],
  opts: { t: Translate; isActiveReasoning?: IsActiveReasoning },
): string | null {
  const { t, isActiveReasoning } = opts
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i]
    if (block.kind === 'agent-reasoning') {
      if (isActiveReasoning?.(block)) return t('chat.group.running.thinking')
      continue
    }
    if (isActiveTool(block)) return formatActiveToolTitle(block, t)
  }
  return null
}

/** 会话尾部与工具折叠组使用同一份动作/目标文案；陌生工具不会被误报为 MCP。 */
export function formatActiveToolTitle(block: ToolCallBlock, t: Translate): string {
  const { name, input, description, state, runningDescription } = block.tool
  const target = extractActiveTarget(name, input, description)
  if (state === 'pending') {
    return target ? `${t('chat.group.waiting.approval')} ${target}` : t('chat.group.waiting.approval')
  }
  const category = TOOL_CATEGORY_MAP[name]
  // 心跳描述只用于运行提示；同文案沿用现有标题，不覆盖原工具描述。
  if (state === 'running' && runningDescription && runningDescription !== description?.trim()) {
    const action = t(category ? `chat.group.running.${category}` : 'chat.runStatus.usingTool')
    return `${action} ${runningDescription}`
  }
  if (!category) return target ? t('chat.group.running.mcp', { server: target }) : t('chat.runStatus.usingTool')
  const action = t(`chat.group.running.${category}`)
  return target ? `${action} ${target}` : action
}

/** 判断是否为可折叠块（可折叠工具 或 reasoning） */
function isCollapsibleBlock(block: ChatBlock): block is CollapsibleBlock {
  if (block.kind === 'agent-reasoning') return true
  if (block.kind !== 'tool-call') return false
  const name = block.tool.name
  return COLLAPSIBLE_TOOL_NAMES.has(name) || name.startsWith('mcp__')
}

/** 检测连续可折叠块 Zone 并分组（reasoning + 可折叠工具共享 zone）。
 * 成组只看「连续可折叠块 ≥ 2」，与执行状态无关——运行中、待审批、已落定均进组；
 * 单个可折叠块不成组，保持散落。 */
export function groupCollapsibleToolCalls(blocks: ChatBlock[]): GroupedBlock[] {
  const result: GroupedBlock[] = []
  let i = 0

  while (i < blocks.length) {
    const block = blocks[i]

    if (isCollapsibleBlock(block)) {
      // 收集连续可折叠块（不论状态）→ Zone
      const zone: CollapsibleBlock[] = []
      while (i < blocks.length) {
        const current = blocks[i]
        if (!isCollapsibleBlock(current)) break
        zone.push(current)
        i++
      }

      if (zone.length >= 2) {
        result.push({
          kind: 'tool-call-group',
          // 锚定 zone 起始块：zone 边界由非可折叠块决定，流式中稳定；
          // 起始块 id 随组员增删不变，作 key 不会导致组重挂载、折叠态丢失
          id: `group-${zone[0].id}`,
          blocks: zone,
        })
      } else {
        result.push(...zone)
      }
    } else {
      result.push(block)
      i++
    }
  }

  return result
}
