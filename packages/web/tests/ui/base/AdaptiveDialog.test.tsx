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

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AdaptiveDialog } from '@/ui/base/interactive/adaptiveDialog/AdaptiveDialog'
import { BottomSheet } from '@/ui/base/interactive/bottom-sheet/BottomSheet'

vi.mock('@/core/data/hooks/useMediaQuery', () => ({ useIsMobile: () => false }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

afterEach(cleanup)

function dialogStack(largeOpen: boolean, smallOpen: boolean) {
    return (
        <>
            <AdaptiveDialog open={largeOpen} onOpenChange={() => {}} title="大面板" width={720} />
            <AdaptiveDialog open={smallOpen} onOpenChange={() => {}} title="小面板" width={360} />
        </>
    )
}

function desktopLayers(title: string, state = 'open') {
    // 底层面板可能已被 Radix 标记 aria-hidden；仍需检查它与同一 portal 的遮罩。
    const panel = screen.getByText(title).closest<HTMLElement>('[role="dialog"]')
    const backdrop = panel?.previousElementSibling
    if (!panel || !(backdrop instanceof HTMLElement) || backdrop.getAttribute('data-state') !== state) {
        throw new Error(`未找到 ${title} 的桌面面板与遮罩`)
    }
    // Vitest 默认不载入 CSS module 样式。实例没有领号时，jsdom 返回 auto。
    return {
        panel: Number(getComputedStyle(panel).zIndex) || 0,
        backdrop: Number(getComputedStyle(backdrop).zIndex) || 0,
    }
}

function MixedLayers({ desktopOpen, lastSheetOpen }: { desktopOpen: boolean; lastSheetOpen: boolean }) {
    return (
        <>
            <BottomSheet open title="先开的 Sheet" />
            <AdaptiveDialog open={desktopOpen} onOpenChange={() => {}} title="桌面面板" />
            <BottomSheet open={lastSheetOpen} title="后开的 Sheet" />
        </>
    )
}

describe('AdaptiveDialog 桌面叠层', () => {
    it('先开大面板再开小面板，小面板遮罩盖过完整的大面板', () => {
        const { rerender } = render(dialogStack(true, false))
        const large = desktopLayers('大面板')
        rerender(dialogStack(true, true))
        const small = desktopLayers('小面板')

        expect(small.backdrop).toBeGreaterThan(large.panel)
        expect(small.panel).toBeGreaterThan(small.backdrop)
        expect(large.panel).toBeGreaterThan(large.backdrop)
        expect(desktopLayers('大面板')).toEqual(large)
    })

    it('关闭时离场保留旧层号，重开时领新号并盖住仍在场的面板', () => {
        const { rerender } = render(dialogStack(true, false))
        const large = desktopLayers('大面板')
        rerender(dialogStack(false, true))
        const small = desktopLayers('小面板')
        expect(desktopLayers('大面板', 'closed')).toEqual(large)
        expect(small.backdrop).toBeGreaterThan(large.panel)

        rerender(dialogStack(true, true))
        expect(desktopLayers('大面板').backdrop).toBeGreaterThan(small.panel)
    })

    it('与 BottomSheet 共用层号：先开的移动面板在桌面遮罩下，后开的移动遮罩在桌面面板上', () => {
        const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
        const { rerender, unmount } = render(<MixedLayers desktopOpen={false} lastSheetOpen={false} />)
        try {
            const firstSheetPanel = screen.getByTestId('bottom-sheet-surface')
            rerender(<MixedLayers desktopOpen lastSheetOpen={false} />)
            const desktop = desktopLayers('桌面面板')
            expect(desktop.backdrop).toBeGreaterThan(Number(firstSheetPanel.style.getPropertyValue('--sheet-z-top')))

            rerender(<MixedLayers desktopOpen lastSheetOpen />)
            const lastSheetBackdrop = screen.getAllByTestId('bottom-sheet-overlay')[1]
            expect(Number(lastSheetBackdrop.style.getPropertyValue('--sheet-z'))).toBeGreaterThan(desktop.panel)
        } finally {
            unmount()
            scrollTo.mockRestore()
        }
    })
})
