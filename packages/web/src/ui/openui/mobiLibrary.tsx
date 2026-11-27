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
 * OpenUI Button 复用 Mobi 基础件，保留上游的表单校验、流式禁用和动作通道。
 * react-lang 的 ActionEvent 不携带操作身份，故在触发动作前同步写入 statementId，
 * 由 renderer 的 onAction 取走，回查 bindingParser 绑定的操作状态变量。
 */

import type { ActionPlan, ComponentRenderProps, Library } from '@openuidev/react-lang'
import { ACTION_STEPS, useFormName, useFormValidation, useIsStreaming, useTriggerAction } from '@openuidev/react-lang'
import { openuiLibrary } from '@openuidev/react-ui'
import { openuiFunctions } from '@mobi/shared'
import { Button, type ButtonSize, type ButtonVariant } from '@/ui/base/interactive/button/Button'
import { chartComponent } from './chartComponent'
import { openuiContentAdapters } from './contentAdapters'
import { openuiFormControl } from './formFields'
import { htmlViewComponent } from './htmlViewComponent'
import { mapComponent } from './mapComponent'
import { openuiModal } from './modal'
import { openuiMultiChoiceFields } from './multiChoiceFields'
import { openuiSelectionFields } from './selectionFields'
import { svgComponents } from './svgComponents'
import { openuiTextFields } from './textFields'

/** 点击 registry 的 globalThis 槽位：Symbol.for 键跨模块实例共享。vite dev
 *  re-optimize 会产生同一模块的两个实例（E2E 2026-10-11 实锤：写读落不同实例，
 *  刷新后首次点击身份 miss），模块级变量各持一份必断 */
const CLICKED_ID_KEY = Symbol.for('mobi.openui.clickedActionStatementId')

type RegistryHost = Record<symbol, string | null>

/** 写入点击身份（Button capture 同步帧调用） */
function writeClickedStatementId(id: string | null): void {
    ;(globalThis as RegistryHost)[CLICKED_ID_KEY] = id
}

/** 测试跨实例写入用（与组件 capture 写同一位）；产品代码勿用 */
export function writeClickedStatementIdForTest(id: string | null): void {
    writeClickedStatementId(id)
}

/** renderer onAction 入口取走点击身份（取后即清——陈旧身份不得跨事件存活） */
export function takeClickedActionStatementId(): string | null {
    const host = globalThis as RegistryHost
    const id = host[CLICKED_ID_KEY] ?? null
    host[CLICKED_ID_KEY] = null
    return id
}

const originalButton = openuiLibrary.components.Button

const buttonVariants: Record<string, ButtonVariant> = { primary: 'primary', secondary: 'secondary', tertiary: 'ghost', ghost: 'ghost' }
// Mobi 的紧凑按钮只有一个档位；历史 extra-small 签名仍接受，不新增更小的命中区域。
const buttonSizes: Record<string, ButtonSize> = { 'extra-small': 'sm', small: 'sm', medium: 'md', large: 'lg' }

function OpenUIButton({ props, statementId }: ComponentRenderProps) {
    const triggerAction = useTriggerAction()
    const formName = useFormName()
    const streaming = useIsStreaming()
    const formValidation = useFormValidation()
    const label = props.label as string
    const variant = (props.variant as string | undefined) || 'primary'
    const action = props.action as ActionPlan | undefined

    return (
        <Button
            className="openui-mobi-control"
            labelOverflow="wrap"
            type="button"
            variant={buttonVariants[variant] ?? 'primary'}
            size={buttonSizes[props.size as string] ?? 'md'}
            danger={props.type === 'destructive'}
            disabled={streaming}
            onClick={() => {
                // 保留上游语义：只在主操作提交、变更或自定义动作时校验；纯本地 Set 可直接执行。
                if (formValidation && variant === 'primary') {
                    const needsValidation = action?.steps?.some(step =>
                        step.type === ACTION_STEPS.ToAssistant || step.type === 'custom_action' ||
                        (step.type === ACTION_STEPS.Run && step.refType === 'mutation'),
                    ) ?? true
                    if (needsValidation && !formValidation.validateForm()) return
                }
                writeClickedStatementId(statementId ?? null)
                try {
                    triggerAction(label, formName, action)
                } finally {
                    // Set 等纯本地动作没有 onAction 消费者，不让该点击身份串到后续事件。
                    writeClickedStatementId(null)
                }
            }}
        >
            {label}
        </Button>
    )
}

const mobiButton = { ...originalButton, component: OpenUIButton }

/** mobi 视角组件库：高频交互件复用 Mobi 基础组件，未迁移组件透传；
 *  @函数目录（shared 单源，59 个）与自定义组件（票 03：Chart / Svg 图元 / HtmlView，
 *  签名同为 shared 单源）与组件同一挂载点——浏览器本地求值/绘制。
 *
 *  必须走 extend 派生：createLibrary 的 toJSONSchema/prompt 闭包捕获创建时的
 *  records，`{...openuiLibrary, functions}` 这种浅拷贝改不到闭包，函数在运行时
 *  仍报 Unknown function（票 02 E2E 实锤）。 */
export const mobiLibrary: Library = openuiLibrary.extend!({
    components: {
        override: [mobiButton, openuiModal, openuiFormControl, ...openuiTextFields, ...openuiSelectionFields, ...openuiMultiChoiceFields, ...openuiContentAdapters],
        add: [chartComponent, mapComponent, ...svgComponents, htmlViewComponent],
    },
    functions: { add: openuiFunctions },
})
