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
 * McpLoginDialog 组件测试（mcp-mgmt 票 08，方案 C 兜底）：纯呈现（架构深化二轮候选
 * 1）——session 呈现态进、用户意图（提交/关闭）出，发起/失效/视角锚定归授权会话
 * module（其行为覆盖见 useMcpAuthorizeSession.test）。本文件断言呈现映射与守卫：
 * URL/错误/禁用态随 session 各相正确显示，提交钮只在 URL 在位且有输入时可点。
 */
import { describe, expect, it, vi, afterEach } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { McpLoginDialog } from '@/features/settings/mcp/McpLoginDialog'
import type { McpLoginSessionView } from '@/features/settings/mcp/useMcpAuthorizeSession'
import type { McpServerInfo } from '@mobi/shared'

function makeServer(): McpServerInfo {
    return {
        name: 'linear', scope: 'user', transport: 'http', approval: null, conflictScopes: [],
        config: { type: 'http', url: 'https://mcp.linear.app/mcp' },
    }
}

/** 呈现态基底（用例按需覆写字段） */
function makeSession(overrides: Partial<McpLoginSessionView> = {}): McpLoginSessionView {
    return {
        server: makeServer(),
        loginUrl: 'https://idp.test/authorize?client_id=xyz',
        starting: false,
        startError: null,
        submitting: false,
        pastebackError: null,
        ...overrides,
    }
}

function renderDialog(session: McpLoginSessionView | null, onSubmit = vi.fn(), onClose = vi.fn()) {
    render(<McpLoginDialog session={session} onSubmit={onSubmit} onClose={onClose} />)
    return { onSubmit, onClose }
}

afterEach(cleanup)

describe('McpLoginDialog（纯呈现：session → 呈现，意图 → 回调）', () => {
    it('session=null 不渲染', () => {
        renderDialog(null)
        expect(screen.queryByTestId('mcp-login-url')).toBeNull()
        expect(screen.queryByTestId('mcp-login-submit')).toBeNull()
    })

    it('发起完成：授权 URL 展示且可点；错误段不渲染', () => {
        renderDialog(makeSession())
        const url = screen.getByTestId('mcp-login-url')
        expect(url).toHaveAttribute('href', 'https://idp.test/authorize?client_id=xyz')
        expect(url).toHaveAttribute('rel', 'noopener noreferrer')
        expect(screen.queryByText('settings.mcp.login.starting')).toBeNull()
    })

    it('发起在途：starting 提示 + 粘贴输入与提交钮 disabled', () => {
        renderDialog(makeSession({ loginUrl: null, starting: true }))
        expect(screen.getByText('settings.mcp.login.starting')).toBeInTheDocument()
        expect(screen.queryByTestId('mcp-login-url')).toBeNull()
        expect(screen.getByTestId('mcp-login-paste')).toBeDisabled()
        expect(screen.getByTestId('mcp-login-submit')).toBeDisabled()
    })

    it('发起失败：错误原文就地展示，无授权链接', () => {
        renderDialog(makeSession({ loginUrl: null, startError: { response: { data: { error: 'claude mcp login exited 1: not found' } } } }))
        expect(screen.getByText('claude mcp login exited 1: not found')).toBeInTheDocument()
        expect(screen.queryByTestId('mcp-login-url')).toBeNull()
    })

    it('pasteback 失败：错误透传就地展示（弹窗不关由 module 决定）', () => {
        renderDialog(makeSession({ pastebackError: { response: { data: { error: '无进行中的手动授权流程（可能已超时）' } } } }))
        expect(screen.getByText('无进行中的手动授权流程（可能已超时）')).toBeInTheDocument()
    })

    it('空输入：提交钮 disabled 不发意图；修剪后输入 → enabled，提交按修剪值回调', () => {
        const onSubmit = vi.fn()
        renderDialog(makeSession(), onSubmit)
        expect(screen.getByTestId('mcp-login-submit')).toBeDisabled()
        expect(onSubmit).not.toHaveBeenCalled()

        fireEvent.change(screen.getByTestId('mcp-login-paste'), { target: { value: '   ' } })
        expect(screen.getByTestId('mcp-login-submit')).toBeDisabled()

        fireEvent.change(screen.getByTestId('mcp-login-paste'), { target: { value: '  http://localhost:8765/callback?code=abc  ' } })
        expect(screen.getByTestId('mcp-login-submit')).toBeEnabled()
        fireEvent.click(screen.getByTestId('mcp-login-submit'))
        expect(onSubmit).toHaveBeenCalledWith('http://localhost:8765/callback?code=abc')
    })

    it('提交在途：禁用输入，但仍可取消', () => {
        const onClose = vi.fn()
        renderDialog(makeSession({ submitting: true }), vi.fn(), onClose)
        expect(screen.getByTestId('mcp-login-paste')).toBeDisabled()
        fireEvent.click(screen.getByText('common.cancel'))
        expect(onClose).toHaveBeenCalledOnce()
    })

    it('回填失败只提供获取新链接，不允许提交旧值', () => {
        const retry = vi.fn()
        renderDialog(makeSession({ loginUrl: null, retry, pastebackError: Error('failed') }))
        expect(screen.queryByTestId('mcp-login-submit')).toBeNull()
        fireEvent.click(screen.getByText('settings.mcp.login.retry'))
        expect(retry).toHaveBeenCalledOnce()
    })

    it('空闲态：cancel 触发关闭意图', () => {
        const onClose = vi.fn()
        renderDialog(makeSession(), vi.fn(), onClose)
        fireEvent.click(screen.getByText('common.cancel'))
        expect(onClose).toHaveBeenCalled()
    })
})
