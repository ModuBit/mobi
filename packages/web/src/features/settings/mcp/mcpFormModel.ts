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
 * MCP 新建/编辑表单的纯逻辑单源（mcp-mgmt 票 05）：草稿状态、表单↔JSON 双模式
 * 序列化（两态切换不丢已填数据）、校验（与 daemon 同源的名称单源 + 必填检查）、
 * 写面请求 DTO 组装。全部纯函数零 React——弹窗组件只做渲染，行为约定由 jsdom
 * 测试直接覆盖本模块与组件两层（mcpView.ts 同手势）。
 *
 * 两个配置形状勿混（票 04 协议）：
 * - form 通道 DTO：判别键 `transport`（McpServerFormConfigSchema，daemon 组装 `claude mcp add`）
 * - json 通道：CC 原生配置对象、判别键 `type`（add-json 原样提交，形状校验由 CLI 继承）
 */
import type {
    McpServerCreateRequest,
    McpServerEditRequest,
    McpServerInfo,
    McpWriteScope,
} from '@mobi/shared'
import { validateMcpServerName } from '@mobi/shared'

/** 写面可选传输类型（sdk 是 mobi 进程内注入，不在写面） */
export const WRITABLE_TRANSPORTS = ['stdio', 'http', 'sse', 'ws'] as const
export type WritableTransport = (typeof WRITABLE_TRANSPORTS)[number]

/** 远程传输（删除确认弹窗的 logout 提示只对远程 server 附带；stdio 本机进程无授权服务器） */
const REMOTE_TRANSPORTS: ReadonlySet<string> = new Set(['http', 'sse', 'ws'])

export function isRemoteTransport(transport: string): boolean {
    return REMOTE_TRANSPORTS.has(transport)
}

/** 表单/JSON 双模式 */
export type McpFormMode = 'form' | 'json'

/** 键值行（env / headers 的行编辑形态；args 复用 value 单侧） */
export interface KeyValueRow {
    key: string
    value: string
}

/** 表单草稿：四个传输的字段组常驻（切传输/切模式不清空——两态切换不丢已填数据） */
export interface McpFormDraft {
    /** 新建可编辑；编辑恒为原名单（编辑 = 同名 remove + re-add，改名即另一 server） */
    name: string
    transport: WritableTransport
    command: string
    args: string[]
    env: KeyValueRow[]
    url: string
    headers: KeyValueRow[]
    /** JSON 模式文本（CC 原生配置，`type` 判别）；常驻序列化.latest，切回表单可恢复 */
    jsonText: string
    mode: McpFormMode
}

/** 校验错误（就地展示：字段级 error / 段级文案，键缺失即不发送） */
export interface McpFormErrors {
    name?: string
    command?: string
    url?: string
    /** env 行键缺失（有值无键） */
    envKey?: string
    /** headers 行键缺失 */
    headerKey?: string
    /** JSON 模式解析失败（提交拦截） */
    json?: string
}

/** ws 的 JSON 起步模板（ws 无表单形态，选它即进 JSON 模式） */
export function wsTemplateJson(url = ''): string {
    return prettyJson({ type: 'ws', url })
}

/** 新建草稿：stdio 起步（最高频），JSON 文本预置 ws 模板（首次切换不空白） */
export function createEmptyDraft(): McpFormDraft {
    return {
        name: '',
        transport: 'stdio',
        command: '',
        args: [],
        env: [],
        url: '',
        headers: [],
        jsonText: wsTemplateJson(),
        mode: 'form',
    }
}

/** 紧凑序列化（JSON.stringify 对 undefined 返回 undefined，兜空串） */
export function prettyJson(value: unknown): string {
    return JSON.stringify(value, null, 2) ?? ''
}

/**
 * 键值行清洗：全空行丢弃（占位行不算数据）；有值无键 = invalid（提交/切换拦截，
 * 不静默丢值——丢一半的键值对比报错更危险）
 */
function cleanRows(rows: KeyValueRow[]): { ok: true; entries: Array<[string, string]> } | { ok: false } {
    const entries: Array<[string, string]> = []
    for (const row of rows) {
        const hasKey = row.key.trim().length > 0
        const hasValue = row.value.length > 0
        if (!hasKey && !hasValue) continue
        if (!hasKey) return { ok: false }
        entries.push([row.key.trim(), row.value])
    }
    return { ok: true, entries }
}

/**
 * 表单字段 → form 通道 DTO（判别键 `transport`；McpServerFormConfigSchema 形状）。
 * ws 无表单形态返回 null（调用方此时应走 json 通道）。空数组/空表省略键——与 CLI
 * add 不带空参同语义。
 */
