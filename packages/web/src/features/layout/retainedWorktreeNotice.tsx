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

/**
 * 桌面与移动端共用删除结果提示：会话可以已删除，但工作树或 Claude Code 对话仍保留。
 * 两种保留提示互不排斥；调用方只传入结果和管理页导航，不自行判断文案。
 */

import type { DeleteSessionResponse, RetainedWorktree } from '@mobi/shared'
import type { Translate } from '@/core/config/i18n/translate'
import type { FeedbackSender } from '@/core/feedback/feedback'

const WORKTREE_NOTICE_ID = 'session-retained-worktree'

export function notifySessionDeleted({ feedback, t, result, onManage }: {
    feedback: FeedbackSender
    t: Translate
    result: DeleteSessionResponse
    onManage: () => void
}): void {
    const { retainedWorktree, transcriptDeleted, transcriptRetainedReason } = result
    if (retainedWorktree) notifyRetainedWorktree({ feedback, t, retained: retainedWorktree, onManage })
    if (transcriptDeleted === false) {
        notifyTranscriptRetained({ feedback, t, reason: transcriptRetainedReason ?? '' })
    } else if (!retainedWorktree) {
        feedback.success(t('common.success'))
    }
}

function notifyTranscriptRetained({ feedback, t, reason }: {
    feedback: FeedbackSender
    t: Translate
    reason: string
}): void {
    feedback.show({
        type: 'warning',
        id: 'session-transcript-retained',
        title: t('session.delete.transcriptRetainedTitle'),
        description: t('session.delete.transcriptRetainedDesc', { reason }),
        durationMs: 8000,
    })
}

function notifyRetainedWorktree({ feedback, t, retained, onManage }: {
    feedback: FeedbackSender
    t: Translate
    retained: RetainedWorktree
    onManage: () => void
}): void {
    feedback.show({
        type: 'warning',
        id: WORKTREE_NOTICE_ID,
        title: t('settings.worktrees.retainedTitle'),
        description: t('settings.worktrees.retainedDesc', {
            name: retained.name,
            count: retained.dirtyFileCount,
        }),
        durationMs: 8000,
        action: {
            label: t('settings.worktrees.goManage'),
            onClick: () => {
                feedback.dismiss(WORKTREE_NOTICE_ID)
                onManage()
            },
        },
    })
}
