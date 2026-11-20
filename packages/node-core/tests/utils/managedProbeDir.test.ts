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
 * 托管探针目录原语测试（安全级不变量）。
 *
 * 断言分两层：
 * - fs 断言：perProcess 形态的路径命名（$TMPDIR/<prefix>-<pid>）、独占形态的采前
 *   重建（rm+mkdir）、用完即删、区形态的「删子目录不删区根 / 不伤同区其他产物」
 * - 形状断言：unmanaged 形态的接口上根本没有删除入口（无 dispose 键）——「用户目录
 *   绝不 rm」不靠调用方自觉，靠类型形状钉死
 */
import { describe, expect, it, afterEach } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { UnmanagedProbeDir } from '@/utils/managedProbeDir'
import {
    createRebuiltProbeDir,
    openPerProcessProbeArea,
    openProbeAreaAt,
    openUnmanagedProbeDir,
} from '@/utils/managedProbeDir'

/** 每例独立 prefix（路径含 pid，同进程内用随机后缀防串例） */
const uniquePrefix = (tag: string) => `mobi-nc-probe-${tag}-${Math.random().toString(36).slice(2, 8)}`

describe('createRebuiltProbeDir（独占一次性：采前重建 / 用完即删）', () => {
    const created: string[] = []

    afterEach(() => {
        for (const path of created.splice(0)) rmSync(path, { recursive: true, force: true })
    })

    it('路径 = $TMPDIR/<prefix>-<pid>（按进程隔离命名）', () => {
        const prefix = uniquePrefix('name')
        const dir = createRebuiltProbeDir(prefix)
        created.push(dir.path)
        expect(dir.kind).toBe('managed')
        expect(dir.path).toBe(join(tmpdir(), `${prefix}-${process.pid}`))
    })

    it('开辟即重建：撞上残留目录 → 旧内容被清，目录全新可用', () => {
        const prefix = uniquePrefix('rebuild')
        const path = join(tmpdir(), `${prefix}-${process.pid}`)
        mkdirSync(path, { recursive: true })
        writeFileSync(join(path, 'stale-orphan.txt'), '上次崩溃残留')
        created.push(path)

        const dir = createRebuiltProbeDir(prefix)
        created.push(dir.path)
        expect(existsSync(dir.path)).toBe(true)
        expect(existsSync(join(dir.path, 'stale-orphan.txt'))).toBe(false)
    })

    it('dispose 用完即删；重复 dispose 幂等不抛', () => {
        const dir = createRebuiltProbeDir(uniquePrefix('dispose'))
        expect(existsSync(dir.path)).toBe(true)
        dir.dispose()
        expect(existsSync(dir.path)).toBe(false)
        expect(() => dir.dispose()).not.toThrow()
    })
})

describe('ProbeArea（共享托管区：删子目录不删区根）', () => {
    const created: string[] = []

    afterEach(() => {
        for (const path of created.splice(0)) rmSync(path, { recursive: true, force: true })
    })

    it('openPerProcessProbeArea：构造无 fs 副作用，区根在首次 createDir 时惰性建立', () => {
        const prefix = uniquePrefix('area')
        const area = openPerProcessProbeArea(prefix)
        expect(area.root).toBe(join(tmpdir(), `${prefix}-${process.pid}`))
        created.push(area.root)
        expect(existsSync(area.root)).toBe(false)

        const child = area.createDir('flow-a')
        created.push(child.path)
        expect(existsSync(area.root)).toBe(true)
        expect(child.path).toBe(join(area.root, 'flow-a'))
        expect(existsSync(child.path)).toBe(true)
    })

    it('子目录 dispose 只删自己：区根、兄弟子目录、区内其他产物（pidfile）原样保留', () => {
        const area = openPerProcessProbeArea(uniquePrefix('scoped'))
        created.push(area.root)
        const a = area.createDir('flow-a')
        created.push(a.path)
        const b = area.createDir('flow-b')
        created.push(b.path)
        // 区根下的非目录产物（OAuth pidfile 同款）：子目录 dispose 绝不波及
        writeFileSync(join(area.root, 'flow-a.pid'), '4242')
        created.push(join(area.root, 'flow-a.pid'))

        a.dispose()
        expect(existsSync(a.path)).toBe(false)
        expect(existsSync(area.root)).toBe(true)
        expect(existsSync(b.path)).toBe(true)
        expect(existsSync(join(area.root, 'flow-a.pid'))).toBe(true)
    })

    it('openProbeAreaAt：显式根（测试 fixture 形态）同语义——子目录开辟 / 定点清理', () => {
        const fixtureRoot = mkdtempSync(join(tmpdir(), 'mobi-nc-probe-fx-'))
        created.push(fixtureRoot)
        const area = openProbeAreaAt(fixtureRoot)
        expect(area.root).toBe(fixtureRoot)

        const child = area.createDir('flow-x')
        created.push(child.path)
        expect(child.path).toBe(join(fixtureRoot, 'flow-x'))
        child.dispose()
        expect(existsSync(child.path)).toBe(false)
        expect(existsSync(fixtureRoot)).toBe(true)
    })
})

describe('openUnmanagedProbeDir（不托管：用户目录绝不 rm）', () => {
    it('路径原样透传，无任何 fs 副作用', () => {
        const userDir = mkdtempSync(join(tmpdir(), 'mobi-nc-probe-user-'))
        const marker = join(userDir, 'user-file.txt')
        writeFileSync(marker, '用户数据')
        try {
            const dir = openUnmanagedProbeDir(userDir)
            expect(dir.kind).toBe('unmanaged')
            expect(dir.path).toBe(userDir)
            expect(existsSync(marker)).toBe(true)
        } finally {
            rmSync(userDir, { recursive: true, force: true })
        }
    })

    it('形状断言：接口上根本没有删除入口（无 dispose 键）', () => {
        const dir: UnmanagedProbeDir = openUnmanagedProbeDir('/any/user/path')
        expect('dispose' in dir).toBe(false)
        expect(Object.keys(dir).sort()).toEqual(['kind', 'path'])
    })

    it('编译期钉死：UnmanagedProbeDir 键集不含 dispose', () => {
        // 类型层不变量：unmanaged 臂永远长不出删除入口（结构漂移此处先红）
        type UnmanagedKeys = keyof UnmanagedProbeDir
        type HasNoDispose = 'dispose' extends UnmanagedKeys ? false : true
        const proof: HasNoDispose = true
        expect(proof).toBe(true)
    })
})
