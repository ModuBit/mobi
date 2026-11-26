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
 * openui 主题 token 映射（双档）：从 mobi 的 antd token（shadcnLightToken /
 * shadcnDarkToken）派生 react-ui 的 createTheme 覆写——两者都是纯数据，
 * 此处只做字段名翻译，保证 fenced openui UI 与宿主主题同源跟随。
 * 项目主题双档约束：light/dark 必须同时给值，未覆写的键回落 react-ui 内置默认。
 */

import { createTheme, type Theme } from '@openuidev/react-ui'
import { CHART_DARK, CHART_LIGHT, shadcnLightToken, shadcnDarkToken } from '@/core/config/theme/tokens'
import { contrastOnPrimary } from '@/ui/base/theme/contrastOnPrimary'

type AntdToken = typeof shadcnLightToken

const bodyFont = 'var(--font-body)'
// 对话正文沿用聊天字体（中文与 Latin 同口径）；操作控件仍用 Mobi 界面字体。
const proseFont = 'var(--font-chat)'
const bodySize = 'var(--ant-font-size, var(--text-sm))'
const bodyLeading = 'var(--ant-line-height, 22px)'

/** react-ui 默认把字体硬编码进完整 font 简写，仅设置 fontBody 不会改变这些文本角色。 */
const bodyTypography = {
    fontBody: bodyFont,
    fontHeading: bodyFont,
    fontLabel: bodyFont,
    fontNumbers: bodyFont,
    fontCode: 'var(--font-mono)',
    fontVariationRegular: 'normal',
    fontVariationMedium: 'normal',
    textBodySm: `400 var(--text-xs) / 18px ${proseFont}`,
    textBodySmHeavy: `600 var(--text-xs) / 18px ${proseFont}`,
    textBodyDefault: `400 ${bodySize} / ${bodyLeading} ${proseFont}`,
    textBodyDefaultHeavy: `600 ${bodySize} / ${bodyLeading} ${proseFont}`,
    textBodyLg: `400 var(--text-lg) / 24px ${proseFont}`,
    textBodyLgHeavy: `600 var(--text-lg) / 24px ${proseFont}`,
    textLabelDefault: `400 ${bodySize} / var(--openui-line-height-label) ${bodyFont}`,
    textLabelDefaultHeavy: `500 ${bodySize} / var(--openui-line-height-label) ${bodyFont}`,
    textNumbersDefault: `400 ${bodySize} / ${bodyLeading} ${bodyFont}`,
    textNumbersDefaultHeavy: `500 ${bodySize} / ${bodyLeading} ${bodyFont}`,
    textBodySmLetterSpacing: 'normal',
    textBodySmHeavyLetterSpacing: 'normal',
    textBodyDefaultLetterSpacing: 'normal',
    textBodyDefaultHeavyLetterSpacing: 'normal',
    textBodyLgLetterSpacing: 'normal',
    textBodyLgHeavyLetterSpacing: 'normal',
} satisfies Theme

/** antd token → react-ui Theme 覆写的字段名翻译（两档共用同一映射；图表分类色随档给） */
function toOpenUITheme(t: AntdToken, chartPalette: readonly string[]): Theme {
    return createTheme({
        ...bodyTypography,
        background: t.colorBgContainer,
        foreground: t.colorText,
        popoverBackground: t.colorBgElevated,
        sunk: t.colorFillTertiary,
        sunkLight: t.colorFillQuaternary,
        sunkDeep: t.colorFillSecondary,
        elevated: t.colorBgElevated,
        overlay: t.colorBgMask,
        highlightSubtle: t.colorFillQuaternary,
        highlight: t.colorFillTertiary,
        textNeutralPrimary: t.colorText,
        textNeutralSecondary: t.colorTextSecondary,
        textNeutralTertiary: t.colorTextTertiary,
        textSuccessPrimary: t.colorSuccess,
        textAlertPrimary: t.colorWarning,
        textDangerPrimary: t.colorError,
        textInfoPrimary: t.colorInfo,
        interactiveAccentDefault: t.colorPrimary,
        interactiveAccentHover: t.colorPrimaryHover,
        interactiveAccentPressed: t.colorPrimaryActive,
        // accent 底上的可读前景与边框：0.18 的 primary 按钮字色（textAccentPrimary）
        // 只按内置 brand 派生、不读覆写后的 accent——mobi 双档 primary 一深一浅，
        // 不覆写则暗档白底白字（2026-10-19 实锤）；on-primary 派生与 sandboxAppHost
        // 的 --mobi-on-primary 同源
        textAccentPrimary: contrastOnPrimary(t.colorPrimary),
        borderAccent: t.colorPrimary,
        borderDefault: t.colorBorder,
        // 内置图表组件（BarChart/PieChart 等）的默认分类色：与自绘 Chart/Svg 的
        // --mobi-chart-N 同一来源（tokens.ts），否则两套图表同屏两种配色语言
        defaultChartPalette: [...chartPalette],
    })
}

export const OPENUI_LIGHT_THEME = toOpenUITheme(shadcnLightToken, CHART_LIGHT)
export const OPENUI_DARK_THEME = toOpenUITheme(shadcnDarkToken, CHART_DARK)
