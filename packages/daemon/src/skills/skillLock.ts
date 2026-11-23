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
 * skills CLI lock 文件读写与补正（skill-update-rewrite spec 票 03）。
 *
 * 为什么需要补正：GitHub 直连通道（codeload tarball → 本地目录源）经
 * installSkills(mode:'symlink') 安装时，lock 会记成 local 形态——
 * source/sourceType/sourceUrl = 本地路径、skillPath/pluginName 丢失、
 * skillFolderHash 为包自算内容 hash（与 trees API 的 tree sha 不同算法）。
 * 补正 = 安装后立即把这几项写回 GitHub 上游形态，与 clone 路径产出同构
 * （2026-11-20 真机实验锁定字段清单，见 .scratch/skill-update-rewrite/spec.md）。
 *
 * lock 路径与 skills 包对齐：global = ~/.agents/.skill-lock.json；
 * project = <cwd>/skills-lock.json（skillScanner 扫描层同一口径）。
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomic } from '@mobi/node-core/git/atomicWrite'

/** lock 条目用到字段的子集（skills 包写侧其余字段原样保留） */
export interface SkillLockEntry {
    source?: string
    sourceType?: string
    sourceUrl?: string
    /** 钉版 ref（CLI `add owner/repo#v1` 或直连 /tree/<ref> 装）——检测更新须比对同一 ref */
    ref?: string
    skillPath?: string
    skillFolderHash?: string
    pluginName?: string
    installedAt?: string
    updatedAt?: string
    [key: string]: unknown
}

interface SkillLockFile {
    skills: Record<string, SkillLockEntry>
    /** 顶层其余键（version/dismissed/lastSelectedAgents 等）原样保留，不逐一定型 */
    [key: string]: unknown
}

/**
 * scope → lock 路径（与 skillScanner 扫描层同一口径，杜绝 homedir 双真相源）：
 * global 走 scanRoots.userLockPath（缺省 ~/.agents/.skill-lock.json）；
 * workspace 走 <ws>/skills-lock.json。只结构依赖 userLockPath 一项——
 * scanner 消费本模块（读取器/路径单源），反向不引 scanner 避免文件级循环。
 */
export function scopeLockPath(
    roots: { userLockPath: string },
    scope: { kind: 'global' } | { kind: 'workspace'; path: string },
): string {
    return scope.kind === 'global' ? roots.userLockPath : join(scope.path, 'skills-lock.json')
}

/** 读 lock 整文件（文件缺失/损坏 → 仅含空 skills 的骨架；顶层 version/dismissed 等键随文件原样保留） */
export function readSkillLockFile(path: string): SkillLockFile {
    try {
        if (!existsSync(path)) return { skills: {} }
        const parsed = JSON.parse(readFileSync(path, 'utf-8')) as Partial<SkillLockFile>
        if (!parsed?.skills || typeof parsed.skills !== 'object') return { skills: {} }
        return parsed as SkillLockFile
    } catch {
        return { skills: {} }
    }
}

/** 补正载荷：GitHub 上游形态的 lock 字段（installSelectedSkills / reinstallSkill 共用） */
export interface LockCorrection {
    /** owner/repo 短名（lock source 键形态） */
    source: string
    sourceUrl: string
    /** 钉版 ref（源带 #ref 或 /tree/<ref> 时携带；缺省不写，跟随包侧语义） */
    ref?: string
    /** repo 相对 SKILL.md 路径 */
    skillPath: string
    /** 上游 skill 子树 tree sha（= 检测更新的比对基准） */
    skillFolderHash: string
}

/**
 * 安装后批量补正 lock 条目：仅覆盖 GitHub 形态字段，其余（pluginName/installedAt/
 * updatedAt 等）原样保留；条目不存在（异常态：包刚装完必有条目）时以补正字段为
 * 基础新建，不静默丢弃。整文件只读一次写一次——装 N 个不再 N 次全量读写，
 * 读-改-写的竞态窗口也随之收敛到一次。
 */
export async function patchSkillLockEntries(
    path: string,
    corrections: Array<{ name: string; correction: LockCorrection }>,
): Promise<void> {
    if (corrections.length === 0) return
    // 整文件读改写：顶层 version/dismissed/lastSelectedAgents 等非 skills 键原样保留。
    // 读-改-写非原子并发（与 skills 包自身的 lock 写入同级竞态面，安装为低频操作，接受）
    const lock = readSkillLockFile(path)
    for (const { name, correction } of corrections) {
        const prev = lock.skills[name] ?? {}
        // ref 跟源（包侧语义）：源不带钉版时清掉旧 ref（先 #v1 后 HEAD 重装即翻回跟踪最新）；
        // undefined 值经 JSON.stringify 自然丢弃
        lock.skills[name] = { ...prev, sourceType: 'github', ...correction, ref: correction.ref }
    }
    await writeFileAtomic(path, `${JSON.stringify(lock, null, 2)}\n`)
}
