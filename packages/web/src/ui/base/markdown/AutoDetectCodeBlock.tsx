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

import { useEffect, useState, type CSSProperties, type FC } from 'react'
import { CodeXml } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import PrismLight from 'react-syntax-highlighter/dist/esm/prism-light'
import oneDark from 'react-syntax-highlighter/dist/esm/styles/prism/one-dark'
import oneLight from 'react-syntax-highlighter/dist/esm/styles/prism/one-light'
import { detectLanguage, FALLBACK_LANGUAGE, getCachedDetectedLanguage } from '@/core/utils/codeLanguageDetect'
import { useUiStore, resolveTheme } from '@/core/data/stores/uiStore'
import { CopyButton } from '@/ui/shared/CopyButton'
import { getExplicitPrismLanguage, loadExplicitPrismLanguage } from './codeHighlighterLanguages'

/** 修正 prism 主题中 pre 默认 margin，并把容器底色归入暖纸体系（语法高亮色板保留）：
 * 代码块与周围内容靠明度差区分——dark 用 colorBgElevated（比背景亮半档的抬升层），
 * light 用 colorFillQuaternary（比纸面深半档的 hairline 档）；直接用底色同 token
 * 会让代码块融进背景（走查报告 A6） */
type PrismTheme = Record<string, CSSProperties>
const PRE_KEY = 'pre[class*="language-"]'
const CODE_KEY = 'code[class*="language-"]'
function withSystemChrome(base: PrismTheme, background: string): PrismTheme {
    return {
        ...base,
        [PRE_KEY]: {
            ...base[PRE_KEY],
            margin: 0,
            background,
        },
        [CODE_KEY]: {
            ...base[CODE_KEY],
            background,
        },
    }
}
const ONE_DARK_THEME = withSystemChrome(oneDark as PrismTheme, 'var(--ant-color-bg-elevated)')
const ONE_LIGHT_THEME = withSystemChrome(oneLight as PrismTheme, 'var(--ant-color-fill-quaternary)')

/** 语言 → header 展示名：常见特例表 + 首字母大写兜底；clike 是检测兜底语言
 *  （检测失败/非代码文本），按纯文本展示更诚实 */
const LANG_SPECIAL: Record<string, string> = {
    javascript: 'JavaScript', typescript: 'TypeScript', jsx: 'JSX', tsx: 'TSX',
    cpp: 'C++', csharp: 'C#', markup: 'HTML', html: 'HTML', css: 'CSS',
    json: 'JSON', bash: 'Bash', shell: 'Shell', powershell: 'PowerShell',
    docker: 'Dockerfile', dockerfile: 'Dockerfile', makefile: 'Makefile',
    objectivec: 'Objective-C', kotlin: 'Kotlin', rust: 'Rust', go: 'Go',
    yaml: 'YAML', ini: 'INI', sql: 'SQL', php: 'PHP', ruby: 'Ruby', perl: 'Perl', lua: 'Lua',
}
function langLabel(lang: string, t: (key: string) => string): string {
    if (lang === 'clike' || lang === 'plaintext' || lang === 'text') return t('chat.codeBlockPlain')
    return LANG_SPECIAL[lang] ?? lang.charAt(0).toUpperCase() + lang.slice(1)
}

/**
 * 块级代码自动检测语言渲染：
 * - 显式语言优先，语法就绪前用原文占位，不用自动检测替换作者指定的语言
 * - 无显式语言时先以 'clike' 渲染，再异步检测真实语言
 * - 主题跟随 ui store（dark / light）
 */
const AutoDetectCodeBlock: FC<{ code: string; explicitLang?: string }> = ({ code, explicitLang }) => {
    const isDark = useUiStore((state) => resolveTheme(state.theme, state.systemIsDark) === 'dark')
    const { t } = useTranslation()
    const [detectedLang, setDetectedLang] = useState(FALLBACK_LANGUAGE)
    const [loadedLang, setLoadedLang] = useState<string>()
    const requestedLang = code ? explicitLang : undefined
    const needsSyntax = !!requestedLang && getExplicitPrismLanguage(requestedLang) !== requestedLang

    useEffect(() => {
        if (explicitLang || !code) return
        const cached = getCachedDetectedLanguage(code)
        if (cached !== undefined) {
            setDetectedLang(cached)
            return
        }
        let cancelled = false
        void detectLanguage(code).then(detected => {
            if (!cancelled) setDetectedLang(detected)
        })
        return () => { cancelled = true }
    }, [code, explicitLang])

    useEffect(() => {
        if (!requestedLang || !needsSyntax) return
        const pending = loadExplicitPrismLanguage(requestedLang)
        if (!pending) return
        let cancelled = false
        void pending.then(loaded => {
            if (!cancelled && loaded) setLoadedLang(requestedLang)
        })
        return () => { cancelled = true }
    }, [requestedLang, needsSyntax])

    if (!code) return null
    const labelLanguage = explicitLang || detectedLang
    const syntaxLanguage = needsSyntax && requestedLang !== loadedLang ? 'text' : labelLanguage
    return (
        <div className="mobi-code-block">
            <div className="code-block-header">
                <span className="code-block-header-lang">
                    <CodeXml size={14} aria-hidden="true" />
                    {langLabel(labelLanguage, t)}
                </span>
                <CopyButton text={code} />
            </div>
            <div className="code-block-body">
                <PrismLight
                    language={syntaxLanguage}
                    style={isDark ? ONE_DARK_THEME : ONE_LIGHT_THEME}
                    codeTagProps={{ style: { background: 'transparent' } }}
                    wrapLines
                >
                    {code.replace(/\n$/, '')}
                </PrismLight>
            </div>
        </div>
    )
}

export default AutoDetectCodeBlock
