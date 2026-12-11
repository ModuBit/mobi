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
import { IconButton } from '@/ui/base/interactive/IconButton'
import { DropdownMenu, type DropdownItem } from '@/ui/base/interactive/dropdown-menu/DropdownMenu'
import { Ellipsis, Folders } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useIsMobile } from '@/core/data/hooks/useMediaQuery'
import { Popover } from '@/ui/base/interactive/popover/Popover'
import FileTreeView from '@/features/files/FileTreeView'

export interface FileContentViewHeaderProps {
    sessionId: string
    filePath: string
    /** more 菜单额外项（refresh/copyPath/markdown toggle 等由父组件提供） */
    extraMenuItems: DropdownItem[]
    /** 保存状态指示（仅 editable 文件传入；undefined 时不显示） */
    saveStatus?: 'saved' | 'saving' | 'dirty' | 'conflict'
    /** 文件树开合（受控，状态归 FileContentView：桌面驱动分栏，移动驱动 Popover） */
    treeOpen: boolean
    onTreeOpenChange: (open: boolean) => void
    /** 树选文件（父组件转 tab；移动弹层选中后父组件决定是否收起） */
    onTreeOpenFile: (filePath: string, fileName: string) => void
}

/**
 * 文件内容视图头部：纯展示组件。
 * - 左：完整文件路径（文件名加粗；溢出时默认看右端，可横向滚动）
 * - 右：more 菜单（items 由父组件提供，本组件不感知文件类型）+ 文件树入口
 *   （移动 = Popover 弹层；桌面 = 按钮切父组件分栏，本组件不渲染树本体）
 *
 * 不持有 view state、不 import 任何 *ContentView——它是 markdown/pdf 等无关的展示外壳。
 */
export default function FileContentViewHeader({ sessionId, filePath, extraMenuItems, saveStatus, treeOpen, onTreeOpenChange, onTreeOpenFile }: FileContentViewHeaderProps) {
    const { t } = useTranslation()
    const { token } = antTheme.useToken()
    const isMobile = useIsMobile()
    const saveColor = saveStatus === 'conflict' ? token.colorError
        : saveStatus === 'dirty' ? token.colorWarning
            : saveStatus === 'saving' ? token.colorPrimary
                : token.colorTextTertiary

    // 保留根路径和原始分隔符，展示与选中复制的都是同一条完整路径。
    const parts = filePath.split(/([/\\])/)

    // 树开关按钮单源：移动包 Popover（触屏无 hover）、桌面直切分栏；
    // 按钮本体（icon 着色/aria）只写一遍，onClick 仅桌面需要（移动由 Popover 受控）
    const treeToggleButton = (
        // Popover 触发器需 ref 转发——IconButton 已 forwardRef，可直接作触发器
        <IconButton
            size={28}
            icon={<Folders size={14} style={{ color: treeOpen ? token.colorText : token.colorTextTertiary }} />}
            aria-label={t('files.openFromTree')}
            aria-expanded={treeOpen}
            onClick={isMobile ? undefined : () => onTreeOpenChange(!treeOpen)}
        />
    )

    return (
        <div style={{
            display: 'flex', alignItems: 'center', gap: 4,
            padding: '4px 8px', flexShrink: 0,
            borderBottom: '1px solid var(--ant-color-border-secondary)',
        }}>
            {/* 滚动区从右端起步，内层仍按原顺序从左读；短路径借最小宽度贴左。
                换文件时重建滚动区；面板缩放和其它状态更新不抢回用户的滚动位置。 */}
            <div
                key={filePath}
                className="hide-scrollbar"
                role="group"
                aria-label={t('files.filePath')}
                tabIndex={0}
                style={{ flex: 1, minWidth: 0, direction: 'rtl', overflowX: 'auto', overflowY: 'hidden', overscrollBehaviorX: 'contain' }}
            >
                <div dir="ltr" style={{ width: 'max-content', minWidth: '100%', textAlign: 'left', whiteSpace: 'pre' }}>
                    {parts.map((part, index) => {
                        if (!part) return null
                        const separator = index % 2 === 1
                        return (
                            <span key={index} style={separator
                                ? { margin: '0 2px', opacity: 0.45 }
                                : { fontWeight: index === parts.length - 1 ? 600 : 400 }}>
                                {part}
                            </span>
                        )
                    })}
                </div>
            </div>
            {saveStatus && (
                <span style={{ fontSize: 12, color: saveColor, flexShrink: 0, whiteSpace: 'nowrap' }}>
                    {t(`files.saveStatus.${saveStatus}`)}
                </span>
            )}
            <div style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
                <DropdownMenu
                    trigger={<IconButton size={28} icon={<Ellipsis size={14} />} aria-label={t('files.more')} />}
                    items={extraMenuItems}
                />
                {/* 树开关按钮单源：移动包 Popover（触屏无 hover）、桌面直切分栏；
                    按钮本体（icon 着色/aria）只写一遍，onClick 仅桌面需要（移动由 Popover 受控） */}
                {isMobile ? (
                    /* 移动/窄屏：树按钮锚定 Popover 弹层（触屏无 hover）。
                        revealPath：打开弹层即定位到当前文件（展开祖先目录 + 滚动 + 选中），
                        用户不必在弹层里重新逐层找当前文件 */
                    <Popover
                        open={treeOpen}
                        onOpenChange={onTreeOpenChange}
                        trigger="click"
                        /* 树内容持有展开/过滤状态：关闭后保留挂载（antd 默认行为），
                           重开不会回到初始态 */
                        keepMounted
                        side="bottom"
                        align="start"
                        content={
                            <div style={{ width: 300, height: 400, overflow: 'auto' }}>
                                <FileTreeView
                                    sessionId={sessionId}
                                    active={treeOpen}
                                    revealPath={filePath}
                                    onOpenFile={(fp, fn) => {
                                        onTreeOpenFile(fp, fn)
                                        onTreeOpenChange(false)
                                    }}
                                />
                            </div>
                        }
                    >
                        {treeToggleButton}
                    </Popover>
                ) : (
                    /* 桌面：树按钮只切父组件的分栏开合，树本体由 FileContentView 渲染在右栏 */
                    treeToggleButton
                )}
            </div>
        </div>
    )
}
