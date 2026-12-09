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

import { describe, it, expect } from 'vitest'
import { classifyRequestFailure } from '@/core/data/api/client'

/** 造 axios 报错形状（axios.isAxiosError 只认 isAxiosError 标记） */
const axiosError = (status?: number) =>
    (status === undefined ? { isAxiosError: true } : { isAxiosError: true, response: { status } }) as unknown

describe('classifyRequestFailure', () => {
    it('请求没到服务端（断网 / 超时）→ unreachable', () => {
        expect(classifyRequestFailure(axiosError())).toBe('unreachable')
    })

    it('服务端自己出故障（5xx）→ unreachable：资源多半还在，不能按不存在处理', () => {
        for (const status of [500, 502, 503, 504]) {
            expect(classifyRequestFailure(axiosError(status))).toBe('unreachable')
        }
    })

    it('服务端明确说资源不存在（404 / 410）→ not-found', () => {
        expect(classifyRequestFailure(axiosError(404))).toBe('not-found')
        expect(classifyRequestFailure(axiosError(410))).toBe('not-found')
    })

    it('其余 4xx → rejected', () => {
        for (const status of [400, 401, 403, 409, 422]) {
            expect(classifyRequestFailure(axiosError(status))).toBe('rejected')
        }
    })

    it('非 axios 异常无从归因 → rejected（不得当成连不上）', () => {
        expect(classifyRequestFailure(new Error('x'))).toBe('rejected')
        expect(classifyRequestFailure(null)).toBe('rejected')
        expect(classifyRequestFailure(undefined)).toBe('rejected')
    })
})
