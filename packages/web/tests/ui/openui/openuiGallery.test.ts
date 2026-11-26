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

import { createParser } from '@openuidev/react-lang'
import { expect, it } from 'vitest'
import { openuiGalleryExamples, openuiGalleryNonVisual } from '@/app/dev/openuiGalleryExamples'
import { mobiLibrary } from '@/ui/openui/mobiLibrary'

it('从各样例的根节点可达全部运行时组件，无无效语句', () => {
    const registered = Object.keys(mobiLibrary.components).sort()
    const covered = new Set<string>()
    function collect(node: unknown) {
        if (node === null || typeof node !== 'object') return
        if (Array.isArray(node)) {
            for (const item of node) collect(item)
            return
        }
        const fields = node as Record<string, unknown>
        if (fields.type === 'element' && typeof fields.typeName === 'string') covered.add(fields.typeName)
        for (const value of Object.values(fields)) collect(value)
    }
    for (const example of openuiGalleryExamples) {
        const result = createParser(mobiLibrary.toJSONSchema()).parse(example.source)
        expect(result.meta.errors, example.id).toEqual([])
        expect(result.root, example.id).not.toBeNull()
        collect(result.root)
    }
    for (const name of Object.keys(openuiGalleryNonVisual)) expect(covered.has(name)).toBe(false)
    expect([...covered, ...Object.keys(openuiGalleryNonVisual)].sort()).toEqual(registered)
})