export function formConfigFromDraft(draft: McpFormDraft): Record<string, unknown> | null {
    if (draft.transport === 'ws') return null
    if (draft.transport === 'stdio') {
        const cleaned = cleanRows(draft.env)
        if (!cleaned.ok) return null
        return {
            transport: 'stdio',
            command: draft.command.trim(),
            ...(draft.args.length > 0 && { args: draft.args }),
            ...(cleaned.entries.length > 0 && { env: Object.fromEntries(cleaned.entries) }),
        }
    }
    const cleaned = cleanRows(draft.headers)
    if (!cleaned.ok) return null
    return {
        transport: draft.transport,
        url: draft.url.trim(),
        ...(cleaned.entries.length > 0 && { headers: Object.fromEntries(cleaned.entries) }),
    }
}

/**
 * 表单字段 → CC 原生配置（判别键 `type`；JSON 模式文本的序列化源）。
 * 与 formConfigFromDraft 只差判别键名——两处保持镜像，改一处必改另一处。
 */
export function ccConfigFromDraft(draft: McpFormDraft): Record<string, unknown> | null {
    const dto = formConfigFromDraft(draft)
    if (!dto) return null
    const { transport, ...rest } = dto as { transport: string } & Record<string, unknown>
    return { type: transport, ...rest }
}

/**
 * CC 配置是否可被表单表达（编辑回填 / JSON 切回表单的判据）。键集合白名单 +
 * 值形状严查：配置里出现表单不认识的键时判 false——表单路径会静默丢掉它们，
 * 这类配置必须留在 JSON 模式原样编辑（不丢数据优先于表单覆盖率）。
 */
export function isFormExpressibleConfig(config: Record<string, unknown>): boolean {
    const type = config.type
    const keys = Object.keys(config)
    if (type === 'stdio') {
        if (keys.some(k => k !== 'type' && k !== 'command' && k !== 'args' && k !== 'env')) return false
        if (typeof config.command !== 'string' || config.command.length === 0) return false
        if (config.args !== undefined && !isStringArray(config.args)) return false
        if (config.env !== undefined && !isStringRecord(config.env)) return false
        return true
    }
    if (type === 'http' || type === 'sse') {
        if (keys.some(k => k !== 'type' && k !== 'url' && k !== 'headers')) return false
        if (typeof config.url !== 'string' || config.url.length === 0) return false
        if (config.headers !== undefined && !isStringRecord(config.headers)) return false
        return true
    }
    return false
}

function isStringArray(value: unknown): value is string[] {
    return Array.isArray(value) && value.every(v => typeof v === 'string')
}

function isStringRecord(value: unknown): value is Record<string, string> {
    if (value == null || typeof value !== 'object' || Array.isArray(value)) return false
    return Object.values(value).every(v => typeof v === 'string')
}

/** 行编辑态：对象 → 键值行 */
function rowsFromRecord(record: Record<string, string> | undefined): KeyValueRow[] {
    return Object.entries(record ?? {}).map(([key, value]) => ({ key, value }))
}

/** 编辑回填：可表单配置进表单模式（JSON 文本同步序列化.latest 供切换）；其余进 JSON 模式 */
export function draftFromServer(server: McpServerInfo): McpFormDraft {
    const config = server.config
    const base: McpFormDraft = {
        name: server.name,
        transport: isWritableTransport(config.type) ? config.type : 'ws',
        command: '',
        args: [],
        env: [],
        url: '',
        headers: [],
        jsonText: prettyJson(config),
        mode: 'json',
    }
    if (!isFormExpressibleConfig(config)) return base

    if (config.type === 'stdio') {
        return {
            ...base,
            transport: 'stdio',
            command: config.command as string,
            args: isStringArray(config.args) ? [...config.args] : [],
            env: rowsFromRecord(isStringRecord(config.env) ? config.env : undefined),
            mode: 'form',
        }
    }
    return {
        ...base,
        transport: config.type as 'http' | 'sse',
        url: config.url as string,
        headers: rowsFromRecord(isStringRecord(config.headers) ? config.headers : undefined),
        mode: 'form',
    }
}

function isWritableTransport(value: unknown): value is WritableTransport {
    return typeof value === 'string' && (WRITABLE_TRANSPORTS as readonly string[]).includes(value)
}

/** JSON 文本解析结果：invalid = 语法错；notFormable = 合法 JSON 但表单不可表达 */
export type JsonParseOutcome =
    | { ok: true; config: Record<string, unknown> }
    | { ok: false; reason: 'invalid' | 'notFormable' }

/** 解析 JSON 模式文本（提交校验只拦 invalid；notFormable 允许提交——json 通道原样透传） */
export function parseJsonDraft(jsonText: string): JsonParseOutcome {
    let parsed: unknown
    try {
        parsed = JSON.parse(jsonText)
    } catch {
        return { ok: false, reason: 'invalid' }
    }
    if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, reason: 'invalid' }
    }
    return { ok: true, config: parsed as Record<string, unknown> }
}

