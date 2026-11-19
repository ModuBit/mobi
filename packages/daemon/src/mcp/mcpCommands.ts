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
 * MCP 写面命令组装器（mcp-mgmt 票 04）：`claude mcp` 三个子命令的 argv 纯函数拼装。
 *
 * 职责边界：只产出 argv（不含可执行路径与 spawn——执行归 mcpWriter、cwd 语义归路由层），
 * 名称校验单源在 shared（validateMcpServerName，web 表单复用同一函数与文案）。
 *
 * argv 形状依据（2026-11-19 CLI 2.1.289 沙箱实测，成功/失败消息与退出码见 mcpWriter）：
 * - add（stdio）：`mcp add <name> -e K=V… -s <scope> -- <command> [args…]`
 *   ——`--` 必带：command/args 里可能出现任意旗标（如 `--flag`），交给 CLI 会误吃
 * - add（http/sse）：`mcp add --transport <t> <name> <url> -H "K: V"… -s <scope>`
 * - add-json：`mcp add-json <name> <json> -s <scope>`——json 原样序列化为单个 argv
 * - remove：`mcp remove <name> -s <scope>`——显式 scope 保证确定性移除目标层
 *   （CLI 缺省「从存在的任意层删」，同名多档时会删错层）
 */
import type { McpServerFormConfig, McpWriteScope } from '@mobi/shared'

/** scope → CLI `--scope` 旗标（user / local 恒显式；project 档不在写面，进不来） */
const SCOPE_FLAGS: Record<McpWriteScope, readonly [string, string]> = {
    user: ['-s', 'user'],
    local: ['-s', 'local'],
}

/** 表单路径 add：stdio / http / sse 三形态（schema 层已保证各形态必填字段在位） */
export function buildMcpFormAddArgs(name: string, scope: McpWriteScope, form: McpServerFormConfig): string[] {
    const scopeFlag = SCOPE_FLAGS[scope]
    if (form.transport === 'stdio') {
        // env 逐个 -e（值含 ${VAR} 原样透传）；`--` 隔离子命令旗标
        const envFlags = Object.entries(form.env ?? {}).flatMap(([key, value]) => ['-e', `${key}=${value}`])
        return ['mcp', 'add', name, ...envFlags, ...scopeFlag, '--', form.command, ...(form.args ?? [])]
    }
    // http / sse：header 逐个 -H（variadic 选项，逐旗标出现最稳，不吃后续位置参数）
    const headerFlags = Object.entries(form.headers ?? {}).flatMap(([key, value]) => ['-H', `${key}: ${value}`])
    return ['mcp', 'add', '--transport', form.transport, name, form.url, ...headerFlags, ...scopeFlag]
}

/** JSON 路径 add-json：配置对象原样序列化（形状校验由 CLI 的 zod 继承，不复制第二份） */
export function buildMcpJsonAddArgs(name: string, scope: McpWriteScope, json: Record<string, unknown>): string[] {
    return ['mcp', 'add-json', name, JSON.stringify(json), ...SCOPE_FLAGS[scope]]
}

/** remove：显式 scope 的确定性移除 */
export function buildMcpRemoveArgs(name: string, scope: McpWriteScope): string[] {
    return ['mcp', 'remove', name, ...SCOPE_FLAGS[scope]]
}
