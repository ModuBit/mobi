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
 * SDK undocumented MCP OAuth 控制面 API 类型补声明
 *
 * ## 为什么存在
 *
 * `@anthropic-ai/claude-agent-sdk` 0.3.328 的 sdk.mjs 已实装 OAuth 控制方法族
 * （均挂在 query() 返回对象上，与 interrupt/setPermissionMode 同类同通道
 * `this.request({subtype})`，返回 `.response`），但 sdk.d.ts **未声明**（undocumented）。
 * 本文件用 module augmentation 补齐 Query interface，供 daemon OAuth 发起链路
 * （mcp-mgmt spec 票 07）类型安全地调用。
 *
 * ## 防漂移
 *
 * - 版本锚定：0.3.328（vendored CLI 2.1.328 lockstep），实证日期 **2026-11-19**
 * - augmentation 与上游 interface merge：上游某版本把同名方法写进 sdk.d.ts 后，
 *   若签名与本声明冲突，TS 在编译期报 interface merge 冲突——届时**删除本文件**
 *   （上游进 sdk.d.ts 后可移除，勿改签名硬顶）。
 * - 三方法的 subtype 通道：mcp_authenticate / mcp_oauth_callback_url / mcp_clear_auth
 *
 * ## 实证记录（2026-11-19 真机，SDK 0.3.328 + vendored CLI 2.1.328，bun runtime）
 *
 * - 成功发起：`mcpAuthenticate` resolve
 *   `{ authUrl, requiresUserAction, callbackExpected, redirectScheme, state }`，
 *   authUrl 含 PKCE code_challenge(S256) + state + redirect_uri=宿主传入回调地址
 *   （本地 fake IdP 走通 discovery → dynamic registration → authorize URL 构造全链路）
 * - 失败：**reject Error**（message = CLI 错误文本，如 "Server not found: <name>" /
 *   "SDK auth failed: <discovery 错误>"；`errorClass: "control_request_failed"`），
 *   不是 resolve({error})——Desktop UI 是 catch 后自行转 {error} 形状消费
 * - `mcpClearAuth` 对未授权 server：resolve `{}`（幂等成功）
 * - `mcpSubmitOAuthCallbackUrl` 成功响应形状未真机验证（需完整授权流回调），
 *   类型取 unknown——mobi 只关心成败（reject 即失败）
 * - `redirectUriOnly: true` 实测使 CLI 走自身 loopback 随机端口回调的
 *   native 注册（application_type: "native"），与宿主回调流分叉；
 *   mobi / Desktop 均不传该参数
 * - `Options.onProcessSpawned`（undocumented，见下方类型）实测在 CLI 子进程 spawn
 *   完成时以 `(pid, { spawnSyncMs })` 回调——OAuth 长驻 probe 会话经它拿 CLI pid
 *   落 pidfile（孤儿回收凭据，mcp-mgmt 票 08）
 */

import type { Options } from '@anthropic-ai/claude-agent-sdk'

/** mcpAuthenticate 成功响应（2026-11-19 真机实锤形状） */
export interface McpAuthenticateResult {
    /** 授权跳转 URL（宿主负责打开：web 新窗口 / 外部浏览器） */
    authUrl: string
    /** 是否需要用户动作（打开授权页完成登录授权） */
    requiresUserAction: boolean
    /** CLI 是否等待回调——true 时宿主须把 IdP 回调的完整 URL 经 mcpSubmitOAuthCallbackUrl 喂回同一 query 实例 */
    callbackExpected: boolean
    /** 回调方式；实测 OAuth server 场景为 "custom"（宿主自定义回调，Desktop 同款分支） */
    redirectScheme: string
    /** OAuth state（回调匹配凭据，Desktop 以其为键等待回调到达） */
    state: string
}

declare module '@anthropic-ai/claude-agent-sdk' {
    interface Query {
        /**
         * 发起 MCP server OAuth 授权（subtype `mcp_authenticate`）。
         *
         * @param serverName  server 名（`mcpServerStatus()` 报告的名字）
         * @param redirectUri 宿主回调地址——CLI 以其为 redirect_uri 走 OAuth
         *                    （PKCE），IdP 回调落到宿主后由 mcpSubmitOAuthCallbackUrl 喂回
         * @param opts.redirectUriOnly 实测使 CLI 改走自身 loopback 回调（native 注册），
         *                    忽略宿主回调流——mobi 不传
         * @throws Error（errorClass "control_request_failed"）：server 不存在 / OAuth
         *                    discovery 失败等，message 为 CLI 错误文本
         */
        mcpAuthenticate(
            serverName: string,
            redirectUri: string,
            opts?: { redirectUriOnly?: boolean },
        ): Promise<McpAuthenticateResult>

        /**
         * 把 IdP 回调后的完整 URL 喂回 CLI 完成 token 换取（subtype `mcp_oauth_callback_url`）。
         * 必须与发起 mcpAuthenticate 的**同一 query 实例**成对调用
         * （OAuth client 状态 / code_verifier 在该 CLI 进程内存）。
         * 成功响应形状未真机验证（需完整授权流），调用方按成败（reject 与否）处理。
         */
        mcpSubmitOAuthCallbackUrl(serverName: string, callbackUrl: string): Promise<unknown>

        /**
         * 清除 server 已保存的 OAuth 授权（subtype `mcp_clear_auth`，logout 语义）。
         * 对未授权 server 幂等成功（resolve `{}`，2026-11-19 实测）。
         */
        mcpClearAuth(serverName: string): Promise<object>
    }
}

/**
 * query options 的 undocumented 进程回调（`Options` 是 type alias 非 interface，
 * 无法 module augmentation——以交叉类型提供，调用方构造 options 后断言传入）。
 *
 * 实证（2026-11-19，SDK 0.3.328 sdk.mjs ProcessTransport.spawnLocalProcess）：
 * CLI 子进程 spawn 完成即以 `(pid, { spawnSyncMs })` 调用；pid 用于 OAuth 长驻
 * probe 会话的 pidfile 落盘（daemon 重启孤儿回收的凭据，mcp-mgmt 票 08）。
 * 防漂移同上：上游进 sdk.d.ts 后删除本类型改用官方声明。
 */
export type QueryOptionsWithProcessHook = Options & {
    onProcessSpawned?: (pid: number, info: { spawnSyncMs: number }) => void
}
