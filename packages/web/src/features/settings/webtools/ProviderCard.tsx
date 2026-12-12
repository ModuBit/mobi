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

import { theme as antTheme } from 'antd'
import { usePageFeedback } from '@/core/feedback/usePageFeedback'
import { useTranslation } from 'react-i18next'
import styled from '@emotion/styled'
// uiarc 自管件（antd Switch 迁移）：provider 启用开关
import { Switch } from '@/ui/shadcn/switch/switch'
import { credentialKeysFor } from '@mobi/shared'
import { CredentialEditor, type ProviderEntry, type VerifyResult } from './CredentialEditor'
import { webToolsCredentialTarget } from '../sections/registry'
import { useSettingTarget } from '../blocks/settingsDestination'

const { useToken } = antTheme

type Token = ReturnType<typeof useToken>['token']

export interface ProviderCardProps {
    provider: ProviderEntry
    /** 该 provider 当前承担的用途（search/fetch 路由指向它）——禁用前拦截提示用 */
    referencedBy: ('search' | 'fetch')[]
    /** 展开态受控（由上层持有）：reload 重读配置后编辑器不收起 */
    expanded: boolean
    /** 搜索直达先布好最终布局再定位；手动展开/收起仍保留动画。 */
    skipExpandMotion?: boolean
    onExpandedChange: (expanded: boolean) => void
    saving: boolean
    /** 启用开关：返回是否成功（失败提示由上层负责） */
    onToggle: (enabled: boolean) => Promise<boolean>
    /** 凭据保存（在场性：只提交编辑中的非空键）；返回成功与否（失败提示由上层负责） */
    onSaveCredentials: (credentials: Record<string, string>) => Promise<boolean>
    onVerify: (credentials: Record<string, string>) => Promise<VerifyResult>
}

// 卡容器（票07 行式化）：无缝分组卡由父 SettingGroupCard 提供底/边框/分隔线，
// 自身只保留行内布局；展开态由 Body 上边框分隔呈现
const Card = styled.section<{ $token: Token }>`
    display: flex;
    flex-direction: column;

    /* hover 反馈挂在卡容器上（角行圆角由 SettingGroupCard 落在直接子元素=本组件根上，
       挂 Head 会以直角溢出圆角）；:has 限定「指针落在卡头」才亮——展开体的凭据编辑器
       hover 不算「要展开」的意图，不触发 */
    transition: background-color 0.2s;
    @media (hover: hover) {
        &:has(> [role='button']:hover) {
            background: ${p => p.$token.colorFillQuaternary};
        }
    }
`

// 卡头（对齐 SettingRow 行语言）：可点击展开（除 Switch 区域），键盘可达
const Head = styled.div<{ $token: Token }>`
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 11px 16px;
    cursor: pointer;
    user-select: none;

    &:focus-visible {
        outline: 2px solid ${p => p.$token.colorPrimary};
        outline-offset: -2px;
    }
`

// Logo 字标：40px 圆角方块，深底反白（品牌字母）
const Logo = styled.span<{ $token: Token }>`
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    flex-shrink: 0;
    border-radius: ${p => p.$token.borderRadiusSM}px;
    background: ${p => p.$token.colorText};
    color: ${p => p.$token.colorTextLightSolid};
    font-size: 15px;
    font-weight: 700;
    letter-spacing: -0.02em;
`

const HeadText = styled.div`
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
`

const Name = styled.span<{ $token: Token }>`
    font-weight: 600;
    font-size: 14px;
    letter-spacing: -0.01em;
    color: ${p => p.$token.colorText};
`

const Desc = styled.span<{ $token: Token }>`
    font-size: 12px;
    line-height: 1.5;
    color: ${p => p.$token.colorTextTertiary};
`

// API Key 状态：已设（绿）/未设（灰）
const KeyState = styled.span<{ $token: Token; $set: boolean }>`
    font-size: 12px;
    color: ${p => (p.$set ? p.$token.colorSuccessText : p.$token.colorTextTertiary)};
`

// 开关隔离区：点击不冒泡到卡头（避免开关即展开/收起）
const SwitchArea = styled.span`
    display: inline-flex;
    flex-shrink: 0;
`

// 展开区：内联凭据编辑器。grid-rows 0fr↔1fr 过渡（尺寸变化必须有过渡动画）；
// 收起时内容仍挂载（草稿保留），visibility 延迟隐藏防tab焦点落进 0 高度区
const Body = styled.div<{ $token: Token; $expanded: boolean; $skipMotion?: boolean }>`
    display: grid;
    grid-template-rows: ${p => (p.$expanded ? '1fr' : '0fr')};
    transition: ${p => p.$skipMotion ? 'none' : 'grid-template-rows 0.2s ease'};
    border-top: 1px solid ${p => p.$token.colorBorderSecondary};
`

