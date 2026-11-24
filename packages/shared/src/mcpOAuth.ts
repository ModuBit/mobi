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
 * MCP OAuth 授权面协议（mcp-mgmt 票 08）：daemon 发起（authenticate / 方案 C login
 * pasteback / clear-auth）请求与响应形状的单源。
 *
 * 独立成文件而非并入 mcp.ts：mcp.ts 是票 01/04 配置协议（读面+写面），mcpStatus.ts
 * 是票 02 拨测状态协议（状态面），本文件是票 08 OAuth 授权面——沿同款「一票一文件」
 * 组织；workspaceId 定位语义与写面一致（缺省 = global 视角）。
 *
 * 链路（spec 决策 6）：发起 POST authenticate → { authUrl } → web 新窗口 → IdP 302
 * 落 GET /api/mcp/oauth/callback?flow=<id>（daemon 回调路由，无响应体协议——页面
 * HTML 由 daemon 直接渲染）→ 同一 probe 会话喂回 → 状态翻 connected。
 */
import { z } from 'zod'

/**
 * pending 流 TTL（协议级事实：web 的授权等待预算必须 ≥ 它，否则 web 先超时、daemon
 * 仍在等回调，用户被误报超时）。daemon 流生命周期与 web 等待预算共同引用此单源。
 */
export const MCP_OAUTH_FLOW_TTL_MS = 600_000

/**
 * 发起 / 清除授权请求：只需视角定位（probe cwd 规则的输入）。缺省 = global 视角
 * （user scope server 在任何 cwd 可见）。
 */
export const McpAuthenticateRequestSchema = z.object({
    workspaceId: z.string().optional(),
})
export type McpAuthenticateRequest = z.infer<typeof McpAuthenticateRequestSchema>

export const McpOAuthFlowIdSchema = z.uuid()

export const McpOAuthFlowStatusSchema = z.object({
    status: z.enum(['pending', 'success', 'failed', 'expired', 'cancelled']),
})
export type McpOAuthFlowStatus = z.infer<typeof McpOAuthFlowStatusSchema>

/** 发起授权响应：authUrl 交 web 新窗口打开（PKCE 授权页） */
export const McpAuthenticateResponseSchema = z.object({
    flowId: McpOAuthFlowIdSchema,
    authUrl: z.string(),
})
export type McpAuthenticateResponse = z.infer<typeof McpAuthenticateResponseSchema>

/** 方案 C 发起响应（`claude mcp login --no-browser` 打印的授权 URL） */
export const McpLoginStartResponseSchema = z.object({
    flowId: McpOAuthFlowIdSchema,
    loginUrl: z.string(),
})
export type McpLoginStartResponse = z.infer<typeof McpLoginStartResponseSchema>

/**
 * 方案 C 回填请求（CLI paste-back 语义）：用户在 IdP 登录后把浏览器最终跳转地址
 * 完整粘贴回填；workspaceId 与发起时同源定位（同名 server 多视角防串流）。
 */
export const McpLoginPastebackRequestSchema = McpAuthenticateRequestSchema.extend({
    flowId: McpOAuthFlowIdSchema,
    callbackUrl: z.string().min(1),
})
export type McpLoginPastebackRequest = z.infer<typeof McpLoginPastebackRequestSchema>
