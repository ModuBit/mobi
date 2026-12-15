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
 * 验证 bootstrapSession 的工作区归属语义（工作区实体化 Task 6；machineId 门禁
 * 已随 machine 概念移除退场——单机世界工作区恒属本机）：
 * - 带 workspaceId：folders 存在性校验，过滤后冻结进 metadata
 * - primary 缺失 → 硬失败
 * - 不带 workspaceId：游离会话，additionalDirectories 为空、不冻结
 * - resume：回放创建时冻结的 metadata.additionalDirectories
 *
 * @see packages/session/src/agent/sessionFactory.ts
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

// 共享 mock 状态（vi.hoisted 保证 vi.mock 工厂可引用）
const h = vi.hoisted(() => ({
    getOrCreateSession: vi.fn(),
    getSessionByClaudeSessionId: vi.fn(),
    getSessionById: vi.fn(),
    updateMetadata: vi.fn(),
    access: vi.fn()
}))

vi.mock('@mobi/node-core/api/api', () => ({
    ApiClient: {
        create: async () => ({
            getOrCreateSession: h.getOrCreateSession,
            getSessionByClaudeSessionId: h.getSessionByClaudeSessionId,
            getSessionById: h.getSessionById,
            // token 供 ApiSessionClient.create（sessionSyncClient 工厂已拆分，ticket-12）
            token: 'test-token'
        })
    }
}))
// 原 ApiClient.sessionSyncClient 工厂拆分（ticket-12）：mock 跟随新注入点
vi.mock('@/api/apiSession', () => ({
    ApiSessionClient: {
        create: () => ({ updateMetadata: h.updateMetadata }),
        createAttached: async () => ({
            apiSession: { updateMetadata: h.updateMetadata },
            attachedConfig: { permissionMode: 'default', model: null, effort: 'high', fastMode: false, outputStyle: 'Concise' },
        }),
    }
}))

// 会话自报 webhook 已拆到 session 侧（解缠 6），mock 跟随新位置；
// 底层传输 utils/loopbackControlPost 一并桩掉，防测试环境真发 loopback 请求
vi.mock('@/agent/sessionWebhook', () => ({
    notifyRunnerSessionStarted: async () => null
}))
vi.mock('@mobi/node-core/utils/loopbackControlPost', () => ({
    loopbackControlPost: async () => ({ error: 'mocked' })
}))

vi.mock('@mobi/node-core/configuration', () => ({
    configuration: { mobiHomeDir: '/tmp/mobi-home', apiUrl: 'http://hub.test' }
}))

vi.mock('@/workspacePath', () => ({
    runtimePath: () => '/tmp/mobi-runtime'
}))

vi.mock('@mobi/node-core/utils/worktreeEnv', () => ({
    readWorktreeEnv: () => null,
    readGitBranch: () => null
}))

vi.mock('@mobi/node-core/logger', () => ({
    logger: { debug: vi.fn(), warn: vi.fn(), info: vi.fn(), error: vi.fn(), infoDeveloper: vi.fn(), debugLargeJson: vi.fn() }
}))

// mock fs.accessSync：按 exists 集合判定路径存在性
vi.mock('node:fs', async (actual) => ({
    ...await actual<typeof import('node:fs')>(), accessSync: h.access
}))

import { bootstrapSession } from '@/agent/sessionFactory'

function baseWorkspace(overrides: Record<string, unknown> = {}) {
    return {
        id: 'p1',
        namespace: 'default',
        name: 'mobi',
        folders: [
            { path: '/a/mobi', primary: true },
            { path: '/a/shared', primary: false },
            { path: '/gone', primary: false }
        ],
        createdAt: 1,
        updatedAt: 1,
        seq: 0,
        ...overrides
    }
}

function mockSession(overrides: Record<string, unknown> = {}) {
    return {
        id: 's1',
        namespace: 'default',
        seq: 0,
        createdAt: 1,
        updatedAt: 1,
        active: true,
        activeAt: 1,
        metadata: null,
        metadataVersion: 0,
        agentState: null,
        agentStateVersion: 0,
        running: false,
        runningAt: 0,
        tag: 'tag1',
        workspaceId: null,
        ...overrides
    }
}

