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
 * lock 读写与补正单测：顶层非 skills 键保留（version/dismissed/lastSelectedAgents）、
 * 目标字段覆盖、其余条目字段（pluginName/installedAt）原样保留。
 */
import { describe, test, expect } from 'bun:test'
import { writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createTempDir } from '@mobi/node-core/utils/tempDir'
import { readSkillLockFile, scopeLockPath, patchSkillLockEntries } from '../../../src/skills/skillLock'

describe('readSkillLockFile', () => {
    test('缺失/损坏 JSON/形状不对 → 空 skills 骨架；正常文件顶层键全量带回', () => {
        const temp = createTempDir('lock-fx')
        try {
            const missing = join(temp.path, 'none.json')
            expect(readSkillLockFile(missing)).toEqual({ skills: {} })

            writeFileSync(join(temp.path, 'bad.json'), '{not json')
            expect(readSkillLockFile(join(temp.path, 'bad.json'))).toEqual({ skills: {} })

            writeFileSync(join(temp.path, 'no-skills.json'), '{"version": 3}')
            expect(readSkillLockFile(join(temp.path, 'no-skills.json'))).toEqual({ skills: {} })

            writeFileSync(join(temp.path, 'full.json'), JSON.stringify({
                version: 3,
                dismissed: ['x'],
                lastSelectedAgents: ['claude-code'],
                skills: { demo: { source: 'a/b' } },
            }))
            const full = readSkillLockFile(join(temp.path, 'full.json'))
            expect(full.skills.demo).toEqual({ source: 'a/b' })
            expect(full.dismissed).toEqual(['x'])
            expect(full.lastSelectedAgents).toEqual(['claude-code'])
        } finally {
            temp.dispose()
        }
    })
})

describe('scopeLockPath', () => {
    test('global 走 roots.userLockPath 单源；workspace 走 <ws>/skills-lock.json', () => {
        expect(scopeLockPath({ userLockPath: '/fx/agents/.skill-lock.json' }, { kind: 'global' }))
            .toBe('/fx/agents/.skill-lock.json')
        expect(scopeLockPath({ userLockPath: '/fx/agents/.skill-lock.json' }, { kind: 'workspace', path: '/fx/ws' }))
            .toBe('/fx/ws/skills-lock.json')
    })
})

describe('patchSkillLockEntries', () => {
    test('批量补正多条目一次写入：覆盖 GitHub 形态字段，pluginName/installedAt 等其余字段与顶层键保留', async () => {
        const temp = createTempDir('lock-patch')
        try {
            const lockPath = join(temp.path, '.skill-lock.json')
            writeFileSync(lockPath, JSON.stringify({
                version: 3,
                dismissed: ['keep-me'],
                skills: {
                    demo: {
                        source: '/tmp/local-src',
                        sourceType: 'local',
                        sourceUrl: '/tmp/local-src',
                        pluginName: 'some-plugin',
                        installedAt: '2026-09-05T00:00:00.000Z',
                        updatedAt: '2026-11-20T00:00:00.000Z',
                        unknownFutureField: 'keep',
                    },
                    other: { source: 'old/other' },
                },
            }))

            const correction = {
                source: 'octocat/repo',
                sourceUrl: 'https://github.com/octocat/repo.git',
                skillPath: 'skills/demo/SKILL.md',
                skillFolderHash: 'TREE_SHA_1',
            }
            await patchSkillLockEntries(lockPath, [
                { name: 'demo', correction },
                // 条目不存在（异常态：包刚装完必有条目）→ 以补正字段为基础新建，不静默丢弃
                { name: 'fresh', correction },
                // 钉版 ref 跟源写入（#ref 或 /tree/<ref> 装的）——检测更新据此比对同一 ref
                { name: 'pinned', correction: { ...correction, ref: 'v1.2.0' } },
            ])

            const after = JSON.parse(readFileSync(lockPath, 'utf-8'))
            expect(after.version).toBe(3)
            expect(after.dismissed).toEqual(['keep-me'])
            expect(after.skills.demo).toMatchObject({
                source: 'octocat/repo',
                sourceType: 'github',
                sourceUrl: 'https://github.com/octocat/repo.git',
                skillPath: 'skills/demo/SKILL.md',
                skillFolderHash: 'TREE_SHA_1',
                pluginName: 'some-plugin',
                installedAt: '2026-09-05T00:00:00.000Z',
                unknownFutureField: 'keep',
            })
            expect(after.skills.other).toEqual({ source: 'old/other' })
            expect(after.skills.fresh).toMatchObject({ sourceType: 'github', ...correction })
            expect(after.skills.pinned).toMatchObject({ sourceType: 'github', ...correction, ref: 'v1.2.0' })
        } finally {
            temp.dispose()
        }
    })
})