/**
 * JSON → 表单回填（切回表单模式的动作）：可表达才切，字段全量替换——
 * 返回 null = 不可切（调用方留在 JSON 模式并提示，原文本不动，已填数据无损失）
 */
export function applyJsonToForm(draft: McpFormDraft, jsonText: string): McpFormDraft | null {
    const parsed = parseJsonDraft(jsonText)
    if (!parsed.ok || !isFormExpressibleConfig(parsed.config)) return null
    const config = parsed.config
    if (config.type === 'stdio') {
        return {
            ...draft,
            transport: 'stdio',
            command: config.command as string,
            args: isStringArray(config.args) ? [...config.args] : [],
            env: rowsFromRecord(isStringRecord(config.env) ? config.env : undefined),
            jsonText,
            mode: 'form',
        }
    }
    return {
        ...draft,
        transport: config.type as 'http' | 'sse',
        url: config.url as string,
        headers: rowsFromRecord(isStringRecord(config.headers) ? config.headers : undefined),
        jsonText,
        mode: 'form',
    }
}

/**
 * JSON 模式下改传输类型：换 `type` 键并保留其余字段（JSON 是专家通道，字段去留
 * 由用户负责，这里只保证不凭空丢内容）；文本不可解析时落到该类型的起步模板。
 */
export function retypeJsonDraft(draft: McpFormDraft, transport: WritableTransport): McpFormDraft {
    const parsed = parseJsonDraft(draft.jsonText)
    const nextConfig = parsed.ok
        ? { ...parsed.config, type: transport }
        : transport === 'ws'
            ? { type: 'ws' as const }
            : { type: transport }
    return { ...draft, transport, jsonText: prettyJson(nextConfig), mode: 'json' }
}

/** 草稿校验（前端先行拦截；daemon 400 属第二道，错误经弹窗透传展示） */
export function validateDraft(draft: McpFormDraft): McpFormErrors {
    const errors: McpFormErrors = {}
    const name = draft.name.trim()
    // 键只在出错时落（合法字段不得留 undefined 值键——Object.keys 会误判为有错）
    const nameError = name ? validateMcpServerName(name) : 'settings.mcp.form.nameRequired'
    if (nameError) errors.name = nameError

    if (draft.mode === 'json') {
        if (!parseJsonDraft(draft.jsonText).ok) errors.json = 'settings.mcp.form.jsonInvalid'
        return errors
    }

    if (draft.transport === 'stdio') {
        if (!draft.command.trim()) errors.command = 'settings.mcp.form.commandRequired'
        if (!cleanRows(draft.env).ok) errors.envKey = 'settings.mcp.form.keyRequired'
    } else if (draft.transport === 'http' || draft.transport === 'sse') {
        if (!draft.url.trim()) errors.url = 'settings.mcp.form.urlRequired'
        if (!cleanRows(draft.headers).ok) errors.headerKey = 'settings.mcp.form.keyRequired'
    }
    return errors
}

/** scope 落位（本票入口只在个人 tab：恒 user；local 写面随项目 tab 写入口另票接入） */
function writeBase(scope: McpWriteScope, workspaceId?: string) {
    return { scope, ...(scope === 'local' && workspaceId && { workspaceId }) }
}

/** 新建请求（mode=form 走 add 表单通道 / mode=json 走 add-json）。调用前须 validateDraft 通过 */
export function draftToCreateRequest(
    draft: McpFormDraft,
    scope: McpWriteScope,
    workspaceId?: string,
): McpServerCreateRequest {
    const name = draft.name.trim()
    if (draft.mode === 'json') {
        const parsed = parseJsonDraft(draft.jsonText)
        if (!parsed.ok) throw new Error('invalid JSON draft; validateDraft must pass first')
        return { ...writeBase(scope, workspaceId), mode: 'json', name, json: parsed.config }
    }
    const form = formConfigFromDraft(draft)
    if (!form) throw new Error('ws transport has no form config; use the json channel')
    return { ...writeBase(scope, workspaceId), mode: 'form', name, form: form as never }
}

/** 编辑请求（名字取 URL 路径段，body 不带 name；编辑 = remove + re-add） */
export function draftToEditRequest(
    draft: McpFormDraft,
    scope: McpWriteScope,
    workspaceId?: string,
): McpServerEditRequest {
    if (draft.mode === 'json') {
        const parsed = parseJsonDraft(draft.jsonText)
        if (!parsed.ok) throw new Error('invalid JSON draft; validateDraft must pass first')
        return { ...writeBase(scope, workspaceId), mode: 'json', json: parsed.config }
    }
    const form = formConfigFromDraft(draft)
    if (!form) throw new Error('ws transport has no form config; use the json channel')
    return { ...writeBase(scope, workspaceId), mode: 'form', form: form as never }
}
