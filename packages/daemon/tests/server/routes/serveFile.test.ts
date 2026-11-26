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

import { describe, test, expect, beforeEach, afterEach } from 'bun:test'
import { setupTestApp, getAuthToken } from '../helpers/setupTestApp'
import type { SyncEngine } from '../../../src/sync/syncEngine'
import type { Session } from '@mobi/shared'

const mockSession: Session = {
    id: 's1',
    namespace: 'default',
    seq: 1,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    active: true,
    activeAt: Date.now(),
    // cwd = /tmp/test；serve-file 的 relPath 相对它 resolve
    metadata: { path: '/tmp/test', host: 'test-host', flavor: 'claude' },
    metadataVersion: 1,
    agentState: null,
    agentStateVersion: 0,
    running: true,
    runningAt: Date.now(),
    permissionMode: 'default',
}

// 完整文档（带 doctype/html 标记）——serve-file 普通档的默认素材。fragment 自动升档
// （见下方「fragment 自动升档」组）会按内容判定：完整文档原样流式，裸 fragment 才组装。
const FILE_CONTENT = new TextEncoder().encode('<!doctype html><html><body><p>hello</p></body></html>')

// 记录 readFileMeta 收到的 absPath，验证 relPath→absPath 转换（join cwd）
const metaCalls: string[] = []

const mockSyncEngine = {
    resolveSessionAccess: (_id: string, _ns: string) => ({
        ok: true as const,
        sessionId: 's1',
        session: mockSession,
    }),
    executionAccess: {
        readFileMeta: async (_sessionId: string, path: string) => {
            metaCalls.push(path)
            return {
                success: true,
                meta: { mime: 'text/html', size: FILE_CONTENT.byteLength, etag: '5-1' },
            }
        },
        readFileRange: async (_sessionId: string, _path: string, offset: number, length: number) => {
            const chunk = FILE_CONTENT.subarray(offset, offset + length)
            return { success: true, chunk }
        },
    },
} as unknown as SyncEngine

