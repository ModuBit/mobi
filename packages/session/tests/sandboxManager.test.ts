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

import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { spawn } from 'node:child_process'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SandboxManager } from '@anthropic-ai/sandbox-runtime'
import { getDefaultSandboxConfig, loadSandboxConfig } from '@/modules/sandbox/sandboxConfig'

vi.mock('node:child_process', async importOriginal => ({
    ...await importOriginal<typeof import('node:child_process')>(),
    spawn: vi.fn(),
}))

vi.mock('@/modules/sandbox/sandboxConfig', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/modules/sandbox/sandboxConfig')>(),
    loadSandboxConfig: vi.fn(),
}))
vi.mock('@anthropic-ai/sandbox-runtime', () => ({
    SandboxManager: {
        isSupportedPlatform: vi.fn(),
        checkDependencies: vi.fn(),
        initialize: vi.fn(),
        wrapWithSandbox: vi.fn(),
    },
}))

beforeEach(() => {
    vi.resetModules()
    vi.resetAllMocks()
    vi.mocked(loadSandboxConfig).mockReturnValue(getDefaultSandboxConfig())
    vi.mocked(SandboxManager.isSupportedPlatform).mockReturnValue(true)
    vi.mocked(SandboxManager.checkDependencies).mockReturnValue({ errors: [], warnings: [] })
    vi.mocked(SandboxManager.initialize).mockResolvedValue(undefined)
    vi.mocked(SandboxManager.wrapWithSandbox).mockResolvedValue('已隔离的命令')
})

describe('用户 Shell 停止回执', () => {
    it.each(['stop', 'timeout'])('%s 后不无限等待输出流关闭', async reason => {
        const { spawnWithTimeout } = await import('@/modules/sandbox/sandboxManager')
        const child = Object.assign(new EventEmitter(), {
            stdin: null, stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(),
        })
        vi.mocked(spawn).mockReturnValue(child as unknown as ReturnType<typeof spawn>)
        vi.useFakeTimers()
        const controller = new AbortController()
        const result = vi.fn()
        const execution = spawnWithTimeout('true', { cwd: '/tmp', timeout: 30, signal: controller.signal }).then(result)
        try {
            child.stdout.write('fixture output')
            if (reason === 'stop') controller.abort()
            else await vi.advanceTimersByTimeAsync(30)
            child.emit('exit', null, 'SIGTERM')
            expect(result).not.toHaveBeenCalled()
            await vi.advanceTimersByTimeAsync(4_000)
            expect(result).toHaveBeenCalledExactlyOnceWith({ stdout: 'fixture output', stderr: '', code: null, signal: 'SIGTERM', timedOut: true })
            expect(child.stdout.destroyed).toBe(true)
            expect(child.stderr.destroyed).toBe(true)
        } finally {
            child.emit('close', null, 'SIGTERM')
            await execution
            vi.useRealTimers()
        }
    })
})

describe('用户 Shell 隔离策略', () => {
    it('尚未初始化时拒绝执行', async () => {
        const { wrapCommand } = await import('@/modules/sandbox/sandboxManager')
        await expect(wrapCommand('true')).rejects.toThrow('命令未执行')
    })

    it('显式禁用时可执行原命令', async () => {
        vi.mocked(loadSandboxConfig).mockReturnValue({ ...getDefaultSandboxConfig(), enabled: false })
        const { initializeSandbox, wrapCommand } = await import('@/modules/sandbox/sandboxManager')
        await initializeSandbox('/tmp')
        await expect(wrapCommand('true')).resolves.toBe('true')
    })

    it('启用且正常就绪时仅返回包装后的命令', async () => {
        const { initializeSandbox, wrapCommand } = await import('@/modules/sandbox/sandboxManager')
        await initializeSandbox('/tmp')
        await expect(wrapCommand('true')).resolves.toBe('已隔离的命令')
    })

    it.each(['platform', 'dependency', 'initialization', 'wrap', 'unwrapped'] as const)('沙箱 %s 失败时不放行原命令', async (mode) => {
        if (mode === 'platform') vi.mocked(SandboxManager.isSupportedPlatform).mockReturnValue(false)
        if (mode === 'dependency') vi.mocked(SandboxManager.checkDependencies).mockReturnValue({ errors: ['缺少依赖'], warnings: [] })
        if (mode === 'initialization') vi.mocked(SandboxManager.initialize).mockRejectedValue(new Error('初始化失败'))
        if (mode === 'wrap') vi.mocked(SandboxManager.wrapWithSandbox).mockRejectedValue(new Error('包装失败'))
        if (mode === 'unwrapped') vi.mocked(SandboxManager.wrapWithSandbox).mockResolvedValue('true')
        const { initializeSandbox, wrapCommand } = await import('@/modules/sandbox/sandboxManager')
        await initializeSandbox('/tmp')
        await expect(wrapCommand('true')).rejects.toThrow('命令未执行')
    })
})
