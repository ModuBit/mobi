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
 * openui_components 核心工具（transport 无关）：openui-lang 组件签名按需检索。
 *
 * 配套 prompt 分层（CC deferred tools 模式）：system prompt 只常驻组件名录
 * （Name — 一句话用途），模型写 openui-lang 前按名录点名要签名——本工具从
 * 生成产物 {@link OPENUI_COMPONENT_CATALOG} 返回精确签名，替代「读整个 skill」
 * 的粗粒度加载。数据与 prompt 同源（同一生成脚本产出），不会漂移。
 *
 * 无会话依赖（不碰 ApiSessionClient / logger），由 mobi-core 的进程内 MCP server 挂载。
 */

import { z } from 'zod'
import {
    OPENUI_COMPONENT_CATALOG,
    OPENUI_FUNCTION_CATALOG,
    type OpenUiCatalogEntry,
} from '../claude/utils/openuiCatalog.generated'
import { textResult, type MobiToolTextResult } from './toolResult'

export const OPENUI_COMPONENTS_TOOL_NAME = 'openui_components' as const

export const OPENUI_COMPONENTS_TOOL_SHAPE = {
    name: OPENUI_COMPONENTS_TOOL_NAME,
    description:
        'Fetch the exact openui-lang component and @-function signatures for the given names ' +
        '(comma-separated, case-insensitive — e.g. "DatePicker, Carousel, @Format"). ' +
        'Each term matches a full name first, falling back to substrings only if no full name matches. ' +
        'Exact matches come before substring matches. ' +
        'Components return their full signature and description; functions return their @signature. ' +
        'Call this BEFORE writing openui-lang code that uses any component or function whose signature ' +
        'is not already in your context.',
    title: 'OpenUI Component & Function Signatures',
    inputSchema: z.object({
        query: z
            .string()
            .min(1)
            .describe('Comma-separated openui-lang names (full names preferred; @ is optional for functions)'),
    }),
} as const

const CATALOG_NAMES = OPENUI_COMPONENT_CATALOG.map((entry) => entry.name)
const FUNCTION_NAMES = OPENUI_FUNCTION_CATALOG.map((entry) => entry.name)

/** 命中上限：单字符/常见词根的子串查询会命中整个 catalog，全量展开签名
 *  一次性灌入数千 token，抵消「名录常驻+按需检索」的分层初衷 */
const MAX_MATCHES = 12

type CatalogMatch = { kind: 'component' | 'function'; entry: OpenUiCatalogEntry; lookupName: string }

const CATALOG: readonly CatalogMatch[] = [
    ...OPENUI_COMPONENT_CATALOG.map((entry) => ({ kind: 'component' as const, entry, lookupName: entry.name.toLowerCase() })),
    ...OPENUI_FUNCTION_CATALOG.map((entry) => ({ kind: 'function' as const, entry, lookupName: entry.name.toLowerCase() })),
]
const EXACT_NAMES = new Set(CATALOG.map(({ lookupName }) => lookupName))

/** 逐词优先匹配完整名，避免截断时同名族或混合查询里的宽泛子串挤掉点名项。 */
function matchCatalog(query: string): CatalogMatch[] {
    const tokens = new Set(query
        .split(/[,，]/)
        .map((t) => t.trim().replace(/^@/, '').toLowerCase())
        .filter(Boolean))
    if (!tokens.size) return []
    const partialTokens = [...tokens].filter((token) => !EXACT_NAMES.has(token))
    const exact: CatalogMatch[] = []
    const partial: CatalogMatch[] = []
    for (const match of CATALOG) {
        if (tokens.has(match.lookupName)) exact.push(match)
        else if (partialTokens.some((token) => match.lookupName.includes(token))) partial.push(match)
    }
    return [...exact, ...partial]
}

export async function executeOpenuiComponents(rawArgs: unknown): Promise<MobiToolTextResult> {
    const parsed = OPENUI_COMPONENTS_TOOL_SHAPE.inputSchema.safeParse(rawArgs)
    if (!parsed.success) {
        return {
            content: [{ type: 'text', text: `invalid arguments (${parsed.error.message})` }],
            isError: true,
        }
    }
    const matched = matchCatalog(parsed.data.query)
    if (!matched.length) {
        // 未命中不是错误：给出全部名录提示，模型可改词重试（零次往返拿不到签名时
        // 的兜底路径是 mobi:openui skill 全文，但先让改名重试更便宜）
        return textResult(
            `No openui component or function matches "${parsed.data.query}". Components:\n${CATALOG_NAMES.join(', ')}\nFunctions:\n${FUNCTION_NAMES.map((n) => '@' + n).join(', ')}`,
        )
    }
    const shown = matched.slice(0, MAX_MATCHES)
    const overflow = matched.length - shown.length
    const footer = overflow > 0
        ? `\n…${overflow} more matches for "${parsed.data.query}" — narrow the query to full or specific names.`
        : ''
    return textResult(
        shown
            .map(({ kind, entry }) =>
                kind === 'function'
                    ? `@${entry.signature}\n  ${entry.description}`
                    : `${entry.signature}\n  ${entry.description}`,
            )
            .join('\n') + footer,
    )
}

/** 统一工具定义，由 mobi-core 通过 toSdkTool 注册。 */
export const openuiComponentsTool = {
    ...OPENUI_COMPONENTS_TOOL_SHAPE,
    execute: executeOpenuiComponents,
}
