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
import { describe, test, expect } from 'vitest'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTempDir, withTempDir } from '../../src/utils/tempDir'

describe('createTempDir', () => {
    test('落在 OS 自清位置，前缀 mobi-<scope>-<pid>-', () => {
        const handle = createTempDir('skills')
        try {
            const base = process.platform === 'win32' ? tmpdir() : '/tmp'
            expect(handle.path.startsWith(join(base, `mobi-skills-${process.pid}-`))).toBe(true)
            expect(existsSync(handle.path)).toBe(true)
        } finally {
            handle.dispose()
        }
    })

    test('dispose 递归删除目录内全部内容且幂等', () => {
        const handle = createTempDir('skills')
        mkdirSync(join(handle.path, 'nested', 'deep'), { recursive: true })
        writeFileSync(join(handle.path, 'nested', 'deep', 'file.txt'), 'x')
        handle.dispose()
        expect(existsSync(handle.path)).toBe(false)
        handle.dispose() // 幂等：重复调用不抛错
        expect(existsSync(handle.path)).toBe(false)
    })
})

describe('withTempDir', () => {
    test('返回值透传，作用域结束即清理', async () => {
        let seen: string | null = null
        const out = await withTempDir('mcp', async dir => {
            seen = dir
            writeFileSync(join(dir, 'f.txt'), 'x')
            return 42
        })
        expect(out).toBe(42)
        expect(existsSync(seen!)).toBe(false)
    })

    test('fn 抛错也清理，错误原样上抛', async () => {
        let seen: string | null = null
        await expect(withTempDir('plugin', async dir => {
            seen = dir
            throw new Error('boom')
        })).rejects.toThrow('boom')
        expect(existsSync(seen!)).toBe(false)
    })
})
