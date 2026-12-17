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

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TemporarySecretsSection } from '@/features/settings/sections/TemporarySecretsSection'
import { queryKeys } from '@/core/lib/queryKeys'
import { captureAuthGeneration, syncAuthGeneration } from '@/core/data/stores/authGeneration'
import type { TemporarySecretEntry } from '@/core/data/api/types'

const viewport = vi.hoisted(() => ({ mobile: false }))
vi.mock('@/core/data/hooks/useMediaQuery', () => ({
    useMediaQuery: () => !viewport.mobile,
    useIsMobile: () => viewport.mobile,
}))
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, interpolation?: { name?: string }) => interpolation?.name ? `${key} ${interpolation.name}` : key,
        i18n: { resolvedLanguage: 'en' },
    }),
}))
vi.mock('motion/react', async importOriginal => ({
    ...await importOriginal<typeof import('motion/react')>(),
    useReducedMotion: () => true,
}))

const FAKE_VALUE = 'example-only\n第二行🔑'
const PATH = `${window.location.origin}/api/temporary-secrets`
const manage = (suffix: string) => `temporarySecrets.manage.${suffix}`
const form = (suffix: string) => `temporarySecrets.form.${suffix}`

function setup(initial: TemporarySecretEntry[] = [], serverNow = Date.now) {
    let entries = initial
    const network = vi.fn(async (input: string, init?: RequestInit) => {
        if (input === PATH && (!init?.method || init.method === 'GET')) {
            return Response.json({ serverNow: serverNow(), entries: entries.map(entry => ({ ...entry, value: 'unexpected-extra-field' })) })
        }
        if (input === PATH && init?.method === 'POST') {
            const { name, intent } = JSON.parse(init.body as string) as { name: string; intent: 'create' | 'replace' }
            const existing = entries.some(entry => entry.name === name)
            if (intent === 'create' && existing) return Response.json({ error: 'server echoes fake-sensitive-text' }, { status: 409 })
            if (intent === 'replace' && !existing) return new Response(null, { status: 404 })
            const now = serverNow()
            const entry = { name, expiresAt: now + 28_800_000 }
            entries = [...entries.filter(current => current.name !== name), entry]
            return Response.json({ serverNow: now, entry: { ...entry, value: 'unexpected-extra-field' } }, { status: intent === 'create' ? 201 : 200 })
        }
        if (init?.method === 'DELETE') {
            entries = entries.filter(entry => `${PATH}/${entry.name}` !== input)
            return new Response(null, { status: 204 })
        }
        throw new Error('Unexpected request')
    })
    vi.stubGlobal('fetch', network)
    const client = new QueryClient()
    const rendered = render(<QueryClientProvider client={client}><TemporarySecretsSection /></QueryClientProvider>)
    return { ...rendered, network, client, writes: () => network.mock.calls.filter(([, options]) => options?.method && options.method !== 'GET') }
}

async function openCreate() {
    fireEvent.click(screen.getByRole('button', { name: manage('create') }))
    return within(await screen.findByRole('dialog', { name: manage('createTitle') }))
}

async function waitClosed() {
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
}

function fillCreate(panel: ReturnType<typeof within>, name: string, value: string) {
    fireEvent.change(panel.getByRole('textbox', { name: form('name') }), { target: { value: name } })
    fireEvent.change(panel.getByRole('textbox', { name: form('value') }), { target: { value } })
}

beforeEach(() => {
    syncAuthGeneration(true)
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
})

afterEach(() => {
    cleanup()
    syncAuthGeneration(false)
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    viewport.mobile = false
})

