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
 * GitHub 直连取源器单测（全离线：fetch stub + 系统 tar 造 fixture tarball）。
 * 覆盖：源解析、tree sha 定位、trees 投影与防御分支、快照解包与清理、上游 hash。
 */
import { describe, test, expect, afterEach } from 'bun:test'
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createTempDir } from '@mobi/node-core/utils/tempDir'
import {
    parseGithubSource,
    subtreeSha,
    fetchRepoTree,
    fetchGithubSnapshot,
    fetchUpstreamHash,
    type RepoTree,
} from '../../../src/skills/skillSourceFetcher'

const originalFetch = globalThis.fetch
afterEach(() => {
    globalThis.fetch = originalFetch as unknown as typeof fetch
})

function stubFetch(handler: (url: string) => Response): void {
    globalThis.fetch = (async (input: string | URL | Request) => handler(String(input))) as unknown as typeof fetch
}

describe('parseGithubSource', () => {
    test('https / ssh / owner-repo 短名均可解析，.git 后缀与路径尾巴剥离', () => {
        expect(parseGithubSource('https://github.com/octocat/repo.git')).toEqual({ owner: 'octocat', repo: 'repo' })
        expect(parseGithubSource('https://github.com/vercel/next.js/tree/main')).toEqual({ owner: 'vercel', repo: 'next.js', ref: 'main' })
        expect(parseGithubSource('git@github.com:octocat/repo.git')).toEqual({ owner: 'octocat', repo: 'repo' })
        expect(parseGithubSource('octocat/repo')).toEqual({ owner: 'octocat', repo: 'repo' })
    })

    test('钉版 ref：#fragment 与 /tree/<ref> 均解析（skills 包 parseSource 同语义）', () => {
        expect(parseGithubSource('anthropics/skills#v1.2.0')).toEqual({ owner: 'anthropics', repo: 'skills', ref: 'v1.2.0' })
        expect(parseGithubSource('https://github.com/o/r#v1')).toEqual({ owner: 'o', repo: 'r', ref: 'v1' })
        expect(parseGithubSource('https://github.com/o/r/tree/v1.2.0')).toEqual({ owner: 'o', repo: 'r', ref: 'v1.2.0' })
        expect(parseGithubSource('git@github.com:o/r.git#dev')).toEqual({ owner: 'o', repo: 'r', ref: 'dev' })
    })

    test('非 github url / 本地路径 → null（调用方据此走 clone 回退）', () => {
        expect(parseGithubSource('https://gitlab.com/a/b')).toBeNull()
        expect(parseGithubSource('/tmp/some-dir')).toBeNull()
        expect(parseGithubSource('not a source')).toBeNull()
    })

    test('代理/镜像 url（路径含 github.com 但非 github 域）→ null：不被劫持为直连', () => {
        expect(parseGithubSource('https://gh-proxy.com/https://github.com/o/r')).toBeNull()
        expect(parseGithubSource('https://gitmirror.com/github.com/o/r')).toBeNull()
    })

    test('直连不承载的语义 → null：tree 后带 subpath、#ref@skillFilter 过滤形态', () => {
        expect(parseGithubSource('https://github.com/o/r/tree/main/skills/sub')).toBeNull()
        expect(parseGithubSource('o/r#v1@demo')).toBeNull()
        expect(parseGithubSource('https://github.com/o/r/blob/main/x.md')).toBeNull()
    })
})

/** 最小树 fixture：skill 目录 + SKILL.md blob */
const fakeTree: RepoTree = {
    commit: 'commitabc',
    tree: [
        { path: 'skills/engineering/demo', mode: '040000', type: 'tree', sha: 'TREE_SHA_DEMO' },
        { path: 'skills/engineering/demo/SKILL.md', mode: '100644', type: 'blob', sha: 'B1' },
        { path: 'skills/engineering/demo/agents', mode: '040000', type: 'tree', sha: 'TREE_SHA_AGENTS' },
        { path: 'skills', mode: '040000', type: 'tree', sha: 'TREE_SHA_ROOT' },
    ],
}

describe('subtreeSha（SKILL.md 路径 → 目录 tree sha，与 skills 包同语义）', () => {
    test('子目录 SKILL.md 剥后缀取目录 sha；根 SKILL.md 取 commit', () => {
        expect(subtreeSha(fakeTree, 'skills/engineering/demo/SKILL.md')).toBe('TREE_SHA_DEMO')
        expect(subtreeSha(fakeTree, 'skills/engineering/demo/agents/SKILL.md')).toBe('TREE_SHA_AGENTS')
        expect(subtreeSha(fakeTree, 'SKILL.md')).toBe('commitabc')
    })

    test('目录不存在 → null（判 unknown）', () => {
        expect(subtreeSha(fakeTree, 'skills/gone/SKILL.md')).toBeNull()
    })
})

