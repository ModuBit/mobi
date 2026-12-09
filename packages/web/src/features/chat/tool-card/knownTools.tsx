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

import type { ReactNode } from 'react'
import type { SessionMetadataSummary } from '@/core/data/api/types'
import { getField, isAgentToolName, isBackgroundAgentInput, isObject } from '@mobi/shared'
import { joinQuestionHeaders } from '@/domain/tool/askUserQuestion'
import { ToolOutlined } from '@ant-design/icons'
import { LineSquiggle } from 'lucide-react'
import type { ChecklistItem } from './checklist'
import { extractTodoChecklist, extractUpdatePlanChecklist } from './checklist'
import { resolveDisplayPath } from '@/core/utils/path'
import { getFileToolTarget, getInputStringAny, truncate, parseMCPToolName, formatMCPServerDisplay, countLines } from '@/core/lib/toolInputUtils'
import { inferToolRow, type ToolRow } from '@/core/lib/toolRow'
import type { StructuredPatch } from '@/domain/chat/types'
import { countPatchLines } from './views/structuredPatchUtils'
import { TOOL_ICON_MAP, LUCIDE_TOOL_NAMES } from '@/ui/base/display/toolIcons'

const DEFAULT_ICON_STYLE: React.CSSProperties = { fontSize: 14 }

/** 从共享 TOOL_ICON_MAP 渲染图标，保持与内联气泡图标一致 */
function renderToolIcon(name: string): ReactNode {
    const Comp = TOOL_ICON_MAP[name]
    if (!Comp) return <ToolOutlined style={DEFAULT_ICON_STYLE} />
    if (LUCIDE_TOOL_NAMES.has(name)) return <Comp size={14} />
    return <Comp style={DEFAULT_ICON_STYLE} />
}

const HIDDEN_TOOL_STUB = { icon: () => null, title: () => '', subtitle: () => null, minimal: () => true as const }

/** 判断是否为 Agent/Task 类工具（判据单源在 shared agentTools，SDK 改名只改一处） */
export function isAgentTool(name: string): boolean {
    return isAgentToolName(name)
}

/** 判断是否为后台 Agent 工具（run_in_background=true） */
export function isBackgroundAgentTool(name: string, input: unknown): boolean {
    return isAgentTool(name) && isBackgroundAgentInput(input)
}

/** 判断是否为 Team Agent 工具（Agent/Task 带 team_name，非后台） */
export function isTeamAgentTool(name: string, input: unknown): boolean {
    if (!isAgentTool(name)) return false
    if (isBackgroundAgentTool(name, input)) return false
    return isObject(input) && typeof input.team_name === 'string'
}

/** 判断是否为后台 Bash 工具（run_in_background=true） */
export function isBackgroundBashTool(name: string, input: unknown): boolean {
    return isTerminalTool(name) && isObject(input) && input.run_in_background === true
}

/** 判断是否为任何后台工具 */
export function isBackgroundTool(name: string, input: unknown): boolean {
    return isBackgroundAgentTool(name, input) || isBackgroundBashTool(name, input)
}

/** 构建 Agent 工具标题：subagent_type · description */
export function getAgentTitle(input: unknown, fallback = 'Agent'): string {
    if (!isObject(input)) return fallback
    const subagentType = getInputStringAny(input, ['subagent_type'])
    const description = getInputStringAny(input, ['description'])
    if (subagentType && description) return `${subagentType} · ${description}`
    if (description) return description
    if (subagentType) return subagentType
    return fallback
}

/** Agent 工具 subtitle：截断 prompt */
const agentSubtitle = (opts: ToolOpts) => {
    const prompt = getInputStringAny(opts.input, ['prompt'])
    return prompt ? truncate(prompt, 120) : null
}

/** 终端工具名称列表 */
export const TERMINAL_TOOL_NAMES = ['Bash', 'shell_command'] as const

/** 判断是否为终端工具 */
export function isTerminalTool(toolName: string): boolean {
    return TERMINAL_TOOL_NAMES.includes(toolName as typeof TERMINAL_TOOL_NAMES[number])
}

// Tool presentation 类型
export type ToolPresentation = {
    icon: ReactNode
    title: string
    subtitle: string | null
    minimal: boolean
    /** 预览卡片最大高度（px） */
    previewMaxHeight?: number
    /** 问答记录类工具卡全量展示（2026-10-31 用户决策）：消息列表默认展开 + 预览不限高
     *  （不出「查看详情」）——问答内容是用户自己的决策记录，折叠/裁切都不是降噪是残缺 */
    fullPreview?: boolean
    /** 工具行新形态（动词+chip，toolRow.ts 推导单源）；null = 维持 title 形态渲染 */
    row: ToolRow | null
}

