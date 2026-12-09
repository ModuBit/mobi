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

import { expect, it, vi } from 'vitest'
import { createMobiApi } from '@/core/data/api/client'

const { post } = vi.hoisted(() => ({ post: vi.fn() }))

vi.mock('axios', () => ({
    default: { create: () => ({ post, interceptors: { response: { use: vi.fn() } } }) },
}))

it('转后台只向指定会话发送一个工具调用 ID', async () => {
    const { backgroundTask } = createMobiApi().sessions
    post.mockClear()
    await backgroundTask('session-1', 'toolu-bash')
    expect(post).toHaveBeenCalledExactlyOnceWith(
        '/api/sessions/session-1/background-task', { toolUseId: 'toolu-bash' }, { timeout: 15_000 },
    )
    post.mockClear()
})

it('普通任务、Workflow 根与子项共用停止路由，只在 Workflow 请求中发送额外标识', async () => {
    const { stopTask } = createMobiApi().sessions
    const url = '/api/sessions/session-1/stop-task'
    await stopTask('session-1', 'bash-1')
    await stopTask('session-1', 'workflow-1', { runId: 'run-1' })
    await stopTask('session-1', 'workflow-1', { runId: 'run-1', agentId: 'agent-1' })
    expect(post.mock.calls).toStrictEqual([
        [url, { taskId: 'bash-1' }],
        [url, { taskId: 'workflow-1', workflow: { runId: 'run-1' } }],
        [url, { taskId: 'workflow-1', workflow: { runId: 'run-1', agentId: 'agent-1' } }],
    ])
})
