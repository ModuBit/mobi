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
import { getToolPresentation, knownTools } from '@/features/chat/tool-card/knownTools'
import { TOOL_ICON_MAP } from '@/ui/base/display/toolIcons'

describe('文件工具标题', () => {
    it.each(['Read', 'Edit', 'MultiEdit', 'Write'])('%s 兼容 file 字段', (toolName) => {
        const presentation = getToolPresentation({
            toolName,
            input: { file: 'src/a.ts' },
            result: null,
            childrenCount: 0,
            description: null,
            metadata: null,
        })

        expect(presentation.title).toContain('(src/a.ts')
    })
})

describe('CC 新工具族注册', () => {
    const base = { result: null, childrenCount: 0, description: null, metadata: null }

    it('Monitor 标题取 input.description 而非 command 脚本', () => {
        const presentation = getToolPresentation({
            toolName: 'Monitor',
            input: { command: 'tail -f app.log | grep ERROR', description: 'errors in deploy.log' },
            ...base,
        })
        expect(presentation.title).toBe('errors in deploy.log')
    })

    it('Monitor 缺 description 时兜底工具名', () => {
        const presentation = getToolPresentation({
            toolName: 'Monitor',
            input: { command: 'while true; do sleep 30; done' },
            ...base,
        })
        expect(presentation.title).toBe('Monitor')
    })

    it('Workflow 标题组合 title 与 name', () => {
        const presentation = getToolPresentation({
            toolName: 'Workflow',
            input: { name: 'review-changes', title: 'Review changes' },
            ...base,
        })
        expect(presentation.title).toBe('Review changes (review-changes)')
    })

    it('ReadMcpResourceTool 标题带 uri、副标题带 server', () => {
        const presentation = getToolPresentation({
            toolName: 'ReadMcpResourceTool',
            input: { server: 'codegraph', uri: 'file:///src/a.ts' },
            ...base,
        })
        expect(presentation.title).toContain('file:///src/a.ts')
        expect(presentation.subtitle).toBe('codegraph')
    })

    it.each(['ListAgents', 'EnterPlanMode', 'CronList'])('%s 无参标题兜底', (toolName) => {
        const presentation = getToolPresentation({ toolName, input: {}, ...base })
        expect(presentation.title.length).toBeGreaterThan(0)
        expect(presentation.title).not.toBe(toolName)
    })

    // 防断层复发：曾出现 CronList 挂了图标但 knownTools 无条目——fallback 路径
    // 不走 TOOL_ICON_MAP，图标白挂、卡片行仍是扳手。注册表与图标表须同步
    it('注册表每个非隐藏条目都有专属图标', () => {
        const hiddenStubs = ['TaskCreate', 'TaskUpdate']
        const missing = Object.keys(knownTools)
            .filter((name) => !hiddenStubs.includes(name))
            .filter((name) => !(name in TOOL_ICON_MAP))
        expect(missing).toEqual([])
    })
})