/** 代码/文件操作工具的内联预览最大高度 */
const CODE_PREVIEW_MAX_HEIGHT = 320

/** 从 result 中提取原始文本 */
function extractRawText(result: unknown): string {
    if (!result) return ''
    if (typeof result === 'string') return result
    if (Array.isArray(result)) {
        for (const block of result) {
            if (isObject(block) && typeof block.text === 'string') return block.text
        }
        return ''
    }
    if (!isObject(result)) return ''
    if (typeof result.text === 'string') return result.text
    if (typeof result.content === 'string') return result.content
    return ''
}

/** 从 result 中解析出结构化对象 */
function parseResultJson(result: unknown): Record<string, unknown> | null {
    const text = extractRawText(result)
    if (!text) return null
    try {
        const parsed = JSON.parse(text)
        return isObject(parsed) ? parsed : null
    } catch {
        return null
    }
}

function formatChecklistCount(items: ChecklistItem[], noun: string): string | null {
    if (items.length === 0) return null
    return `${items.length} ${noun}${items.length === 1 ? '' : 's'}`
}

function formatMCPTitle(toolName: string): string {
    const { server, tool } = parseMCPToolName(toolName)!
    const display = formatMCPServerDisplay(server)
    return tool ? `(MCP) ${display}:${tool}` : `(MCP) ${display}`
}

type ToolOpts = {
    toolName: string
    input: unknown
    result: unknown
    childrenCount: number
    description: string | null
    metadata: SessionMetadataSummary | null
}

// 通用终端工具配置（Bash / shell_command 共用）
const terminalToolConfig = {
    icon: () => renderToolIcon('Bash'),
    title: (opts: ToolOpts) => opts.description ?? 'Terminal',
    minimal: false
}

// 退出计划模式工具配置（ExitPlanMode / exit_plan_mode 共用）
const exitPlanModeConfig = {
    icon: () => renderToolIcon('ExitPlanMode'),
    title: () => 'Plan proposal',
    minimal: false
}

// 用户提问工具标题生成（AskUserQuestion / ask_user_question / request_user_input 共用）
function askUserQuestionTitle(opts: ToolOpts, titleField: 'header' | 'question' = 'header'): string {
    return joinQuestionHeaders(opts.input, titleField) ?? 'Question'
}

// 用户提问工具副标题生成（共用）
function askUserQuestionSubtitle(opts: ToolOpts): string | null {
    const questions = isObject(opts.input) && Array.isArray(opts.input.questions)
        ? opts.input.questions : []
    const count = questions.length
    const first = questions[0] ?? null
    const question = isObject(first) && typeof first.question === 'string'
        ? first.question.trim() : ''

    if (count > 1 && question.length > 0) {
        return truncate(question, 100) + ` (+${count - 1} more)`
    }
    return question.length > 0 ? truncate(question, 120) : null
}

// AskUserQuestion 和 ask_user_question 共用配置（基于 header 字段）。
// request_user_input 刻意不带 fullPreview：它的卡片是待填表单入口而非已答决策记录
const askUserQuestionConfig = {
    icon: () => renderToolIcon('AskUserQuestion'),
    title: (opts: ToolOpts) => askUserQuestionTitle(opts, 'header'),
    subtitle: (opts: ToolOpts) => askUserQuestionSubtitle(opts),
    minimal: true,
    fullPreview: true,
}

