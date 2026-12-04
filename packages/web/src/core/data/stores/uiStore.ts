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

import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import i18n from '@/core/config/i18n'

// 主题（支持 system）
export type Theme = 'light' | 'dark' | 'system'
// 语言
type Locale = 'zh' | 'en'

// 获取系统主题
function getSystemTheme(): 'light' | 'dark' {
    if (typeof window === 'undefined') return 'dark'
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

// 获取系统语言
function getSystemLocale(): Locale {
    if (typeof navigator === 'undefined') return 'zh'
    const lang = navigator.language.toLowerCase()
    return lang.startsWith('zh') ? 'zh' : 'en'
}

// 解析主题设置：system 档落 OS 偏好。OS 偏好的实时值由调用方注入（store.systemIsDark）
// 而非此处现读 matchMedia——现读的值不参与选择器入参比较，OS 切档时 store 无变更，
// 消费点便留着旧档（订阅与通知的完整机制见 subscribeSystemTheme）
export function resolveTheme(theme: Theme, systemIsDark: boolean): 'light' | 'dark' {
    return theme === 'system' ? (systemIsDark ? 'dark' : 'light') : theme
}

/** 侧边栏目标宽度边界（px，桌面端）：默认 240，可调范围 200–480 */
export const SIDEBAR_WIDTH = { min: 200, max: 480, default: 240 } as const

/**
 * 把任意输入收敛为合法的侧边栏目标宽度：取整到整像素、越界钳到边界，非有限数回默认。
 * 写入与持久化水合共用——localStorage 里的值可能来自旧版本、手工修改或损坏的快照。
 * 取整：真实指针带亚像素坐标、动画中途抓取会从在途的弹簧值起算，落点都可能是小数；
 * 目标宽度是用户偏好，按整像素记才稳定
 */
export function clampSidebarWidth(width: unknown): number {
    if (typeof width !== 'number' || !Number.isFinite(width)) return SIDEBAR_WIDTH.default
    return Math.min(SIDEBAR_WIDTH.max, Math.max(SIDEBAR_WIDTH.min, Math.round(width)))
}

// OS 偏好订阅的引用计数与摘钩子：ThemeProvider 是唯一订阅方，此处只保证
// 重复挂载（StrictMode 双跑）不叠加监听、卸载到 0 才真正摘除
let systemThemeSubscribers = 0
let stopSystemThemeListen: (() => void) | null = null

/**
 * 订阅 OS 暗色偏好并同步进 store.systemIsDark；返回取消订阅函数。
 *
 * system 档的解析结果是一个「派生自 store 之外」的值，调用方统一写成
 * `useUiStore((s) => resolveTheme(s.theme, s.systemIsDark))`——它只在 store 变更时重算。
 * OS 切档本身不动 store，所以必须有人把 matchMedia 的变化写进 store 触发这次重算；
 * 这个职责归 ThemeProvider（全站主题单源）独占，其余消费点只读不监听，
 * 避免此前 ThemeProvider 不跟 OS、terminal/sketchpad 各自跟 OS 的两套行为。
 */
export function subscribeSystemTheme(): () => void {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {}
    const mql = window.matchMedia('(prefers-color-scheme: dark)')
    const sync = () => useUiStore.setState({ systemIsDark: mql.matches })

    systemThemeSubscribers += 1
    if (!stopSystemThemeListen) {
        // 立即对齐一次：store 创建时读到的值与本组件挂载时的 OS 偏好可能已经不同
        sync()
        mql.addEventListener('change', sync)
        stopSystemThemeListen = () => mql.removeEventListener('change', sync)
    }
    return () => {
        systemThemeSubscribers -= 1
        if (systemThemeSubscribers === 0 && stopSystemThemeListen) {
            stopSystemThemeListen()
            stopSystemThemeListen = null
        }
    }
}

interface UiState {
    theme: Theme
    /** OS 暗色偏好——system 档的解析输入，由 subscribeSystemTheme 同步；不持久化 */
    systemIsDark: boolean
    locale: Locale
    /** 声音反馈开关（turn 完成/等待审批提示音；persist 跟随用户偏好，默认开） */
    soundFeedbackEnabled: boolean
    /** 震动反馈开关（按钮点按/任务提醒触觉；persist 跟随用户偏好，默认开） */
    hapticFeedbackEnabled: boolean
    mobileMenuOpen: boolean
    /**
     * 菜单内导航的待执行闭包：点会话/导航项时只关菜单，路由提交推迟到 sheet 离场动画
     * 落定之后（见 useMenuNavigate）。连续点击为覆盖语义——只保留最后一次。
     */
    pendingMenuNavigation: (() => void) | null
    /**
     * 菜单 sheet 是否在场（含滑出动画期），由 MobileMenuDrawer 维护——「有没有离场事件可等」
     * 是它才知道的 UI 事实：菜单早关完了才回来的导航（异步恢复/删除落定后）不该干等一个
     * 永远不会到来的 onExited。
     */
    menuSheetPresent: boolean
    // 侧边栏展开/收起（桌面端）
    sidebarExpanded: boolean
    /**
     * 侧边栏目标宽度（px，桌面端）：分栏静止时侧边栏恒为此宽，窄窗放不下时临时让位但不改写它，
     * 拉宽后自动恢复。只有用户显式调宽才更新；收起 / 展开不覆盖
     */
    sidebarWidth: number
    // 重命名
    renamingSessionId: string | null
    renameValue: string
    // 操作方法
    setTheme: (theme: Theme) => void
    setLocale: (locale: Locale) => void
    setSoundFeedbackEnabled: (enabled: boolean) => void
    setHapticFeedbackEnabled: (enabled: boolean) => void
    setMobileMenuOpen: (open: boolean) => void
    /** 登记一次菜单内导航并关闭菜单。返回 true = 等抽屉离场回调取走；false = 没有在场
     *  的抽屉（不存在「离场」这回事），调用方应立即执行 */
    requestMenuNavigation: (go: () => void) => boolean
    /** 取走待执行的菜单导航（取走即清空，重复调用返回 null） */
    takeMenuNavigation: () => (() => void) | null
    /** 菜单 sheet 在场状态（含滑出动画期），由 MobileMenuDrawer 维护 */
    setMenuSheetPresent: (present: boolean) => void
    toggleSidebar: () => void
    /** 把侧边栏展开状态设为指定值（分栏交互落定后回写用）；toggleSidebar 是翻转，按钮用 */
    setSidebarExpanded: (expanded: boolean) => void
    /** 设置侧边栏目标宽度（px），自动取整并收敛到 200–480 */
    setSidebarWidth: (width: number) => void
    startRename: (sessionId: string, currentValue: string) => void
    setRenameValue: (value: string) => void
    cancelRename: () => void
}

export const useUiStore = create<UiState>()(
    persist(
        (set, get) => ({
            theme: 'dark',
            systemIsDark: getSystemTheme() === 'dark',
            locale: getSystemLocale(),
            mobileMenuOpen: false,
            pendingMenuNavigation: null,
            menuSheetPresent: false,
            sidebarExpanded: true,
            sidebarWidth: SIDEBAR_WIDTH.default,
            renamingSessionId: null,
            renameValue: '',
            setTheme: (theme) => set({ theme }),
            setLocale: (locale) => {
                i18n.changeLanguage(locale)
                return set({ locale })
            },
            soundFeedbackEnabled: true,
            hapticFeedbackEnabled: true,
            setSoundFeedbackEnabled: (enabled) => set({ soundFeedbackEnabled: enabled }),
            setHapticFeedbackEnabled: (enabled) => set({ hapticFeedbackEnabled: enabled }),
            // 重新打开菜单即作废未执行的导航：待执行闭包只活一次「关 → 离场」窗口，
            // 离场途中被重新打开（边缘手势）时不能留到下一次关闭才突然跳转
            setMobileMenuOpen: (open) => set(open
                ? { mobileMenuOpen: true, pendingMenuNavigation: null }
                : { mobileMenuOpen: false }),
            requestMenuNavigation: (go) => {
                if (!get().menuSheetPresent) {
                    // 抽屉已彻底关掉：登记下来的闭包没人取走，直接当场执行
                    if (get().mobileMenuOpen) set({ mobileMenuOpen: false })
                    return false
                }
                set({ mobileMenuOpen: false, pendingMenuNavigation: go })
                return true
            },
            takeMenuNavigation: () => {
                const go = get().pendingMenuNavigation
                if (go) set({ pendingMenuNavigation: null })
                return go
            },
            setMenuSheetPresent: (present) => {
                if (get().menuSheetPresent !== present) set({ menuSheetPresent: present })
            },
            toggleSidebar: () => set((state) => ({ sidebarExpanded: !state.sidebarExpanded })),
            // 同值不写：分栏每次交互落定都会回写展开状态，避免向订阅方广播一次无变化的通知
            setSidebarExpanded: (expanded) => {
                if (get().sidebarExpanded !== expanded) set({ sidebarExpanded: expanded })
            },
            setSidebarWidth: (width) => {
                const next = clampSidebarWidth(width)
                if (get().sidebarWidth !== next) set({ sidebarWidth: next })
            },
            startRename: (sessionId, currentValue) => set({ renamingSessionId: sessionId, renameValue: currentValue }),
            setRenameValue: (value) => set({ renameValue: value }),
            cancelRename: () => set({ renamingSessionId: null, renameValue: '' }),
        }),
        {
            name: 'mobi-ui',
            // 持久化 theme、locale、sidebarExpanded 与 sidebarWidth；反馈开关声明为「persist 跟随用户偏好」，
            // 漏白名单则刷新静默回默认开（用户关掉的反馈回魂）
            partialize: (state) => ({
                theme: state.theme,
                locale: state.locale,
                sidebarExpanded: state.sidebarExpanded,
                sidebarWidth: state.sidebarWidth,
                soundFeedbackEnabled: state.soundFeedbackEnabled,
                hapticFeedbackEnabled: state.hapticFeedbackEnabled,
            }),
            // 合并时保留 store 默认值，防止 localStorage 中无该字段时为 undefined；
            // 目标宽度在此收敛——快照里的值不保证仍在合法范围内
            merge: (persistedState, currentState) => {
                const persisted = (persistedState ?? {}) as Partial<UiState>
                return {
                    ...currentState,
                    ...persisted,
                    sidebarWidth: clampSidebarWidth(persisted.sidebarWidth ?? currentState.sidebarWidth),
                }
            },
        }
    )
)
