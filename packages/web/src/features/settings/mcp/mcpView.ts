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
 * MCP 管理页呈现层纯逻辑单源（mcp-mgmt 票 03）：清单行 × 拨测状态的对齐、tab 视角
 * 过滤、安全提示分流、配置回显、搜索匹配、徽标文案键。全部纯函数零 React——组件只
 * 做渲染，行为约定由 jsdom 测试直接覆盖本模块与组件两层。
 *
 * 领域术语见 .scratch/mcp-mgmt/spec.md 术语表：scope 三档（user / project+local /
 * system）与批准态（.mcp.json 准入）是两个概念；本页两者都只做展示。
 */
import type { McpServerInfo, McpServerScope, McpTransport, McpStatusRow } from '@mobi/shared'
import { MCP_SCOPE_GLOBAL, PLUGIN_SCOPE_SYSTEM } from '@mobi/shared'
import type { PluginInstance, PluginMcpDefinition } from '@/core/data/api/types'
import { matchesCapability, pluginDefinitionKey } from '../blocks/pluginView'

export const MCP_TAB_SYSTEM = PLUGIN_SCOPE_SYSTEM

/** 清单与状态按归属、运行时名称及插件安装实例对齐。 */
export function statusKey(scope: string, name: string, pluginInstanceId?: string): string {
    return JSON.stringify([scope, name, pluginInstanceId])
}

/** 投影任一阶段已确认的行，不借用其他安装实例的结果。 */
export function statusIndex(rows: McpStatusRow[] | undefined): Record<string, McpStatusRow> {
    const index: Record<string, McpStatusRow> = {}
    const ambiguous = new Set<string>()
    for (const row of rows ?? []) {
        const key = statusKey(row.scope, row.name, row.pluginInstanceId)
        if (row.pluginInstanceId && key in index) {
            ambiguous.add(key)
            delete index[key]
        } else if (!ambiguous.has(key)) {
            index[key] = row
        }
    }
    return index
}

/**
 * 当前 tab 该不该显示这行（scope 视角过滤，与 daemon 各视角的口径一致）：
 * 个人 = user；系统 = system；项目 = 归属口径（project + local，对齐 skill 管理页；
 * user-only 行由 daemon 项目视角不下发，同名遮蔽经生效行 conflictScopes 呈现）
 */
export function belongsToTab(server: McpServerInfo, tab: string): boolean {
    if (tab === MCP_TAB_SYSTEM) return server.scope === 'system'
    if (tab === MCP_SCOPE_GLOBAL) return server.scope === 'user'
    return server.scope === 'local' || server.scope === 'project'
}

export interface PluginMcpRow {
    instance: PluginInstance
    definition: PluginMcpDefinition
    server: McpServerInfo
    key: string
    /** 只有同一实例内完整运行时名能唯一对齐时才有观测键。 */
    observationKey?: string
}

export function projectPluginMcpRows(instances: PluginInstance[], listed: McpServerInfo[]): PluginMcpRow[] {
    const byDefinition = new Map(listed.flatMap(server => server.plugin
        ? [[pluginDefinitionKey(server.plugin.instanceId, server.plugin.definitionKey), server] as const] : []))
    return instances.flatMap(instance => {
        const runtimeCounts = new Map<string, number>()
        for (const { runtimeName } of instance.mcpServers) {
            if (runtimeName) runtimeCounts.set(runtimeName, (runtimeCounts.get(runtimeName) ?? 0) + 1)
        }
        return instance.mcpServers.map(definition => {
            const { runtimeName, definitionKey, name } = definition
            const key = pluginDefinitionKey(instance.instanceId, definitionKey)
            const metadata = byDefinition.get(key)
            const server: McpServerInfo = {
                name: runtimeName ?? name,
                scope: instance.scope,
                transport: definition.transport,
                approval: runtimeName && metadata?.scope === instance.scope && metadata.name === runtimeName ? metadata.approval : null,
                conflictScopes: [],
                config: {},
                plugin: {
                    id: instance.pluginId, instanceId: instance.instanceId, definitionKey,
                    displayName: instance.displayName, serverName: name,
                    enabled: instance.enabledIntent.state === 'unknown' ? null : instance.enabledIntent.state === 'enabled',
                },
            }
            return {
                instance, definition, server, key,
                observationKey: runtimeName && runtimeCounts.get(runtimeName) === 1
                    ? statusKey(instance.scope, runtimeName, instance.instanceId) : undefined,
            }
        })
    })
}

/** scope 徽标文案键（个人/项目/本地/系统四档） */
export function scopeTagKey(scope: McpServerScope): string {
    return `settings.mcp.scope.${scope}`
}

/** 批准态文案键（.mcp.json 准入，只读展示；仅 project scope 行携带） */
export function approvalLabelKey(approval: 'approved' | 'rejected' | 'pending'): string {
    return `settings.mcp.approval.${approval}`
}

/**
 * 安全提示一句话（spec 决策 7，轻量档）：stdio 本机子进程；http/sse/ws 外部服务
 * 转发；sdk（mobi 进程内注入）随会话宿主运行。不做评分 / 警告体系。
 */
export function securityHintKey(transport: McpTransport): string {
    switch (transport) {
        case 'stdio': return 'settings.mcp.security.stdio'
        case 'sdk': return 'settings.mcp.security.sdk'
        default: return 'settings.mcp.security.remote'
    }
}

/**
 * 配置值回显：字符串原样（`${VAR}` 引用天然不展开——对齐 CLI 自身的防泄露语义），
 * 其余形状（args 数组 / env 对象 / 布尔数字）JSON 序列化单行展示
 */
export function formatConfigValue(value: unknown): string {
    if (typeof value === 'string') return value
    return JSON.stringify(value) ?? ''
}

/** 配置回显行（键序保持配置对象原序；空配置 → 空数组，调用方整段隐藏） */
export function configEchoRows(config: Record<string, unknown>): Array<{ key: string; value: string }> {
    return Object.entries(config).map(([key, value]) => ({ key, value: formatConfigValue(value) }))
}

/** 搜索匹配：名字 / 职责描述 / 传输类型包含（空词全过；大小写规整走全站 normalizeNeedle） */
export function serverMatchesNeedle(server: McpServerInfo, keyword: string): boolean {
    return matchesCapability(keyword, server.name, server.description, server.transport,
        server.plugin?.serverName, server.plugin?.id, server.plugin?.displayName)
}

/**
 * 行的写面可写判定（票 05）：个人 tab（user scope 生效行）可增删改；系统名单
 * （mobi 注入）静态只读；project/local 行的项目 tab 写入口归后续票。
 */
export function isWritableServer(server: McpServerInfo): boolean {
    return server.scope === 'user' && !server.plugin
}
