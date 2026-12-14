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

import type { ComponentProps, CSSProperties } from 'react'
import { createPortal } from 'react-dom'

/** 显式选视口边缘；不传时由各类通知保留自己的默认锚点。 */
export type NotificationPlacement = `${'top' | 'bottom'}-${'left' | 'center' | 'right'}`

interface NotificationViewportProps extends ComponentProps<'div'> {
    placement?: NotificationPlacement
}

type PlacementStyle = CSSProperties & {
    '--notification-top-inset': string
    '--notification-bottom-inset': string
}

function placementStyle(placement: NotificationPlacement): PlacementStyle {
    const bottom = placement.startsWith('bottom-')
    const center = placement.endsWith('-center')
    const left = 'max(12px, env(safe-area-inset-left, 0px))'
    const right = 'max(12px, env(safe-area-inset-right, 0px))'
    return {
        '--notification-top-inset': 'calc(max(env(safe-area-inset-top, 0px), env(titlebar-area-height, 0px)) + 12px)',
        '--notification-bottom-inset': 'calc(max(env(safe-area-inset-bottom, 0px), var(--kb-inset, 0px), var(--toast-viewport-inset, 0px)) + 12px)',
        top: bottom ? 'auto' : 'var(--notification-top-inset)',
        bottom: bottom ? 'var(--notification-bottom-inset)' : 'auto',
        left: center || placement.endsWith('-left') ? left : 'auto',
        right: center || placement.endsWith('-right') ? right : 'auto',
        marginInline: center ? 'auto' : 0,
        maxWidth: `calc(100% - ${left} - ${right})`,
        transition: bottom ? 'bottom var(--kb-anim, 0ms)' : undefined,
    }
}

/** 通知永不参与调用方布局，也不受调用方的裁切或层叠限制；仅可见卡片接管指针。 */
export function NotificationViewport({ placement, style, ...props }: NotificationViewportProps) {
    if (typeof document === 'undefined') return null
    return createPortal(
        <div
            {...props}
            data-placement={placement}
            style={{ ...style, ...(placement && placementStyle(placement)), position: 'fixed', pointerEvents: 'none' }}
        />,
        document.body,
    )
}