describe('fetchRepoTree', () => {
    test('投影 commit + tree；非 2xx / truncated / 缺字段均抛错', async () => {
        stubFetch(url => new Response(JSON.stringify({ sha: 'c1', tree: fakeTree.tree }), { status: 200 }))
        const tree = await fetchRepoTree('octocat', 'repo')
        expect(tree.commit).toBe('c1')

        stubFetch(() => new Response('nope', { status: 404 }))
        await expect(fetchRepoTree('octocat', 'repo')).rejects.toThrow('404')

        stubFetch(() => new Response(JSON.stringify({ sha: 'c1', tree: [], truncated: true }), { status: 200 }))
        await expect(fetchRepoTree('octocat', 'repo')).rejects.toThrow('truncated')

        stubFetch(() => new Response(JSON.stringify({ sha: 'c1' }), { status: 200 }))
        await expect(fetchRepoTree('octocat', 'repo')).rejects.toThrow('malformed')
    })
})

/** 造真 tar.gz fixture（repo-name-HEAD/skills/demo/SKILL.md），喂给 codeload stub */
function makeTarball(): { bytes: Uint8Array; topDir: string } {
    const temp = createTempDir('tar-fx')
    try {
        mkdirSync(join(temp.path, 'repo-name-HEAD', 'skills', 'demo'), { recursive: true })
        writeFileSync(join(temp.path, 'repo-name-HEAD', 'skills', 'demo', 'SKILL.md'), '---\nname: demo\n---\nbody')
        const gz = join(temp.path, 'fixture.tar.gz')
        const packed = spawnSync('tar', ['-czf', gz, '-C', temp.path, 'repo-name-HEAD'], { encoding: 'utf8' })
        if (packed.status !== 0) throw new Error(`fixture tar failed: ${packed.stderr}`)
        return { bytes: new Uint8Array(readFileSync(gz)), topDir: 'repo-name-HEAD' }
    } finally {
        temp.dispose()
    }
}

describe('fetchGithubSnapshot', () => {
    test('trees + tarball → 解包剥顶层目录；dispose 清理；非 github 源抛错', async () => {
        const { bytes } = makeTarball()
        stubFetch(url => {
            if (url.includes('/git/trees/')) {
                return new Response(JSON.stringify({ sha: 'c1', tree: fakeTree.tree }), { status: 200 })
            }
            if (url.includes('codeload.github.com')) {
                return new Response(bytes, { status: 200 })
            }
            return new Response('unexpected', { status: 500 })
        })

        const snapshot = await fetchGithubSnapshot('octocat/repo')
        try {
            expect(snapshot.owner).toBe('octocat')
            expect(existsSync(join(snapshot.dir, 'skills', 'demo', 'SKILL.md'))).toBe(true)
            expect(snapshot.tree.commit).toBe('c1')
        } finally {
            snapshot.dispose()
        }
        expect(existsSync(snapshot.dir)).toBe(false)

        // tarball 顶层异常布局（两目录）→ 抛错并清理
        const multi = createTempDir('tar-multi')
        let bytes2: Uint8Array
        try {
            mkdirSync(join(multi.path, 'a'), { recursive: true })
            mkdirSync(join(multi.path, 'b'), { recursive: true })
            const gz2 = join(multi.path, 'm.tar.gz')
            spawnSync('tar', ['-czf', gz2, '-C', multi.path, 'a', 'b'], { encoding: 'utf8' })
            bytes2 = new Uint8Array(readFileSync(gz2))
        } finally {
            multi.dispose()
        }
        stubFetch(url => url.includes('/git/trees/')
            ? new Response(JSON.stringify({ sha: 'c1', tree: [] }), { status: 200 })
            : new Response(bytes2, { status: 200 }))
        await expect(fetchGithubSnapshot('octocat/repo')).rejects.toThrow('top-level')
    })
})

describe('fetchUpstreamHash', () => {
    test('命中返回子树 sha；上游无该目录返回 null', async () => {
        stubFetch(() => new Response(JSON.stringify({ sha: 'commitabc', tree: fakeTree.tree }), { status: 200 }))
        const hit = await fetchUpstreamHash('octocat/repo', 'skills/engineering/demo/SKILL.md')
        expect(hit).toEqual({ upstreamHash: 'TREE_SHA_DEMO' })

        const miss = await fetchUpstreamHash('octocat/repo', 'skills/gone/SKILL.md')
        expect(miss.upstreamHash).toBeNull()
    })

    test('钉版 ref：trees 按 ref（而非 HEAD）拉取——CLI #ref 装的条目比对同一 ref', async () => {
        let seenUrl = ''
        stubFetch(url => {
            seenUrl = url
            return new Response(JSON.stringify({ sha: 'commitabc', tree: fakeTree.tree }), { status: 200 })
        })
        await fetchUpstreamHash('octocat/repo#v1', 'skills/engineering/demo/SKILL.md', 'v1')
        expect(seenUrl).toContain('/git/trees/v1?')
    })
})
