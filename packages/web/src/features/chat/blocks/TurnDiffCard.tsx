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
 * 轮次变更卡（Turn Diff Card）：渲染 CLI 合成的 turn-diff 自定义事件（ADR 0008）。
 * 卡片是已落库事实的呈现，自身不做任何统计——数字即载荷（唯一权威口径，ADR 0008）。
 * 「查看变更」打开 inspector 中对应归档轮次，journal 口径不依赖 payload.git 两树指针。
 *
 * 布局（对齐参考稿）：宽 100%；头部图标砖 + 标题/总统计两行 + 右侧审查；分隔线下
 * 文件清单默认铺开（前 PREVIEW_COUNT 条），超出时底部「再显示 N 个文件」展开/收起。
 */

import { memo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronUp, FileDiff } from 'lucide-react'
import type { TurnDiffPayload } from '@mobi/shared'
import { theme } from 'antd'
import { useUiStore, resolveTheme } from '@/core/data/stores/uiStore'
import { FilePathLabel, KindBadge, DiffStat } from '@/ui/shared/present'
import { Button } from '@/ui/base/interactive/button/Button'
import { useIsMobile } from '@/core/data/hooks/useMediaQuery'

/** 清单默认铺开的条数，超出折叠进「再显示 N 个文件」 */
const PREVIEW_COUNT = 3

/** prefers-reduced-motion 检测（jsdom 等无 matchMedia 环境安全退化；非响应式足够——只影响时长） */
const REDUCED_MOTION = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true

export const TurnDiffCard = memo(function TurnDiffCard({ payload, onReview }: { payload: TurnDiffPayload; onReview?: (turnIndex: number, archiveId: string) => void }) {
    const { t } = useTranslation()
    const { token } = theme.useToken()
    const isMobile = useIsMobile()
    const [expanded, setExpanded] = useState(false)
    const isDark = useUiStore((s) => resolveTheme(s.theme, s.systemIsDark) === 'dark')

    const { archiveId } = payload
    const overflow = payload.files.length - PREVIEW_COUNT

    const renderFileRow = (file: TurnDiffPayload['files'][number]) => {
        return (
            <div
                key={`${file.kind}:${file.path}`}
                data-testid="turn-diff-file"
                style={{ display: 'flex', alignItems: 'center', gap: token.marginSM, padding: '4px 0' }}
            >
                <KindBadge kind={file.kind} isDark={isDark} fontSize={token.fontSizeSM} />
                <FilePathLabel path={file.path} />
                {file.previousPath && (
                    <span title={file.previousPath} style={{ fontSize: token.fontSizeSM, color: token.colorTextTertiary, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        ← {file.previousPath}
                    </span>
                )}
                <DiffStat additions={file.additions} deletions={file.deletions} binary={file.binary === true} fontSize={token.fontSizeSM} />
            </div>
        )
    }

    return (
        <div
            data-testid="turn-diff-card"
            style={{
                width: '100%',
                minWidth: 0,
                border: `1px solid ${token.colorBorderSecondary}`,
                borderRadius: token.borderRadiusLG,
                background: `linear-gradient(${token.colorFillQuaternary}, ${token.colorFillQuaternary}), ${token.colorBgContainer}`,
                padding: '12px 16px',
                margin: '4px 0',
            }}
        >
            {/* 头部：图标砖 + 标题/总统计两行 + 右侧审核 */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <span
                    aria-hidden
                    style={{
                        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                        width: 32, height: 32, flexShrink: 0,
                        borderRadius: token.borderRadiusLG, background: token.colorFillTertiary,
                    }}
                >
                    <FileDiff size={16} color={token.colorTextSecondary} />
                </span>
                <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: isMobile ? 16 : 18, fontWeight: 650, color: token.colorText, textWrap: 'balance' }}>
                        {t('chat.turnDiff.filesEdited', { count: payload.stats.files })}
                    </div>
                    <DiffStat additions={payload.stats.additions} deletions={payload.stats.deletions} fontSize={token.fontSizeSM} />
                </div>
                {onReview && archiveId && (
                    <Button
                        variant="secondary"
                        size="sm"
                        data-testid="turn-diff-review"
                        onClick={() => onReview(payload.turnIndex, archiveId)}
                        style={{ flexShrink: 0, minHeight: isMobile ? 44 : undefined }}
                    >
                        {t('chat.turnDiff.review')}
                    </Button>
                )}
            </div>

            {/* 文件清单：默认铺开前 PREVIEW_COUNT 条，溢出行收进可折叠区（双向缓动） */}
            <div style={{ marginTop: 10, borderTop: `1px solid ${token.colorBorderSecondary}`, paddingTop: 4 }}>
                {payload.files.slice(0, PREVIEW_COUNT).map(renderFileRow)}

                {/* 溢出行：grid 0fr↔1fr 过渡实现展开/收起双向缓动（DESIGN.md Motion：布局量
                    过渡走 antd 主题 token）；收起态保持挂载以获得退出动画，aria-hidden 屏蔽 */}
                {overflow > 0 && (
                    <div
                        data-testid="turn-diff-overflow"
                        aria-hidden={!expanded}
                        style={{
                            display: 'grid',
                            gridTemplateRows: expanded ? '1fr' : '0fr',
                            opacity: expanded ? 1 : 0,
                            // prefers-reduced-motion 降级为瞬时切换（DESIGN.md Motion）
                            transition: REDUCED_MOTION ? 'none' : [
                                `grid-template-rows ${token.motionDurationMid} ${token.motionEaseInOut}`,
                                `opacity ${token.motionDurationMid} ${token.motionEaseInOut}`,
                            ].join(', '),
                        }}
                    >
                        <div style={{ overflow: 'hidden', minHeight: 0 }}>
                            {payload.files.slice(PREVIEW_COUNT).map(renderFileRow)}
                        </div>
                    </div>
                )}

                {/* 展开开关：仅超出预览条数时出现 */}
                {overflow > 0 && (
                    <button
                        type="button"
                        data-testid="turn-diff-toggle"
                        onClick={() => setExpanded((v) => !v)}
                        style={{
                            display: 'inline-flex', alignItems: 'center', gap: 4,
                            border: 'none', cursor: 'pointer', background: 'none', padding: '4px 0',
                            fontSize: token.fontSizeSM, color: token.colorTextSecondary,
                        }}
                    >
                        {expanded ? t('chat.turnDiff.collapse') : t('chat.turnDiff.showMoreFiles', { count: overflow })}
                        {expanded ? <ChevronUp size={14} color={token.colorTextTertiary} /> : <ChevronDown size={14} color={token.colorTextTertiary} />}
                    </button>
                )}
            </div>
        </div>
    )
})
