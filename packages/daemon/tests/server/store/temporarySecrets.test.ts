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

import { describe, expect, test } from 'bun:test'
import { TemporarySecrets } from '../../../src/temporarySecrets'

const eightHours = 8 * 60 * 60 * 1_000
const owner = 'owner-a'
const other = 'owner-b'
const name = 'sample-service'
const sample = ' first line\nsecond line \n'

function setup() {
    let currentTime = 1_000
    return {
        secrets: new TemporarySecrets(() => currentTime),
        advance: (ms: number) => { currentTime += ms },
    }
}

describe('临时敏感值', () => {
    test('新增与列表只公开引用信息，交付时保留原始多行文本', () => {
        const { secrets } = setup()
        const entry = { name, expiresAt: 1_000 + eightHours }
        expect(secrets.write(owner, 'create', name, sample)).toEqual({ status: 'stored', entry })
        expect(secrets.getEntry(owner, name)).toEqual(entry)
        expect(secrets.getEntry(other, name)).toBeUndefined()
        expect(secrets.list(owner)).toEqual([entry])
        expect(secrets.resolveBatch(owner, [name])).toEqual({ status: 'ready', values: new Map([[name, sample]]) })
        expect(secrets.list(other)).toEqual([])
        expect(secrets.resolveBatch(other, [name])).toEqual({ status: 'unavailable', name })
        expect(secrets.remove(other, name)).toBe(false)
    })

    test('重复新增不覆盖，替换保留引用并重新计算期限', () => {
        const { secrets, advance } = setup()
        expect(secrets.write(owner, 'replace', name, 'second')).toEqual({ status: 'missing' })
        secrets.write(owner, 'create', name, sample)
        advance(eightHours - 1)
        expect(secrets.write(owner, 'create', name, 'second')).toEqual({ status: 'exists' })
        expect(secrets.resolveBatch(owner, [name])).toEqual({ status: 'ready', values: new Map([[name, sample]]) })
        expect(secrets.write(owner, 'replace', name, 'second')).toEqual({
            status: 'stored', entry: { name, expiresAt: 1_000 + 2 * eightHours - 1 },
        })
        advance(1)
        expect(secrets.resolveBatch(owner, [name])).toEqual({ status: 'ready', values: new Map([[name, 'second']]) })
    })

    test('读取不续期，达到原截止时同时停止列表展示和交付', () => {
        const { secrets, advance } = setup()
        secrets.write(owner, 'create', name, sample)
        advance(eightHours - 1)
        expect(secrets.getEntry(owner, name)).toEqual({ name, expiresAt: 1_000 + eightHours })
        expect(secrets.list(owner)).toEqual([{ name, expiresAt: 1_000 + eightHours }])
        expect(secrets.resolveBatch(owner, [name]).status).toBe('ready')
        advance(1)
        expect(secrets.getEntry(owner, name)).toBeUndefined()
        expect(secrets.resolveBatch(owner, [name])).toEqual({ status: 'unavailable', name })
        expect(secrets.list(owner)).toEqual([])
        expect(secrets.write(owner, 'replace', name, 'will not replace')).toEqual({ status: 'missing' })
        expect(secrets.write(owner, 'create', name, 'new value').status).toBe('stored')
    })

    test('批次缺项不交付部分值，移除不改变已经交付的结果', () => {
        const { secrets } = setup()
        secrets.write(owner, 'create', name, sample)
        secrets.write(owner, 'create', 'other-name', 'extra')
        const resolved = secrets.resolveBatch(owner, [name, 'other-name'])
        expect(secrets.remove(owner, 'other-name')).toBe(true)
        expect(secrets.remove(owner, 'other-name')).toBe(false)
        expect(secrets.resolveBatch(owner, [name, 'other-name'])).toEqual({ status: 'unavailable', name: 'other-name' })
        expect(resolved).toEqual({ status: 'ready', values: new Map([[name, sample], ['other-name', 'extra']]) })
    })

    test('新的进程内存储为空，同名值在其他范围互不影响', () => {
        const { secrets } = setup()
        secrets.write(owner, 'create', name, sample)
        secrets.write(other, 'create', name, 'other owner')
        expect(secrets.remove(owner, name)).toBe(true)
        expect(secrets.resolveBatch(other, [name])).toEqual({ status: 'ready', values: new Map([[name, 'other owner']]) })
        expect(setup().secrets.list(other)).toEqual([])
    })
})