/** 设定存在的路径集合（其余 fs.access 全部失败） */
function stubExists(paths: string[]) {
    const set = new Set(paths)
    h.access.mockImplementation((p: string) => {
        if (!set.has(p)) throw new Error('ENOENT')
    })
}

beforeEach(() => {
    vi.clearAllMocks()
    h.getSessionByClaudeSessionId.mockResolvedValue(null)
})

describe('bootstrapSession 首次发布会话配置', () => {
    it.each([true, false])('建行时就带上显式选择，无需等待运行态上报（fastMode=%s）', async (fastMode) => {
        h.getOrCreateSession.mockResolvedValue({ ...mockSession(), workspace: null })
        const initialConfig = {
            model: 'custom-model',
            permissionMode: 'bypassPermissions',
            effort: 'high',
            outputStyle: 'Concise',
            fastMode,
        } as const

        await bootstrapSession({
            flavor: 'claude',
            startedBy: 'daemon',
            workingDirectory: '/a/mobi',
            initialConfig,
        })

        expect(h.getOrCreateSession).toHaveBeenCalledWith(expect.objectContaining({ runtimeState: initialConfig }))
    })
})

describe('bootstrapSession 工作区归属', () => {
    it('带 workspaceId：校验通过后冻结 additionalDirectories 并写入 metadata', async () => {
        stubExists(['/a/mobi', '/a/shared'])
        h.getOrCreateSession.mockResolvedValue({
            ...mockSession({ workspaceId: 'p1' }),
            workspace: baseWorkspace()
        })

        const result = await bootstrapSession({
            flavor: 'claude',
            startedBy: 'terminal',
            workingDirectory: '/a/mobi',
            workspaceId: 'p1'
        })

        // workspaceId 透传到 POST /cli/sessions body
        expect(h.getOrCreateSession).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'p1' }))
        // 只保留存在的非 primary 文件夹（/gone 被跳过）
        expect(result.additionalDirectories).toEqual(['/a/shared'])
        // 冻结写入 metadata
        expect(h.updateMetadata).toHaveBeenCalledTimes(1)
        const handler = h.updateMetadata.mock.calls[0][0] as (cur: Record<string, unknown>) => Record<string, unknown>
        expect(handler({ path: '/a/mobi' })).toEqual({
            path: '/a/mobi',
            additionalDirectories: ['/a/shared']
        })
    })

    it('primary 缺失（且非进程 cwd）→ 抛错', async () => {
        stubExists([])
        h.getOrCreateSession.mockResolvedValue({
            ...mockSession({ workspaceId: 'p1' }),
            workspace: baseWorkspace({
                folders: [{ path: '/a/missing-primary', primary: true }]
            })
        })

        await expect(bootstrapSession({
            flavor: 'claude',
            startedBy: 'terminal',
            workingDirectory: '/a/mobi',
            workspaceId: 'p1'
        })).rejects.toThrow(/primary/i)
        expect(h.updateMetadata).not.toHaveBeenCalled()
    })

    it('不带 workspaceId：不冻结、additionalDirectories 为空', async () => {
        stubExists(['/a/mobi'])
        h.getOrCreateSession.mockResolvedValue({
            ...mockSession(),
            workspace: null
        })

        const result = await bootstrapSession({
            flavor: 'claude',
            startedBy: 'terminal',
            workingDirectory: '/a/mobi'
        })

        expect(h.getOrCreateSession).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: undefined }))
        expect(result.additionalDirectories).toEqual([])
        expect(h.updateMetadata).not.toHaveBeenCalled()
    })

    it('resume 已绑工作区的会话（响应带 workspace）：冻结列表优先回放，忽略 workspace、不做 folders 校验、不冻结', async () => {
        // access 全部失败也无所谓——回放分支不读 folders
        stubExists([])
        h.getOrCreateSession.mockResolvedValue({
            ...mockSession({
                workspaceId: 'p1',
                metadata: { path: '/a/mobi', additionalDirectories: ['/frozen'] }
            }),
            workspace: baseWorkspace()
        })

        const result = await bootstrapSession({
            flavor: 'claude',
            startedBy: 'terminal',
            workingDirectory: '/a/mobi',
            claudeArgs: ['--resume', 'cs1']
        })

        expect(result.additionalDirectories).toEqual(['/frozen'])
        expect(h.access).not.toHaveBeenCalled()
        expect(h.updateMetadata).not.toHaveBeenCalled()
    })

    it('resume 已绑会话但无冻结列表：按当前 workspace folders 派生并冻结', async () => {
        stubExists(['/a/mobi', '/a/shared'])
        h.getOrCreateSession.mockResolvedValue({
            ...mockSession({ workspaceId: 'p1', metadata: { path: '/a/mobi' } }),
            workspace: baseWorkspace()
        })

        const result = await bootstrapSession({
            flavor: 'claude',
            startedBy: 'terminal',
            workingDirectory: '/a/mobi',
            claudeArgs: ['--resume', 'cs1']
        })

        expect(result.additionalDirectories).toEqual(['/a/shared'])
        expect(h.updateMetadata).toHaveBeenCalledTimes(1)
        const handler = h.updateMetadata.mock.calls[0][0] as (cur: Record<string, unknown>) => Record<string, unknown>
        expect(handler({ path: '/a/mobi' })).toEqual({
            path: '/a/mobi',
            additionalDirectories: ['/a/shared']
        })
    })

    it('单文件夹工作区（仅 primary=cwd）：派生为空也要冻结 []', async () => {
        stubExists(['/a/mobi'])
        h.getOrCreateSession.mockResolvedValue({
            ...mockSession({ workspaceId: 'p1' }),
            workspace: baseWorkspace({ folders: [{ path: '/a/mobi', primary: true }] })
        })

        const result = await bootstrapSession({
            flavor: 'claude',
            startedBy: 'terminal',
            workingDirectory: '/a/mobi',
            workspaceId: 'p1'
        })

        expect(result.additionalDirectories).toEqual([])
        // 空列表同样冻结：resume 不再重读工作区、不受后续变更影响
        expect(h.updateMetadata).toHaveBeenCalledTimes(1)
        const handler = h.updateMetadata.mock.calls[0][0] as (cur: Record<string, unknown>) => Record<string, unknown>
        expect(handler({ path: '/a/mobi' })).toEqual({
            path: '/a/mobi',
            additionalDirectories: []
        })
    })

    it('resume 冻结空列表的会话（键存在为 []）：回放空、不读工作区、不重写', async () => {
        stubExists([])
        h.getOrCreateSession.mockResolvedValue({
            ...mockSession({
                workspaceId: 'p1',
                metadata: { path: '/a/mobi', additionalDirectories: [] }
            }),
            // 回放分支不读 workspace
            workspace: baseWorkspace()
        })

        const result = await bootstrapSession({
            flavor: 'claude',
            startedBy: 'terminal',
            workingDirectory: '/a/mobi',
            claudeArgs: ['--resume', 'cs1']
        })

        expect(result.additionalDirectories).toEqual([])
        expect(h.access).not.toHaveBeenCalled()
        expect(h.updateMetadata).not.toHaveBeenCalled()
    })

    it('worktree 形态（cwd≠primary）：primary 进入 add-dir 列表并冻结', async () => {
        stubExists(['/a/mobi', '/a/shared'])
        h.getOrCreateSession.mockResolvedValue({
            ...mockSession({ workspaceId: 'p1' }),
            workspace: baseWorkspace()
        })

        // worktree 会话：spawn cwd 是 worktree 路径，primary 是 base 仓库
        const result = await bootstrapSession({
            flavor: 'claude',
            startedBy: 'runner',
            workingDirectory: '/a/mobi/.git/worktrees/wt1',
            workspaceId: 'p1'
        })

        // primary（base 仓库）≠ cwd → 加入；agent 可同时访问 base + worktree
        expect(result.additionalDirectories).toEqual(['/a/mobi', '/a/shared'])
        expect(h.updateMetadata).toHaveBeenCalledTimes(1)
    })

    it('前缀误配回归：/a/mobic 不因前缀匹配 /a/mobi 被当作 cwd', async () => {
        stubExists([])
        h.getOrCreateSession.mockResolvedValue({
            ...mockSession({ workspaceId: 'p1' }),
            workspace: baseWorkspace({ folders: [{ path: '/a/mobic', primary: true }] })
        })

        // 旧 startsWith 启发式会误判 '/a/mobic' 匹配 cwd '/a/mobi' 而放行；
        // 新规则按路径解析精确比较 → primary 非 cwd 且缺失 → 硬失败
        await expect(bootstrapSession({
            flavor: 'claude',
            startedBy: 'terminal',
            workingDirectory: '/a/mobi',
            workspaceId: 'p1'
        })).rejects.toThrow(/primary/i)
    })
})