export const knownTools: Record<string, {
    icon: (opts: ToolOpts) => ReactNode
    title: (opts: ToolOpts) => string
    subtitle?: (opts: ToolOpts) => string | null
    minimal?: boolean | ((opts: ToolOpts) => boolean)
    /** 预览卡片最大高度（px） */
    previewMaxHeight?: number
    /** 问答记录类工具卡全量展示（默认展开 + 预览不限高，语义见 ToolPresentation） */
    fullPreview?: boolean
}> = {
    Task: {
        icon: () => renderToolIcon('Task'),
        title: (opts) => {
            const name = getInputStringAny(opts.input, ['name'])
            const teamName = getInputStringAny(opts.input, ['team_name'])
            if (name && teamName) return `Agent: ${name}`
            return getAgentTitle(opts.input, 'Task')
        },
        subtitle: agentSubtitle,
        minimal: false
    },
    Agent: {
        icon: () => renderToolIcon('Agent'),
        title: (opts) => {
            // team agent: 显示 agent name + team name
            if (isTeamAgentTool('Agent', opts.input)) {
                const agentName = getInputStringAny(opts.input, ['name'])
                const teamName = getInputStringAny(opts.input, ['team_name'])
                if (agentName && teamName) return `${agentName} (${teamName})`
                if (agentName) return agentName
                return 'Team Agent'
            }
            return getAgentTitle(opts.input)
        },
        subtitle: (opts) => {
            // team agent: 显示 description
            if (isTeamAgentTool('Agent', opts.input)) {
                const description = getInputStringAny(opts.input, ['description'])
                return description ? truncate(description, 120) : null
            }
            return agentSubtitle(opts)
        },
        minimal: false
    },
    TeamCreate: {
        icon: () => renderToolIcon('TeamCreate'),
        title: (opts) => {
            const teamName = getInputStringAny(opts.input, ['team_name'])
            const description = getInputStringAny(opts.input, ['description'])
            if (description && teamName) return `${description} (${teamName})`
            if (description) return description
            return teamName ? `Team: ${teamName}` : 'Create Team'
        },
        minimal: false,
        previewMaxHeight: Number.MAX_SAFE_INTEGER,
    },
    TeamDelete: {
        icon: () => renderToolIcon('TeamDelete'),
        title: (opts) => {
            const resultObj = parseResultJson(opts.result)
            const teamName = resultObj ? getInputStringAny(resultObj, ['team_name']) : null
            return teamName ?? 'Delete Team'
        },
        minimal: false,
        previewMaxHeight: Number.MAX_SAFE_INTEGER,
    },
    SendMessage: {
        icon: () => renderToolIcon('SendMessage'),
        title: (opts) => {
            const recipient = getInputStringAny(opts.input, ['recipient', 'to'])
            const msgType = getInputStringAny(opts.input, ['type'])
            // 错误状态：result 包含 <tool_use_error>
            const rawText = extractRawText(opts.result)
            const isError = rawText.includes('<tool_use_error>')
            if (isError) return recipient ? `To: ${recipient}` : 'Send Message'
            // 消息类型区分
            if (msgType === 'broadcast') return 'Broadcast'
            if (msgType === 'shutdown_request') return `Shutdown: ${recipient ?? 'agent'}`
            if (msgType === 'shutdown_response') return 'Shutdown Response'
            // 成功：优先展示 summary
            const resultObj = parseResultJson(opts.result)
            const routing = resultObj ? getField<Record<string, unknown>>(resultObj, 'routing') : null
            const summary = (routing ? getField<string>(routing, 'summary') : null) ?? getInputStringAny(opts.input, ['summary'])
            if (summary) return summary
            return recipient ? `Message to ${recipient}` : 'Send Message'
        },
        subtitle: (opts) => {
            const recipient = getInputStringAny(opts.input, ['recipient', 'to'])
            return recipient ?? null
        },
        minimal: false,
        previewMaxHeight: Number.MAX_SAFE_INTEGER,
    },
    Bash: terminalToolConfig,
    Glob: {
        icon: () => renderToolIcon('Glob'),
        title: (opts) => {
            const pattern = getInputStringAny(opts.input, ['pattern'])
            return pattern ? `Glob(${pattern})` : 'Glob'
        },
        minimal: true,
        previewMaxHeight: CODE_PREVIEW_MAX_HEIGHT
    },
    Grep: {
        icon: () => renderToolIcon('Grep'),
        title: (opts) => {
            const pattern = getInputStringAny(opts.input, ['pattern'])
            return pattern ? `Grep(${pattern})` : 'Grep'
        },
        minimal: true
    },
    LS: {
        icon: () => renderToolIcon('LS'),
        title: (opts) => {
            const path = getInputStringAny(opts.input, ['path'])
            return path ? `LS(${resolveDisplayPath(path, opts.metadata)})` : 'LS'
        },
        minimal: true
    },
    shell_command: terminalToolConfig,
    Read: {
        icon: () => renderToolIcon('Read'),
        title: (opts) => {
            const file = getFileToolTarget(opts.input)
            if (!file) return 'Read'
            const basePath = resolveDisplayPath(file, opts.metadata)

            const limit = isObject(opts.input) && typeof opts.input.limit === 'number' ? opts.input.limit : null
            const offset = isObject(opts.input) && typeof opts.input.offset === 'number' ? opts.input.offset : null

            let resultLineCount: number | null = null
            if (typeof opts.result === 'string') {
                resultLineCount = opts.result.split('\n').filter(line => line.trim().length > 0).length
            }

            if (offset !== null && resultLineCount !== null) {
                return `Read(${basePath}, L${offset + 1}-${offset + resultLineCount})`
            }
            if (offset !== null && limit !== null) {
                return `Read(${basePath}, L${offset + 1}-${offset + limit})`
            }

            return `Read(${basePath})`
        },
        minimal: true,
        previewMaxHeight: CODE_PREVIEW_MAX_HEIGHT
    },
    Edit: {
        icon: () => renderToolIcon('Edit'),
        title: (opts) => {
            const file = getFileToolTarget(opts.input)
            return file ? `Edit(${resolveDisplayPath(file, opts.metadata)})` : 'Edit'
        },
        minimal: true,
        previewMaxHeight: CODE_PREVIEW_MAX_HEIGHT
    },
    MultiEdit: {
        icon: () => renderToolIcon('MultiEdit'),
        title: (opts) => {
            const file = getFileToolTarget(opts.input)
            if (!file) return 'MultiEdit'
            const edits = isObject(opts.input) && Array.isArray(opts.input.edits) ? opts.input.edits : null
            const count = edits ? edits.length : 0
            const path = resolveDisplayPath(file, opts.metadata)
            return count > 1 ? `MultiEdit(${path}, ${count} edits)` : `MultiEdit(${path})`
        },
        minimal: true,
        previewMaxHeight: CODE_PREVIEW_MAX_HEIGHT
    },
    Write: {
        icon: () => renderToolIcon('Write'),
        title: (opts) => {
            const file = getFileToolTarget(opts.input)
            return file ? `Write(${resolveDisplayPath(file, opts.metadata)})` : 'Write'
        },
        subtitle: (opts) => {
            const content = getInputStringAny(opts.input, ['content', 'text'])
            if (!content) return null
            const lines = countLines(content)
            return lines > 1 ? `${lines} lines` : `${content.length} chars`
        },
        minimal: true,
        previewMaxHeight: CODE_PREVIEW_MAX_HEIGHT
    },
    WebFetch: {
        icon: () => renderToolIcon('WebFetch'),
        title: (opts) => {
            const url = getInputStringAny(opts.input, ['url'])
            if (!url) return 'Web fetch'
            try {
                return new URL(url).hostname
            } catch {
                return url
            }
        },
        subtitle: (opts) => {
            const url = getInputStringAny(opts.input, ['url'])
            if (!url) return null
            return url
        },
        minimal: true
    },
    WebSearch: {
        icon: () => renderToolIcon('WebSearch'),
        title: (opts) => getInputStringAny(opts.input, ['query']) ?? 'Web search',
        subtitle: (opts) => {
            const query = getInputStringAny(opts.input, ['query'])
            return query ? truncate(query, 80) : null
        },
        minimal: true
    },
    NotebookRead: {
        icon: () => renderToolIcon('NotebookRead'),
        title: (opts) => {
            const path = getInputStringAny(opts.input, ['notebook_path'])
            return path ? `NotebookRead(${resolveDisplayPath(path, opts.metadata)})` : 'NotebookRead'
        },
        minimal: true
    },
    NotebookEdit: {
        icon: () => renderToolIcon('NotebookEdit'),
        title: (opts) => {
            const path = getInputStringAny(opts.input, ['notebook_path'])
            return path ? `NotebookEdit(${resolveDisplayPath(path, opts.metadata)})` : 'NotebookEdit'
        },
        subtitle: (opts) => {
            const mode = getInputStringAny(opts.input, ['edit_mode'])
            return mode ? `mode: ${mode}` : null
        },
        minimal: false
    },
    TodoWrite: {
        icon: () => renderToolIcon('TodoWrite'),
        title: () => 'Todo list',
        subtitle: (opts) => formatChecklistCount(extractTodoChecklist(opts.input, opts.result), 'item'),
        minimal: () => true
    },
    TaskCreate: HIDDEN_TOOL_STUB,
    TaskUpdate: HIDDEN_TOOL_STUB,
    TaskList: { icon: () => renderToolIcon('TaskList'), title: () => 'Task list', subtitle: () => null, minimal: () => true },
    TaskGet: { icon: () => renderToolIcon('TaskGet'), title: () => 'Get task', subtitle: () => null, minimal: () => true },
    TaskOutput: {
        icon: () => renderToolIcon('TaskOutput'),
        title: () => 'Task output',
        subtitle: (opts) => {
            const input = opts.input as { task_id?: string } | undefined
            return input?.task_id ? `#${input.task_id.slice(0, 8)}` : null
        },
        minimal: () => true
    },
    TaskStop: { icon: () => renderToolIcon('TaskStop'), title: () => 'Stop task', subtitle: () => null, minimal: () => true },
    update_plan: {
        icon: () => renderToolIcon('update_plan'),
        title: () => 'Plan',
        subtitle: (opts) => formatChecklistCount(extractUpdatePlanChecklist(opts.input, opts.result), 'step'),
        minimal: (opts) => extractUpdatePlanChecklist(opts.input, opts.result).length === 0
    },
    ExitPlanMode: exitPlanModeConfig,
    exit_plan_mode: exitPlanModeConfig,
    AskUserQuestion: askUserQuestionConfig,
    ask_user_question: askUserQuestionConfig,
    request_user_input: {
        icon: () => renderToolIcon('request_user_input'),
        title: (opts) => askUserQuestionTitle(opts, 'question'),
        subtitle: (opts) => askUserQuestionSubtitle(opts),
        minimal: true
    },
    Skill: {
        icon: () => renderToolIcon('Skill'),
        title: (opts) => {
            const skill = getInputStringAny(opts.input, ['skill'])
            return skill ? `Skill(${skill})` : 'Skill'
        },
        minimal: true
    },
    CronCreate: {
        icon: () => renderToolIcon('CronCreate'),
        title: (opts) => {
            const cron = getInputStringAny(opts.input, ['cron'])
            const prompt = getInputStringAny(opts.input, ['prompt'])
            if (cron && prompt) return `CronCreate(${cron} ${truncate(prompt, 40)})`
            if (cron) return `CronCreate(${cron})`
            return 'CronCreate'
        },
        subtitle: (opts) => {
            const recurring = isObject(opts.input) && opts.input.recurring === true
            return recurring ? 'Recurring' : 'One-shot'
        },
        minimal: true
    },
    CronDelete: {
        icon: () => renderToolIcon('CronDelete'),
        title: (opts) => {
            const id = getInputStringAny(opts.input, ['id'])
            return id ? `CronDelete(${id})` : 'CronDelete'
        },
        minimal: true
    },
    ScheduleWakeup: {
        icon: () => renderToolIcon('ScheduleWakeup'),
        title: (opts) => {
            const delaySeconds = isObject(opts.input) && typeof opts.input.delaySeconds === 'number'
                ? opts.input.delaySeconds as number : null
            const reason = getInputStringAny(opts.input, ['reason'])

            let formattedDelay = ''
            if (delaySeconds !== null) {
                if (delaySeconds >= 60) {
                    const mins = Math.floor(delaySeconds / 60)
                    const secs = Math.round(delaySeconds % 60)
                    formattedDelay = secs > 0 ? `${mins}m ${secs}s` : `${mins}m`
                } else {
                    formattedDelay = `${delaySeconds}s`
                }
            }

            if (formattedDelay && reason) return `ScheduleWakeup(${formattedDelay} ${truncate(reason, 40)})`
            if (formattedDelay) return `ScheduleWakeup(${formattedDelay})`
            return 'ScheduleWakeup'
        },
        minimal: true
    },
    EnterWorktree: {
        icon: () => renderToolIcon('EnterWorktree'),
        title: (opts) => {
            const name = getInputStringAny(opts.input, ['name'])
            return name ? `Enter worktree: ${name}` : 'Enter worktree'
        },
        minimal: true
    },
    ExitWorktree: {
        icon: () => renderToolIcon('ExitWorktree'),
        title: (opts) => {
            const action = getInputStringAny(opts.input, ['action'])
            return action ? `Exit worktree (${action})` : 'Exit worktree'
        },
        minimal: true
    },
    // ── CC 新工具族（Monitor/Workflow/延迟检索/MCP 资源）——注册兜底前先查
    // CC 工具的 input schema，subtitle 只捞人话字段（description/uri），不捞 command 脚本
    Monitor: {
        icon: () => renderToolIcon('Monitor'),
        // input.description 是挂监听时写的一句话（如 "errors in deploy.log"），比 command 脚本可读
        title: (opts) => getInputStringAny(opts.input, ['description']) ?? 'Monitor',
        minimal: true
    },
    Workflow: {
        icon: () => renderToolIcon('Workflow'),
        title: (opts) => {
            const name = getInputStringAny(opts.input, ['name'])
            const title = getInputStringAny(opts.input, ['title'])
            if (title && name && title !== name) return `${title} (${name})`
            if (title) return title
            if (name) return `Workflow: ${name}`
            return 'Workflow'
        },
        subtitle: (opts) => {
            const description = getInputStringAny(opts.input, ['description'])
            return description ? truncate(description, 120) : null
        },
        minimal: true
    },
    ToolSearch: {
        icon: () => renderToolIcon('ToolSearch'),
        title: (opts) => {
            const query = getInputStringAny(opts.input, ['query'])
            return query ? `ToolSearch(${truncate(query, 60)})` : 'ToolSearch'
        },
        minimal: true
    },
    ListAgents: {
        icon: () => renderToolIcon('ListAgents'),
        title: () => 'List agents',
        minimal: true
    },
    EnterPlanMode: {
        icon: () => renderToolIcon('EnterPlanMode'),
        title: () => 'Plan mode',
        minimal: true
    },
    CronList: {
        icon: () => renderToolIcon('CronList'),
        title: () => 'Cron list',
        minimal: true
    },
    ListMcpResourcesTool: {
        icon: () => renderToolIcon('ListMcpResourcesTool'),
        title: (opts) => {
            const server = getInputStringAny(opts.input, ['server'])
            return server ? `MCP resources (${server})` : 'MCP resources'
        },
        minimal: true
    },
    ReadMcpResourceTool: {
        icon: () => renderToolIcon('ReadMcpResourceTool'),
        title: (opts) => {
            const uri = getInputStringAny(opts.input, ['uri'])
            return uri ? `MCP resource: ${truncate(uri, 60)}` : 'Read MCP resource'
        },
        subtitle: (opts) => getInputStringAny(opts.input, ['server']),
        minimal: true
    },
    ReadMcpResourceDirTool: {
        icon: () => renderToolIcon('ReadMcpResourceDirTool'),
        title: (opts) => {
            const uri = getInputStringAny(opts.input, ['uri'])
            return uri ? `MCP dir: ${truncate(uri, 60)}` : 'List MCP directory'
        },
        subtitle: (opts) => getInputStringAny(opts.input, ['server']),
        minimal: true
    }
}

