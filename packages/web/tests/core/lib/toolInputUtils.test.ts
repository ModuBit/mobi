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

import { describe, expect, it } from 'vitest'
import { getFileToolTarget } from '@/core/lib/toolInputUtils'

describe('getFileToolTarget', () => {
    it('按 file_path、path、file 的顺序解释兼容字段', () => {
        expect(getFileToolTarget({ file_path: 'a.ts', path: 'b.ts', file: 'c.ts' })).toBe('a.ts')
        expect(getFileToolTarget({ path: 'b.ts', file: 'c.ts' })).toBe('b.ts')
        expect(getFileToolTarget({ file: 'c.ts' })).toBe('c.ts')
    })

    it('兼容旧审批中的驼峰路径，以原生 file_path 为准', () => {
        expect(getFileToolTarget({ filePath: 'legacy.ts', path: 'fallback.ts' })).toBe('legacy.ts')
        expect(getFileToolTarget({ file_path: 'native.ts', filePath: 'legacy.ts' })).toBe('native.ts')
    })

    it('没有非空字符串目标时返回 null', () => {
        expect(getFileToolTarget({ file_path: '', path: 1, file: null })).toBeNull()
        expect(getFileToolTarget(null)).toBeNull()
    })
})
