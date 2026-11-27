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

import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { ConfigProvider } from 'antd'
import AutoDetectCodeBlock from '@/ui/base/markdown/AutoDetectCodeBlock'

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}))

vi.mock('@/core/data/stores/uiStore', () => ({
    useUiStore: () => 'dark',
    resolveTheme: (theme: string) => theme,
}))

const wrapper = ({ children }: { children: React.ReactNode }) => (
    <ConfigProvider>{children}</ConfigProvider>
)

afterEach(cleanup)

describe('AutoDetectCodeBlock（PrismLight 高亮）', () => {
    it.each(['javascript', 'js'])('常用显式语言 %s 首帧即着色', (language) => {
        const { container } = render(
            <AutoDetectCodeBlock code="const a = 1" explicitLang={language} />,
            { wrapper },
        )
        expect(container.querySelector('code .token')).toHaveTextContent('const')
    })

    it.each(['hs', 'haskell'])('按需着色历史 Haskell 语言名 %s', async (language) => {
        const code = 'module Main where\nmain = putStrLn "hello"'
        const { container } = render(<AutoDetectCodeBlock code={code} explicitLang={language} />, { wrapper })
        const pre = container.querySelector('pre')
        expect(pre?.textContent).toBe(code)
        await waitFor(() => {
            const colored = Array.from(container.querySelectorAll('code .token[style*="color"]'), token => token.textContent)
            expect(colored).toEqual(expect.arrayContaining(['module', 'where', '"hello"']))
        })
        expect(container.querySelector('pre')).toBe(pre)
        expect(pre?.textContent).toBe(code)
    })

    it.each(['text', 'not-a-prism-language', 'constructor'])('显式语言 %s 不可着色时保留纯文本', (language) => {
        const code = 'const a = 1'
        const { container } = render(<AutoDetectCodeBlock code={code} explicitLang={language} />, { wrapper })
        expect(container.querySelector('pre code')?.textContent).toBe(code)
        expect(container.querySelector('code .token')).toBeNull()
    })
})
