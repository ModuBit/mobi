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
 * 安装形态契约（恒 symlink）：installSelectedSkills / reinstallSkill 调 skills 包
 * installSkills 时必须显式携带 mode: 'symlink'。
 *
 * 背景：包默认 mode 'auto' 在「单目标 agent」下强制 copy——真目录写进
 * ~/.claude/skills 并顶掉既有 symlink，canonical 真身（~/.agents/skills）永不更新。
 * mobi 只面向 claude-code（恒单 agent），故必须显式钉死 symlink（真身 + agent 链接，
 * 与 skills CLI 的默认语义一致）。
 *
 * 注意：bun 的 mock.module 全局生效且不可还原——本文件必须在被测模块 import 前
 * 完成 mock（顶部静态 mock + 动态 import），且同 worker 后续文件对 'skills' 的
 * 解析都会命中 mock（现有测试均注入 fake api，不触真包，无副作用）。
 */
import { describe, test, expect, mock, beforeEach, afterEach } from 'bun:test'

/** installSkills 收到的调用参数存档（每用例重建） */
let captured: Array<{ source: unknown; options: Record<string, unknown> }> = []
/** listSkills 可能返回共享源，即使筛选的 agent 未安装。 */
let listed: Array<{ name: string; source: string; agents: string[] }> = []

// 离线护栏：installSelectedSkills/reinstallSkill 对 GitHub 源先探测直连通道
// （skillSourceFetcher 真 fetch），测试必须 stub 掉 fetch 保证不触外网——
// 抛错即触发「直连失败 → 回退 clone 路径」，恰好覆盖回退分支的 mode 断言
const originalFetch = globalThis.fetch
beforeEach(() => {
    globalThis.fetch = (async () => { throw new Error('offline test') }) as unknown as typeof fetch
})
afterEach(() => {
    globalThis.fetch = originalFetch
})

mock.module('skills', () => ({
    installSkills: async (source: unknown, options: Record<string, unknown>) => {
        captured.push({ source, options })
        return {
            installed: [{ skill: 'demo', agent: 'claude-code', scope: 'global', mode: 'symlink', path: '/tmp/x' }],
            skipped: [],
            failed: [],
        }
    },
    listSkills: async () => ({ skills: listed }),
    // SkillSource 真实形状（clone 回退的 lock 补正读 handle.source/skills；
    // fetch 已 stub，补正在 trees 拉取处 warn 降级，不影响 mode 断言）
    resolveSource: async (source: string) => ({
        source: { input: source, type: 'github', url: `https://github.com/${source}.git` },
        skills: [{ name: 'demo', description: '', path: 'skills/demo' }],
        dispose: async () => {},
    }),
}))

// 动态 import：确保 mock.module 先于 skillInventoryClient 的模块解析生效
const { installSelectedSkills, reinstallSkill, listInstalledSkillRefs, mergeAvailableWithInstalled } = await import('../../../src/skills/skillInventoryClient')

describe('安装形态契约（mode: symlink 恒定）', () => {
    test('installSelectedSkills → installSkills 显式携带 mode symlink（global）', async () => {
        captured = []
        const result = await installSelectedSkills('octocat/repo', ['demo'], { global: true, lockPath: '/tmp/test-lock.json' })
        expect(captured).toHaveLength(1)
        expect(captured[0].options).toMatchObject({ mode: 'symlink', agents: ['claude-code'], scope: 'global' })
        expect(result.installed).toEqual(['demo'])
    })

    test('installSelectedSkills（project + cwd）→ mode symlink 与 cwd 透传并存', async () => {
        captured = []
        await installSelectedSkills('octocat/repo', null, { global: false, cwd: '/tmp/ws', lockPath: '/tmp/test-lock.json' })
        expect(captured[0].options).toMatchObject({ mode: 'symlink', scope: 'project', cwd: '/tmp/ws' })
    })

    test('reinstallSkill → installSkills 显式携带 mode symlink', async () => {
        captured = []
        const result = await reinstallSkill('demo', 'octocat/repo', { global: true, lockPath: '/tmp/test-lock.json' })
        expect(captured).toHaveLength(1)
        expect(captured[0].options).toMatchObject({ mode: 'symlink', agents: ['claude-code'], scope: 'global' })
        expect(result.ok).toBe(true)
    })

    test('reinstallSkill 无来源 → 明确失败（不触 installSkills）', async () => {
        captured = []
        const result = await reinstallSkill('demo', null, { global: true, lockPath: '/tmp/test-lock.json' })
        expect(result.ok).toBe(false)
        expect(result.error).toContain('no recorded source')
        expect(captured).toHaveLength(0)
    })
})

test('卸载后保留的共享源不算 Claude 已装，同名异源仍有覆盖提示', async () => {
    listed = [
        { name: 'shared-only', source: 'example/repo', agents: [] },
        { name: 'other-source', source: 'different/repo', agents: [] },
        { name: 'claude-installed', source: 'example/repo', agents: ['claude-code'] },
    ]
    try {
        const refs = await listInstalledSkillRefs({ global: true })
        const available = mergeAvailableWithInstalled('example/repo', listed.map(skill => ({ name: skill.name, description: '' })), refs, 'global')
        expect(available).toEqual([
            { name: 'shared-only', description: '', installed: false, conflict: false },
            { name: 'other-source', description: '', installed: false, conflict: true },
            { name: 'claude-installed', description: '', installed: true, conflict: false },
        ])
    } finally {
        listed = []
    }
})
