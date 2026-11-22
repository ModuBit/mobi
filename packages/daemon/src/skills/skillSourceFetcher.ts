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
 * GitHub 源直连取源器（skill-update-rewrite spec 票 02）：
 * trees API（文件树 + tree sha）+ codeload tarball（整仓快照）替代 git clone。
 *
 * 为什么不用 clone：skills 包对白名单外 repo 恒走 git clone，弱网下 git 传输
 * 间歇断流（Recv failure）且撞包内置 90s 超时；本通道 = 两个纯 HTTPS 静态请求
 * （实测 clone 挂的同时 1.6s 完成），其中 trees 1 个吃 API 配额、tarball 免配额。
 *
 * 产出形态与 clone 路径的差异由编排层（skillInventoryClient）做 lock 补正抹平，
 * 本模块只管「取」：树、快照目录、tree sha。
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createTempDir } from '@mobi/node-core/utils/tempDir'

/** GitHub API 基址与认证（env 可覆盖镜像；token 可选，缺省走匿名 60 次/h 配额） */
const GITHUB_API_BASE = process.env.SKILLS_GITHUB_API_BASE || 'https://api.github.com'
const CODELOAD_BASE = process.env.SKILLS_CODELOAD_BASE || 'https://codeload.github.com'

function githubToken(): string | undefined {
    return process.env.GITHUB_TOKEN || process.env.GH_TOKEN || undefined
}

