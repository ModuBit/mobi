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

import { describe, it, expect, vi } from 'vitest'
import { MOBI_PREAUTHORIZED_TOOLS, buildSessionMcpServers, INLINE_HOOK_SETTINGS } from '@/mcp/sessionTransports'
import type { ApiSessionClient } from '@/api/apiSession'
import type { Settings } from '@anthropic-ai/claude-agent-sdk'

const fakeClient = { sendClaudeSessionMessage: vi.fn() } as unknown as ApiSessionClient

describe('buildSessionMcpServers', () => {
    it('挂载 mobi-apps + mobi-core 两个 SDK 进程内 server（按职责拆分）', () => {
        const servers = buildSessionMcpServers({
            getClient: () => fakeClient,
            getAgentLocator: () => null,
        })

        const apps = servers['mobi-apps'] as { type: string; name?: string }
        const core = servers['mobi-core'] as { type: string; name?: string }
        expect(apps.type).toBe('sdk')
        expect(apps.name).toBe('mobi-apps')
        expect(core.type).toBe('sdk')
        expect(core.name).toBe('mobi-core')
        expect(Object.keys(servers).sort()).toEqual(['mobi-apps', 'mobi-core'])
    })

    it('会话尚未注册时仍能建立两个 MCP server，不能提前读取会话客户端', () => {
        const getClient = vi.fn(() => { throw Error('会话尚未移交') })
        const servers = buildSessionMcpServers({ getClient, getAgentLocator: () => null })
        expect(Object.keys(servers).sort()).toEqual(['mobi-apps', 'mobi-core'])
        expect(getClient).not.toHaveBeenCalled()
    })

    it('不再产生 HTTP transport（local 模式已退场，tui-fork 票 06）', () => {
        const servers = buildSessionMcpServers({
            getClient: () => fakeClient,
            getAgentLocator: () => null,
        })

        expect(Object.values(servers).every((server) => (server as { type: string }).type === 'sdk')).toBe(true)
    })
})

describe('INLINE_HOOK_SETTINGS', () => {
    it('仅含 crossSessionInbound（官方 settings 键），不含 env 与 hook 条目', () => {
        const settings: Settings = INLINE_HOOK_SETTINGS

        expect(settings).toEqual({ crossSessionInbound: 'accept' })
        expect(Object.keys(settings)).toEqual(['crossSessionInbound'])
    })
})

/**
 * 这份清单由各 server 的工具表**派生**（不是手抄），所以这里钉的不是「有哪些工具」，
 * 而是**派生出来的格式**：`mcp__<server>__<tool>` 是 SDK 的命名法，不是 mobi 的——
 * 写错不会报错，只会静默失效，症状是该工具每次调用弹审批（B 类那样等于编排不可用）。
 */
describe('MOBI_PREAUTHORIZED_TOOLS', () => {
    it('预授权采用 SDK 全名，并包括两个临时敏感信息工具', () => {
        expect([...MOBI_PREAUTHORIZED_TOOLS].sort()).toEqual([
            'mcp__mobi-apps__create_session',
            'mcp__mobi-apps__list_models',
            'mcp__mobi-apps__list_sessions',
            'mcp__mobi-apps__open_in_mobi',
            'mcp__mobi-apps__send_message_to_session',
            'mcp__mobi-core__change_title',
            'mcp__mobi-core__list_secrets',
            'mcp__mobi-core__openui_components',
            'mcp__mobi-core__request_secret',
            'mcp__mobi-core__web_fetch',
            'mcp__mobi-core__web_search',
        ])
    })
})
