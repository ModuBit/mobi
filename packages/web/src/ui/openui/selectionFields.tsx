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

import { useId } from 'react'
import type { ComponentRenderProps } from '@openuidev/react-lang'
import { openuiLibrary } from '@openuidev/react-ui'
import { FieldMessage } from '@/ui/base/interactive/fieldMessageShared'
import { Select } from '@/ui/base/interactive/select/Select'
import { RadioCards } from '@/ui/shadcn/radio-cards/radio-cards'
import { useOpenUIChoiceField, useOpenUIField } from './formFields'

interface ChoiceItem {
    props: { value: string; label: string; description?: string }
}

function choiceItems(items: unknown): ChoiceItem['props'][] {
    return ((items ?? []) as Array<ChoiceItem | null>).flatMap(item => item?.props ? [item.props] : [])
}

function OpenUISelect({ props }: ComponentRenderProps) {
    const { name, value, setValue, disabled, label, description, error, required, validate } = useOpenUIField(props)
    const options = choiceItems(props.items).filter(item => item.value).map(({ value, label }) => ({ value, label: label || value }))
    return <Select
        className="openui-mobi-control"
        label={label}
        ariaLabel={label ? undefined : name}
        description={description}
        error={error}
        required={required}
        name={name}
        placeholder={(props.placeholder as string | undefined) || undefined}
        size={props.size === 'small' ? 'sm' : props.size === 'large' ? 'lg' : 'md'}
        value={typeof value === 'string' ? value : ''}
        options={options}
        disabled={disabled}
        onValueChange={next => { setValue(next); validate(next) }}
    />
}

function OpenUIRadioGroup({ props }: ComponentRenderProps) {
    const id = useId()
    const options = choiceItems(props.items)
    const defaultValue = options.find(item => item.value === props.defaultValue)?.value
    const { name, value, setValue, disabled, label, description, error, required, validate } = useOpenUIChoiceField(props, 'RadioGroup', defaultValue)
    const selected = typeof value === 'string' ? value : null
    const message = error ?? description
    if (!options.length && !label) return null
    return (
        <div className="openui-mobi-control openui-radio-field">
            {label && <div id={`${id}-label`} className="openui-radio-field-label">{label}{required && <span aria-hidden="true"> *</span>}</div>}
            {!!options.length && <RadioCards
                layout="list"
                aria-labelledby={label ? `${id}-label` : undefined}
                aria-label={label ? undefined : name}
                aria-describedby={message ? `${id}-message` : undefined}
                aria-invalid={error ? true : undefined}
                required={required}
                options={options}
                value={selected}
                disabled={disabled}
                onValueChange={next => { setValue(next); validate(next) }}
            />}
            <FieldMessage id={`${id}-message`} text={message} className="openui-radio-field-message" alert={!!error} />
        </div>
    )
}

export const openuiSelectionFields = [
    { ...openuiLibrary.components.Select, component: OpenUISelect },
    { ...openuiLibrary.components.RadioGroup, component: OpenUIRadioGroup },
]
