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
 * appDeps / 路由工厂 / 测试装置三处共引此类型。纯依赖聚合——读面扫描无外部
 * 进程依赖（直读 JSON 文件），只需扫描根 fixture 注入即测。
 */
import type { McpScanRoots } from './mcpScanner'

export type McpDeps = {
    /** 扫描根 fixture（缺省生产值由路由内部解析） */
    scanRoots?: McpScanRoots
}
