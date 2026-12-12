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

import { theme } from 'antd'
import { usePageFeedback } from '@/core/feedback/usePageFeedback'
import { SendToBack, Zap } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { create } from 'zustand'
import type { ForegroundTaskItem } from '@mobi/shared/types'
import { useMobiApi, type MobiApi } from '@/core/data/api/client'
import { useBackgroundTasksStore } from '@/core/data/stores/backgroundTasksStore'
import { useForegroundTasksStore } from '@/core/data/stores/foregroundTasksStore'
import { AppTooltip } from '@/ui/base/interactive/AppTooltip'
import { IconButton, ROW_ICON_BUTTON_SIZE } from '@/ui/base/interactive/IconButton'

// 两个入口共享请求闸，不把 HTTP 回执写进运行状态；状态仍由服务端原生事件同步。
const useHandoffRequests = create<{ pending: ReadonlySet<string> }>(() => ({ pending: new Set() }))

function setPending(key: string, value: boolean): void {
    useHandoffRequests.setState(({ pending }) => {
        const next = new Set(pending)
        if (value) next.add(key)
        else next.delete(key)
        return { pending: next }
    })
}

function eligibleTaskId(tasks: readonly ForegroundTaskItem[] | undefined, toolUseId: string): string | undefined {
    return tasks?.find(task => task.toolUseId === toolUseId && (task.toolName === 'Bash' || task.toolName === 'Agent'))?.taskId
}

function RunningInBackgroundIcon() {
    const { t } = useTranslation()
    const { token } = theme.useToken()
    const label = t('chat.runningTasks.backgroundRunning')
    return (
        <AppTooltip title={label}>
            <span role="img" aria-label={label} style={{ width: ROW_ICON_BUTTON_SIZE, height: ROW_ICON_BUTTON_SIZE, display: 'grid', placeItems: 'center', flexShrink: 0, color: token.colorWarning }}>
                <Zap size={14} aria-hidden="true" />
            </span>
        </AppTooltip>
    )
}

export function TaskBackgroundButton({ sessionId, toolUseId, api: providedApi, showBackgroundStatus = false, allowAction = true }: {
    sessionId: string
    toolUseId: string
    api?: MobiApi
    /** 聊天原行在转移后继续显示后台状态；任务面板由后台卡片自己显示。 */
    showBackgroundStatus?: boolean
    allowAction?: boolean
}) {
    const taskId = useForegroundTasksStore(state => eligibleTaskId(state.bySession.get(sessionId), toolUseId))
    // 只认 daemon 打的交接标记：从头就在后台的任务（默认后台的子代理、显式 run_in_background）
    // 后台列表里同样有同调用的条目，但它们不是「从前台转过去」的，不显示后台运行中
    const backgroundRunning = useBackgroundTasksStore(state => state.tasksBySession.get(sessionId)?.some(task =>
        task.toolUseId === toolUseId && task.status === 'running' && task.fromForeground === true,
    ) ?? false)
    if (backgroundRunning && showBackgroundStatus) return <RunningInBackgroundIcon />
    if (!allowAction || !taskId || backgroundRunning) return null
    return <HandoffButton sessionId={sessionId} toolUseId={toolUseId} taskId={taskId} api={providedApi} />
}

function HandoffButton({ sessionId, toolUseId, taskId, api: providedApi }: {
    sessionId: string
    toolUseId: string
    taskId: string
    api?: MobiApi
}) {
    const feedback = usePageFeedback()
    const { t } = useTranslation()
    const defaultApi = useMobiApi()
    const api = providedApi ?? defaultApi
    const key = JSON.stringify([sessionId, toolUseId])
    const pending = useHandoffRequests(state => state.pending.has(key))
    const isStillForeground = () => eligibleTaskId(useForegroundTasksStore.getState().bySession.get(sessionId), toolUseId) === taskId
    const handoff = async () => {
        if (useHandoffRequests.getState().pending.has(key) || !isStillForeground()) return
        setPending(key, true)
        try {
            const { data } = await api.sessions.backgroundTask(sessionId, toolUseId)
            if (!data.backgrounded && isStillForeground()) {
                feedback.info(t('chat.runningTasks.backgroundUnavailable'))
            }
        } catch {
            if (isStillForeground()) feedback.warning(t('chat.runningTasks.backgroundFailed'))
        } finally {
            setPending(key, false)
        }
    }

    return (
        <span onClick={event => event.stopPropagation()} style={{ display: 'inline-flex', flexShrink: 0 }}>
            <IconButton
                type="button"
                size={ROW_ICON_BUTTON_SIZE}
                tooltip={t('chat.runningTasks.backgroundAction')}
                icon={<SendToBack size={15} aria-hidden="true" />}
                loading={pending}
                onClick={handoff}
            />
        </span>
    )
}
