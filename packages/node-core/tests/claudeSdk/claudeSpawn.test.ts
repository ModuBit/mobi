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
 * spawn claude 前奏与版本探针测试（不 spawn 真进程：前奏测 dev 态形状与 env 剥离，
 * 探针测输出解析纯函数与 memo 行为——fake 探针 + fake clock）。
 */
import { describe, expect, it, vi, afterEach } from 'vitest'
import { prepareClaudeSpawn } from '@/claudeSdk/claudeSpawn'
import {
    createClaudeVersionMemo,
    parseClaudeVersionOutput,
} from '@/claudeSdk/claudeVersion'

describe('prepareClaudeSpawn（exe 解析 + 剥调试 env 组合封装）', () => {
    afterEach(() => {
        vi.unstubAllEnvs()
    })

    it('dev 态 exe 解析回退裸 claude 走 PATH（MOBI_CLAUDE_PATH 未设 / 空串）', async () => {
        vi.stubEnv('MOBI_CLAUDE_PATH', '')
        const prelude = await prepareClaudeSpawn()
        expect(prelude.executablePath).toBe('claude')
    })

    it('env 剥离 Bun 调试器变量且不改写 process.env', async () => {
        vi.stubEnv('BUN_INSPECT', '127.0.0.1:6499')
        vi.stubEnv('BUN_INSPECT_NOTIFY', '1')
        vi.stubEnv('PATH', '/usr/bin:/bin')

        const prelude = await prepareClaudeSpawn()
        expect(prelude.env.BUN_INSPECT).toBeUndefined()
        expect(prelude.env.BUN_INSPECT_NOTIFY).toBeUndefined()
        // 其余 env 键保留透传
        expect(prelude.env.PATH).toBe('/usr/bin:/bin')
        // 组装是拷贝式的：本进程 env 不被剥
        expect(process.env.BUN_INSPECT).toBe('127.0.0.1:6499')
    })
})

describe('parseClaudeVersionOutput（--version 输出解析）', () => {
    it('取首个空白前 token：带产品尾注 / 纯版本号两形态', () => {
        expect(parseClaudeVersionOutput('2.1.312 (Claude Code)')).toBe('2.1.312')
        expect(parseClaudeVersionOutput('2.1.312')).toBe('2.1.312')
        expect(parseClaudeVersionOutput('  2.2.0\n')).toBe('2.2.0')
    })

    it('空输出 → 抛错（空版本等于吞错，缓存键会失真）', () => {
        expect(() => parseClaudeVersionOutput('')).toThrow('empty output')
        expect(() => parseClaudeVersionOutput('   \n')).toThrow('empty output')
    })
})

describe('createClaudeVersionMemo（TTL memo）', () => {
    it('TTL 窗口内复用探针结果，过期后重探', async () => {
        let clock = 1_000
        let probes = 0
        const memo = createClaudeVersionMemo({
            ttlMs: 60_000,
            now: () => clock,
            probe: async () => {
                probes += 1
                return `v${probes}`
            },
        })

        expect(await memo()).toBe('v1')
        expect(await memo()).toBe('v1') // 窗口内命中
        expect(await memo()).toBe('v1')
        expect(probes).toBe(1)

        clock += 60_000 // 恰到 TTL 边界：< expires 判定为 now - at < ttl，此处已过期
        expect(await memo()).toBe('v2')
        expect(probes).toBe(2)
    })

    it('探针失败不缓存：异常上抛，下次调用重新探', async () => {
        const clock = 1_000
        let calls = 0
        const memo = createClaudeVersionMemo({
            ttlMs: 60_000,
            now: () => clock,
            probe: async () => {
                calls += 1
                if (calls === 1) throw new Error('claude --version exited 1')
                return '2.1.312'
            },
        })

        await expect(memo()).rejects.toThrow('exited 1')
        expect(await memo()).toBe('2.1.312')
        expect(calls).toBe(2)
    })

    it('实例间记忆互不串（工厂每例独立闭包）', async () => {
        let probes = 0
        const probe = async () => {
            probes += 1
            return '9.9.9'
        }
        const a = createClaudeVersionMemo({ probe })
        const b = createClaudeVersionMemo({ probe })
        await a()
        await b()
        expect(probes).toBe(2)
    })
})
