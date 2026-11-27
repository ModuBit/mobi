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

import { useId, type KeyboardEvent, type ReactNode } from 'react'
import { useFormName, useGetFieldValue, useIsStreaming, useSetDefaultValue, useSetFieldValue, useStateField, type ComponentRenderProps } from '@openuidev/react-lang'
import { openuiLibrary } from '@openuidev/react-ui'
import { Button } from '@/ui/base/interactive/button/Button'
import { FieldMessage } from '@/ui/base/interactive/fieldMessageShared'
import { Checkbox } from '@/ui/shadcn/checkbox/checkbox'
import { Switch } from '@/ui/shadcn/switch/switch'
import { useOpenUIChoiceField, useOpenUIFieldValidation } from './formFields'
import styles from './multiChoiceFields.module.css'

function itemProps<T>(items: unknown): T[] {
    return ((items ?? []) as Array<{ props: T } | null>).flatMap(item => item?.props ? [item.props] : [])
}

interface ToggleItem {
    name: string
    label?: string
    description?: string
    defaultChecked?: boolean
}

/** 快照或 $ 绑定里的 false 是明确选择；只有缺字段才退回该项默认值。 */
function checkedByName(items: ToggleItem[], value: unknown) {
    const stored = value as Record<string, unknown> | null | undefined
    return Object.fromEntries(items.map(item => {
        const candidate = stored && Object.hasOwn(stored, item.name) ? stored[item.name] : undefined
        return [item.name, typeof candidate === 'boolean' ? candidate : item.defaultChecked ?? false]
    }))
}

function SwitchRow({ item, checked, disabled, onChange }: { item: ToggleItem; checked: boolean; disabled: boolean; onChange: (next: boolean) => void }) {
    const id = useId()
    return <div className={styles.switchRow}>
        <div className={styles.switchCopy}>
            {item.label && <label htmlFor={id}>{item.label}</label>}
            {item.description && <span id={`${id}-description`}>{item.description}</span>}
        </div>
        <Switch id={id} aria-label={item.label ? undefined : item.name} aria-describedby={item.description ? `${id}-description` : undefined}
            checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </div>
}

function OpenUISwitchGroup({ props }: ComponentRenderProps) {
    const { name, value, setValue } = useStateField(props.name as string, props.value)
    const disabled = useIsStreaming()
    const items = itemProps<ToggleItem>(props.items)
    if (!items.length) return null
    const checked = checkedByName(items, value)
    return <div role="group" aria-label={name} className={`openui-mobi-control ${styles.switchGroup}`} data-surface={props.variant ?? 'clear'}>
        {items.map((item, index) => <SwitchRow key={`${item.name}:${index}`} item={item} checked={checked[item.name]!} disabled={disabled}
            onChange={next => setValue({ ...checked, [item.name]: next })} />)}
    </div>
}

interface GroupFieldProps {
    name: string
    label?: string
    description?: string
    error?: string
    required: boolean
    disabled: boolean
    multiple?: boolean
    children: ReactNode
}

function moveChipFocus(event: KeyboardEvent<HTMLDivElement>) {
    const { key, target, currentTarget } = event
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key)) return
    const options = Array.from(currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]:enabled'))
    const index = options.findIndex(option => option === target)
    if (index < 0) return
    const rtl = getComputedStyle(currentTarget).direction === 'rtl'
    const forward = key === 'ArrowDown' || key === (rtl ? 'ArrowLeft' : 'ArrowRight')
    const next = key === 'Home' ? 0 : key === 'End' ? options.length - 1 : index + (forward ? 1 : -1)
    event.preventDefault()
    options[next]?.focus()
}