describe('临时敏感信息设置', () => {
    it('PC 新增多行文本、显式替换、二次确认移除，Query 仅见元数据', async () => {
        const { client, writes } = setup([{ name: 'expired', expiresAt: Date.now() - 1 }])
        expect(await screen.findByText(manage('empty'))).toBeInTheDocument()
        expect(screen.queryByText('expired')).not.toBeInTheDocument()
        let panel = await openCreate()
        expect(screen.queryByTestId('bottom-sheet-surface')).not.toBeInTheDocument()
        expect(panel.getByRole('textbox', { name: form('value') })).toHaveAccessibleDescription(`${form('scope')} ${form('lineEndingsHint')}`)
        fillCreate(panel, 'service-token', 'example-only\r\n第二行🔑\rthird line')
        fireEvent.click(panel.getByRole('button', { name: manage('create') }))
        await waitClosed()
        expect(await screen.findByText('service-token')).toBeInTheDocument()
        expect(screen.getByText(manage('expiresAt'))).toHaveAttribute('datetime', expect.any(String))
        expect(writes()).toHaveLength(1)
        expect(writes()[0]).toEqual([PATH, expect.objectContaining({
            method: 'POST', credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store',
            body: JSON.stringify({ intent: 'create', name: 'service-token', value: `${FAKE_VALUE}\nthird line` }),
        })])
        expect(client.getQueryData<TemporarySecretEntry[]>(queryKeys.temporarySecrets(captureAuthGeneration()))?.find(entry => entry.name === 'service-token'))
            .toEqual({ name: 'service-token', expiresAt: expect.any(Number), localExpiry: expect.any(Number) })
        expect(client.getMutationCache().getAll()).toHaveLength(0)
        expect(document.body.textContent).not.toContain(FAKE_VALUE)

        fireEvent.click(screen.getByRole('button', { name: `${manage('replaceName')} service-token` }))
        panel = within(await screen.findByRole('dialog', { name: manage('replaceTitle') }))
        const name = panel.getByRole('textbox', { name: form('name') })
        expect(name).toHaveValue('service-token')
        expect(name).toHaveAttribute('readonly')
        expect(panel.getByRole('textbox', { name: form('value') })).toHaveValue('')
        fireEvent.change(panel.getByRole('textbox', { name: form('value') }), { target: { value: 'rotated' } })
        fireEvent.click(panel.getByRole('button', { name: manage('replace') }))
        await waitClosed()
        expect(writes()[1]?.[1]?.body).toBe(JSON.stringify({ intent: 'replace', name: 'service-token', value: 'rotated' }))

        fireEvent.click(screen.getByRole('button', { name: `${manage('removeName')} service-token` }))
        panel = within(await screen.findByRole('dialog', { name: manage('removeTitle') }))
        expect(writes()).toHaveLength(2)
        fireEvent.click(panel.getByRole('button', { name: 'common.cancel' }))
        await waitClosed()
        expect(screen.getByText('service-token')).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: `${manage('removeName')} service-token` }))
        panel = within(await screen.findByRole('dialog', { name: manage('removeTitle') }))
        fireEvent.click(panel.getByRole('button', { name: manage('remove') }))
        await waitClosed()
        expect(await screen.findByText(manage('empty'))).toBeInTheDocument()
        expect(writes()[2]).toEqual([`${PATH}/service-token`, expect.objectContaining({ method: 'DELETE', credentials: 'same-origin' })])
    })

    it('拒绝非法输入；冲突只显示本地错误、不自动覆盖，取消后草稿不恢复', async () => {
        const { writes } = setup([{ name: 'existing', expiresAt: Date.now() + 100_000 }])
        await screen.findByText('existing')
        let panel = await openCreate()
        const submit = panel.getByRole('button', { name: manage('create') })
        fillCreate(panel, 'Bad name', FAKE_VALUE)
        fireEvent.click(submit)
        expect(panel.getByRole('alert')).toHaveTextContent(form('invalidName'))
        for (const invalid of ['', 'a\0b', '\uD800', '密'.repeat(5_462)]) {
            fillCreate(panel, 'existing', invalid)
            fireEvent.click(submit)
            expect(panel.getByRole('alert')).toHaveTextContent(form('invalidValue'))
        }
        expect(writes()).toHaveLength(0)

        fillCreate(panel, 'existing', FAKE_VALUE)
        fireEvent.click(submit)
        expect(await panel.findByRole('alert')).toHaveTextContent(manage('errors.alreadyExists'))
        expect(panel.getByRole('textbox', { name: form('value') })).toHaveValue(FAKE_VALUE)
        expect(document.body.textContent).not.toContain('server echoes fake-sensitive-text')
        expect(writes()).toHaveLength(1)

        fireEvent.click(panel.getByRole('button', { name: 'common.cancel' }))
        await waitClosed()
        panel = await openCreate()
        expect(panel.getByRole('textbox', { name: form('name') })).toHaveValue('')
        expect(panel.getByRole('textbox', { name: form('value') })).toHaveValue('')
    })

    it('保存时收到 403 则提示受信入口，不回显服务端正文', async () => {
        const { network } = setup()
        await screen.findByText(manage('empty'))
        const panel = await openCreate()
        network.mockResolvedValueOnce(new Response('不应回显的错误正文', { status: 403 }))
        fillCreate(panel, 'restricted', FAKE_VALUE)
        fireEvent.click(panel.getByRole('button', { name: manage('create') }))
        expect(await panel.findByRole('alert')).toHaveTextContent(manage('errors.insecureOrigin'))
        expect(screen.queryByText('不应回显的错误正文')).not.toBeInTheDocument()
    })

    it('手机菜单就地变为表单/移除确认；关闭时自动清掉草稿', async () => {
        viewport.mobile = true
        const { container, writes } = setup([{ name: 'service-token', expiresAt: Date.now() + 100_000 }])
        expect(container.querySelector('section')?.lastElementChild).toContainElement(screen.getByRole('button', { name: manage('create') }))
        const menu = await screen.findByRole('button', { name: `${manage('actionsFor')} service-token` })
        expect(screen.queryByRole('button', { name: `${manage('replaceName')} service-token` })).not.toBeInTheDocument()
        fireEvent.click(menu)
        const surface = screen.getByTestId('bottom-sheet-surface')
        fireEvent.click(within(surface).getByRole('button', { name: manage('replace') }))
        const panel = within(await screen.findByRole('dialog', { name: manage('replaceTitle') }))
        expect(screen.getAllByRole('dialog')).toHaveLength(1)
        expect(screen.getByTestId('bottom-sheet-surface')).toBe(surface)
        const value = panel.getByRole('textbox', { name: form('value') })
        fireEvent.change(value, { target: { value: FAKE_VALUE } })
        fireEvent.keyDown(document, { key: 'Escape' })
        if (value.isConnected) expect(value).toHaveValue('')
        await waitClosed()

        fireEvent.click(menu)
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: manage('replace') }))
        expect(screen.getByRole('textbox', { name: form('value') })).toHaveValue('')
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'common.cancel' }))
        await waitClosed()
        fireEvent.click(menu)
        const reopened = screen.getByTestId('bottom-sheet-surface')
        fireEvent.click(within(reopened).getByRole('button', { name: manage('remove') }))
        expect(screen.getByRole('dialog', { name: manage('removeTitle') })).toBe(reopened)
        expect(screen.getAllByRole('dialog')).toHaveLength(1)
        expect(writes()).toHaveLength(0)
        fireEvent.click(within(reopened).getByRole('button', { name: manage('remove') }))
        await waitClosed()
        expect(await screen.findByText(manage('empty'))).toBeInTheDocument()
    })

    it('浏览器时钟领先或回拨都不影响到期，不等清单轮询', async () => {
        vi.useFakeTimers()
        const serverNow = Date.now() - 3_600_000
        const { network } = setup([{ name: 'expiring', expiresAt: serverNow + 10_000 }], () => serverNow)
        await vi.waitFor(() => expect(screen.getByText('expiring')).toBeInTheDocument())
        expect(screen.getByText(manage('expiresAt'))).toHaveAttribute('datetime', new Date(serverNow + 10_000).toISOString())
        vi.setSystemTime(serverNow - 3_600_000)
        await act(async () => vi.advanceTimersByTimeAsync(10_000))
        expect(screen.getByText(manage('empty'))).toBeInTheDocument()
        expect(screen.queryByText('expiring')).not.toBeInTheDocument()
        expect(network).toHaveBeenCalledTimes(1)
    })

    it('移除后，先前发出的读取即使晚到也不恢复该行', async () => {
        const entry = { name: 'about-to-remove', expiresAt: Date.now() + 60_000 }
        const { network, client } = setup([entry])
        await screen.findByText(entry.name)
        const oldRead = Promise.withResolvers<Response>()
        network.mockImplementationOnce(() => oldRead.promise)
        act(() => { void client.refetchQueries({ queryKey: queryKeys.temporarySecrets(captureAuthGeneration()) }) })
        await waitFor(() => expect(network).toHaveBeenCalledTimes(2))
        fireEvent.click(screen.getByRole('button', { name: `${manage('removeName')} ${entry.name}` }))
        const panel = within(await screen.findByRole('dialog', { name: manage('removeTitle') }))
        fireEvent.click(panel.getByRole('button', { name: manage('remove') }))
        await screen.findByText(manage('empty'))
        await act(async () => oldRead.resolve(Response.json({ entries: [entry], serverNow: Date.now() })))
        expect(screen.queryByText(entry.name)).not.toBeInTheDocument()
    })

    it('另一端已移除的条目不因较早保存回执晚到而重新出现', async () => {
        const { network } = setup()
        await screen.findByText(manage('empty'))
        const receipt = Promise.withResolvers<Response>()
        const fresh = Promise.withResolvers<Response>()
        network.mockImplementationOnce(() => receipt.promise).mockImplementationOnce(() => fresh.promise)
        const panel = await openCreate()
        fillCreate(panel, 'removed-elsewhere', FAKE_VALUE)
        fireEvent.click(panel.getByRole('button', { name: manage('create') }))
        const now = Date.now()
        await act(async () => receipt.resolve(Response.json({ serverNow: now, entry: { name: 'removed-elsewhere', expiresAt: now + 60_000 } }, { status: 201 })))
        try {
            // 有意扣住重新读取的结果，检查旧回执本身没有让行重现。
            await waitFor(() => expect(network).toHaveBeenCalledTimes(3))
            expect(screen.queryByText('removed-elsewhere')).not.toBeInTheDocument()
        } finally {
            await act(async () => fresh.resolve(Response.json({ entries: [], serverNow: Date.now() })))
        }
        expect(await screen.findByText(manage('empty'))).toBeInTheDocument()
    })

    it('重新登录后不显示上一登录期的清单或迟到的保存结果', async () => {
        const { network } = setup([{ name: 'old-login-item', expiresAt: Date.now() + 60_000 }])
        await screen.findByText('old-login-item')
        const receipt = Promise.withResolvers<Response>()
        const newList = Promise.withResolvers<Response>()
        network.mockImplementationOnce(() => receipt.promise).mockImplementation(() => newList.promise)
        const panel = await openCreate()
        fillCreate(panel, 'old-login-write', FAKE_VALUE)
        fireEvent.click(panel.getByRole('button', { name: manage('create') }))
        act(() => {
            syncAuthGeneration(false)
            syncAuthGeneration(true)
        })
        const now = Date.now()
        await act(async () => receipt.resolve(Response.json({ serverNow: now, entry: { name: 'old-login-write', expiresAt: now + 60_000 } }, { status: 201 })))
        try {
            expect(screen.queryByText('old-login-item')).not.toBeInTheDocument()
            expect(screen.queryByText('old-login-write')).not.toBeInTheDocument()
        } finally {
            await act(async () => newList.resolve(Response.json({ entries: [{ name: 'new-login-item', expiresAt: now + 60_000 }], serverNow: now })))
        }
        expect(await screen.findByText('new-login-item')).toBeInTheDocument()
    })

    it('离页时中止在途提交；晚到的响应不能恢复旧草稿或追加写入', async () => {
        const { network, unmount, writes } = setup()
        await screen.findByText(manage('empty'))
        const response = Promise.withResolvers<Response>()
        network.mockImplementationOnce(() => response.promise)
        const panel = await openCreate()
        fillCreate(panel, 'in-flight', FAKE_VALUE)
        const submit = panel.getByRole('button', { name: manage('create') })
        fireEvent.click(submit)
        fireEvent.click(submit)
        expect(writes()).toHaveLength(1)
        const signal = writes()[0]?.[1]?.signal
        expect(signal?.aborted).toBe(false)
        unmount()
        expect(signal?.aborted).toBe(true)
        await act(async () => response.resolve(Response.json({ serverNow: Date.now(), entry: { name: 'in-flight', expiresAt: Date.now() + 100_000 } }, { status: 201 })))
        expect(writes()).toHaveLength(1)
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
})
