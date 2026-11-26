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

import { useRef, useState } from 'react'
import { useUiStore } from '@/core/data/stores/uiStore'
import { TextBlock } from '@/features/chat/blocks/TextBlock'
import { SettingGroupCard } from '@/features/settings/blocks/SettingGroupCard'
import { AdaptiveDialog } from '@/ui/base/interactive/adaptiveDialog/AdaptiveDialog'
import { Button } from '@/ui/base/interactive/button/Button'
import { Input, TextArea } from '@/ui/base/interactive/input/Input'
import { TabStrip, TabStripList, TabStripPanel, TabStripTab } from '@/ui/base/interactive/tabStrip'
import { OpenUIAnchorProvider, UiSendProvider, type UiSendMessage } from '@/ui/openui/actionContext'
import { actionStateKey } from '@/ui/openui/actionState'
import { useOpenUIActionStore } from '@/ui/openui/actionStore'
import { openuiGalleryExamples, openuiGalleryNonVisual, reviewBody, reviewNote, reviewTitle } from './openuiGalleryExamples'
import styles from './openuiGallery.module.css'

function NativeSpecimens({ onAction }: { onAction: (label: string) => void }) {
    return (
        <>
            <div className={styles.chatProse}>
                <TextBlock text={`### ${reviewTitle}\n\n${reviewBody}`} />
                <span className={styles.note}>{reviewNote}</span>
            </div>
            <SettingGroupCard>
                <div className={styles.referenceCard} data-gallery-card="mobi">
                    <div className={styles.cardHeading}>
                        <strong>{reviewTitle}</strong>
                        <span className={styles.note}>{reviewNote}</span>
                    </div>
                    <TextBlock text={reviewBody} />
                </div>
            </SettingGroupCard>
            <div className={styles.actions}>
                <Button onClick={() => onAction('保存配置')}>保存</Button>
                <Button variant="secondary" onClick={() => onAction('预览配置')}>预览</Button>
                <Button variant="ghost">取消</Button>
                <Button variant="secondary" danger>移除</Button>
            </div>
        </>
    )
}

function NativeFormSpecimens() {
    return (
        <div className={styles.nativeFields}>
            <Input label="名称" placeholder="例如：默认设置" description="这是必填项" aria-required />
            <TextArea label="说明" placeholder="写下变更原因" rows={3} />
            <p className={styles.note}>对照 OpenUI 的前两个字段。其他选择控件仍展示当前实现。</p>
        </div>
    )
}

function NativeDialogSpecimen() {
    const [open, setOpen] = useState(false)
    const trigger = useRef<HTMLButtonElement>(null)
    return (
        <>
            <div className={styles.actions}>
                <Button ref={trigger} onClick={() => setOpen(true)}>打开确认面板</Button>
            </div>
            <AdaptiveDialog
                title="保存配置" open={open} onOpenChange={setOpen} returnFocusRef={trigger} showMobileClose
                body={<div className={styles.nativeFields}>
                    <TextBlock text="关闭后应能继续操作原页面。" />
                    <div className={styles.actions}><Button variant="secondary" onClick={() => setOpen(false)}>返回</Button></div>
                </div>}
            />
        </>
    )
}

export default function OpenUIGallery() {
    const [active, setActive] = useState<string>('specimens')
    const [receipt, setReceipt] = useState<{ text: string; key?: string } | null>(null)
    const theme = useUiStore(state => state.theme)
    const setTheme = useUiStore(state => state.setTheme)
    const onPreviewAction: UiSendMessage = (text, options) => {
        setReceipt({
            text,
            key: options?.anchor && options.stateVar ? actionStateKey(options.anchor, options.stateVar) : undefined,
        })
    }
    const settle = (phase: 'done' | 'failed') => {
        if (!receipt?.key) return
        useOpenUIActionStore.getState().setPhase(receipt.key, phase)
        setReceipt({ text: receipt.text })
    }
    return (
        <section className={styles.page} aria-label="OpenUI 组件检阅台">
            <header className={styles.masthead}>
                <div>
                    <p className={styles.eyebrow}>MOBI / 开发检阅台</p>
                    <h1>OpenUI 组件检阅</h1>
                    <p className={styles.note}>用同一份内容比较 Mobi 控件与真实消息渲染。这里的操作只记录在本页，不会发送消息。</p>
                </div>
                <div className={styles.actions} aria-label="检阅主题" role="group">
                    <Button size="sm" variant={theme === 'light' ? 'primary' : 'secondary'} aria-pressed={theme === 'light'} onClick={() => setTheme('light')}>浅色</Button>
                    <Button size="sm" variant={theme === 'dark' ? 'primary' : 'secondary'} aria-pressed={theme === 'dark'} onClick={() => setTheme('dark')}>深色</Button>
                    <Button size="sm" variant={theme === 'system' ? 'primary' : 'secondary'} aria-pressed={theme === 'system'} onClick={() => setTheme('system')}>跟随系统</Button>
                </div>
            </header>
            <TabStrip value={active} onValueChange={id => { setActive(id); setReceipt(null) }}>
                <TabStripList ariaLabel="样例分组">
                    {openuiGalleryExamples.map(example => <TabStripTab key={example.id} value={example.id}>{example.label}</TabStripTab>)}
                </TabStripList>
                {openuiGalleryExamples.map(example => {
                    const source = `\`\`\`openui-lang\n${example.source}\n\`\`\``
                    const compare = example.id === 'specimens' || example.id === 'forms' || example.id === 'navigation'
                    return (
                        <TabStripPanel key={example.id} value={example.id}>
                            <div className={compare ? styles.comparison : styles.specimen}>
                                {compare && (
                                    <section className={styles.lane} aria-label="Mobi 原生对照">
                                        <h2>01 / Mobi 原生对照</h2>
                                        {example.id === 'specimens' && <NativeSpecimens onAction={text => setReceipt({ text })} />}
                                        {example.id === 'forms' && <NativeFormSpecimens />}
                                        {example.id === 'navigation' && <NativeDialogSpecimen />}
                                    </section>
                                )}
                                <section className={styles.lane} aria-label="OpenUI 实际渲染">
                                    <h2>{compare ? '02 / OpenUI 实际渲染' : example.label}</h2>
                                    <UiSendProvider sendMessage={onPreviewAction}>
                                        <OpenUIAnchorProvider anchor={`openui-gallery:${example.id}`}>
                                            <TextBlock text={'before' in example ? `${example.before}\n\n${source}\n\n${example.after}` : source} />
                                        </OpenUIAnchorProvider>
                                    </UiSendProvider>
                                    {example.id === 'data' && <p className={styles.note}><code>Slice</code>：{openuiGalleryNonVisual.Slice}</p>}
                                </section>
                            </div>
                            <details className={styles.source}>
                                <summary>查看 OpenUI 源码</summary>
                                <pre>{example.source}</pre>
                            </details>
                        </TabStripPanel>
                    )
                })}
            </TabStrip>
            {receipt && (
                <section className={styles.receipt} aria-label="操作回执">
                    <p role="status"><strong>本地回执</strong> · {receipt.text}</p>
                    {receipt.key && <div className={styles.actions}>
                        <Button size="sm" onClick={() => settle('done')}>模拟完成</Button>
                        <Button size="sm" variant="secondary" onClick={() => settle('failed')}>模拟失败</Button>
                    </div>}
                </section>
            )}
        </section>
    )
}
