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
 * distributed under the License is distributed on an "AS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * 验证 runner spawn 时 mobi CLI 参数构造中 --workspace 的透传（工作区实体化 Task 6）。
 *
 * @see packages/cli/src/runner/spawnArgs.ts
 */

import { describe, expect, it } from 'vitest'
import { buildClaudeSpawnArgs } from '@/executor/spawnArgs'

describe('buildClaudeSpawnArgs --workspace', () => {
    it('带 workspaceId → args 含 [--workspace, id]', () => {
        const args = buildClaudeSpawnArgs({
            directory: '/a/mobi',
            workspaceId: 'p1'
        })
        expect(args).toContain('--workspace')
        expect(args[args.indexOf('--workspace') + 1]).toBe('p1')
    })

    it('不带 workspaceId → args 无 --workspace', () => {
        const args = buildClaudeSpawnArgs({ directory: '/a/mobi' })
        expect(args.some(a => a === '--workspace')).toBe(false)
    })
})

describe('buildClaudeSpawnArgs --fast-mode', () => {
    it('fastMode=true → 携带 [--fast-mode, true]', () => {
        const args = buildClaudeSpawnArgs({ directory: '/a/mobi', fastMode: true })
        expect(args[args.indexOf('--fast-mode') + 1]).toBe('true')
    })

    it('fastMode=false → 显式携带 false（与缺省「未指定」区分）', () => {
        const args = buildClaudeSpawnArgs({ directory: '/a/mobi', fastMode: false })
        expect(args[args.indexOf('--fast-mode') + 1]).toBe('false')
    })

    it('fastMode 缺省 → args 无 --fast-mode', () => {
        const args = buildClaudeSpawnArgs({ directory: '/a/mobi' })
        expect(args.some(a => a === '--fast-mode')).toBe(false)
    })
})

describe('buildClaudeSpawnArgs 驱动模式（tui-fork 票 05/06）', () => {
    it('严格恢复只传恢复身份，不把旧会话配置变成原生启动 flags', () => {
        const args = buildClaudeSpawnArgs({
            directory: '/a/mobi', bindExistingSession: true, resumeSessionId: 'native-id',
            model: 'old', permissionMode: 'bypassPermissions', effort: 'low', fastMode: true, outputStyle: 'Old',
        })
        expect(args).toEqual(['claude', '--resume', 'native-id', '--started-by', 'daemon'])
    })
    it('daemon spawn 标注 started-by daemon', () => {
        const args = buildClaudeSpawnArgs({ directory: '/a/mobi' })
        const startedByIndex = args.indexOf('--started-by')
        expect(startedByIndex).toBeGreaterThan(-1)
        expect(args[startedByIndex + 1]).toBe('daemon')
    })

    it('不再携带 --mobi-starting-mode（local 退场后无模式可选）', () => {
        const args = buildClaudeSpawnArgs({ directory: '/a/mobi', resumeSessionId: 's-1' })
        expect(args.some(arg => arg === '--mobi-starting-mode' || arg === 'local')).toBe(false)
    })
})
