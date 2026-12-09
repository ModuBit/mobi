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

import type { Query } from '@anthropic-ai/claude-agent-sdk'
import type { RpcHandlerManager } from '@mobi/node-core/rpc/RpcHandlerManager'
import { isObject } from '@mobi/shared'

/** 只操作当前 Query 上的一条工具调用；绝不能走 SDK 省略 ID 的全量后台化路径。 */
export function registerBackgroundTaskHandler(
    manager: Pick<RpcHandlerManager, 'registerHandler'>,
    getQuery: () => Pick<Query, 'backgroundTasks'> | null,
): void {
    manager.registerHandler('background-task', async (params: unknown) => {
        const toolUseId = isObject(params) ? params.toolUseId : undefined
        if (typeof toolUseId !== 'string' || !toolUseId.trim()) {
            throw new Error('Invalid background task toolUseId')
        }
        const query = getQuery()
        return query ? await query.backgroundTasks(toolUseId) : false
    }, { countsAsUserActivity: true })
}
