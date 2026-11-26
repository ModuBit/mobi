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

import { createContext, useContext, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { useStateField, type ComponentRenderProps } from '@openuidev/react-lang'
import { openuiLibrary } from '@openuidev/react-ui'
import { AdaptiveDialog } from '@/ui/base/interactive/adaptiveDialog/AdaptiveDialog'

const ActivationContext = createContext<RefObject<HTMLElement | null> | null>(null)
const activatorSelector = 'button, a[href], [role="button"]'

/** OpenUI 的触发器靠 @Set 绑定，不是 DialogTrigger 的子树；围栏内记录真实触发对象，含 portal 中的嵌套触发器。 */
export function OpenUIFocusBoundary({ children }: { children: ReactNode }) {
    const activator = useRef<HTMLElement | null>(null)
    return (
        <ActivationContext.Provider value={activator}>
            <div className="openui-block" onClickCapture={event => {
                const node = event.target instanceof Element ? event.target.closest(activatorSelector) : null
                activator.current = node instanceof HTMLElement ? node : null
                // 同步 @Set 在这次绘制前生效；不把旧点击归给以后才打开的面板。
                requestAnimationFrame(() => { if (activator.current === node) activator.current = null })
            }}>
                {children}
            </div>
        </ActivationContext.Provider>
    )
}

const widths = { sm: 360, md: 440, lg: 560 } as const

function OpenUIModal({ props, renderNode }: ComponentRenderProps) {
    const { value, setValue } = useStateField('open', props.open)
    const open = value === true || value === 'true'
    const activation = useContext(ActivationContext)
    const opener = useRef<HTMLElement | null>(null)

    useLayoutEffect(() => {
        if (!open) return
        const active = document.activeElement
        opener.current = activation?.current ?? (
            active instanceof HTMLElement && active.closest('.openui-block') ? active : null
        )
    }, [open, activation])

    return (
        <AdaptiveDialog
            open={open}
            onOpenChange={next => { if (!next) setValue(false) }}
            title={props.title as string}
            width={widths[props.size as keyof typeof widths] ?? widths.md}
            returnFocusRef={opener}
            showMobileClose
            body={<div className="openui-block openui-adaptive-dialog-body">{renderNode(props.children)}</div>}
        />
    )
}

export const openuiModal = { ...openuiLibrary.components.Modal, component: OpenUIModal }