const BodyInner = styled.div<{ $visible: boolean; $skipMotion?: boolean }>`
    overflow: hidden;
    visibility: ${p => (p.$visible ? 'visible' : 'hidden')};
    padding: 0 16px ${p => (p.$visible ? '16px' : '0')} 68px;
    transition: ${p => p.$skipMotion ? 'none' : 'padding 0.2s ease, visibility 0.2s'};
`

const CredentialTarget = styled.div<{ $token: Token }>`
    border-radius: ${p => p.$token.borderRadius}px;
`

/**
 * Provider 卡：logo/名称/描述/API Key 状态 + 启用开关外置；点击卡身展开内联凭据编辑器。
 * 禁用预校验：provider 正承担 search/fetch 路由时拒绝关闭（提示先调整路由），不动开关不发 RPC。
 */
export function ProviderCard({ provider, referencedBy, expanded, skipExpandMotion, onExpandedChange, saving, onToggle, onSaveCredentials, onVerify }: ProviderCardProps) {
    const feedback = usePageFeedback()
    const { token } = useToken()
    const { t } = useTranslation()

    // 展开区容器 id：卡头 aria-controls 关联（无障碍）
    const editorId = webToolsCredentialTarget(provider.id)
    const editorTargetRef = useSettingTarget<HTMLDivElement>(editorId, expanded && !!skipExpandMotion)
    const providerName = t(`settings.webTools.providers.${provider.id}`)
    // 凭据状态：任一凭据键已设置即视为"已设置"（当前 provider 均为单键 apiKey）
    const keySet = credentialKeysFor(provider.id).some((key) => provider.credentials[key]?.set)

    /** 开关切换：关闭被路由引用的 provider 先拦截（写侧也会校验，此处避免必然失败的请求）；失败提示由上层负责 */
    const handleToggle = async (enabled: boolean) => {
        if (!enabled && referencedBy.length > 0) {
            feedback.warning(
                t('settings.webTools.disableReferenced', {
                    tools: referencedBy.map((r) => t(`settings.webTools.route.${r}`)).join(' / '),
                }),
            )
            return
        }
        await onToggle(enabled)
    }

    const toggleExpanded = () => onExpandedChange(!expanded)

    return (
        <Card $token={token}>
            <Head
                $token={token}
                role="button"
                tabIndex={0}
                aria-expanded={expanded}
                aria-controls={editorId}
                aria-label={providerName}
                onClick={toggleExpanded}
                onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        toggleExpanded()
                    }
                }}
            >
                <Logo $token={token}>{t(`settings.webTools.providerLogo.${provider.id}`)}</Logo>
                <HeadText>
                    <Name $token={token}>{providerName}</Name>
                    <Desc $token={token}>{t(`settings.webTools.providerDesc.${provider.id}`)}</Desc>
                    <KeyState $token={token} $set={keySet}>
                        {keySet
                            ? `${t('settings.webTools.apiKey')} ${t('settings.webTools.credentialSet')}`
                            : t('settings.webTools.credentialUnset')}
                    </KeyState>
                </HeadText>
                <SwitchArea
                    onClick={(e) => e.stopPropagation()}
                    onKeyDown={(e) => e.stopPropagation()}
                >
                    <Switch
                        aria-label={`${provider.id}-enabled`}
                        checked={provider.enabled}
                        // uiarc Switch 无 loading 形态：保存中禁用（aria-busy 同步暴露给读屏）
                        disabled={saving}
                        aria-busy={saving}
                        onCheckedChange={(checked) => {
                            void handleToggle(checked)
                        }}
                    />
                </SwitchArea>
            </Head>

            <Body $token={token} $expanded={expanded} $skipMotion={skipExpandMotion}>
                {/* 常挂载：收起后草稿保留，重新展开不丢输入 */}
                <BodyInner $visible={expanded} $skipMotion={skipExpandMotion}>
                    <CredentialTarget $token={token} id={editorId} ref={editorTargetRef} tabIndex={expanded ? -1 : undefined}
                        role="group" aria-label={`${providerName} · ${t('settings.webTools.apiKey')}`} data-settings-target="">
                        <CredentialEditor provider={provider} onSave={onSaveCredentials} onVerify={onVerify} />
                    </CredentialTarget>
                </BodyInner>
            </Body>
        </Card>
    )
}