describe('bootstrapSession 严格绑定原会话', () => {
    it.each([{ claudeArgs: undefined }, { claudeArgs: ['--resume', 'native-row'] }])('只按 Mobi id 注册并回放冻结目录（原生参数 $claudeArgs）', async ({ claudeArgs }) => {
        vi.stubEnv('MOBI_EXISTING_SESSION_ID', 'mobi-row')
        vi.stubEnv('MOBI_SESSION_CREATION_TAG', 'stale-creation-tag')
        try {
            h.getOrCreateSession.mockResolvedValue({
                ...mockSession({ id: 'mobi-row', workspaceId: 'p1', metadata: { additionalDirectories: ['/frozen'] },
                    runtimeState: { permissionMode: 'bypassPermissions', model: 'old', effort: 'low', fastMode: true, outputStyle: 'old' } }),
                workspace: baseWorkspace(),
            })

            const result = await bootstrapSession({ flavor: 'claude', startedBy: 'daemon', claudeArgs, workingDirectory: '/a/mobi' })

            expect(h.getSessionByClaudeSessionId).not.toHaveBeenCalled()
            expect(h.getOrCreateSession).toHaveBeenCalledWith(expect.objectContaining({ existingSessionId: 'mobi-row' }))
            expect(h.getOrCreateSession.mock.calls[0]?.[0]).not.toHaveProperty('tag')
            expect(result.attachedConfig).toEqual({ permissionMode: 'default', model: null, effort: 'high', fastMode: false, outputStyle: 'Concise' })
            expect(result.additionalDirectories).toEqual(['/frozen'])
            expect(h.updateMetadata).not.toHaveBeenCalled()
            expect(process.env.MOBI_EXISTING_SESSION_ID).toBeUndefined()
        } finally {
            vi.unstubAllEnvs()
        }
    })

    it('后台预检失败时不注册宿主、不改原行，也不写启动终态', async () => {
        vi.stubEnv('MOBI_EXISTING_SESSION_ID', 'mobi-row')
        try {
            const original = mockSession({ id: 'mobi-row', metadata: { forkFrom: { anchorNativeId: 'gone' } } })
            h.getSessionById.mockResolvedValueOnce(original)
            const validatePrewarmSession = vi.fn(async () => { throw new Error('fork anchor gone') })
            await expect(bootstrapSession({ flavor: 'claude', startedBy: 'daemon', workingDirectory: '/a/mobi', validatePrewarmSession }))
                .rejects.toThrow('fork anchor gone')
            expect(h.getSessionById).toHaveBeenCalledExactlyOnceWith('mobi-row')
            expect(validatePrewarmSession).toHaveBeenCalledExactlyOnceWith(original, '/a/mobi')
            expect(h.getOrCreateSession).not.toHaveBeenCalled()
            expect(h.updateMetadata).not.toHaveBeenCalled()
        } finally {
            vi.unstubAllEnvs()
        }
    })

    it('严格注册失败直接报错，不回退到查找或新建', async () => {
        vi.stubEnv('MOBI_EXISTING_SESSION_ID', 'gone-row')
        try {
            h.getOrCreateSession.mockRejectedValueOnce(new Error('Session not found'))
            await expect(bootstrapSession({ flavor: 'claude', startedBy: 'daemon', claudeArgs: ['--resume', 'native-row'] }))
                .rejects.toThrow('Session not found')
            expect(h.getSessionByClaudeSessionId).not.toHaveBeenCalled()
            expect(h.getOrCreateSession).toHaveBeenCalledTimes(1)
        } finally {
            vi.unstubAllEnvs()
        }
    })

    it.each([
        { startedBy: 'terminal', tag: undefined, expectedTag: 'manual-resume' },
        { startedBy: 'daemon', tag: 'prewarm-handoff', expectedTag: 'prewarm-handoff' },
    ] as const)('$startedBy 的原有注册模式不受继承的严格绑定变量干扰', async ({ startedBy, tag, expectedTag }) => {
        vi.stubEnv('MOBI_EXISTING_SESSION_ID', 'inherited-wrong-row')
        try {
            h.getSessionByClaudeSessionId.mockResolvedValue(mockSession({ active: false, tag: 'manual-resume' }))
            h.getOrCreateSession.mockResolvedValue(mockSession())

            await bootstrapSession({ flavor: 'claude', startedBy, tag, claudeArgs: ['--resume', 'native-row'] })

            expect(h.getOrCreateSession).toHaveBeenCalledWith(expect.objectContaining({ tag: expectedTag }))
            expect(h.getOrCreateSession.mock.calls[0]?.[0]).not.toHaveProperty('existingSessionId')
            expect(process.env.MOBI_EXISTING_SESSION_ID).toBeUndefined()
        } finally {
            vi.unstubAllEnvs()
        }
    })
})

