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
 * spawn claude 二进制的前奏：exe 解析 + 剥调试 env 的组合封装。
 *
 * 裸 spawn claude（不经 SDK query）的调用点此前各自手写两步——
 * `(await getClaudeExecutablePath()) ?? 'claude'` 的 PATH 回退约定 +
 * `childEnvWithoutDebugger()` 的调试 env 剥离——本 helper 把这套前奏收口为单源：
 * 「claude 可执行路径从哪来、子进程 env 要剥什么」只在此处定义一次。
 *
 * 适用边界：SDK query 的调用点（pathToClaudeCodeExecutable 选项）**不适用**本
 * helper——那条路需要保留 undefined 交 SDK 自动解析 node_modules 子包（dev 态
 * 语义），应分别引用 getClaudeExecutablePath 与 childEnvWithoutDebugger 两个单源。
 */
import { getClaudeExecutablePath } from './claudeExecutable'
import { childEnvWithoutDebugger } from '../utils/spawnMobiCli'

/** spawn claude 的前奏产物：可执行路径 + 已剥调试 env 的子进程环境 */
export interface ClaudeSpawnPrelude {
    /** 解析后的 claude 可执行路径（编译态提取路径 / 裸 'claude' 走 PATH 回退） */
    executablePath: string
    /** 剥离 Bun 调试器 env 的子进程环境（调试态进程的 BUN_INSPECT socket 被本进程
     * 占用，子进程继承后 bind 即 EADDRINUSE 退出） */
    env: Record<string, string | undefined>
}

/** 组装 spawn claude 的前奏（exe 解析结果进程级 memo，重复调用无额外开销） */
export async function prepareClaudeSpawn(): Promise<ClaudeSpawnPrelude> {
    return {
        executablePath: (await getClaudeExecutablePath()) ?? 'claude',
        env: childEnvWithoutDebugger(),
    }
}
