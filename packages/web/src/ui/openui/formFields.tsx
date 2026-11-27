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

import { createContext, useContext, useEffect, useMemo } from 'react'
import { parseStructuredRules, useFormValidation, useIsStreaming, useStateField, type ComponentRenderProps } from '@openuidev/react-lang'
import { openuiLibrary } from '@openuidev/react-ui'

interface FieldLabel {
    label: string
    hint?: string
}

const FieldLabelContext = createContext<FieldLabel | null>(null)
const originalFormControl = openuiLibrary.components.FormControl
const nativeFields = new Set(['Input', 'TextArea', 'Select', 'RadioGroup', 'CheckBoxGroup', 'Chips'])

function OpenUIFormControl(ctx: ComponentRenderProps) {
    const { props, renderNode } = ctx
    const input = props.input as { type?: string; typeName?: string } | undefined
    if (input?.type !== 'element' || !input.typeName || !nativeFields.has(input.typeName)) {
        const Original = originalFormControl.component as typeof OpenUIFormControl
        return <Original {...ctx} />
    }
    // 状态字段名仅在表单作用域有效；DOM 标签与描述关联由各原生控件生成独立 ID。
    return (
        <FieldLabelContext.Provider value={{ label: props.label as string, hint: props.hint as string | undefined }}>
            {renderNode(props.input)}
        </FieldLabelContext.Provider>
    )
}

export const openuiFormControl = { ...originalFormControl, component: OpenUIFormControl }

/** react-lang 持有状态与校验；各适配器只决定何时触发校验及如何呈现。 */
export function useOpenUIFieldValidation(name: string, rawRules: unknown, value: unknown) {
    const chrome = useContext(FieldLabelContext)
    const validation = useFormValidation()
    const streaming = useIsStreaming()
    const rules = useMemo(() => parseStructuredRules(rawRules), [rawRules])
    const hasRules = rules.length > 0
    const error = validation?.errors[name]

    useEffect(() => {
        if (streaming || !hasRules || !validation) return
        validation.registerField(name, rules, () => value)
        return () => validation.unregisterField(name)
    }, [streaming, validation, name, value, rules, hasRules])

    return {
        disabled: streaming,
        label: chrome?.label,
        description: error ? undefined : chrome?.hint,
        error,
        required: (rawRules as { required?: boolean } | undefined)?.required === true,
        clearError: () => { if (hasRules) validation?.clearFieldError(name) },
        validate: (next: unknown) => { if (hasRules) validation?.validateField(name, next, rules) },
    }
}

export function useOpenUIField(props: ComponentRenderProps['props']) {
    const field = useStateField(props.name as string, props.value)
    return { ...field, ...useOpenUIFieldValidation(field.name, props.rules, field.value) }
}