export function getToolPresentation(opts: ToolOpts & { state?: 'pending' | 'running' | 'completed' | 'error'; structuredPatch?: StructuredPatch[]; changedFilePath?: string }): ToolPresentation {
    // 申请目标留在入参里；执行后若有原生结果，路径与行数都按实际变更展示。
    const { state, structuredPatch, changedFilePath } = opts
    const isFinished = state === 'completed' || state === 'error'
    const counts = state === 'completed' && structuredPatch?.length ? countPatchLines(structuredPatch) : null
    const displayInput = changedFilePath && isObject(opts.input) ? { ...opts.input, file_path: changedFilePath } : opts.input
    const inferred = inferToolRow(opts.toolName, displayInput, opts.metadata, opts.description)
    const row = inferred && isFinished && (inferred.stats || counts)
        ? { ...inferred, stats: counts && (counts.added || counts.removed) ? { add: counts.added, del: counts.removed } : null }
        : inferred
    opts = displayInput === opts.input ? opts : { ...opts, input: displayInput }

    if (opts.toolName.startsWith('mcp__')) {
        return {
            icon: <LineSquiggle size={14} />,
            title: formatMCPTitle(opts.toolName),
            subtitle: null,
            minimal: true,
            row,
        }
    }

    const known = knownTools[opts.toolName]
    if (known) {
        const minimal = typeof known.minimal === 'function' ? known.minimal(opts) : (known.minimal ?? false)
        return {
            icon: known.icon(opts),
            title: known.title(opts),
            subtitle: known.subtitle ? known.subtitle(opts) : null,
            minimal,
            previewMaxHeight: known.previewMaxHeight,
            fullPreview: known.fullPreview,
            row,
        }
    }

    const filePath = getInputStringAny(opts.input, ['file_path', 'path', 'filePath', 'file'])
    const command = getInputStringAny(opts.input, ['command', 'cmd'])
    const pattern = getInputStringAny(opts.input, ['pattern'])
    const url = getInputStringAny(opts.input, ['url'])
    const query = getInputStringAny(opts.input, ['query'])

    const subtitle = filePath ?? command ?? pattern ?? url ?? query

    return {
        icon: <ToolOutlined style={DEFAULT_ICON_STYLE} />,
        title: opts.toolName,
        subtitle: subtitle ? truncate(subtitle, 80) : null,
        minimal: true,
        row,
    }
}
