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

import { query, type Options, type SDKUserMessage, type SpawnOptions, type SpawnedProcess } from '@anthropic-ai/claude-agent-sdk'
import { getClaudeExecutablePath } from '@mobi/node-core/claudeSdk/claudeExecutable'
import type { QueryOptionsWithProcessHook } from '@mobi/node-core/claudeSdk/types'
import { childEnvWithoutDebugger } from '@mobi/node-core/utils/spawnMobiCli'
import { waitForMcpOperation } from './mcpOperation'

/** 拨测和 OAuth 共用无模型回合的 CLI 控制通道；调用方拥有进程生命周期。 */
export async function openHeadlessMcpQuery(
    cwd: string,
    signal: AbortSignal,
    onPid?: (pid: number) => void,
    spawnClaudeCodeProcess?: (options: SpawnOptions) => SpawnedProcess & { pid: number },
    verifyBeforeSpawn?: () => void,
    probeOptions?: Pick<Options, 'env' | 'extraArgs' | 'persistSession' | 'plugins' | 'settingSources' | 'settings' | 'strictMcpConfig'>,
) {
    const claudeExecutable = await waitForMcpOperation(getClaudeExecutablePath(), signal)
    signal.throwIfAborted()
    verifyBeforeSpawn?.()

    const input = Promise.withResolvers<void>()
    const ready = Promise.withResolvers<number>()
    // stdin 保持开启但不提交用户消息；init 不会到达，不能作为就绪门。
    // eslint-disable-next-line require-yield
    async function* keepOpenInput(): AsyncGenerator<SDKUserMessage> {
        await input.promise
    }
    const options: QueryOptionsWithProcessHook = {
        cwd,
        pathToClaudeCodeExecutable: claudeExecutable,
        spawnClaudeCodeProcess: spawnClaudeCodeProcess && (args => {
            const child = spawnClaudeCodeProcess(args)
            ready.resolve(child.pid)
            return child
        }),
        env: childEnvWithoutDebugger(),
        ...probeOptions,
        onProcessSpawned: pid => {
            if (!signal.aborted) onPid?.(pid)
            ready.resolve(pid)
        },
    }
    const q = query({ prompt: keepOpenInput(), options: options as Options })
    let closed = false
    const close = () => {
        if (closed) return
        closed = true
        input.resolve()
        q.close()
    }
    void (async () => {
        try {
            for await (const _message of q) {
                // 保持输出管道排水，不等待模型回合。
            }
            ready.reject(new Error('MCP 控制进程提前退出'))
        } catch (error) {
            ready.reject(error)
        } finally {
            input.resolve()
        }
    })()
    try {
        return { q, close, pid: await waitForMcpOperation(ready.promise, signal) }
    } catch (error) {
        close()
        throw error
    }
}
