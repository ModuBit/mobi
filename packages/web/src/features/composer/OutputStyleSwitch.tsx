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
 * output style 切换器（ChatComposer 参数区，权限模式切换器旁）。
 *
 * 切换语义是 /clear（清空上下文），故运行中 / clear 进行中 / 提交 pending 均禁用；
 * 选中后先弹确认框说明清空后果，确认才调 mutation（CLI 重启后当前值经
 * runtimeState.outputStyle keep-alive 回流刷新，≤2s）。
 */

import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { isBuiltinOutputStyle } from '@mobi/shared'
import { useSwitchOutputStyle } from '@/core/data/hooks/mutations/useSwitchOutputStyle'
import { Button } from '@/ui/base/interactive/button/Button'
import { AdaptiveDialog } from '@/ui/base/interactive/adaptiveDialog/AdaptiveDialog'
import { buildOutputStyleSelectOptions, OutputStyleSelect } from './outputStyleOption'

export interface OutputStyleSwitchProps {
    sessionId: string
    /** 当前 output style（runtimeState.outputStyle keep-alive 为权威，sdkMetadata 仅老会话兜底；undefined → default） */
    outputStyle?: string | null
    /** init 上报的可选 style 名（session.metadata.sdkMetadata.availableOutputStyles）；非内置名追加为下拉项，用户切到内置后可切回自定义 */
    availableStyles?: string[]
    /** 会话运行中：禁用切换（/clear 语义不可在运行中清空上下文） */
    running?: boolean
    /** /clear 进行中：禁用切换（同属清空上下文链路，避免并发冲突） */
    clearInProgress?: boolean
    /** 其余禁用原因（会话失活 / 本地模式覆盖等，调用方控件级禁用透传） */
    disabled?: boolean
    showChevron?: boolean
    onConfirmationOpenChange?: (open: boolean) => void
}

export function OutputStyleSwitch({
    sessionId,
    outputStyle,
    availableStyles,
    running = false,
    clearInProgress = false,
    disabled = false,
    showChevron,
    onConfirmationOpenChange,
}: OutputStyleSwitchProps) {
    const { t } = useTranslation()
    const outputStyleMutation = useSwitchOutputStyle()
    // 基础内置五项 + 追加 init 上报的非内置名（内置名已在基础列表，天然去重）
    const outputStyleOptions = useMemo(
        () => [
            ...buildOutputStyleSelectOptions(),
            ...(availableStyles ?? [])
                .filter((name) => !isBuiltinOutputStyle(name))
                .map((name) => ({ value: name, label: name })),
        ],
        [availableStyles],
    )

    const currentOutputStyle = outputStyle ?? 'default'
    const switchDisabled = running || clearInProgress || disabled || outputStyleMutation.isPending

    // 确认框走自管自适应壳（PC 居中 Dialog / 移动端底部 sheet），确认才真正切换
    const [pendingStyle, setPendingStyle] = useState<{ value: string; label: string } | null>(null)
    const changePendingStyle = (next: typeof pendingStyle) => {
        setPendingStyle(next)
        onConfirmationOpenChange?.(next !== null)
    }
    const handleOutputStyleChange = (style: unknown) => {
        const value = String(style)
        const label = outputStyleOptions.find((o) => o.value === value)?.label ?? value
        changePendingStyle({ value, label })
    }

    // title 直传壳层（CompactHoverSelect 的 wrapper span）：这里不再包 inline 级 span——
    // inline 盒按基线参与行盒排版，descender 空隙会把行撑高、pill 相对同行控件偏移
    return (
        <>
            <OutputStyleSelect
                value={currentOutputStyle}
                options={outputStyleOptions}
                disabled={switchDisabled}
                loading={outputStyleMutation.isPending}
                onChange={handleOutputStyleChange}
                iconOnly
                showChevron={showChevron}
                title={running ? t('composer.outputStyleRunningDisabled') : t('composer.outputStyle')}
            />
            <AdaptiveDialog
                open={pendingStyle !== null}
                onOpenChange={(next) => { if (!next) changePendingStyle(null) }}
                title={t('composer.outputStyleSwitchTitle')}
                width={400}
                body={(
                    <p style={{ margin: 0 }}>
                        {t('composer.outputStyleSwitchConfirm', { label: pendingStyle?.label ?? '' })}
                    </p>
                )}
                footer={(
                    <>
                        <Button variant="secondary" onClick={() => changePendingStyle(null)}>
                            {t('common.cancel')}
                        </Button>
                        <Button
                            variant="primary"
                            onClick={() => {
                                const next = pendingStyle
                                changePendingStyle(null)
                                if (next) outputStyleMutation.mutate({ sessionId, style: next.value })
                            }}
                        >
                            {t('common.confirm')}
                        </Button>
                    </>
                )}
            />
        </>
    )
}