function GroupField({ name, label, description, error, required, disabled, multiple, children }: GroupFieldProps) {
    const id = useId()
    const message = error ?? description
    const isListbox = multiple !== undefined
    return <div className={`openui-mobi-control ${styles.field}`}>
        {label && <div id={`${id}-label`} className={styles.label}>{label}{required && <span aria-hidden="true"> *</span>}</div>}
        <div role={isListbox ? 'listbox' : 'group'} aria-label={label ? undefined : name} aria-labelledby={label ? `${id}-label` : undefined}
            aria-describedby={message ? `${id}-message` : undefined} aria-invalid={error ? true : undefined} aria-disabled={disabled || undefined}
            aria-multiselectable={multiple} aria-required={isListbox && required ? true : undefined}
            onKeyDown={isListbox ? moveChipFocus : undefined} className={isListbox ? styles.chips : styles.checks}>
            {children}
        </div>
        <FieldMessage id={`${id}-message`} text={message} className={styles.message} alert={!!error} />
    </div>
}

function OpenUICheckBoxGroup({ props }: ComponentRenderProps) {
    const items = itemProps<ToggleItem>(props.items)
    const defaultValue = items.some(item => item.defaultChecked) ? checkedByName(items, undefined) : undefined
    const { value, setValue, validate, ...field } = useOpenUIChoiceField(props, 'CheckBoxGroup', defaultValue)
    if (!items.length && !field.label) return null
    const checked = checkedByName(items, value)
    return <GroupField {...field}>
        {items.map((item, index) => <Checkbox key={`${item.name}:${index}`} label={item.label} aria-label={item.label ? undefined : item.name}
            description={item.description} checked={checked[item.name]} disabled={field.disabled} onCheckedChange={next => {
                const aggregate = { ...checked, [item.name]: next === true }
                setValue(aggregate)
                validate(aggregate)
            }} />)}
    </GroupField>
}

interface ChipItem {
    value: string
    label: string
    icon?: unknown
    disabled?: boolean
}

// 历史快照允许字符串或数组；写入仍按模式保存字符串或数组。
function chipValues(value: unknown, multiple: boolean): string[] | undefined {
    if (Array.isArray(value)) {
        if (!multiple) return value[0] && typeof value[0] === 'string' ? [value[0]] : []
        return value.filter((item): item is string => typeof item === 'string')
    }
    if (typeof value === 'string') return value ? [value] : []
    return undefined
}

function OpenUIChips({ props, renderNode }: ComponentRenderProps) {
    const name = props.name as string
    const formName = useFormName()
    const get = useGetFieldValue()
    const set = useSetFieldValue()
    const multiple = props.type !== 'single'
    const stored = get(formName, name)
    const defaults = chipValues(props.defaultValue, multiple)
    const selected = chipValues(stored, multiple) ?? defaults ?? []
    const defaultValue = multiple ? defaults : defaults?.[0]
    const validationValue = (items: string[]) => multiple && items.length ? items : items[0]
    const field = useOpenUIFieldValidation(name, props.rules, validationValue(selected))
    useSetDefaultValue({ formName, componentType: 'Chips', name, existingValue: stored, defaultValue })

    const toggle = (value: string) => {
        const next = selected.includes(value) ? selected.filter(item => item !== value) : multiple ? [...selected, value] : [value]
        // 单选清空用空字符串；undefined 会被运行时视为尚未初始化，再补一次默认项。
        set(formName, 'Chips', name, multiple ? next : (next[0] ?? ''), true)
        field.validate(validationValue(next))
    }

    return <GroupField {...field} name={name} multiple={multiple}>
        {itemProps<ChipItem>(props.items).filter(item => item.value).map(item => {
            const on = selected.includes(item.value)
            return <Button key={item.value} role="option" aria-selected={on} type="button" size="sm" variant={on ? 'primary' : 'secondary'}
                labelOverflow="truncate" className={styles.chip} disabled={field.disabled || item.disabled} onClick={() => toggle(item.value)}>
                {item.icon ? <span aria-hidden="true">{renderNode(item.icon)}</span> : null}{item.label}
            </Button>
        })}
    </GroupField>
}

export const openuiMultiChoiceFields = [
    { ...openuiLibrary.components.SwitchGroup, component: OpenUISwitchGroup },
    { ...openuiLibrary.components.CheckBoxGroup, component: OpenUICheckBoxGroup },
    { ...openuiLibrary.components.Chips, component: OpenUIChips },
]