describe('GET /api/sessions/:id/serve-file/* 静态资源（HTML 预览）', () => {
    let app: ReturnType<typeof import('../../../src/web/server').createWebApp>
    let cleanup: () => void

    beforeEach(async () => {
        metaCalls.length = 0
        const setup = await setupTestApp(mockSyncEngine)
        app = setup.app
        cleanup = setup.cleanup
    })

    afterEach(() => {
        cleanup()
        metaCalls.length = 0
    })

    test('相对路径解析：relPath join cwd 后读文件（output/index.html → /tmp/test/output/index.html）', async () => {
        const token = await getAuthToken(app)

        const res = await app.request('/api/sessions/s1/serve-file/output/index.html', {
            headers: { Authorization: `Bearer ${token}` },
        })

        expect(res.status).toBe(200)
        expect(metaCalls).toContain('/tmp/test/output/index.html')
        const buf = new Uint8Array(await res.arrayBuffer())
        // 完整文档原样流式（fragment 才会被自动升档组装，见下方专组）
        expect(new TextDecoder().decode(buf)).toBe('<!doctype html><html><body><p>hello</p></body></html>')
    })

    test('nosniff 头存在（通用静态端点防 MIME 嗅探）', async () => {
        const token = await getAuthToken(app)

        const res = await app.request('/api/sessions/s1/serve-file/index.html', {
            headers: { Authorization: `Bearer ${token}` },
        })

        expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    })

    test('Content-Type 由 meta.mime 决定（text/html）', async () => {
        const token = await getAuthToken(app)

        const res = await app.request('/api/sessions/s1/serve-file/index.html', {
            headers: { Authorization: `Bearer ${token}` },
        })

        expect(res.headers.get('content-type')).toBe('text/html')
    })

    test('HTML 文档注入严格 CSP（connect-src none 禁调 mobi API；script/style https 放行 CDN）', async () => {
        const token = await getAuthToken(app)

        const res = await app.request('/api/sessions/s1/serve-file/index.html', {
            headers: { Authorization: `Bearer ${token}` },
        })

        const csp = res.headers.get('content-security-policy') ?? ''
        // 收窄脚本联网能力：不能 fetch/XHR 调 mobi API
        expect(csp).toContain("connect-src 'none'")
        // 放行同目录（'self'）+ 外部 CDN（https:）脚本与样式
        expect(csp).toContain("script-src 'self' https:")
        expect(csp).toContain("style-src 'self' https:")
    })

    test('HTML 经 read-file 同样注入 CSP——CSP 是「mobi 服务 HTML」的属性而非 serve-file 通道的属性', async () => {
        // 回归：产物卡「浏览器打开/复制链接」走 read-file 通道，此前无任何 CSP，
        // 模型产出的 HTML 在 hub 同源顶层执行脚本可带 httpOnly cookie 调 mobi API。
        // 修复后 CSP 在 serveFileContent 层按 mime 恒注，通道无关。
        const token = await getAuthToken(app)

        const res = await app.request('/api/sessions/s1/read-file?path=/tmp/test/index.html', {
            headers: { Authorization: `Bearer ${token}` },
        })

        expect(res.status).toBe(200)
        const csp = res.headers.get('content-security-policy') ?? ''
        expect(csp).toContain("connect-src 'none'")
        expect(csp).toContain("script-src 'self' https:")
    })

    test('SVG 文档同样注入 CSP——svg 可携带脚本，顶层打开与 HTML 同威胁模型', async () => {
        // 回归：产物白名单里 svg 是 image 分型，但 image/svg+xml 文档可内嵌 <script>，
        // 「复制链接」顶层打开时此前无 CSP——与 HTML 同一漏网。普通位图（png）不注入。
        const svgEngine = {
            ...mockSyncEngine,
            executionAccess: {
                ...mockSyncEngine.executionAccess,
                readFileMeta: async () => ({
                    success: true,
                    meta: { mime: 'image/svg+xml', size: FILE_CONTENT.byteLength, etag: '5-1' },
                }),
            },
        } as unknown as SyncEngine
        const setup = await setupTestApp(svgEngine)
        try {
            const token = await getAuthToken(setup.app)
            const res = await setup.app.request('/api/sessions/s1/read-file?path=/tmp/test/icon.svg', {
                headers: { Authorization: `Bearer ${token}` },
            })
            const csp = res.headers.get('content-security-policy') ?? ''
            expect(csp).toContain("connect-src 'none'")
        } finally {
            setup.cleanup()
        }
    })

    test('非 HTML 子资源（text/css）不注入 CSP——CSP 只作用于预览文档本身', async () => {
        const engine = {
            resolveSessionAccess: (_id: string, _ns: string) => ({
                ok: true as const,
                sessionId: 's1',
                session: mockSession,
            }),
            executionAccess: {
                readFileMeta: async () => ({
                    success: true,
                    meta: { mime: 'text/css', size: FILE_CONTENT.byteLength, etag: '5-1' },
                }),
                readFileRange: async (_s: string, _p: string, offset: number, length: number) => ({
                    success: true,
                    chunk: FILE_CONTENT.subarray(offset, offset + length),
                }),
            },
        } as unknown as SyncEngine
        const setup = await setupTestApp(engine)
        try {
            const token = await getAuthToken(setup.app)
            const res = await setup.app.request('/api/sessions/s1/serve-file/a/b.css', {
                headers: { Authorization: `Bearer ${token}` },
            })
            expect(res.headers.get('content-security-policy')).toBeNull()
        } finally {
            setup.cleanup()
        }
    })

    test('download=1 → content-disposition: attachment（强制下载，避免 top-level 脱离 sandbox）', async () => {
        const token = await getAuthToken(app)

        const res = await app.request('/api/sessions/s1/serve-file/index.html?download=1', {
            headers: { Authorization: `Bearer ${token}` },
        })

        expect(res.status).toBe(200)
        // attachment 触发浏览器下载而非渲染——新标签打开也不执行脚本，保持 sandbox 隔离
        expect(res.headers.get('content-disposition')).toContain('attachment')
    })

    test('边界权威在 CLI：绝对路径（含前导 / 注入）透传 RPC，越界由 validateReadPath 拒绝映射 403', async () => {
        // hub 不再自带 cwd 守卫（双头策略曾把「read-file 能读、预览 403」的不一致
        // 暴露给用户：/tmp 在 CLI 读边界内却被 hub 拦死）。本端只做 relPath→absPath
        // 归一，越界判定单源 CLI validateReadPath；本测试用 mock 模拟 CLI 的
        // ACCESS_DENIED 拒绝，锁定「拒绝结果经 fileMetaHttpStatus 映射 403」的契约。
        const rejectingEngine = {
            ...mockSyncEngine,
            executionAccess: {
                ...mockSyncEngine.executionAccess,
                readFileMeta: async (_sessionId: string, path: string) => {
                    metaCalls.push(path)
                    return { success: false, error: `Access denied: Path '${path}' is outside the working directory`, code: 'ACCESS_DENIED' }
                },
            },
        } as unknown as SyncEngine
        const setup = await setupTestApp(rejectingEngine)
        try {
            const token = await getAuthToken(setup.app)

            // 双斜杠使 path 段以 / 开头，resolve 遇绝对路径会重置 → /etc/passwd
            // （.. 向量在 URL 层就被浏览器/hono 规范化，到不了端点；前导/是真实可达的越界路径）
            const res = await setup.app.request('/api/sessions/s1/serve-file//etc/passwd', {
                headers: { Authorization: `Bearer ${token}` },
            })

            expect(res.status).toBe(403)
            // 请求已透传到 RPC 层（拒绝判定发生在那里）
            expect(metaCalls).toContain('/etc/passwd')
        } finally {
            setup.cleanup()
        }
    })

    test('extra read root（/tmp）在 CLI 读边界内：绝对路径透传后正常预览', async () => {
        // 回归：/tmp 下的 HTML 此前被 hub cwd 守卫 403（read-file 能读、预览不能），现与读边界对齐
        const token = await getAuthToken(app)

        const res = await app.request('/api/sessions/s1/serve-file//tmp/scratch/mockup.html', {
            headers: { Authorization: `Bearer ${token}` },
        })

        expect(res.status).toBe(200)
        expect(metaCalls).toContain('/tmp/scratch/mockup.html')
    })

    test('cwd 子路径正常放行（/tmp/test/a/b.css 在 cwd 内）', async () => {
        const token = await getAuthToken(app)

        const res = await app.request('/api/sessions/s1/serve-file/a/b.css', {
            headers: { Authorization: `Bearer ${token}` },
        })

        expect(res.status).toBe(200)
        expect(metaCalls).toContain('/tmp/test/a/b.css')
    })
})

