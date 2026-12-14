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
 * mcp 域可注入依赖的单一声明源（同构先例：SkillsDeps）：
 * appDeps / 路由工厂 / 测试装置三处共引此类型。读面（票 01）注入扫描根 fixture
 * 即测；状态面（票 02）注入 fake 拨测器 / 版本探针即测；写面（票 04）注入 fake
 * CLI runner 即测；OAuth 授权面（票 08）注入 fake probe 会话 / login 进程即测——
 * 缺省均为生产真实现。
 *
 * 票 08 的 OAuth seam 形状（probe 会话 / CLI login 进程）也收在此处：实现层
 * （oauthProbeSession.ts）与编排层（mcpOAuth.ts）各自单向 import 本文件，避免
 * 两层互相引用成环（depcruise no-circular）。
 */
import type { McpAuthenticateResult } from '@mobi/node-core/claudeSdk/types'
import type { ListInstalledPlugins } from '../plugins/pluginCompatibility'
import type { McpCliRunner } from './mcpWriter'
import type { McpScanRoots } from './mcpScanner'
import type { McpStatusDeps } from './mcpProber'
import type { McpConfigView } from './mcpScanner'

/**
 * IdP 回调路径单源（routes/mcp.ts 域内段 + auth 中间件豁免 + redirectUri 构造三处共引）：
 * 改路由不改豁免 = 生产回调带鉴权头路径 401，E2E 未必测得出——拼写必须收敛一处。
 * routes/mcp.ts 的 app 挂载在 /api 前缀下（域内路由全是 /mcp/... 相对段），注册用
 * 挂载段；绝对路径 = /api + 挂载段，豁免与 redirectUri 构造用。
 */
export const MCP_OAUTH_CALLBACK_ROUTE = '/mcp/oauth/callback'
export const MCP_OAUTH_CALLBACK_PATH = `/api${MCP_OAUTH_CALLBACK_ROUTE}`

/** 生产 adapter 提供确认退出的屏障；无此句柄时只能等凭据写操作本身落定。 */
export interface McpOAuthProcess {
    readonly exited?: Promise<void>
    kill(): void
}

/** OAuth probe 会话：SDK query 长驻句柄的最小消费面（authenticate 与喂回必须同实例） */
export interface McpOAuthProbeSession extends McpOAuthProcess {
    /** CLI 子进程 pid（onProcessSpawned 上报；未知为 null） */
    readonly pid: number | null
    /** 发起授权（subtype mcp_authenticate）；失败 reject Error（CLI 错误文本） */
    authenticate(serverName: string, redirectUri: string): Promise<McpAuthenticateResult>
    /** 喂回 IdP 回调完整 URL（subtype mcp_oauth_callback_url）；按 reject 判成败 */
    submitCallbackUrl(serverName: string, callbackUrl: string): Promise<unknown>
    /** 清除已保存授权（subtype mcp_clear_auth，logout 语义） */
    clearAuth(serverName: string): Promise<object>
    /** 终止会话（收尾输入流 + 杀 CLI 子进程） */
    kill(): void
}

/** probe 会话工厂 seam：cwd 按视角规则传入；onPid 上报 CLI pid（pidfile 落盘出口） */
export type OAuthSessionFactory = (
    cwd: string,
    onPid: (pid: number) => void,
    signal: AbortSignal,
) => Promise<McpOAuthProbeSession>

/** 方案 C CLI login 进程（`claude mcp login --no-browser`）的最小消费面 */
export interface McpCliLoginProcess extends McpOAuthProcess {
    pid: number
    /** 读 CLI stdout 打印的授权 URL；进程退出仍未出现 → reject */
    readLoginUrl(): Promise<string>
    /** 粘贴回调 URL 进 stdin（CLI paste-back 语义）并等进程退出；非零退出 → reject */
    pasteback(callbackUrl: string, signal: AbortSignal): Promise<void>
}

/** 方案 C 进程工厂 seam：exe / argv / 显式目标 cwd / 取消信号 */
export type LoginSessionFactory = (
    exe: string,
    args: string[],
    cwd: string,
    signal: AbortSignal,
) => Promise<McpCliLoginProcess>

/** 流服务（mcpOAuth.ts）可注入依赖（测试 fake 注入面；缺省均为生产实现） */
export interface McpOAuthDeps {
    /** probe 会话工厂（缺省生产 = spawnOAuthProbeSession） */
    spawnSession?: OAuthSessionFactory
    /** 方案 C 进程工厂（缺省生产 = spawnCliLoginProcess） */
    loginSpawn?: LoginSessionFactory
    /** 可执行路径桩（方案 C 用；缺省 = getClaudeExecutablePath 语义） */
    claudeExecutablePath?: () => Promise<string | undefined>
    /** 回调基址（缺省生产 = configuration.publicUrl；测试注入固定值） */
    callbackBaseUrl?: string | (() => string)
    /** 状态重拨出口（回调成功 / clearAuth 后触发；生产 = 路由层注入 statusService refresh） */
    refreshStatus?: (view: McpConfigView) => void
    /** flow TTL（毫秒；缺省 10 分钟） */
    ttlMs?: number
    /** sweep 周期（毫秒；缺省 60s） */
    sweepIntervalMs?: number
    /** probe 进程启动等待上限（毫秒；缺省 30s） */
    initTimeoutMs?: number
    /** 方案 C 从解析可执行文件到授权 URL 的上限（毫秒；缺省 30s） */
    loginUrlTimeoutMs?: number
    /** 同目标写入排队及回填/清除操作上限（毫秒；缺省 60s） */
    writeTimeoutMs?: number
    /** 时间源注入（fake clock 测试口；缺省 Date.now） */
    now?: () => number
    /** probe 托管根目录（缺省 = managedProbeDir 原语按进程命名 $TMPDIR/mobi-probe-oauth-<pid>；测试注入 fixture 根） */
    probeRoot?: string
}

export type McpDeps = {
    /** 扫描根 fixture（缺省生产值由路由内部解析） */
    scanRoots?: McpScanRoots
    /** 插件详情诊断的只读 CLI 清单；测试注入不会启动真实进程。 */
    listInstalledPlugins?: ListInstalledPlugins
    /** 写面 CLI 执行器 seam（票 04；测试注入 fake 零进程，缺省生产 Bun.spawn） */
    cliRunner?: McpCliRunner
    /** 写面可执行路径桩（票 04；缺省 = getClaudeExecutablePath 语义） */
    claudeExecutablePath?: () => Promise<string | undefined>
    /** 成功变更用户级 MCP 定义后，同步使待命批次失效。 */
    onUserMcpConfigChanged?: () => void
    /** 拨测依赖（票 02；测试必须显式注入 fake，防 DI 断链时真 spawn claude 拨测） */
    status?: McpStatusDeps
    /** OAuth 授权流依赖（票 08；测试必须显式注入 fake probe/login 会话，防 DI 断链时真 spawn） */
    oauth?: McpOAuthDeps
}
