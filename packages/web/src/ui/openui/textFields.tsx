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
import { Input, TextArea } from '@/ui/base/interactive/input/Input'

interface TextFieldLabel {
    label: string
    hint?: string
}
const TextFieldLabelContext = createContext<TextFieldLabel | null>(null)
const originalFormControl = openuiLibrary.components.FormControl

function OpenUIFormControl(ctx: ComponentRenderProps) {
    const { props, renderNode } = ctx
    const input = props.input as { type?: string; typeName?: string } | undefined
    if (input?.type !== 'element' || (input.typeName !== 'Input' && input.typeName !== 'TextArea')) {
        const Original = originalFormControl.component as typeof OpenUIFormControl
        return <Original {...ctx} />
    }
    // 文字控件自己生成 DOM id，避免把同名表单字段当作全页面唯一的 id。
    return (
        <TextFieldLabelContext.Provider value={{ label: props.label as string, hint: props.hint as string | undefined }}>
            {renderNode(props.input)}
        </TextFieldLabelContext.Provider>
    )
}

function useTextFieldProps(props: ComponentRenderProps['props']) {
    const label = useContext(TextFieldLabelContext)
    const validation = useFormValidation()
    const streaming = useIsStreaming()
    const field = useStateField(props.name as string, props.value)
    const { name, value, setValue } = field
    const rules = useMemo(() => parseStructuredRules(props.rules), [props.rules])
    const hasRules = rules.length > 0
    const error = validation?.errors[name]

    useEffect(() => {
        if (streaming || !hasRules || !validation) return
        validation.registerField(name, rules, () => value)
        return () => validation.unregisterField(name)
    }, [streaming, validation, name, value, rules, hasRules])

    return {
        className: 'openui-mobi-control',
        label: label?.label,
        description: error ? undefined : label?.hint,
        error,
        'aria-required': (props.rules as { required?: boolean } | undefined)?.required || undefined,
        name,
        value: value == null ? '' : String(value),
        placeholder: (props.placeholder as string | undefined) ?? '',
        disabled: streaming,
        onFocus: () => validation?.clearFieldError(name),
        onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
            setValue(event.currentTarget.value)
            if (hasRules) validation?.clearFieldError(name)
        },
        onBlur: (event: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
            if (hasRules) validation?.validateField(name, event.currentTarget.value, rules)
        },
    }
}

function OpenUIInput({ props }: ComponentRenderProps) {
    const field = useTextFieldProps(props)
    return <Input {...field} type={(props.type as string | undefined) || 'text'} />
}

function OpenUITextArea({ props }: ComponentRenderProps) {
    const field = useTextFieldProps(props)
    return <TextArea {...field} rows={(props.rows as number | undefined) || 3} />
}

export const openuiTextFields = [
    { ...originalFormControl, component: OpenUIFormControl },
    { ...openuiLibrary.components.Input, component: OpenUIInput },
    { ...openuiLibrary.components.TextArea, component: OpenUITextArea },
]
