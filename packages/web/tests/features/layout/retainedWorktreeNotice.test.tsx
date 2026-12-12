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

import { afterEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { FeedbackViewport } from '@/app/FeedbackViewport'
import { feedback } from '@/core/feedback/feedback'
import type { RetainedWorktree } from '@mobi/shared'
import type { Translate } from '@/core/config/i18n/translate'
import { notifyRetainedWorktree, notifyTranscriptRetained } from '@/features/layout/retainedWorktreeNotice'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

const t: Translate = (key, options) => options ? `${key} ${Object.values(options).join(' ')}` : key

const retained: RetainedWorktree = {
    name: 'feat-a',
    branch: 'mobi/feat-a',
    worktreePath: '/repo-worktrees/feat-a',
    state: 'dirty',
    dirtyFileCount: 2,
}

function Harness({ onManage }: { onManage: () => void }) {
    return (
        <>
            <button onClick={() => notifyTranscriptRetained({ t, reason: 'path-missing' })}>
                transcript
            </button>
            <button onClick={() => notifyRetainedWorktree({ t, retained, onManage })}>
                worktree
            </button>
            <FeedbackViewport />
        </>
    )
}

afterEach(() => {
    cleanup()
    feedback.dismiss()
})

describe('会话删除后的保留提示', () => {
    it('「对话记录未删除」提示说明保留原因', async () => {
        render(<Harness onManage={vi.fn()} />)
        fireEvent.click(screen.getByRole('button', { name: 'transcript' }))

        expect(await screen.findByText('session.delete.transcriptRetainedTitle')).toBeInTheDocument()
        expect(screen.getByText('session.delete.transcriptRetainedDesc path-missing')).toBeInTheDocument()
    })

    it('重复的工作树提示不叠加；去管理只关闭工作树提示，不影响对话记录提示', async () => {
        const onManage = vi.fn()
        render(<Harness onManage={onManage} />)
        fireEvent.click(screen.getByRole('button', { name: 'transcript' }))
        fireEvent.click(screen.getByRole('button', { name: 'worktree' }))
        fireEvent.click(screen.getByRole('button', { name: 'worktree' }))

        expect(await screen.findAllByText('settings.worktrees.retainedTitle')).toHaveLength(1)
        expect(screen.getByText('settings.worktrees.retainedDesc feat-a 2')).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'settings.worktrees.goManage' }))

        expect(onManage).toHaveBeenCalledTimes(1)
        await waitFor(() => expect(screen.queryByRole('button', { name: 'settings.worktrees.goManage' })).not.toBeInTheDocument())
        expect(screen.getByRole('listitem', { name: 'session.delete.transcriptRetainedTitle' })).toBeInTheDocument()
    })
})