describe('GET /api/sessions/:id/serve-file/* fragment 自动升档', () => {
    // 裸 fragment（viz 产物形态：无 doctype/html/head/body 标记）——离开气泡 inline
    // （显式 viz=1）的入口（inspector 预览/复制链接直开）没人声明档位，裸渲染样式尽失
    // （.card/.nav-pills 等语义类与 --viz-* token 全靠组装注入）。2026-11-23 用户报。
    const FRAGMENT = new TextEncoder().encode('<div id="root"><nav class="nav-pills">tab</nav></div>')
    const fragmentReads: Array<[number, number]> = []
    beforeEach(() => { fragmentReads.length = 0 })
    const fragmentEngine = {
        resolveSessionAccess: (_id: string, _ns: string) => ({
            ok: true as const,
            sessionId: 's1',
            session: mockSession,
        }),
        executionAccess: {
            readFileMeta: async () => ({
                success: true,
                meta: { mime: 'text/html', size: FRAGMENT.byteLength, etag: '5-1' },
            }),
            readFileRange: async (_s: string, _p: string, offset: number, length: number) => {
                fragmentReads.push([offset, length])
                return { success: true, chunk: FRAGMENT.subarray(offset, offset + length) }
            },
        },
    } as unknown as SyncEngine

    test('text/html 且内容是 fragment → 自动按组装档返回（样式注入，无需 viz=1）', async () => {
        const setup = await setupTestApp(fragmentEngine)
        try {
            const token = await getAuthToken(setup.app)
            const res = await setup.app.request('/api/sessions/s1/serve-file/index.html', {
                headers: { Authorization: `Bearer ${token}` },
            })

            expect(res.status).toBe(200)
            // 组装档响应头形态（与显式 viz=1 一致）
            expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8')
            const body = await res.text()
            // token/工具类已注入（fragment 裸文件里没有这些定义）
            expect(body).toContain('--viz-bg')
            // fragment 原文完整嵌入组装文档
            expect(body).toContain('<div id="root"><nav class="nav-pills">tab</nav></div>')
            expect(fragmentReads).toEqual([[0, FRAGMENT.byteLength]])
        } finally {
            setup.cleanup()
        }
    })

    test('fragment 的 Range 请求按原始文件返回指定字节，不做全文探测', async () => {
        const setup = await setupTestApp(fragmentEngine)
        try {
            const token = await getAuthToken(setup.app)
            const res = await setup.app.request('/api/sessions/s1/serve-file/index.html', {
                headers: { Authorization: `Bearer ${token}`, Range: 'bytes=0-3' },
            })
            expect(res.status).toBe(206)
            expect(res.headers.get('content-range')).toBe(`bytes 0-3/${FRAGMENT.byteLength}`)
            expect(await res.text()).toBe('<div')
            expect(fragmentReads).toEqual([[0, 4]])
        } finally {
            setup.cleanup()
        }
    })

    test('fragment + download=1 → 不升档，取原始字节（下载语义 = 拿原文件）', async () => {
        const setup = await setupTestApp(fragmentEngine)
        try {
            const token = await getAuthToken(setup.app)
            const res = await setup.app.request('/api/sessions/s1/serve-file/index.html?download=1', {
                headers: { Authorization: `Bearer ${token}` },
            })

            expect(res.status).toBe(200)
            expect(res.headers.get('content-disposition')).toContain('attachment')
            const buf = new Uint8Array(await res.arrayBuffer())
            expect(new TextDecoder().decode(buf)).toBe('<div id="root"><nav class="nav-pills">tab</nav></div>')
        } finally {
            setup.cleanup()
        }
    })

    test('显式 viz=1 优先（显式档不经过探测，行为不变）', async () => {
        const setup = await setupTestApp(fragmentEngine)
        try {
            const token = await getAuthToken(setup.app)
            const res = await setup.app.request('/api/sessions/s1/serve-file/index.html?viz=1', {
                headers: { Authorization: `Bearer ${token}` },
            })

            expect(res.status).toBe(200)
            const body = await res.text()
            expect(body).toContain('--viz-bg')
            expect(body).toContain('<div id="root">')
        } finally {
            setup.cleanup()
        }
    })
})