/** 从 github url 提取 owner/repo 短名（与 listSkills 的 source 同形；非 github url 返回 null） */
export function parseGithubSource(source: string): { owner: string; repo: string } | null {
    const https = source.match(/^https?:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/\s#]+?)(?:\.git)?(?:\/.*)?$/)
    if (https) return { owner: https[1], repo: https[2] }
    const ssh = source.match(/^git@github\.com:([^/\s]+)\/([^/\s#]+?)(?:\.git)?$/)
    if (ssh) return { owner: ssh[1], repo: ssh[2] }
    const short = source.match(/^([\w.-]+)\/([\w.-]+)$/)
    if (short) return { owner: short[1], repo: short[2] }
    return null
}

/** trees API 条目（用到字段的子集） */
interface TreeEntry {
    path: string
    mode: string
    type: 'blob' | 'tree' | 'commit'
    sha: string
}

/** trees API 响应投影 */
export interface RepoTree {
    /** HEAD commit sha */
    commit: string
    tree: TreeEntry[]
}

/**
 * 拉仓库文件树（1 个 API 配额请求）。检测更新与安装共用；
 * truncated（>10 万条目/7MB）时树不完整——skill 仓库达不到，防御性抛错交由调用方回退。
 */
export async function fetchRepoTree(owner: string, repo: string): Promise<RepoTree> {
    const headers: Record<string, string> = { Accept: 'application/vnd.github+json' }
    const token = githubToken()
    if (token) headers.Authorization = `Bearer ${token}`

    const res = await fetch(`${GITHUB_API_BASE}/repos/${owner}/${repo}/git/trees/HEAD?recursive=1`, {
        headers,
        signal: AbortSignal.timeout(15_000),
    })
    if (!res.ok) throw new Error(`GitHub trees API ${res.status} for ${owner}/${repo}`)
    const data = (await res.json()) as { sha?: string; tree?: TreeEntry[]; truncated?: boolean }
    if (!data.sha || !Array.isArray(data.tree)) throw new Error(`GitHub trees API malformed response for ${owner}/${repo}`)
    if (data.truncated) throw new Error(`GitHub trees API truncated for ${owner}/${repo}`)
    return { commit: data.sha, tree: data.tree }
}

/**
 * SKILL.md 的 repo 相对路径 → 其所在目录的 tree sha（= lock skillFolderHash 的同源值）。
 * 复刻 skills 包 getSkillFolderHashFromTree 语义：剥 /SKILL.md 后缀后按精确目录名匹配。
 */
export function subtreeSha(tree: RepoTree, skillPath: string): string | null {
    let dir = skillPath.replace(/\\/g, '/')
    if (dir.toLowerCase().endsWith('/skill.md')) dir = dir.slice(0, -'/skill.md'.length)
    else if (dir.toLowerCase().endsWith('skill.md')) dir = dir.slice(0, -'skill.md'.length)
    if (dir.endsWith('/')) dir = dir.slice(0, -1)
    if (!dir) return tree.commit
    return tree.tree.find(e => e.type === 'tree' && e.path === dir)?.sha ?? null
}

/** GitHub 快照：整仓解包目录（本地源）+ 树 + 清理 */
export interface GithubSnapshot {
    /** 本地整仓目录（剥掉 tarball 顶层 {repo}-{ref}/ 前缀后的根） */
    dir: string
    tree: RepoTree
    owner: string
    repo: string
    /** 删除临时目录（幂等） */
    dispose: () => void
}

/**
 * 取整仓快照：trees（树 + sha）+ codeload tarball（免配额整仓压缩包）→ 解包为本地目录。
 * 任一请求失败即抛错——调用方（install/reinstall 编排）据此回退 git clone 路径。
 */
export async function fetchGithubSnapshot(source: string): Promise<GithubSnapshot> {
    const parsed = parseGithubSource(source)
    if (!parsed) throw new Error(`not a github source: ${source}`)
    const { owner, repo } = parsed

    const [tree, tarball] = await Promise.all([
        fetchRepoTree(owner, repo),
        fetch(`${CODELOAD_BASE}/${owner}/${repo}/tar.gz/HEAD`, {
            signal: AbortSignal.timeout(60_000),
        }).then(async res => {
            if (!res.ok) throw new Error(`codeload ${res.status} for ${owner}/${repo}`)
            return new Uint8Array(await res.arrayBuffer())
        }),
    ])

    // tar 包落盘后系统 tar 解包（macOS/Linux/Win10+ 均内置；node 无原生 tar，引库不值）。
    // 临时目录落点与清理由 node-core tempDir 原语收口（OS 自清位置 + dispose 幂等 +
    // 崩溃残留由 OS 定期回收兜底——详见 utils/tempDir.ts 头注释）
    const temp = createTempDir('skills')
    try {
        const gzPath = join(temp.path, 'repo.tar.gz')
        writeFileSync(gzPath, tarball)
        mkdirSync(join(temp.path, 'src'), { recursive: true })
        const extracted = spawnSync('tar', ['-xzf', gzPath, '-C', join(temp.path, 'src')], { encoding: 'utf8' })
        if (extracted.status !== 0) throw new Error(`tar extract failed: ${extracted.stderr}`)
        // tarball 顶层是 {repo}-{ref}/（实测 skills-HEAD/）——剥前缀取真实根
        const entries = readdirSync(join(temp.path, 'src'))
        if (entries.length !== 1) throw new Error(`unexpected tarball layout: ${entries.length} top-level entries`)
        return {
            dir: join(temp.path, 'src', entries[0]),
            tree,
            owner,
            repo,
            dispose: temp.dispose,
        }
    } catch (error) {
        temp.dispose()
        throw error
    }
}

/**
 * 检测更新（spec 票 04 的数据面）：上游 skill 子树 tree sha。
 * 只花 1 个 trees 请求，不下 tarball。skillPath 缺失或上游找不到该目录 → null（判 unknown）。
 */
export async function fetchUpstreamHash(
    source: string,
    skillPath: string,
): Promise<{ upstreamHash: string | null; commit: string }> {
    const parsed = parseGithubSource(source)
    if (!parsed) throw new Error(`not a github source: ${source}`)
    const tree = await fetchRepoTree(parsed.owner, parsed.repo)
    return { upstreamHash: subtreeSha(tree, skillPath), commit: tree.commit }
}
