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
 * MCP 管理页读面协议（mcp-mgmt 票 01）：GET /api/mcp/servers 的行与响应形状单源。
 *
 * 领域术语见 .scratch/mcp-mgmt/spec.md 术语表——scope 三档（user / project+local /
 * system）与批准态（.mcp.json 准入）是两个概念；启停态（disabledMcpServers）不在此
 * 协议内，归后续批次。
 */
import { z } from 'zod'
import { MOBI_APPS_SERVER_NAME, MOBI_CORE_SERVER_NAME } from './socket'

/** 行的 scope：user / project / local 为 CC 三层配置来源；system = mobi 注入的动态层 */
export const MCP_SERVER_SCOPES = ['user', 'project', 'local', 'system'] as const
export type McpServerScope = (typeof MCP_SERVER_SCOPES)[number]

/** 传输类型：CC 四形态 + sdk（mobi 进程内注入的 createSdkMcpServer，无独立传输） */
export const MCP_TRANSPORTS = ['stdio', 'http', 'sse', 'ws', 'sdk'] as const
export type McpTransport = (typeof MCP_TRANSPORTS)[number]

/** 批准态（.mcp.json server 的准入状态）；null = 不适用（非 project scope 行） */
export const MCP_APPROVAL_STATES = ['approved', 'rejected', 'pending'] as const
export type McpApprovalState = (typeof MCP_APPROVAL_STATES)[number]

/** settings 各层（批准态名单的读取层，高→低）；与 skills 的 SKILL_SETTINGS_LAYERS 同源语义（CC settings precedence） */
export const MCP_SETTINGS_LAYERS = ['managed', 'local', 'project', 'user'] as const
export type McpSettingsLayer = (typeof MCP_SETTINGS_LAYERS)[number]

/**
 * scope 哨兵（wire 协议单源）：workspaceId 参数取此值表示全局（user 级）视角。
 * 同构先例：SKILL_SCOPE_GLOBAL / ARCHIVED_WORKSPACE_NONE。
 */
export const MCP_SCOPE_GLOBAL = 'global'

/**
 * 系统名单（mobi 注入的 dynamic 层，静态只读）：标注「系统」不参与扫描，
 * daemon 在每个清单响应尾部恒量追加。名字引用 socket.ts 的单源常量
 * （session 侧 buildSessionMcpServers 实际注入的同一对名字），防止两边漂移。
 */
export const MOBI_SYSTEM_MCP_SERVERS: ReadonlyArray<{ name: string; description: string }> = [
    { name: MOBI_CORE_SERVER_NAME, description: 'Mobi 注入的会话核心工具（改标题 / 网页搜索抓取 / OpenUI 组件目录）' },
    { name: MOBI_APPS_SERVER_NAME, description: 'Mobi 应用工具（跨会话列表 / 创建 / 发消息 / 跳转打开）' },
]

/** 管理页列表行（GET /api/mcp/servers） */
export const McpServerInfoSchema = z.object({
    /** server 名（CC 配置键原样） */
    name: z.string(),
    /** 生效定义所在 scope（同名按 local > project > user 取胜者；系统行恒 system） */
    scope: z.enum(MCP_SERVER_SCOPES),
    /** 传输类型（config 推断；系统行恒 sdk） */
    transport: z.enum(MCP_TRANSPORTS),
    /** 生效配置原样（${VAR} 引用不展开，对齐 CLI 防泄露语义；系统行为空对象） */
    config: z.record(z.string(), z.unknown()),
    /**
     * 批准态（仅 project scope 行有值；user/local 生效行无需批准，system 行不适用）。
     * 归并语义（2026-11-19 CLI 沙箱实锤）：任一层 disabledMcpjsonServers 提及即 rejected
     * （跨层禁用压启用双向成立）；否则任一层 enabledMcpjsonServers 提及即 approved；
     * 均未提及 = pending
     */
    approval: z.enum(MCP_APPROVAL_STATES).nullable(),
    /** 除生效层外还有哪些 scope 也定义了此名（同名冲突徽标，优先级序 local > project > user） */
    conflictScopes: z.array(z.enum(MCP_SERVER_SCOPES)),
    /** 系统只读标记（mobi 注入名单，无任何管理操作） */
    system: z.boolean(),
    /** 一句话职责（现仅系统行携带；扫描行 undefined 不下发该键） */
    description: z.string().optional(),
})

export type McpServerInfo = z.infer<typeof McpServerInfoSchema>

export const McpServerListResponseSchema = z.object({
    servers: z.array(McpServerInfoSchema),
})

export type McpServerListResponse = z.infer<typeof McpServerListResponseSchema>
