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
 * 检测语言、兜底四件套、jsx/tsx 与 diff 同步注册，保持常用代码块的首帧着色。
 * 其他显式语言走上游的字面量 import 清单；不走 Ant Design X 无法被 Vite
 * 分析的变量深导入，也不引入全量 Prism。
 */
import PrismLight from 'react-syntax-highlighter/dist/esm/prism-light'
import prismLoaders from 'react-syntax-highlighter/dist/esm/async-languages/prism'
import bash from 'react-syntax-highlighter/dist/esm/languages/prism/bash'
import c from 'react-syntax-highlighter/dist/esm/languages/prism/c'
import clike from 'react-syntax-highlighter/dist/esm/languages/prism/clike'
import cpp from 'react-syntax-highlighter/dist/esm/languages/prism/cpp'
import csharp from 'react-syntax-highlighter/dist/esm/languages/prism/csharp'
import css from 'react-syntax-highlighter/dist/esm/languages/prism/css'
import diff from 'react-syntax-highlighter/dist/esm/languages/prism/diff'
import docker from 'react-syntax-highlighter/dist/esm/languages/prism/docker'
import go from 'react-syntax-highlighter/dist/esm/languages/prism/go'
import ini from 'react-syntax-highlighter/dist/esm/languages/prism/ini'
import java from 'react-syntax-highlighter/dist/esm/languages/prism/java'
import javascript from 'react-syntax-highlighter/dist/esm/languages/prism/javascript'
import json from 'react-syntax-highlighter/dist/esm/languages/prism/json'
import jsx from 'react-syntax-highlighter/dist/esm/languages/prism/jsx'
import kotlin from 'react-syntax-highlighter/dist/esm/languages/prism/kotlin'
import lua from 'react-syntax-highlighter/dist/esm/languages/prism/lua'
import makefile from 'react-syntax-highlighter/dist/esm/languages/prism/makefile'
import markdown from 'react-syntax-highlighter/dist/esm/languages/prism/markdown'
import markup from 'react-syntax-highlighter/dist/esm/languages/prism/markup'
import objectivec from 'react-syntax-highlighter/dist/esm/languages/prism/objectivec'
import perl from 'react-syntax-highlighter/dist/esm/languages/prism/perl'
import php from 'react-syntax-highlighter/dist/esm/languages/prism/php'
import powershell from 'react-syntax-highlighter/dist/esm/languages/prism/powershell'
import python from 'react-syntax-highlighter/dist/esm/languages/prism/python'
import ruby from 'react-syntax-highlighter/dist/esm/languages/prism/ruby'
import rust from 'react-syntax-highlighter/dist/esm/languages/prism/rust'
import scala from 'react-syntax-highlighter/dist/esm/languages/prism/scala'
import sql from 'react-syntax-highlighter/dist/esm/languages/prism/sql'
import swift from 'react-syntax-highlighter/dist/esm/languages/prism/swift'
import tsx from 'react-syntax-highlighter/dist/esm/languages/prism/tsx'
import typescript from 'react-syntax-highlighter/dist/esm/languages/prism/typescript'
import yaml from 'react-syntax-highlighter/dist/esm/languages/prism/yaml'
import { PRISM_LANGUAGE_NAMES_BY_LOADER } from './prismLanguageAliases'

const LANGUAGES: Record<string, Parameters<typeof PrismLight.registerLanguage>[1]> = {
    markup, css, clike, javascript, typescript, jsx, tsx,
    python, java, go, rust, kotlin, swift, scala,
    c, cpp, csharp, objectivec,
    php, ruby, perl, lua,
    bash, powershell, sql, json, yaml, markdown, docker, makefile, ini, diff,
}

for (const [name, language] of Object.entries(LANGUAGES)) {
    PrismLight.registerLanguage(name, language)
}

/** 同步注册的语言名，供语言检测候选的对账测试消费。 */
export const REGISTERED_LANGUAGE_NAMES: ReadonlySet<string> = new Set(Object.keys(LANGUAGES))

const PRISM_LOADERS_BY_LANGUAGE = new Map(
    Object.entries(prismLoaders).flatMap(([key, load]) =>
        (PRISM_LANGUAGE_NAMES_BY_LOADER[key] ?? [key]).map(name => [name, { key, load }] as const),
    ),
)
const ready = new Set(REGISTERED_LANGUAGE_NAMES)
const pending = new Map<string, Promise<boolean>>()
const ALREADY_LOADED = Promise.resolve(true)

/** 没有语法（未知、未加载或加载失败）时，不探测代码内容，直接显示原文。 */
export function getExplicitPrismLanguage(language: string): string {
    const entry = PRISM_LOADERS_BY_LANGUAGE.get(language)
    return entry && ready.has(entry.key) ? language : 'text'
}

/** 别名与本名共用一次注册；失败保留素码，下次挂载仍可重试。 */
export function loadExplicitPrismLanguage(language: string): Promise<boolean> | undefined {
    const entry = PRISM_LOADERS_BY_LANGUAGE.get(language)
    if (!entry) return
    // 另一代码块可能在本块渲染后、effect 执行前注册完成；也要通知本块重新渲染。
    if (ready.has(entry.key)) return ALREADY_LOADED
    const { key, load } = entry
    const existing = pending.get(key)
    if (existing) return existing
    const request = load(PrismLight.registerLanguage).then(
        () => {
            ready.add(key)
            return true
        },
        () => false,
    ).finally(() => pending.delete(key))
    pending.set(key, request)
    return request
}
