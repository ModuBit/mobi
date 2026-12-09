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

import { ForegroundTaskProjection } from '../../../src/sync/foregroundTasks'

function toolResults(toolUseIds: string[]): unknown {
    return {
        role: 'agent',
        content: {
            type: 'output',
            data: {
                type: 'user',
                message: { content: toolUseIds.map(id => ({ type: 'tool_result', tool_use_id: id, content: 'ok' })) },
            },
        },
    }
}

function toolUse(name: string, id: string): unknown {
    return {
        role: 'agent',
        content: {
            type: 'output',
            data: {
                type: 'assistant',
                message: { content: [{ type: 'tool_use', id, name, input: { description: '检查' } }] },
            },
        },
    }
}

describe('ForegroundTaskProjection 关闭记录的留存上限', () => {
    test('未登记调用的工具结果不留关闭记录：记录只随登记过的 Bash / Agent 调用增长', () => {
        const projection = new ForegroundTaskProjection()

        // 读文件、搜索这类工具每轮都有很多条；它们的工具结果此前每条都占一个关闭记录，随会话只增不减
        for (let i = 0; i < 200; i++) {
            projection.observe([], toolResults([`toolu-read-${i}`]), [], () => 1)
        }
        expect(projection.closedToolUseCount).toBe(0)

        projection.observe([], toolUse('Agent', 'toolu-agent'), [], () => 1)
        expect(projection.closedToolUseCount).toBe(0)
        projection.observe([], toolResults(['toolu-agent']), [], () => 1)
        expect(projection.closedToolUseCount).toBe(1)
    })
})
