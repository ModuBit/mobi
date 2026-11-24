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

import { useCallback, useState } from 'react'
import { useNavigate, useSearch } from '@tanstack/react-router'

export const CAPABILITY_VIEWS = {
    skills: '/settings/skills',
    mcp: '/settings/mcp',
    plugins: '/settings/plugins',
} as const

type CapabilityPage = keyof typeof CAPABILITY_VIEWS

export interface CapabilitySearch {
    workspaceId?: string
    instanceId?: string
    definitionKey?: string
}

export function validateCapabilitySearch(search: Record<string, unknown>): CapabilitySearch {
    const workspaceId = typeof search.workspaceId === 'string' && search.workspaceId ? search.workspaceId : undefined
    const instanceId = typeof search.instanceId === 'string' && search.instanceId ? search.instanceId : undefined
    const definitionKey = instanceId && typeof search.definitionKey === 'string' && search.definitionKey ? search.definitionKey : undefined
    return { workspaceId, instanceId, definitionKey }
}

/** 归属、实例、定义键随历史记录恢复；不保留上个视角的对象。 */
export function useCapabilityLocation(page: CapabilityPage) {
    const search = useSearch({ strict: false })
    const navigate = useNavigate()
    const { workspaceId = 'global', instanceId, definitionKey } = validateCapabilitySearch(search)
    return {
        workspaceId,
        instanceId,
        definitionKey,
        changeScope: (next: string) => { void navigate({ to: CAPABILITY_VIEWS[page], search: { workspaceId: next } }) },
        clearTarget: () => { void navigate({ to: CAPABILITY_VIEWS[page], search: { workspaceId }, replace: true }) },
    }
}

/** 深链与视角切换清空列表搜索，避免旧筛选把已定位的定义藏掉。 */
export function useCapabilityFilter(workspaceId: string, instanceId?: string, definitionKey?: string) {
    const location = JSON.stringify([workspaceId, instanceId, definitionKey])
    const [filter, setFilter] = useState({ location, keyword: '' })
    return {
        keyword: filter.location === location ? filter.keyword : '',
        setKeyword: (keyword: string) => setFilter({ location, keyword }),
    }
}

/** 等到目标行实际出现再定位，不依赖请求或路由提交的先后。 */
export function useCapabilityTargetRef() {
    return useCallback((row: HTMLElement | null) => {
        row?.scrollIntoView?.({ block: 'nearest' })
    }, [])
}
