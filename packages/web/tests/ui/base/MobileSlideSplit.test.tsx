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

import { afterEach, describe, expect, it } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MobileSlideSplit } from '@/ui/base/layout/MobileSlideSplit'

afterEach(cleanup)

/** 两栏内容各有一枚按钮：屏外那一栏必须退出 Tab 顺序与无障碍树 */
function renderSplit(expanded: boolean) {
    const utils = render(
        <MobileSlideSplit
            expanded={expanded}
            onExpandedChange={() => {}}
            left={<button type="button">左栏按钮</button>}
            right={<button type="button">右栏按钮</button>}
        />,
    )
    return {
        ...utils,
        left: screen.getByText('左栏按钮').parentElement as HTMLElement,
        right: screen.getByText('右栏按钮').parentElement as HTMLElement,
    }
}

describe('MobileSlideSplit', () => {
    it('右栏收起时左栏可交互，停在屏外的右栏 inert 且 aria-hidden', () => {
        const { left, right } = renderSplit(false)
        expect(left).not.toHaveAttribute('inert')
        expect(left).not.toHaveAttribute('aria-hidden')
        expect(right).toHaveAttribute('inert')
        expect(right).toHaveAttribute('aria-hidden', 'true')
    })

    it('右栏展开时由右栏接管交互，滑出的左栏 inert 且 aria-hidden', () => {
        const { left, right } = renderSplit(true)
        expect(left).toHaveAttribute('inert')
        expect(left).toHaveAttribute('aria-hidden', 'true')
        expect(right).not.toHaveAttribute('inert')
        expect(right).not.toHaveAttribute('aria-hidden')
    })
})
