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

import styled from '@emotion/styled'
import { theme as antTheme } from 'antd'
import { INACTIVE_SESSION_DIM } from './inactiveDimming'

/** antd 主题 token 类型（与各组件 useToken 返回一致） */
type SidebarToken = ReturnType<typeof antTheme.useToken>['token']

// ========== 桌面侧边栏工作区列表样式组件 ==========

// 整体容器
export const Container = styled.div`
    display: flex;
    flex-direction: column;
    padding: 4px 8px;
    overflow-y: auto;
    flex: 1;
    min-height: 0;
`

// 分区标题行（可点击折叠分区 + hover 显示的「新建工作区」等按钮）
export const SectionTitleRow = styled.div`
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 8px 8px 4px;
    border-radius: var(--radius-control);
    cursor: pointer;
    user-select: none;

    .section-extra {
        visibility: hidden;
    }
    &:hover .section-extra, &:focus-within .section-extra {
        visibility: visible;
    }
`

// 折叠按钮与新建/更多操作并列，避免把可焦点化操作嵌进按钮。
export const SidebarDisclosure = styled.button`
    display: flex;
    align-items: center;
    align-self: stretch;
    flex: 1;
    gap: inherit;
    min-width: 0;
    padding: 0;
    border: 0;
    border-radius: inherit;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: inherit;
    cursor: inherit;

    &:focus-visible {
        outline: 2px solid var(--mobi-ink);
        outline-offset: 2px;
    }
`

// 分区折叠指示箭头（展开时旋转 90°）
export const SectionChevron = styled.span<{ $expanded: boolean; $token: SidebarToken }>`
    display: inline-flex;
    flex-shrink: 0;
    color: ${props => props.$token.colorTextQuaternary};
    transform: rotate(${props => props.$expanded ? 90 : 0}deg);
    transition: transform 0.15s ease;
`

// 分区标题
export const SectionTitle = styled.span<{ $token: SidebarToken }>`
    flex: 1;
    font-size: 13px;
    font-weight: 500;
    color: ${props => props.$token.colorTextQuaternary};
`

// 分区标题上的小操作按钮（新建工作区 / 新建游离会话）
export const SectionActionButton = styled.button<{ $token: SidebarToken }>`
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    padding: 0;
    border: none;
    background: transparent;
    color: ${props => props.$token.colorTextTertiary};
    border-radius: var(--radius-icon);
    cursor: pointer;
    flex-shrink: 0;
    transition: color 0.15s, background 0.15s;

    &:hover {
        color: ${props => props.$token.colorText};
        background: ${props => props.$token.colorBgTextHover};
    }
`

// 工作区分组容器
export const GroupContainer = styled.div`
    margin-bottom: 4px;
`

// 工作区头：文件夹图标 + 名称
export const GroupHeader = styled.div<{ $token: SidebarToken }>`
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    height: 32px;
    padding: 0 8px;
    border-radius: var(--radius-control);
    cursor: pointer;
    font-size: 13px;
    line-height: 1;
    font-weight: 500;
    text-align: left;
    transition: background 0.15s;
    color: ${props => props.$token.colorText};

    &:hover {
        background: ${props => props.$token.colorBgTextHover};
    }

    /* 头部操作按钮：默认隐藏，hover 时显示 */
    .header-actions {
        display: none;
    }
    &:hover .header-actions {
        display: inline-flex;
    }
`

// 头部操作按钮（新建会话 / 更多菜单，hover 时通过 GroupHeader 的 CSS 显示）
export const HeaderActionButton = styled.button<{ $token: SidebarToken }>`
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    padding: 0;
    border: none;
    background: transparent;
    color: ${props => props.$token.colorTextTertiary};
    border-radius: var(--radius-icon);
    cursor: pointer;
    flex-shrink: 0;
    transition: color 0.15s, background 0.15s;

    &:hover {
        color: ${props => props.$token.colorText};
        background: ${props => props.$token.colorBgTextHover};
    }
`

// 文件夹图标
export const FolderIcon = styled.span<{ $token: SidebarToken }>`
    display: inline-flex;
    font-size: 14px;
    color: ${props => props.$token.colorTextTertiary};
`

// 工作区名称
export const GroupName = styled.span`
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
`

// 会话列表动画容器（grid-row 高度动画）
export const SessionListWrapper = styled.div<{ $expanded: boolean }>`
    display: grid;
    grid-template-rows: ${props => props.$expanded ? '1fr' : '0fr'};
    opacity: ${props => props.$expanded ? 1 : 0};
    transition: grid-template-rows 0.2s ease, opacity 0.15s ease;
`