describe('GET /api/sessions/:id/serve-file/* 错误码', () => {
    test('无 token → 401（serve-file 不可绕过鉴权）', async () => {
        const setup = await setupTestApp(mockSyncEngine)
        try {
            const res = await setup.app.request('/api/sessions/s1/serve-file/index.html')
            expect(res.status).toBe(401)
        } finally {
            setup.cleanup()
        }
    })

    test('文件不存在（cli stat 抛 ENOENT，结构化 code）→ 404', async () => {
        const engine = {
            resolveSessionAccess: (_id: string, _ns: string) => ({
                ok: true as const,
                sessionId: 's1',
                session: mockSession,
            }),
            executionAccess: {
    readFileMeta: async () => ({ success: false, error: 'ENOENT: no such file or directory', code: 'ENOENT' }),
                readFileRange: async () => ({ success: true, chunk: new Uint8Array(0) }),
            },
        } as unknown as SyncEngine
        const setup = await setupTestApp(engine)
        try {
            const token = await getAuthToken(setup.app)
            const res = await setup.app.request('/api/sessions/s1/serve-file/missing.html', {
                headers: { Authorization: `Bearer ${token}` },
            })
            expect(res.status).toBe(404)
        } finally {
            setup.cleanup()
        }
    })

    test('非 ENOENT 错误（即使文案含 not found）→ 500，不误判 404', async () => {
        // 回归：旧实现用 /not found|enoent/i 文案正则，会把含 "not found" 的 500 错误误判为 404。
        // 现基于结构化 code，无 code 即 500。
        const engine = {
            resolveSessionAccess: (_id: string, _ns: string) => ({
                ok: true as const,
                sessionId: 's1',
                session: mockSession,
            }),
            executionAccess: {
    readFileMeta: async () => ({ success: false, error: 'registry: foo not found in cache' }),
                readFileRange: async () => ({ success: true, chunk: new Uint8Array(0) }),
            },
        } as unknown as SyncEngine
        const setup = await setupTestApp(engine)
        try {
            const token = await getAuthToken(setup.app)
            const res = await setup.app.request('/api/sessions/s1/serve-file/x.html', {
                headers: { Authorization: `Bearer ${token}` },
            })
            expect(res.status).toBe(500)
        } finally {
            setup.cleanup()
        }
    })

    test('cwd 未知（session.metadata.path 缺失）→ 500', async () => {
        const noCwdSession: Session = { ...mockSession, metadata: null }
        const engine = {
            resolveSessionAccess: (_id: string, _ns: string) => ({
                ok: true as const,
                sessionId: 's1',
                session: noCwdSession,
            }),
            executionAccess: {
    readFileMeta: async () => ({ success: true, meta: { mime: 'text/html', size: 1, etag: 'e' } }),
                readFileRange: async () => ({ success: true, chunk: new Uint8Array(0) }),
            },
        } as unknown as SyncEngine
        const setup = await setupTestApp(engine)
        try {
            const token = await getAuthToken(setup.app)
            const res = await setup.app.request('/api/sessions/s1/serve-file/index.html', {
                headers: { Authorization: `Bearer ${token}` },
            })
            expect(res.status).toBe(500)
        } finally {
            setup.cleanup()
        }
    })
})
