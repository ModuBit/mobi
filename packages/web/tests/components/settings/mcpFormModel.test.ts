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
 * mcpFormModel 纯逻辑单源测试（mcp-mgmt 票 05）：草稿回填、表单↔JSON 双模式切换
 * 不丢数据、校验（与 daemon 同源名称规则 + 必填）、写面请求 DTO 形状。
 */
import { describe, expect, it } from 'vitest'
import type { McpServerInfo } from '@mobi/shared'
import { validateMcpServerName } from '@mobi/shared'
import enLocale from '@/core/config/i18n/locales/en.json'
import {
    applyJsonToForm,
    ccConfigFromDraft,
    createEmptyDraft,
    draftFromServer,
    draftToCreateRequest,
    draftToEditRequest,
    formConfigFromDraft,
    isFormExpressibleConfig,
    isRemoteTransport,
    parseJsonDraft,
    retypeJsonDraft,
    validateDraft,
    wsTemplateJson,
} from '@/features/settings/mcp/mcpFormModel'

function makeServer(config: Record<string, unknown>, name = 'files'): McpServerInfo {
    return { name, scope: 'user', transport: 'stdio', approval: null, conflictScopes: [], config }
}

/** stdio 表单草稿（含 args / env 的全字段） */
function stdioDraft() {
    return {
        ...createEmptyDraft(),
        name: 'files',
        command: 'npx',
        args: ['-y', '@server/files'],
        env: [{ key: 'FILES_ROOT', value: '${HOME}/files' }],
    }
}

describe('草稿回填（draftFromServer）', () => {
    it('stdio 配置回填表单模式：command/args/env 齐全，JSON 文本同步序列化', () => {
        const draft = draftFromServer(makeServer({
            type: 'stdio', command: 'npx', args: ['-y', '@server/files'], env: { FILES_ROOT: '${HOME}/files' },
        }))
        expect(draft.mode).toBe('form')
        expect(draft.transport).toBe('stdio')
        expect(draft.command).toBe('npx')
        expect(draft.args).toEqual(['-y', '@server/files'])
        expect(draft.env).toEqual([{ key: 'FILES_ROOT', value: '${HOME}/files' }])
        expect(draft.jsonText).toContain('"type": "stdio"')
    })

    it('http 配置回填：url + headers', () => {
        const draft = draftFromServer(makeServer(
            { type: 'http', url: 'https://x.example/mcp', headers: { AUTH: 't' } }, 'ctx',
        ))
        expect(draft.mode).toBe('form')
        expect(draft.transport).toBe('http')
        expect(draft.url).toBe('https://x.example/mcp')
        expect(draft.headers).toEqual([{ key: 'AUTH', value: 't' }])
    })

    it('ws 配置落 JSON 模式（表单不可表达）', () => {
        const draft = draftFromServer(makeServer({ type: 'ws', url: 'wss://x' }))
        expect(draft.mode).toBe('json')
        expect(draft.jsonText).toContain('"ws"')
    })

    it('带表单不认识的键的配置落 JSON 模式（表单路径会静默丢键，不许回填）', () => {
        const draft = draftFromServer(makeServer({ type: 'stdio', command: 'npx', oauth: { scopes: ['a'] } }))
        expect(draft.mode).toBe('json')
    })

    it('env 值非字符串（数字）落 JSON 模式', () => {
        const draft = draftFromServer(makeServer({ type: 'stdio', command: 'npx', env: { PORT: 3000 } }))
        expect(draft.mode).toBe('json')
    })
})

