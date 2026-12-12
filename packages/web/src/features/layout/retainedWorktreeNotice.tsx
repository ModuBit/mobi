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
 * 会话删除时「worktree 已保留」提示（桌面侧栏与移动端 ActionSheet 共用）：
 * 脏 worktree 不会被静默销毁，提示里给出设置页处置入口。文案单源在此，
 * 两处删除调用点只负责传入删除结果和导航动作。
 */

import type { RetainedWorktree } from '@mobi/shared'
import type { Translate } from '@/core/config/i18n/translate'
import { feedback } from '@/core/feedback/feedback'

const WORKTREE_NOTICE_ID = 'session-retained-worktree'

/**
 * 会话删除后「Claude Code 对话记录未删除」诚实告知（session-retention 票 07）：
 * transcript 保留时如实说明原因，不假装删干净了。
 */
export function notifyTranscriptRetained({ t, reason }: {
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

export function notifyRetainedWorktree({ t, retained, onManage }: {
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
