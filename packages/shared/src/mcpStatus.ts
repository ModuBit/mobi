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
 * MCP 拨测状态面协议（mcp-mgmt 票 02）：GET /api/mcp/status 的响应形状单源。
 *
 * 独立成文件而非并入 mcp.ts：mcp.ts 是票 01 配置清单协议（读面），本文件是票 02
 * 拨测状态协议（状态面），两票并行开发各自成文；scope 词汇与 MCP_SCOPE_GLOBAL
 * 哨兵复用 mcp.ts 的单源，行按 name+scope 与清单对齐。
 *
 * 状态生命周期五态语义见 .scratch/mcp-mgmt/spec.md 术语表（SDK McpServerStatus.status
 * 单源透传）：connected / failed / needs-auth / pending / disabled。
 */
import { z } from 'zod'
import { MCP_SERVER_SCOPES } from './mcp'

/** 状态生命周期五态（SDK McpServerStatus.status 原样透传，不增不减） */
export const MCP_STATUS_STATES = ['connected', 'failed', 'needs-auth', 'pending', 'disabled'] as const
export type McpStatusState = (typeof MCP_STATUS_STATES)[number]

/** 工具清单行（SDK tools 的投影：name + description；annotations/_meta 不下发） */
export const McpStatusToolSchema = z.object({
    name: z.string(),
    description: z.string().optional(),
})
export type McpStatusTool = z.infer<typeof McpStatusToolSchema>

/** 单个 server 的拨测状态行（与清单按 name+scope 对齐；清单外行由 daemon 丢弃不猜） */
export const McpStatusRowSchema = z.object({
    /** server 名（CC 配置键原样，与 McpServerInfo.name 同一事实源） */
    name: z.string(),
    /** 生效定义所在 scope（取自清单裁决结果，非 SDK scope 字段——两套裁决词汇不同源） */
    scope: z.enum(MCP_SERVER_SCOPES),
    /** 连接状态五态 */
    status: z.enum(MCP_STATUS_STATES),
    /** 失败原因（failed 时 CLI 给出） */
    error: z.string().optional(),
    /** 工具清单（connected 时 CLI 给出） */
    tools: z.array(McpStatusToolSchema).optional(),
})
export type McpStatusRow = z.infer<typeof McpStatusRowSchema>

/**
 * GET /api/mcp/status 响应三相：
 * - pending：冷启动 / 重拨进行中（无自动轮询，前端轮询本接口取结果）
 * - resolved：拨测结果（缓存键 = claude CLI 版本 + 三档文件内容指纹）
 * - error：本轮拨测失败（缓存直至手动 refresh=1 重试）
 */
export const McpStatusResponseSchema = z.discriminatedUnion('phase', [
    z.object({ phase: z.literal('pending') }),
    z.object({ phase: z.literal('resolved'), probedAt: z.number(), servers: z.array(McpStatusRowSchema) }),
    z.object({ phase: z.literal('error'), error: z.string() }),
])
export type McpStatusResponse = z.infer<typeof McpStatusResponseSchema>
