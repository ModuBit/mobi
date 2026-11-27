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

import { useEffect, useRef, useState } from 'react'
import { Code } from 'lucide-react'
import { useUiStore } from '@/core/data/stores/uiStore'
import { TextBlock } from '@/features/chat/blocks/TextBlock'
import { SettingGroupCard } from '@/features/settings/blocks/SettingGroupCard'
import { AppImage } from '@/ui/base/display/AppImage'
import { AdaptiveDialog } from '@/ui/base/interactive/adaptiveDialog/AdaptiveDialog'
import { Button } from '@/ui/base/interactive/button/Button'
import { Input, TextArea } from '@/ui/base/interactive/input/Input'
import { Select } from '@/ui/base/interactive/select/Select'
import { TabStrip, TabStripList, TabStripPanel, TabStripTab } from '@/ui/base/interactive/tabStrip'
import AutoDetectCodeBlock from '@/ui/base/markdown/AutoDetectCodeBlock'
import { Markdown } from '@/ui/base/markdown/Markdown'
import { Checkbox } from '@/ui/shadcn/checkbox/checkbox'
import { RadioCards } from '@/ui/shadcn/radio-cards/radio-cards'
import { Switch } from '@/ui/shadcn/switch/switch'
import { OpenUIAnchorProvider, UiSendProvider, type UiSendMessage } from '@/ui/openui/actionContext'
import { actionStateKey } from '@/ui/openui/actionState'
import { useOpenUIActionStore } from '@/ui/openui/actionStore'
import { galleryCode, galleryDocument, galleryImage, galleryTabs, openuiGalleryExamples, openuiGalleryNonVisual, reviewBody, reviewNote, reviewTitle } from './openuiGalleryExamples'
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
    const [approval, setApproval] = useState('manual')
    return (
        <div className={styles.nativeFields}>
            <Input label="名称" placeholder="例如：默认设置" description="这是必填项" aria-required />
            <TextArea label="说明" placeholder="写下变更原因" rows={3} />
            <Select label="范围" placeholder="选择范围" options={[
                { value: 'session', label: '会话' }, { value: 'workspace', label: '工作区' },
            ]} />
            <div className={styles.nativeRadio}>
                <div id="gallery-native-approval">审批</div>
                <RadioCards layout="list" aria-labelledby="gallery-native-approval" value={approval} onValueChange={setApproval} options={[
                    { value: 'manual', label: '手动', description: '每次询问' },
                    { value: 'auto', label: '自动', description: '按现有策略' },
                ]} />
            </div>
            <p className={styles.note}>对照 OpenUI 的前四个字段。日期、滑杆和选项卡片仍展示当前实现。</p>
        </div>
    )
}

function NativeMultiChoiceSpecimens() {
    const [topics, setTopics] = useState(['ui'])
    return <div className={`${styles.nativeFields} ${styles.nativeMultiChoice}`}>
        <SettingGroupCard>
            <div className={styles.nativeSwitches}>
                <div className={styles.nativeSwitchRow}>
                    <div><label htmlFor="gallery-done">完成提醒</label><span>仅在后台时提醒</span></div>
                    <Switch id="gallery-done" defaultChecked />
                </div>
                <div className={styles.nativeSwitchRow}>
                    <div><label htmlFor="gallery-digest">每日摘要</label><span>汇总当天活动</span></div>
                    <Switch id="gallery-digest" />
                </div>
            </div>
        </SettingGroupCard>
        <div className={styles.nativeRadio}>
            <div>提醒渠道</div>
            <div className={styles.nativeChecks}>
                <Checkbox defaultChecked label="桌面" description="浏览器内提醒" />
                <Checkbox label="移动端" description="在手机上接收提醒" />
            </div>
            <p className={styles.note}>可同时选择多个渠道</p>
        </div>
        <div className={styles.nativeRadio}>
            <div>关注主题</div>
            <div className={styles.actions}>
                {(['ui', 'api', 'runtime'] as const).map(topic => {
                    const selected = topics.includes(topic)
                    return <Button className={styles.nativeChip} key={topic} size="sm" variant={selected ? 'primary' : 'secondary'}
                        aria-pressed={selected} disabled={topic === 'runtime'} onClick={() => setTopics(old => selected ? old.filter(item => item !== topic) : [...old, topic])}>
                        {topic === 'api' ? <Code size={14} aria-hidden="true" /> : null}
                        {{ ui: '界面', api: '接口', runtime: '运行时' }[topic]}
                    </Button>
                })}
            </div>
            <p className={styles.note}>至少选一个主题</p>
        </div>
    </div>
}

function NativeContentSpecimens() {
    const [active, setActive] = useState(galleryTabs[galleryTabs.length - 1])
    return <div className={`${styles.nativeFields} ${styles.nativeContent}`}>
        <TabStrip value={active} onValueChange={setActive}>
            <TabStripList ariaLabel="原生页签" wrapNavigation overflowLabels={{ left: '向左滚动页签', right: '向右滚动页签' }}>
                {galleryTabs.map(label => <TabStripTab key={label} value={label}>{label}</TabStripTab>)}
            </TabStripList>
            {galleryTabs.map(label => <TabStripPanel key={label} value={label} style={{ paddingBlockStart: 'var(--space-2)' }}>正在查看：{label}。</TabStripPanel>)}
        </TabStrip>
        <div className={styles.chatProse}><Markdown content={galleryDocument} /></div>
        <AutoDetectCodeBlock code={galleryCode} explicitLang="typescript" />
        <AppImage src={galleryImage} alt="山形插图" preview={false} width="100%" style={{ aspectRatio: '3 / 2', objectFit: 'cover' }} />
    </div>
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
    const pendingKey = receipt?.key
    useEffect(() => () => {
        // 回执被替换、切换样例或离开检阅台时，未结算的模拟动作仍应可重试。
        const store = useOpenUIActionStore.getState()
        if (pendingKey && store.phases.get(pendingKey) === 'running') store.setPhase(pendingKey, 'failed')
    }, [pendingKey])

    const onPreviewAction: UiSendMessage = (text, { anchor, stateVar }) => {
        const key = anchor !== undefined ? actionStateKey(anchor, stateVar ?? null) : undefined
        // 普通动作没有模拟终态：生成本地回执即完成，立即释放块级去重。
        if (key !== undefined && !stateVar) useOpenUIActionStore.getState().setPhase(key, 'idle')
        setReceipt({ text, key: stateVar ? key : undefined })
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
                    const compare = example.id === 'specimens' || example.id === 'forms' || example.id === 'multi-choice' || example.id === 'navigation' || example.id === 'content-adapters'
                    return (
                        <TabStripPanel key={example.id} value={example.id}>
                            <div className={compare ? styles.comparison : styles.specimen}>
                                {compare && (
                                    <section className={styles.lane} aria-label="Mobi 原生对照">
                                        <h2>01 / Mobi 原生对照</h2>
                                        {example.id === 'specimens' && <NativeSpecimens onAction={text => setReceipt({ text })} />}
                                        {example.id === 'forms' && <NativeFormSpecimens />}
                                        {example.id === 'multi-choice' && <NativeMultiChoiceSpecimens />}
                                        {example.id === 'navigation' && <NativeDialogSpecimen />}
                                        {example.id === 'content-adapters' && <NativeContentSpecimens />}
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
