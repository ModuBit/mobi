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

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SandboxManager } from '@anthropic-ai/sandbox-runtime'
import { getDefaultSandboxConfig, loadSandboxConfig } from '@/modules/sandbox/sandboxConfig'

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
