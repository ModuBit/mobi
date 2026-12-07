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
 * skill 详情 sheet（全端统一 BottomSheet，先例 ToolDetailDrawer）：点击列表行展开——
 * 头部卡片（icon + 名 + 启停开关同行、描述随行下，独立分块）/ SKILL.md 正文全量滚动 / 元数据区（有才显示）/
 * 操作区（更新 tracked、卸载 deletable——ConfirmMorph 就地确认，不在 sheet 上叠弹层）。
 * 头部即时渲染行数据（不等人）；正文与扩展元数据由 useSkillDetail 按需请求
 * （sheet 关闭 → name 置 null → 请求停发）。sheet 本体即滚动区，正文不再限高内滚。
 */
import { theme as antTheme } from 'antd'
import { BookOpen, SearchCheck, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styled from '@emotion/styled'
import type { SkillFrontmatterMeta, SkillInfo, SkillUpdateCheckStatus } from '@mobi/shared'
import { isSkillShadowed } from '@mobi/shared'
import type { Translate } from '@/core/config/i18n/translate'
import { BottomSheet } from '@/ui/base/interactive/bottom-sheet/BottomSheet'
import { HEIGHT_PENDING_ATTR } from '@/ui/base/layout/AutoHeightHost'
import { sheetClass } from '@/ui/base/layout/sheetSurface'
import { Markdown } from '@/ui/base/markdown/Markdown'
import { Switch } from '@/ui/shadcn/switch/switch'
import { ConfirmMorph } from '@/ui/base/interactive/confirm-morph/ConfirmMorph'
import { Skeleton } from '@/ui/shadcn/skeleton/skeleton'
import { useSkillDetail } from '@/core/data/hooks/queries/useSkills'
import { usePluginSkillDetail } from '@/core/data/hooks/queries/usePlugins'
import type { PluginSkillRowData } from '../blocks/pluginView'

const { useToken } = antTheme
type Token = ReturnType<typeof useToken>['token']

const Body = styled.div`
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 0 16px 16px;
`

/**
 * 头部卡片：icon + 名 + 启停开关同行、描述随下一行（开关与标题同行，2026-11-16 用户裁定）；
 * 整块做成独立卡片（细描边 + 淡底），与下方 SKILL.md 正文在视觉上分块。
 */
const Head = styled.div<{ $token: Token }>`
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 12px 14px;
    border: 1px solid ${p => p.$token.colorBorderSecondary};
    border-radius: var(--radius-control);
    background: ${p => p.$token.colorFillQuaternary};
`

/** 首行：icon + 名（吃余量）+ 开启开关贴行右端 */
const HeadRow = styled.div<{ $token: Token }>`
    display: flex;
    align-items: center;
    gap: 10px;

    > svg {
        flex-shrink: 0;
        color: ${p => p.$token.colorTextSecondary};
    }
`

const Name = styled.div<{ $token: Token }>`
    font-size: 16px;
    font-weight: 600;
    color: ${p => p.$token.colorText};
    /* 长名不断行挤开关：词中断行兜底（skill 名无空格，anywhere 才生效） */
    overflow-wrap: anywhere;
`

const Desc = styled.div<{ $token: Token }>`
    font-size: 13px;
    color: ${p => p.$token.colorTextSecondary};
    line-height: 1.5;
`

/** 头部卡片内的描述：与首行名字对齐（icon 18 + gap 10） */
const HeadDesc = styled(Desc)<{ $token: Token }>`
    padding-left: 28px;
`

/** 分区小标题 */
const SectionTitle = styled.div<{ $token: Token }>`
    font-size: 12px;
    font-weight: 500;
    color: ${p => p.$token.colorTextTertiary};
`

/** 元数据键值行（左灰右深，整行无值即隐藏） */
const MetaRow = styled.div<{ $token: Token }>`
    display: flex;
    justify-content: space-between;
    gap: 12px;
    font-size: 12px;
    padding: 6px 0;
    border-bottom: 1px solid ${p => p.$token.colorBorderSecondary};

    &:last-child { border-bottom: none; }
`

const MetaKey = styled.span<{ $token: Token }>`
    color: ${p => p.$token.colorTextTertiary};
    flex-shrink: 0;
`

const MetaValue = styled.span<{ $token: Token }>`
    color: ${p => p.$token.colorText};
    text-align: right;
    /* 按词断行（break-all 会把英文断在词中间，whenToUse 长句不可读） */
    word-break: normal;
    overflow-wrap: anywhere;
`

/** 操作区：与正文以 hairline 分隔的操作条（表单 footer 惯例，右对齐、等高 sm 档） */
const Actions = styled.div<{ $token: Token }>`
    display: flex;
    justify-content: flex-end;
    align-items: center;
    gap: 10px;
    padding-top: 12px;
    border-top: 1px solid ${p => p.$token.colorBorderSecondary};
`

/** 元数据行构建：undefined 字段整行不出现（「有才显示」收拢在此一处） */
function metaRows(meta: SkillFrontmatterMeta, t: Translate): { key: string; value: string }[] {
    const rows: { key: string; value: string }[] = []
    if (meta.whenToUse) rows.push({ key: t('settings.skills.detail.whenToUse'), value: meta.whenToUse })
    if (meta.userInvocable === false) rows.push({ key: t('settings.skills.detail.invocation'), value: t('settings.skills.detail.invocationClaudeOnly') })
    if (meta.argumentHint) rows.push({ key: t('settings.skills.detail.argumentHint'), value: meta.argumentHint })
    if (meta.arguments?.length) rows.push({ key: t('settings.skills.detail.arguments'), value: meta.arguments.join(', ') })
    if (meta.paths?.length) rows.push({ key: t('settings.skills.detail.paths'), value: meta.paths.join(', ') })
    if (meta.model) rows.push({ key: t('settings.skills.detail.model'), value: meta.model })
    if (meta.effort) rows.push({ key: t('settings.skills.detail.effort'), value: meta.effort })
    if (meta.fork) {
        rows.push({ key: t('settings.skills.detail.fork'), value: meta.agent ? t('settings.skills.detail.forkAgent', { agent: meta.agent }) : t('settings.skills.detail.forkPlain') })
        // background 只在 fork 语境有意义；显式 false = 等待结果（缺省 true 后台跑，不带值）
        if (meta.background === false) rows.push({ key: t('settings.skills.detail.background'), value: t('settings.skills.detail.backgroundWait') })
    }
    if (meta.license) rows.push({ key: t('settings.skills.detail.license'), value: meta.license })
    if (meta.compatibility) rows.push({ key: t('settings.skills.detail.compatibility'), value: meta.compatibility })
    return rows
}

interface SkillDetailSheetCommon {
    /** 当前视角，与列表/插件详情一致。 */
    scope: string
    open: boolean
    onClose: () => void
}

interface StandaloneSkillDetailSheetProps extends SkillDetailSheetCommon {
    /** 行数据（头部即时显示）。 */
    skill: SkillInfo | null
    pluginSkill?: never
    /** 启停（overrideable 行传入）；未传 = 只读行头部无开关 */
    onToggle?: (enabled: boolean) => void
    toggling?: boolean
    /** 更新（tracked 行传入，与 onCheck 成对）：执行更新动作，返回是否成功（成功后 morph 走 done 态自动回落） */
    onUpdate?: () => Promise<boolean>
    updating?: boolean
    /** 检查更新（tracked 行传入，与 onUpdate 成对）：返回三态 */
    onCheck?: () => Promise<SkillUpdateCheckStatus>
    /** 卸载（deletable 行传入；ConfirmMorph 就地确认后调用，返回 true 关 sheet） */
    onDelete?: () => Promise<boolean>
    deleting?: boolean
}

type PluginSkillDetailSheetProps = SkillDetailSheetCommon & {
    pluginSkill: PluginSkillRowData
    skill?: never
} & Partial<Record<Exclude<keyof StandaloneSkillDetailSheetProps, keyof SkillDetailSheetCommon | 'skill' | 'pluginSkill'>, never>>

type SkillDetailSheetProps = StandaloneSkillDetailSheetProps | PluginSkillDetailSheetProps

export function SkillDetailSheet({ skill, pluginSkill, scope, open, onClose, onToggle, toggling, onUpdate, updating, onCheck, onDelete, deleting }: SkillDetailSheetProps) {
    const { token } = useToken()
    const { t } = useTranslation()
    // 两种详情以各自的身份查询；插件关闭时留着最后的正文退场，不启动新请求。
    const standalone = useSkillDetail(skill?.name ?? null, scope)
    const plugin = usePluginSkillDetail(scope, pluginSkill ? {
        instanceId: pluginSkill.plugin.instanceId, definitionKey: pluginSkill.definition.definitionKey,
    } : null, open)
    const detail = pluginSkill ? plugin.data : standalone.detail
    const isLoading = pluginSkill ? plugin.isPending : standalone.isLoading
    const error = pluginSkill ? plugin.error : standalone.error

    // 检查更新的结果态（ConfirmMorph 的 prompt 数据源）：onOpen 取数回来写入，
    // morph 展开（confirming）时 prompt 即最终结果。换 skill 或重开 sheet 重置——
    // 检查结果只对当前行当前时点有效。三态枚举单源 = shared SkillUpdateCheckStatus
    const [checkState, setCheckState] = useState<'idle' | SkillUpdateCheckStatus>('idle')
    useEffect(() => { setCheckState('idle') }, [skill?.name, open])
    // idle 兜底 = 检查中：唯一读到该值的是 trigger 闭包里的 sr-only 播报（onOpen
    // loading 期间 prompt 不显示，展开时已有结果）
    const checkPrompt = checkState === 'update-available' ? t('settings.skills.detail.updateToLatest')
        : checkState === 'up-to-date' ? t('settings.skills.detail.upToDate')
        : checkState === 'unknown' ? t('settings.skills.detail.undetectable')
        : t('settings.skills.detail.checking')

    // 普通行以详情返回的生效态为准；插件行只从已选定义取标题及状态。
    const current = skill ? standalone.detail?.skill ?? skill : null
    const definition = pluginSkill?.definition ?? current
    const inputName = pluginSkill?.definition.name ?? skill?.name
    if (!definition || inputName === undefined) return null
    const shadowed = current ? isSkillShadowed(current) : false
    const rows = metaRows(detail?.meta ?? {}, t)
    const hasActions = Boolean(onUpdate && onCheck) || Boolean(onDelete)

    return (
        // 不传可见 title（居中标题与头部名字重复）；sr-only title 供读屏（回落是通用「面板」，
        // dialog 无障碍名应为技能名）
        <BottomSheet
            open={open}
            onClose={onClose}
            peek={false}
            title={<span className={sheetClass.srOnly}>{inputName}</span>}
        >
            <Body>
                <Head $token={token}>
                    <HeadRow $token={token}>
                        <BookOpen size={18} />
                        <Name $token={token}>{definition.name}</Name>
                        {current && onToggle && (
                            <div onClick={e => e.stopPropagation()} role="presentation">
                                <Switch
                                    checked={current.effectiveState !== 'off'}
                                    /* 启停/更新/卸载互斥：任一执行中，其余入口禁用（2026-11-22 用户裁定） */
                                    disabled={toggling || updating || deleting}
                                    onCheckedChange={onToggle}
                                    aria-label={t('settings.skills.toggleAria', { name: current.name })}
                                />
                            </div>
                        )}
                    </HeadRow>
                    {definition.description && <HeadDesc $token={token}>{definition.description}</HeadDesc>}
                    {pluginSkill?.definition.invocationName && <HeadDesc $token={token}>{pluginSkill.definition.invocationName}</HeadDesc>}
                </Head>
                {shadowed && <Desc $token={token}>{t('settings.skills.state.shadowed')}</Desc>}

                {rows.length > 0 && (
                    <>
                        <SectionTitle $token={token}>{t('settings.skills.detail.meta')}</SectionTitle>
                        <div>
                            {rows.map(r => (
                                <MetaRow key={r.key} $token={token}>
                                    <MetaKey $token={token}>{r.key}</MetaKey>
                                    <MetaValue $token={token}>{r.value}</MetaValue>
                                </MetaRow>
                            ))}
                        </div>
                    </>
                )}

                {/* 正文不加小标题：sheet 里唯一的大块内容，标题是冗余（元数据区标题保留）。
                    骨架分支声明「高度未定」（HEIGHT_PENDING_ATTR，协议消费方是 BottomSheet
                    的入场收敛检测）：正文整段替换骨架、骨架高度不是最终高度——不声明的话
                    收敛检测会在骨架阶段假收敛（scrollHeight 已稳定），按骨架高度起跳，正文
                    到达后重定位，观感是「先弹出半截 → 缩回 → 再弹出」（2026-11-22 真机实锤） */}
                {isLoading ? (
                    <div {...{ [HEIGHT_PENDING_ATTR]: '' }}>
                        <Skeleton lines={5} label={t('common.loading')} />
                    </div>
                ) : error ? (
                    <Desc $token={token} role="alert">{t('settings.skills.detail.loadFailed')}</Desc>
                ) : (
                    <Markdown passive={!!pluginSkill} content={detail?.body ?? ''} />
                )}

                {hasActions && (
                    <Actions $token={token}>
                        {onUpdate && onCheck && (
                            // 检查更新复用 ConfirmMorph（2026-11-22 用户裁定，与卸载同件同感）：
                            // onOpen 异步前置（组件本地扩展 ⑥）——trigger 点击先转圈取数，
                            // 检查回来才 morph 展开问询（prompt 即三态结果）+ [更新][取消]；
                            // 确认走内建 pending（更新中）/done（已更新）→ resultTimeout 后自动
                            // 回 trigger；取消/外点/Escape 同样收回
                            <ConfirmMorph
                                // 换 skill 或重开 sheet 强制重挂回 idle（morph 内部态不随外部重置）
                                key={`${inputName}-${open}`}
                                label={t('settings.skills.detail.checkUpdate')}
                                icon={<SearchCheck size={13} />}
                                prompt={checkPrompt}
                                confirmLabel={t('settings.skills.detail.update')}
                                pendingLabel={t('settings.skills.detail.updating')}
                                doneLabel={t('settings.skills.detail.updated')}
                                tone="neutral"
                                confirmTimeout={0}
                                /* 三操作互斥：启停/卸载执行中禁入口（自身 pending 由 morph 内管） */
                                disabled={toggling || deleting}
                                onOpen={async () => {
                                    try { setCheckState(await onCheck()) } catch { setCheckState('unknown') }
                                }}
                                onStateChange={morphState => {
                                    // 收回即作废：下次展开的 trigger 闭包（sr-only 播报）从
                                    // 「检查中…」起步，不携带旧结果（onOpen 会重新取数覆盖）
                                    if (morphState === 'idle') setCheckState('idle')
                                }}
                                onConfirm={async () => {
                                    const ok = await onUpdate()
                                    // 失败抛错进内建 error face（带重试）；成功走 done face 自动回 trigger
                                    if (!ok) throw new Error('skill update failed')
                                }}
                            />
                        )}
                        {skill && onDelete && (
                            <ConfirmMorph
                                label={t('settings.skills.detail.delete')}
                                icon={<Trash2 size={13} />}
                                prompt={skill.tracked
                                    ? t('settings.skills.deleteConfirmTracked', { source: skill.installSource ?? '' })
                                    : t('settings.skills.deleteConfirmUntracked')}
                                // 内层确认钮与外层 label 同词（卸载）：外「卸载」内「删除」读起来像两个动作
                                confirmLabel={t('settings.skills.detail.delete')}
                                // 等待态文案跟随动作（与「更新中…」同理）：卸载进行中读「卸载中…」，不是通用「加载中」
                                pendingLabel={t('settings.skills.detail.deleting')}
                                /* 三操作互斥：启停/更新执行中禁入口（自身 pending 由 morph 内管） */
                                disabled={toggling || updating}
                                onConfirm={onDelete}
                                variant="raised"
                            />
                        )}
                    </Actions>
                )}
            </Body>
        </BottomSheet>
    )
}
