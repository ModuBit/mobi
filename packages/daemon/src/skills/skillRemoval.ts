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

import { existsSync, lstatSync, realpathSync, rmSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { SkillInfo } from '@mobi/shared'
import { daemonLogger } from '../logger'
import type { SkillScanRoots } from './skillScanner'
import { scopeView, type SkillScope } from './skillScope'

type RemovalResult = { ok: true } | { ok: false; status: 409 | 500; error: string }

/**
 * 只卸载扫描命中的 Claude Code 条目，不按 frontmatter 名在各 agent 根内重新寻址。
 * skills.removeSkills 即使限定 claude-code，未探测到其它 agent 安装时仍会删除
 * 共享真身和登记；lock 不记录安装归属，所以 tracked/untracked 都只操作本地条目。
 */
export function removeClaudeSkill(
    skill: Pick<SkillInfo, 'path'>,
    roots: Pick<SkillScanRoots, 'claudeConfigDir' | 'userLockPath'>,
    scope: SkillScope,
): RemovalResult {
    const root = scopeView(roots, scope).skillRoot
    const dir = dirname(skill.path)
    if (dirname(dir) !== root) {
        return { ok: false, status: 409, error: 'Skill is not a direct child of the Claude Code skill root' }
    }

    try {
        // 根本身或其配置目录为链接时，无法确认操作只影响 Claude Code。单项链接不受影响。
        const rootStat = lstatSync(root, { throwIfNoEntry: false })
        const configStat = lstatSync(dirname(root), { throwIfNoEntry: false })
        if (rootStat?.isSymbolicLink() || configStat?.isSymbolicLink()) {
            return { ok: false, status: 409, error: 'Cannot uninstall from a symlinked Claude Code skill root' }
        }

        // 全局配置可直接设到 .agents，项目共享仓也可能反向链接到 .claude/skills。
        // 比较实际根目录，避免把同一目录误认成两份独立安装。
        const sharedRoot = scope.kind === 'global'
            ? join(dirname(roots.userLockPath), 'skills')
            : join(scope.path, '.agents', 'skills')
        if (existsSync(sharedRoot) && realpathSync(sharedRoot) === realpathSync(root)) {
            return { ok: false, status: 409, error: 'Cannot uninstall from the shared agent skill root' }
        }

        const stat = lstatSync(dir, { throwIfNoEntry: false })
        if (stat?.isSymbolicLink()) {
            unlinkSync(dir)
        } else if (stat?.isDirectory()) {
            rmSync(dir, { recursive: true })
        } else {
            return { ok: false, status: 409, error: 'Skill directory no longer exists' }
        }
        daemonLogger.info(`[skills] Claude Code 卸载：${dir}`)
        return { ok: true }
    } catch (error) {
        daemonLogger.warn(`[skills] Claude Code 卸载失败（${dir}）：${String(error)}`)
        return { ok: false, status: 500, error: 'Failed to uninstall the Claude Code skill' }
    }
}