describe('bootstrapSession --resume tag 复用（pending #6）', () => {
    const RESUME_ARGS = ['--resume', 'claude-abc']

    function invokedTag(): string {
        const call = h.getOrCreateSession.mock.calls[0]?.[0] as { tag?: string }
        return call?.tag ?? ''
    }

    it('--resume 命中已有非活跃 Hub session：复用其 tag', async () => {
        stubExists([])
        h.getSessionByClaudeSessionId.mockResolvedValue(
            mockSession({ active: false, tag: 'tag-existing' })
        )
        h.getOrCreateSession.mockResolvedValue(mockSession())

        await bootstrapSession({
            flavor: 'claude',
            startedBy: 'terminal',
            workingDirectory: '/a/mobi',
            claudeArgs: RESUME_ARGS
        })

        expect(invokedTag()).toBe('tag-existing')
    })

    it('已有 Hub session 仍 active（如另一终端挂着）：不复用 tag，新建 session', async () => {
        stubExists([])
        h.getSessionByClaudeSessionId.mockResolvedValue(
            mockSession({ active: true, tag: 'tag-busy' })
        )
        h.getOrCreateSession.mockResolvedValue(mockSession())

        await bootstrapSession({
            flavor: 'claude',
            startedBy: 'terminal',
            workingDirectory: '/a/mobi',
            claudeArgs: RESUME_ARGS
        })

        // 不复用 busy tag；新 tag 是随机 uuid（≠ tag-busy 且非空）
        const tag = invokedTag()
        expect(tag).toBeTruthy()
        expect(tag).not.toBe('tag-busy')
    })

    it('Hub 无对应记录：新建（随机 tag）', async () => {
        stubExists([])
        h.getSessionByClaudeSessionId.mockResolvedValue(null)
        h.getOrCreateSession.mockResolvedValue(mockSession())

        await bootstrapSession({
            flavor: 'claude',
            startedBy: 'terminal',
            workingDirectory: '/a/mobi',
            claudeArgs: RESUME_ARGS
        })

        expect(invokedTag()).toBeTruthy()
        expect(invokedTag()).not.toBe('tag1')
    })
})
