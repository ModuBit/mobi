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

import { Store } from '../../../src/store'
import { createWebApp, createHostApp } from '../../../src/web/server'
import { createConfiguration, resetConfiguration } from '../../../src/configuration'
import type { SSEManager } from '../../../src/sse/sseManager'
import type { VisibilityTracker } from '../../../src/visibility/visibilityTracker'
import type { SyncEngine } from '../../../src/sync/syncEngine'
import type { SkillsDeps } from '../../../src/skills/skillDeps'
import type { McpDeps } from '../../../src/mcp/mcpDeps'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const testJwtSecret = new Uint8Array(32)
crypto.getRandomValues(testJwtSecret)

export const testCliApiToken = 'test-cli-api-token'
export const testWebApiToken = 'test-web-api-token'

/** 进程级隔离 MOBI_HOME：createConfiguration（含 settings 迁移/生成写盘）不得触碰真实 ~/.mobi */
let isolatedHome: string | null = null

function ensureIsolatedMobiHome(): string {
    if (!isolatedHome) {
        isolatedHome = mkdtempSync(join(tmpdir(), 'mobi-hub-test-home-'))
    }
    return isolatedHome
}

export async function setupTestApp(
    syncEngine: SyncEngine | null = null,
    opts: {
        distDirOverride?: string
        store?: Store
        skills?: SkillsDeps
        mcp?: McpDeps
    } = {},
) {
    // 需要「路由 deps.store 与 engine 同库」的测试可注入共享 Store（缺省独立内存库）
    const store = opts.store ?? new Store(':memory:')
    process.env.CLI_API_TOKEN = testCliApiToken
    process.env.WEB_API_TOKEN = testWebApiToken
    // 钉死 publicUrl 为 http：createConfiguration 会读 settings.daemon.json（env > file > default），
    // 若本机配了 https publicUrl(部署用) 会污染 secure cookie 判定 → auth Secure 断言误失败。
    // env 优先级最高,显式设 http 隔离测试环境。
    process.env.MOBI_PUBLIC_URL = 'http://localhost:2222'
    // MOBI_HOME 指向进程级临时目录：配置读/写/迁移全部隔离，绝不落真实用户目录
    process.env.MOBI_HOME = ensureIsolatedMobiHome()
    resetConfiguration()
    await createConfiguration()

    const app = createWebApp({
        getSyncEngine: () => (syncEngine ?? null) as SyncEngine,
        getSseManager: () => null as unknown as SSEManager,
        getVisibilityTracker: () => null as unknown as VisibilityTracker,
        jwtSecret: testJwtSecret,
        store,
        vapidPublicKey: 'test-vapid-public-key',
        // 测试用具体 origin（非 '*'）：web 层 credentials:true 与 '*' 互斥，启动会 throw（assertCorsOriginsForCredentials）
        corsOrigins: ['http://localhost:3000'],
        embeddedAssetMap: null,
        // 注入临时 dist 目录（静态资源 Cache-Control 等测试用），不依赖真实 web/dist 构建
        distDirOverride: opts.distDirOverride,
        // skills 域依赖打包（候选⑤）：扫描根 fixture + API/bundled fail-fast 桩——
        // 测试必须显式注入，防 DI 断链时 default 实现真 clone repo / 真 SDK probe（2026-11-12 实踩）
        skills: {
            scanRoots: opts.skills?.scanRoots,
            bundled: opts.skills?.bundled ?? {
                cachePath: '/dev/null/mobi-test-bundled-cache.json',
                prober: async () => {
                    throw new Error('bundled prober not injected for test')
                },
                versionProber: async () => {
                    throw new Error('bundled version prober not injected for test')
                },
            },
            api: opts.skills?.api ?? {
                resolveRepoSkills: async () => { throw new Error('skills api not injected for test') },
                listInstalledSkillRefs: async () => { throw new Error('skills api not injected for test') },
                installSelectedSkills: async () => { throw new Error('skills api not injected for test') },
                reinstallSkill: async () => { throw new Error('skills api not injected for test') },
                checkSkillUpdate: async () => { throw new Error('skills api not injected for test') },
                searchRegistrySkills: async () => { throw new Error('skills api not injected for test') },
            },
        },
        // mcp 域依赖（读面扫描根 + 写面 CLI runner + 票 02 拨测 + 票 08 OAuth）：
        // 不注入时路由按生产缺省读真实 ~/.claude.json / spawn 真 claude——mcp 路由测试
        // 必须显式注入 fixture 与 fake，其余路由测试不打此端点不受影响；status/oauth
        // 桩 fail-fast 同 skills 范式；OAuth 孤儿清扫只由生产装配层（startWebServer）
        // 显式 start 触发，测试直构 app 不经该路径，不碰 /tmp 真目录
        mcp: {
            scanRoots: opts.mcp?.scanRoots,
            cliRunner: opts.mcp?.cliRunner,
            claudeExecutablePath: opts.mcp?.claudeExecutablePath,
            onUserMcpConfigChanged: opts.mcp?.onUserMcpConfigChanged,
            listInstalledPlugins: opts.mcp?.listInstalledPlugins ?? (async () => { throw new Error('plugin compatibility list not injected for test') }),
            status: opts.mcp?.status ?? {
                prober: async () => {
                    throw new Error('mcp status prober not injected for test')
                },
                versionProber: async () => {
                    throw new Error('mcp version prober not injected for test')
                },
            },
            oauth: {
                callbackBaseUrl: 'http://localhost:2222',
                spawnSession: async () => {
                    throw new Error('mcp oauth spawnSession not injected for test')
                },
                loginSpawn: async () => {
                    throw new Error('mcp oauth loginSpawn not injected for test')
                },
                ...opts.mcp?.oauth,
            },
        },
    })

    // 宿主通道子应用（ticket-21）：/cli/* 已从主 app 迁独立 listener，测试改打这里
    const hostApp = createHostApp({
        getSyncEngine: () => (syncEngine ?? null) as SyncEngine,
        corsOrigins: ['http://localhost:3000'],
    })

    const cleanup = () => {
        store.close()
        delete process.env.CLI_API_TOKEN
        delete process.env.WEB_API_TOKEN
        delete process.env.MOBI_PUBLIC_URL
        delete process.env.MOBI_HOME
        resetConfiguration()
    }

    return { store, app, hostApp, cleanup }
}

export async function getAuthToken(app: ReturnType<typeof createWebApp>): Promise<string> {
    const res = await app.request('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accessToken: testWebApiToken }),
    })
    const body = await res.json() as { token: string }
    return body.token
}
