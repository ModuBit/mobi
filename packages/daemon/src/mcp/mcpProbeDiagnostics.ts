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

import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import type { McpServerInfo, McpSkippedTool } from '@mobi/shared'

export type McpSkippedToolsByServer = Map<string, McpSkippedTool[]>
const MAX_LOG_BYTES = 256 * 1024
const MAX_TOOLS_PER_SERVER = 100
const SKIPPED_LINE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z \[ERROR\] MCP server "([\w.-]{1,128})" Skipping tool "([\w.-]{1,128})": (.+)\. Other tools from this server remain available\.$/
const API_REJECTION = /^its input schema would be rejected by the Anthropic API \((.+)\)$/
const PARAMETER_REJECTION = /^property key (.+) does not match \/\^\[a-zA-Z0-9_\.-\]\{1,64\}\$\/$/
const COMPOSITION_REJECTION = /^(?:its )?input schema (?:uses|has) top-level (?:allOf|anyOf|oneOf)(?:\/(?:allOf|anyOf|oneOf))*(?:, which the Anthropic API does not accept| and could not be normalized| that is not an array)$/

/** 这是已验版本的私有日志，不把未知格式或未经验证的传输当协议。 */
export function planSkippedToolDiagnostics(version: string, privateRoot: string, targets: readonly McpServerInfo[]) {
    if (version !== '2.1.337') return
    const names = new Set(targets.filter(row => row.transport === 'http' && !row.plugin && /^[\w.-]{1,128}$/.test(row.name)).map(row => row.name))
    return names.size ? { path: join(privateRoot, 'skipped-tools.log'), names } : undefined
}

function classifyRejection(name: string, message: string): McpSkippedTool | undefined {
    const apiReason = API_REJECTION.exec(message)?.[1]
    const parameter = apiReason && PARAMETER_REJECTION.exec(apiReason)?.[1]
    if (parameter) {
        // 只呈现短、形似参数名的字符串；路径、URL、控制字符等诊断内容一律不出 daemon。
        const safe = /^"([\w. -]{1,80})"$/.exec(parameter)?.[1]
        return { name, reason: 'invalid-parameter-name', ...(safe && { parameter: safe }) }
    }
    return apiReason || COMPOSITION_REJECTION.test(message) ? { name, reason: 'invalid-input-schema' } : undefined
}

/** 在同一轮取到工具清单后、进程及私有目录被回收前旁读；任何读取问题都不影响连接结果。 */
export async function readMcpSkippedTools(path: string, names: ReadonlySet<string>): Promise<McpSkippedToolsByServer> {
    const result: McpSkippedToolsByServer = new Map()
    try {
        const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
        try {
            const stats = await file.stat()
            const { size } = stats
            if (!stats.isFile() || !size || size > MAX_LOG_BYTES) return result
            const buffer = Buffer.alloc(size)
            const { bytesRead } = await file.read(buffer, 0, size, 0)
            if (bytesRead !== size) return result
            const lines = buffer.toString('utf8').split('\n')
            // 文件可能还在写；最后一段不是完整日志行。
            lines.pop()
            const found = new Map<string, Map<string, McpSkippedTool>>()
            for (const line of lines) {
                const match = SKIPPED_LINE.exec(line)
                if (!match) continue
                const [, server, tool, detail] = match
                if (!names.has(server)) continue
                const diagnosis = classifyRejection(tool, detail)
                if (!diagnosis) continue
                let tools = found.get(server)
                if (!tools) found.set(server, tools = new Map())
                tools.set(tool, diagnosis)
            }
            for (const [server, tools] of found) {
                if (tools.size <= MAX_TOOLS_PER_SERVER) result.set(server, [...tools.values()])
            }
        } finally {
            await file.close()
        }
    } catch {
        // 未生成、不可读或已回收：没有可用诊断，不把读取错误挂到服务器上。
    }
    return result
}
