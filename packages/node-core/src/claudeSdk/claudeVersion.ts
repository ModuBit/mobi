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
 * claude CLI 版本探针（spawn 前奏收敛的落点之一）：`claude --version` 秒级探针 +
 * 短 TTL memo，原 daemon skills / mcp 两域各持一份逐字节相同的实现（probeClaudeVersion
 * / probeClaudeVersionCached），收敛为本模块单源。
 *
 * 消费形态：版本是缓存键的失效源（bundled 名单缓存键 = CLI 版本；mcp 拨测缓存键含
 * CLI 版本）——CLI 独立升级后自然 miss 重采 / 重拨；高频轮询路径（设置页打开 /
 * 拨测状态轮询）走 memoized 版本，TTL 窗口内不重复 spawn。探针失败不缓存（下次请求
 * 重试，异常上抛由调用方转 502）。
 */
import { prepareClaudeSpawn } from './claudeSpawn'

/** 解析 `claude --version` 输出：形如 "2.1.312 (Claude Code)"，取首个空白前 token */
export function parseClaudeVersionOutput(stdout: string): string {
    const version = stdout.trim().split(/\s+/)[0]
    if (!version) throw new Error('claude --version returned empty output')
    return version
}

/** 版本探针：spawn claude --version（秒级；CLI 独立升级后自然触发重采 / 重拨） */
export async function probeClaudeCliVersion(): Promise<string> {
    const { executablePath, env } = await prepareClaudeSpawn()
    const proc = Bun.spawn([executablePath, '--version'], {
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
        env,
    })
    const [stdout, exitCode] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
    if (exitCode !== 0) throw new Error(`claude --version exited ${exitCode}`)
    return parseClaudeVersionOutput(stdout)
}

export interface ClaudeVersionMemoOptions {
    /** TTL 窗口（毫秒；缺省 60s）——窗口内 CLI 升级至多延迟一个窗口感知，可接受 */
    ttlMs?: number
    /** 时间源（fake clock 测试口；缺省 Date.now） */
    now?: () => number
    /** 探针注入（测试 fake；生产 = probeClaudeCliVersion） */
    probe?: () => Promise<string>
}

/**
 * 版本探针 memo 工厂：TTL 窗口内复用上次探针结果；探针失败不缓存（memo 保持原值 /
 * 空值，下次调用重新探）。返回独立闭包实例——测试间互不串记忆。
 */
export function createClaudeVersionMemo(opts: ClaudeVersionMemoOptions = {}): () => Promise<string> {
    const ttlMs = opts.ttlMs ?? 60_000
    const now = opts.now ?? Date.now
    const probe = opts.probe ?? probeClaudeCliVersion
    let memo: { value: string; at: number } | null = null
    return async () => {
        if (memo && now() - memo.at < ttlMs) return memo.value
        const value = await probe()
        memo = { value, at: now() }
        return value
    }
}

/** 生产版 memo（进程级单例：skills / mcp 两域共享同一份 TTL 窗口与探针结果） */
export const probeClaudeCliVersionCached: () => Promise<string> = createClaudeVersionMemo()