describe('表单↔JSON 双模式切换不丢数据', () => {
    it('form → JSON：全部字段序列化进文本', () => {
        const jsonText = JSON.stringify(ccConfigFromDraft(stdioDraft()))
        expect(JSON.parse(jsonText)).toEqual({
            type: 'stdio', command: 'npx', args: ['-y', '@server/files'], env: { FILES_ROOT: '${HOME}/files' },
        })
    })

    it('JSON → form：解析回填全字段（两态往返无损）', () => {
        const draft = stdioDraft()
        const jsonText = JSON.stringify(ccConfigFromDraft(draft), null, 2)
        const applied = applyJsonToForm(draft, jsonText)
        expect(applied).not.toBeNull()
        expect(applied!.command).toBe('npx')
        expect(applied!.args).toEqual(['-y', '@server/files'])
        expect(applied!.env).toEqual([{ key: 'FILES_ROOT', value: '${HOME}/files' }])
        expect(applied!.mode).toBe('form')
    })

    it('非法 JSON 拒绝切换（返回 null，原文本不动）', () => {
        expect(applyJsonToForm(stdioDraft(), '{not json')).toBeNull()
    })

    it('ws 类型拒绝切表单（返回 null）', () => {
        const outcome = applyJsonToForm(stdioDraft(), JSON.stringify({ type: 'ws', url: 'wss://x' }))
        expect(outcome).toBeNull()
    })

    it('表单可表达判定：多余键 / 缺 command 均不可表达', () => {
        expect(isFormExpressibleConfig({ type: 'stdio', command: 'npx' })).toBe(true)
        expect(isFormExpressibleConfig({ type: 'stdio', command: '' })).toBe(false)
        expect(isFormExpressibleConfig({ type: 'stdio', command: 'npx', extra: 1 })).toBe(false)
        expect(isFormExpressibleConfig({ type: 'http', url: 'https://x' })).toBe(true)
        expect(isFormExpressibleConfig({ type: 'sdk' })).toBe(false)
    })

    it('JSON 模式下换传输类型：保留其余字段只换 type；不可解析落模板', () => {
        const jsonDraft = { ...createEmptyDraft(), mode: 'json' as const, jsonText: JSON.stringify({ type: 'http', url: 'https://x', headers: { A: 'b' } }) }
        const retyped = retypeJsonDraft(jsonDraft, 'ws')
        expect(JSON.parse(retyped.jsonText)).toEqual({ type: 'ws', url: 'https://x', headers: { A: 'b' } })

        const broken = retypeJsonDraft({ ...createEmptyDraft(), mode: 'json' as const, jsonText: 'oops' }, 'ws')
        expect(JSON.parse(broken.jsonText)).toEqual({ type: 'ws' })
    })
})

describe('校验（validateDraft）', () => {
    it('空名 / 非法字符 / 保留名（分类走 shared 单源，映射 key + 插值参数）', () => {
        expect(validateDraft({ ...stdioDraft(), name: '' }).name).toEqual({ key: 'settings.mcp.form.nameRequired' })
        expect(validateDraft({ ...stdioDraft(), name: 'a b!' }).name)
            .toEqual({ key: 'settings.mcp.form.nameInvalid', params: { name: 'a b!' } })
        expect(validateDraft({ ...stdioDraft(), name: 'workspace' }).name)
            .toEqual({ key: 'settings.mcp.form.nameReserved', params: { name: 'workspace' } })
    })

    it('stdio 缺 command 拦截；http 缺 url 拦截', () => {
        expect(validateDraft({ ...stdioDraft(), command: ' ' }).command).toEqual({ key: 'settings.mcp.form.commandRequired' })
        const http = validateDraft({ ...createEmptyDraft(), name: 'x', transport: 'http', url: '' })
        expect(http.url).toEqual({ key: 'settings.mcp.form.urlRequired' })
    })

    it('env 行有值无键拦截（不静默丢值）', () => {
        const errors = validateDraft({ ...stdioDraft(), env: [{ key: '', value: 'V' }] })
        expect(errors.envKey).toEqual({ key: 'settings.mcp.form.keyRequired' })
    })

    it('headers 行有值无键拦截', () => {
        const errors = validateDraft({
            ...createEmptyDraft(), name: 'x', transport: 'http', url: 'https://x',
            headers: [{ key: '', value: 'v' }],
        })
        expect(errors.headerKey).toEqual({ key: 'settings.mcp.form.keyRequired' })
    })

    it('JSON 模式：解析失败拦截；合法但表单不可表达（ws）放行——json 通道原样透传', () => {
        expect(validateDraft({ ...stdioDraft(), mode: 'json', jsonText: 'oops' }).json).toEqual({ key: 'settings.mcp.form.jsonInvalid' })
        const wsOk = validateDraft({ ...stdioDraft(), mode: 'json', jsonText: wsTemplateJson('wss://x') })
        expect(wsOk.json).toBeUndefined()
    })

    it('全空键值行不算数据（清洗丢弃）', () => {
        const dto = formConfigFromDraft({ ...stdioDraft(), env: [{ key: '', value: '' }] })
        expect(dto).toEqual({ transport: 'stdio', command: 'npx', args: ['-y', '@server/files'] })
    })
})