// 会话列表内容（overflow hidden 配合 grid 动画）
export const SessionListInner = styled.div`
    overflow: hidden;
`

// 会话列表
export const SessionListContainer = styled.div`
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 1px;
    padding: 2px 0;
`

// 单个会话项
export const SessionItem = styled.div<{
    $token: SidebarToken
}>`
    position: relative;
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    height: 30px;
    padding: 0 8px 0 26px;
    border: none;
    background: transparent;
    color: ${props => props.$token.colorText};
    border-radius: var(--radius-control);
    cursor: pointer;
    font-size: 12px;
    line-height: 1;
    text-align: left;

    /* 操作按钮组常驻：菜单锚点必须一直待在布局里。popper 每帧按触发器的矩形定位，锚点一旦
       塌成 display:none（rect 归零到视口原点），退场中的菜单会被甩到左上角闪一下。antd 侧的
       工作区头同策略（WorkspaceGroup 把按钮组钉成常驻）。组内次要按钮（重命名 / 置顶）仍按
       hover 显隐——锚点是组内最后一个子元素、右缘固定，兄弟显隐不改变它的矩形 */
    .session-actions {
        display: inline-flex;
    }
    .session-action-secondary {
        display: none;
    }
    /* 菜单打开期间保持行内展开态：鼠标移向 portal 菜单会离开行，判据取触发器自身的
       data-state（Radix 置 open）比受控 open state 更贴近事实，行也不必持有菜单状态 */
    &:hover .session-action-secondary,
    &:focus-within .session-action-secondary,
    &:has(.session-actions [data-state='open']) .session-action-secondary {
        display: inline-flex;
    }
`

/** 会话正文是独立链接；右侧命令按钮不属于导航。 */
export const SessionLink = styled.a`
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    flex: 1 1 auto;
    align-self: stretch;
    color: inherit;
    text-decoration: none;
    border-radius: var(--radius-icon);
    &:hover { color: inherit; }
    &:focus-visible { outline: 2px solid var(--mobi-ink); outline-offset: -2px; }
`

// 会话名称
export const SessionName = styled.span<{ $inactive?: boolean }>`
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    /* 未激活会话整体减淡（标题），与状态点一同退到背景层——激活会话是列表主角 */
    opacity: ${props => props.$inactive ? INACTIVE_SESSION_DIM.title : 1};
`

/** 会话行悬停提示：完整标题 + 相对时间。自管 Tooltip 是反色气泡（foreground 底 / background 字），
 *  时间副行继承前景色并用透明度弱化，明暗双档自动翻转可读 */
export const SessionTooltipContent = styled.div`
    display: flex;
    flex-direction: column;
    gap: 2px;
`

export const SessionTooltipTitle = styled.div`
    word-break: break-word;
`

export const SessionTooltipTime = styled.div`
    font-size: var(--text-xs);
    opacity: 0.68;
    font-variant-numeric: tabular-nums;
`

// 操作按钮组
export const SessionActions = styled.span`
    display: inline-flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
`

// 单个操作按钮
export const ActionButton = styled.button<{ $token: SidebarToken; $danger?: boolean }>`
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    padding: 0;
    border: none;
    background: transparent;
    color: ${props => props.$danger ? props.$token.colorError : props.$token.colorTextTertiary};
    border-radius: var(--radius-icon);
    cursor: pointer;
    transition: color 0.15s, background 0.15s;

    &:hover {
        color: ${props => props.$danger ? props.$token.colorError : props.$token.colorText};
        background: ${props => props.$token.colorBgTextHover};
    }
`

// 重命名行（紧凑：仅 Input，Enter 确认 Esc 取消）
export const RenameRow = styled.div<{ $token: SidebarToken }>`
    display: flex;
    align-items: center;
    width: 100%;
    height: 30px;
    padding: 0 8px 0 26px;

    .ant-input {
        flex: 1;
        font-size: 12px;
        height: 24px;
        padding: 0 6px;
        border-radius: ${props => props.$token.borderRadiusSM}px;
    }

    .ant-input:focus {
        box-shadow: 0 0 0 2px ${props => props.$token.colorPrimaryBg};
    }
`

// 空态占位行（分组无会话时展示，行高与骨架行对齐）
export const EmptyRow = styled.div<{ $token: SidebarToken }>`
    display: flex;
    align-items: center;
    height: 30px;
    padding: 0 8px 0 26px;
    font-size: 12px;
    color: ${props => props.$token.colorTextQuaternary};
`
