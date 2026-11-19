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
 * CLI runner 即测——三者缺省均为生产真实现。
 */
import type { McpCliRunner } from './mcpWriter'
import type { McpScanRoots } from './mcpScanner'
import type { McpStatusDeps } from './mcpProber'

export type McpDeps = {
    /** 扫描根 fixture（缺省生产值由路由内部解析） */
    scanRoots?: McpScanRoots
    /** 写面 CLI 执行器 seam（票 04；测试注入 fake 零进程，缺省生产 Bun.spawn） */
    cliRunner?: McpCliRunner
    /** 写面可执行路径桩（票 04；缺省 = getClaudeExecutablePath 语义） */
    claudeExecutablePath?: () => Promise<string | undefined>
    /** 拨测依赖（票 02；测试必须显式注入 fake，防 DI 断链时真 spawn claude 拨测） */
    status?: McpStatusDeps
}