describe('写面请求 DTO（draftToCreateRequest / draftToEditRequest）', () => {
    it('form 通道：transport 判别键 + 空 args/env 键省略；user scope 不带 workspaceId', () => {
        const req = draftToCreateRequest({ ...stdioDraft(), args: [], env: [] }, 'user')
        expect(req).toEqual({ mode: 'form', name: 'files', form: { transport: 'stdio', command: 'npx' }, scope: 'user' })
        expect('workspaceId' in req).toBe(false)
    })

    it('json 通道：CC 原生配置原样透传（type 判别键）', () => {
        const req = draftToCreateRequest({
            ...stdioDraft(), mode: 'json', jsonText: wsTemplateJson('wss://x'),
        }, 'user')
        expect(req).toEqual({ mode: 'json', name: 'files', json: { type: 'ws', url: 'wss://x' }, scope: 'user' })
    })

    it('local scope 携带 workspaceId（daemon 落盘 cwd 定位）', () => {
        const req = draftToCreateRequest(stdioDraft(), 'local', 'ws-9')
        expect(req).toEqual({
            mode: 'form', name: 'files', form: expect.objectContaining({ transport: 'stdio' }), scope: 'local', workspaceId: 'ws-9',
        })
    })

    it('编辑请求 body 不带 name（名字取 URL 路径段）', () => {
        const req = draftToEditRequest(stdioDraft(), 'user')
        expect('name' in req).toBe(false)
        expect(req).toEqual({
            mode: 'form', form: { transport: 'stdio', command: 'npx', args: ['-y', '@server/files'], env: { FILES_ROOT: '${HOME}/files' } }, scope: 'user',
        })
    })
})

describe('辅助判定', () => {
    it('远程传输（http/sse/ws）判定：删除弹窗 logout 提示的分流依据', () => {
        expect(isRemoteTransport('http')).toBe(true)
        expect(isRemoteTransport('sse')).toBe(true)
        expect(isRemoteTransport('ws')).toBe(true)
        expect(isRemoteTransport('stdio')).toBe(false)
    })

    it('JSON 解析分流：invalid（语法/非对象）与可解析两态', () => {
        expect(parseJsonDraft('[').ok).toBe(false)
        expect(parseJsonDraft('"str"').ok).toBe(false)
        expect(parseJsonDraft('{"type":"ws"}').ok).toBe(true)
    })
})


describe('locale parity（名称错误文案与 CLI stderr 同源锁定）', () => {
    it('en locale 的 nameInvalid / nameReserved 插值后与 shared validateMcpServerName（CLI 同文）逐字一致', () => {
        // 双语义收口（2026-11-23 架构深化候选 4）：web 呈现走 key，daemon 400 走 CLI 同文——
        // 两面文案一致性由本等式锁定（en 文案即 CLI 原文镜像，i18next 插值占位 {{name}}）
        const form = (enLocale as { settings: { mcp: { form: Record<string, string> } } }).settings.mcp.form
        expect(form.nameInvalid.replace('{{name}}', 'a b!')).toBe(validateMcpServerName('a b!'))
        expect(form.nameReserved.replace('{{name}}', 'workspace')).toBe(validateMcpServerName('workspace'))
        expect(validateMcpServerName('valid-name')).toBeNull()
    })
})
