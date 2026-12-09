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
 * SystemNoticeBlock 渲染测试（spec .scratch/system-informational-banner）：
 * 任意正文与补充说明共用渲染；只有明确传入阻断语义才呈现异常卡。
 */

import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import { theme as antTheme } from 'antd'
import { SystemNoticeBlock } from '@/features/chat/blocks/SystemNoticeBlock'
import type { SystemNoticeBlock as SystemNoticeBlockType } from '@/domain/chat/types'

// react-i18next 走 key 直通（断言 key 而非语言文案，翻译内容由真实资源文件承载）
vi.mock('react-i18next', async (orig) => {
    const actual = await orig<typeof import('react-i18next')>()
    return {
        ...actual,
        useTranslation: () => ({ t: (k: string) => k }),
    }
})

// useToken 探针：取当前主题 token 真实值供断言比对
let tokenProbe: ReturnType<typeof antTheme.useToken>['token']
function TokenProbe() {
    tokenProbe = antTheme.useToken().token
    return null
}

afterEach(cleanup)

function makeBlock(overrides: Partial<SystemNoticeBlockType> = {}): SystemNoticeBlockType {
    return {
        kind: 'system-notice',
        id: 'notice-1',
        createdAt: 1000,
        lines: [['Model fallback engaged: quota exceeded']],
        tone: 'notice',
        ...overrides,
    }
}

function renderBlock(block: SystemNoticeBlockType): ReturnType<typeof render> {
    return render(
        <>
            <TokenProbe />
            <SystemNoticeBlock block={block} />
        </>,
    )
}

// jsdom 会把内联样式里的 hex 色值规范化为 rgb() 形式——经探针元素走同一规范化路径再比对
function normalizeColor(cssProp: string, value: string): string {
    const el = document.createElement('div')
    el.style.setProperty(cssProp, value)
    return el.style.getPropertyValue(cssProp)
}

describe('SystemNoticeBlock', () => {
    it('content 原样显示（英文原文不翻译）', () => {
        renderBlock(makeBlock())
        expect(screen.getByText('Model fallback engaged: quota exceeded')).toBeTruthy()
    })

    it('直接渲染任意翻译键、原文和代码片段，不要求已知的通知类型', () => {
        renderBlock(makeBlock({ lines: [
            [{ key: 'fixture.anyFutureNotice' }],
            [{ key: 'fixture.path' }, ' ', { code: '/workspace/config.json' }],
        ] }))
        expect(screen.getByText('fixture.anyFutureNotice')).toBeTruthy()
        expect(screen.getByText('fixture.path')).toBeTruthy()
        expect(screen.getByText('/workspace/config.json').tagName).toBe('CODE')
        expect(screen.queryByText('chat.systemNotice.executionStopped')).toBeNull()
    })

    it('普通系统说明没有警告底色和侧边条', () => {
        const { container } = renderBlock(makeBlock())
        const notice = container.firstElementChild as HTMLElement
        expect(notice).toBeTruthy()
        expect(notice.style.background).toBe('')
        expect(notice.style.borderLeft).toBe('')
        expect(screen.queryByRole('alert')).toBeNull()
    })

    it('阻断通知用中性异常卡并明确说明执行停止', () => {
        renderBlock(makeBlock({ tone: 'blocked' }))
        const alert = screen.getByRole('alert')
        expect(alert.style.background).toBe(normalizeColor('background', tokenProbe.colorBgContainer))
        expect(alert.style.borderLeft).toBe('')
        expect(alert.textContent).toContain('chat.systemNotice.executionStopped')
        expect(alert.textContent).toContain('Model fallback engaged: quota exceeded')
    })
})
