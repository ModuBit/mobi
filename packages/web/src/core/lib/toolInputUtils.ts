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

import { getField, isObject } from '@mobi/shared'

/**
 * 获取输入对象中指定键的字符串值
 */
export function getInputString(input: unknown, key: string): string | null {
    if (!isObject(input)) return null
    const value = input[key]
    return typeof value === 'string' ? value : null
}

/**
 * 获取输入对象中任意一个键的字符串值
 */
export function getInputStringAny(input: unknown, keys: readonly string[]): string | null {
    for (const key of keys) {
        const value = getInputString(input, key)
        if (value) return value
    }
    return null
}

/**
 * 解释文件工具（Read/Edit/MultiEdit/Write）的目标路径。
 * 兼容字段及优先级在此集中，调用方只负责展示、去重或交互规则。
 */
export function getFileToolTarget(input: unknown): string | null {
    const filePath = isObject(input) ? getField(input, 'file_path') : undefined
    return typeof filePath === 'string' && filePath ? filePath : getInputStringAny(input, ['path', 'file'])
}

/** 数一个文本的行数：尾随换行不计、空串为 0（'a\nb\n' = 2 行——行数语义，
 *  供工具行 diff 统计与工具卡 subtitle 共用） */
export function countLines(text: string): number {
    if (text.length === 0) return 0
    return text.split('\n').length - (text.endsWith('\n') ? 1 : 0)
}

/**
 * 截断文本
 */
export function truncate(text: string, maxLen: number): string {
    if (text.length <= maxLen) return text
    return text.slice(0, maxLen - 3) + '...'
}

/**
 * 生成权限请求的友好描述
 * 返回格式如: "Edit: src/file.ts" 或 "Bash: npm install" 或 "Read: README.md"
 */
export function getPermissionDescription(toolName: string, input: unknown): string | null {
    if (!isObject(input)) return null

    // 提取常见字段
    const filePath = getInputString(input, 'file_path') || getInputString(input, 'filePath')
    const command = getInputString(input, 'command') || getInputString(input, 'cmd')
    const url = getInputString(input, 'url')

    switch (toolName) {
        case 'Edit':
        case 'MultiEdit':
            return filePath ? `Edit: ${filePath}` : null
        case 'Write':
            return filePath ? `Write: ${filePath}` : null
        case 'Read':
            return filePath ? `Read: ${filePath}` : null
        case 'NotebookEdit':
            return filePath ? `Notebook: ${filePath}` : null
        case 'Bash':
            return command ? `Bash: ${truncate(command, 50)}` : null
        case 'Task': {
            const desc = getInputString(input, 'description') || getInputString(input, 'prompt')
            return desc ? `Task: ${truncate(desc, 40)}` : null
        }
        case 'WebFetch':
        case 'WebSearch':
            return (url || getInputString(input, 'query')) ? `${toolName}: ${truncate(url || getInputString(input, 'query')!, 40)}` : null
        default:
            if (filePath) return `${toolName}: ${filePath}`
            if (command) return `${toolName}: ${truncate(command, 40)}`
            if (url) return `${toolName}: ${truncate(url, 40)}`
            return null
    }
}

/** 判断是否为 ExitPlanMode 工具 */
export function isExitPlanModeTool(name: string): boolean {
    return name === 'exit_plan_mode' || name === 'ExitPlanMode'
}

/** 从 MCP 工具名中解析 server 和 tool 名称 */
export function parseMCPToolName(toolName: string): { server: string, tool: string } | null {
    if (!toolName.startsWith('mcp__')) return null
    const withoutPrefix = toolName.slice(5)
    const idx = withoutPrefix.indexOf('__')
    if (idx === -1) return { server: withoutPrefix, tool: '' }
    return { server: withoutPrefix.slice(0, idx), tool: withoutPrefix.slice(idx + 2) }
}

/** 将 MCP server 名称中的 _ 替换为 : 用于显示 */
export function formatMCPServerDisplay(server: string): string {
    return server.replace(/_/g, ':')
}

/**
 * 获取工具的自定义交互提示 i18n key
 * 返回 null 表示使用默认文案
 * 注：AskUserQuestion / RequestUserInput 的标题在 ToolInteractionPanel 中直接处理
 */
export function getCustomPermissionTitleKey(toolName: string): string | null {
    if (isExitPlanModeTool(toolName)) return 'chat.tool.planReadyForReview'
    return null
}
