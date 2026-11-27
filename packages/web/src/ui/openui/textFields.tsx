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

import type { ComponentRenderProps } from '@openuidev/react-lang'
import { openuiLibrary } from '@openuidev/react-ui'
import { Input, TextArea } from '@/ui/base/interactive/input/Input'
import { useOpenUIField } from './formFields'

function useTextFieldProps(props: ComponentRenderProps['props']) {
    const field = useOpenUIField(props)
    return {
        className: 'openui-mobi-control',
        label: field.label,
        description: field.description,
        error: field.error,
        'aria-required': field.required || undefined,
        name: field.name,
        value: field.value == null ? '' : String(field.value),
        placeholder: (props.placeholder as string | undefined) ?? '',
        disabled: field.disabled,
        onFocus: field.clearError,
        onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
            field.setValue(event.currentTarget.value)
            field.clearError()
        },
        onBlur: (event: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
            field.validate(event.currentTarget.value)
        },
    }
}

function OpenUIInput({ props }: ComponentRenderProps) {
    const field = useTextFieldProps(props)
    return <Input {...field} type={(props.type as string | undefined) || 'text'} autoComplete="off" />
}

function OpenUITextArea({ props }: ComponentRenderProps) {
    const field = useTextFieldProps(props)
    return <TextArea {...field} rows={(props.rows as number | undefined) || 3} />
}

export const openuiTextFields = [
    { ...openuiLibrary.components.Input, component: OpenUIInput },
    { ...openuiLibrary.components.TextArea, component: OpenUITextArea },
]
