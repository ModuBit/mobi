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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MockInstance } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { App, ConfigProvider } from 'antd'
import type { RetainedWorktree } from '@mobi/shared'
import type { Translate } from '@/core/config/i18n/translate'
import { notifyRetainedWorktree, notifyTranscriptRetained } from '@/features/layout/retainedWorktreeNotice'

type NotificationApi = ReturnType<typeof App.useApp>['notification']

const t: Translate = (key) => key

const retained: RetainedWorktree = {
    name: 'feat-a',
    branch: 'mobi/feat-a',
    worktreePath: '/repo-worktrees/feat-a',
    state: 'dirty',
    dirtyFileCount: 2,
}

/**
 * 装配壳：把 antd 的**真实**通知实例交给两条提示。这里不 mock antd——弃用与否由 antd
 * 自己裁决，载荷里带 message / btn 键它就会打弃用告警，mock 掉就看不出来。
 */
function Harness({ onManage }: { onManage: () => void }) {
    const { notification } = App.useApp()
    return (
        <>
            <button onClick={() => notifyTranscriptRetained({ notification, t, reason: 'path-missing' })}>
                transcript
            </button>
            <button onClick={() => notifyRetainedWorktree({ notification, t, retained, onManage })}>
                worktree
            </button>
        </>
    )
}

function mount(onManage: () => void = () => {}) {
    return render(
        <ConfigProvider>
            <App>
                <Harness onManage={onManage} />
            </App>
        </ConfigProvider>,
    )
}

describe('retainedWorktreeNotice：发给 antd 通知的载荷不带已弃用的键', () => {
    // antd 的弃用告警走 console；测试环境下它每次都重新告警，不会被「同一条只报一次」吞掉
    let consoleError: MockInstance<typeof console.error>
    let consoleWarn: MockInstance<typeof console.warn>

    beforeEach(() => {
        consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
        consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    })

    afterEach(() => {
        // 整树卸载：通知的自动关闭定时器随实例一起收走，不留到 jsdom 销毁之后
        cleanup()
        consoleError.mockRestore()
        consoleWarn.mockRestore()
    })

    /** antd 打出的弃用告警（console.error / console.warn 都看） */
    const deprecatedWarnings = () =>
        [...consoleError.mock.calls, ...consoleWarn.mock.calls]
            .map((call) => call.map(String).join(' '))
            .filter((text) => text.includes('deprecated'))

    it('「对话记录未删除」提示：标题照常显示，且不打弃用告警', async () => {
        mount()
        fireEvent.click(screen.getByRole('button', { name: 'transcript' }))

        expect(await screen.findByText('session.delete.transcriptRetainedTitle')).toBeInTheDocument()
        expect(deprecatedWarnings()).toEqual([])
    })

    it('「worktree 已保留」提示：标题与「去管理」按钮照常显示，按钮点了会通知调用方', async () => {
        const onManage = vi.fn()
        mount(onManage)
        fireEvent.click(screen.getByRole('button', { name: 'worktree' }))

        expect(await screen.findByText('settings.worktrees.retainedTitle')).toBeInTheDocument()
        expect(deprecatedWarnings()).toEqual([])

        fireEvent.click(screen.getByText('settings.worktrees.goManage'))
        expect(onManage).toHaveBeenCalledTimes(1)
    })
})
