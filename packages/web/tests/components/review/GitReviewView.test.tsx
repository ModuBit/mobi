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
 * 审查视图组件测试（审查重写 v2 票05，行为等价迁移）：hook 注入假数据，不碰网络。
 * header（目标 Select + 统计）、平铺 Collapse 清单（默认全收起 + 点开懒加载查询）、
 * 空清单态、逐档不可用态、单文件 patch/contents 查询、diff 文件树面板开合与联动。
 * DiffViewer 以桩替换（pierre/codemirror 在 jsdom 下无意义）。
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react'

/** 切换移动 / 桌面：mock useIsMobile 读取此变量（审查树桌面=分栏、移动=Popover 弹层）。
 *  默认桌面——jsdom 的 matchMedia stub 恒 false 会被 useIsMobile 判成移动 */
let mobile = false
vi.mock('@/core/data/hooks/useMediaQuery', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/core/data/hooks/useMediaQuery')>()
    return { ...actual, useIsMobile: () => mobile }
})

vi.mock('react-i18next', async (orig) => {
    const actual = await orig()
    return {
        ...actual,
        useTranslation: () => ({ t: (k: string, opts?: { count?: number }) =>
            k === 'review.fileCount' ? `${opts?.count} 个文件` : k }),
    }
})
vi.mock('@/features/review/DiffViewer', () => ({
    DiffViewer: ({ path, layout }: { path: string; layout: string }) => (
        <div data-testid="diff-viewer-stub" data-path={path} data-layout={layout} />
    ),
}))

import { GitReviewView, type GitReviewDeps } from '@/features/review/GitReviewView'
import { useWorkspaceStore } from '@/core/data/stores/workspaceStore'
import { serializeTargetKey } from '@/core/lib/targetKey'
import type { DiffTarget, ReviewCommit, ReviewFileEntry, ReviewOverview } from '@mobi/shared'

afterEach(cleanup)
beforeEach(() => {
    mobile = false
})

/** ReviewFileEntry 组装（补默认字段，测试只写关心的维度） */
function entry(partial: Partial<ReviewFileEntry> & { path: string }): ReviewFileEntry {
    return {
        previousPath: null,
        kind: 'modify',
        additions: 1,
        deletions: 0,
        binary: false,
        untracked: false,
        oversized: false,
        ...partial,
    }
}

const TURN_FILES: ReviewFileEntry[] = [
    // 真实不变量：CLI 侧按 path localeCompare 排序——b.ts（根目录）在 src/deep/a.ts 前
    entry({ path: 'b.ts', kind: 'add', additions: 4, deletions: 0 }),
    entry({ path: 'src/deep/a.ts', additions: 5, deletions: 3 }),
]
const STAGED_FILES: ReviewFileEntry[] = [entry({ path: 'staged-only.txt', additions: 1, deletions: 1 })]

const COMMITS: ReviewCommit[] = [
    { sha: 'aaaaaaa444444444444444444444444444444444', parentSha: 'bbbbbbb444444444444444444444444444444444', subject: 'feat: add login flow', authorName: 'A', authorTimestamp: 1759000000 },
    { sha: 'ccccccc444444444444444444444444444444444', parentSha: null, subject: 'chore: initial commit', authorName: 'A', authorTimestamp: 1758900000 },
]

const OVERVIEW: ReviewOverview = {
    unavailableScopes: { turn: false, uncommitted: false, unstaged: false, staged: false, commit: false },
    isGitRepository: true,
    scopes: {
        turn: { fileCount: 2, additions: 9, deletions: 3 },
        uncommitted: { fileCount: 1, additions: 1, deletions: 1 },
        unstaged: { fileCount: 1, additions: 1, deletions: 1 },
        staged: { fileCount: 1, additions: 1, deletions: 1 },
    },
    truncated: false,
    targetGeneration: 7,
    turnIndex: 3,
}

const FILES_FOR = (target: DiffTarget | null) => {
    if (target === null) return null
    const files = target.kind === 'turn' ? TURN_FILES : target.kind === 'worktree' && target.area === 'staged' ? STAGED_FILES : TURN_FILES
    return {
        files,
        stats: { files: files.length, additions: files.reduce((s, f) => s + (f.additions ?? 0), 0), deletions: files.reduce((s, f) => s + (f.deletions ?? 0), 0) },
        truncated: false,
        targetGeneration: 7,
    }
}

const TARGET_TURN: DiffTarget = { kind: 'turn' }
const TARGET_STAGED: DiffTarget = { kind: 'worktree', area: 'staged' }

function makeDeps(overrides: {
    overview?: ReviewOverview | undefined
    overviewError?: string | null
    isLoading?: boolean
    filesFor?: (target: DiffTarget | null) => { files: ReviewFileEntry[]; truncated: boolean } | null
    filesLoading?: boolean
    filesError?: string
    contents?: { before: string | null; after: string | null } | null
    patchLoading?: boolean
    patchError?: string
    onQuery?: (path: string | null, target: DiffTarget | null) => void
    running?: boolean | undefined
    refetch?: ReturnType<typeof vi.fn>
    commits?: ReviewCommit[]
    hasNextPage?: boolean
    onLoadMore?: () => void
    onInit?: () => void
}): GitReviewDeps {
    const filesFor = overrides.filesFor ?? FILES_FOR
    const initSpy = overrides.onInit ?? (() => {})
    return {
        useReviewOverview: () => ({ data: overrides.overview, error: overrides.overviewError ?? null, isLoading: overrides.isLoading ?? false, isFetching: false, refetch: overrides.refetch ?? (() => {}) }),
        useReviewFiles: (_sessionId: string, target: DiffTarget | null) => {
            const data = filesFor(target)
            // stats/targetGeneration 测试多数不关心：补默认值
            const normalized = data ? { stats: { files: data.files.length, additions: 0, deletions: 0 }, targetGeneration: 7, ...data } : null
            return { data: normalized ?? undefined, error: overrides.filesError ?? null, isLoading: overrides.filesLoading ?? false }
        },
        useReviewPatch: (_sessionId: string, target: DiffTarget | null, path: string | null) => {
            overrides.onQuery?.(path, target)
            // 对齐 react-query 语义：error 态 data 为 undefined
            const data = path && !overrides.patchError ? { patch: '', previousPath: null, oversized: false, binary: false } : undefined
            return { data: overrides.patchLoading ? undefined : data, error: overrides.patchError ?? null, isLoading: overrides.patchLoading ?? false }
        },
        useReviewContents: (_sessionId: string, _target: DiffTarget | null, path: string | null) => {
            return {
                data: path && overrides.contents !== null ? { before: overrides.contents?.before ?? null, after: overrides.contents?.after ?? null, reason: null } : undefined,
                error: null,
                isLoading: false,
            }
        },
        useReviewCommits: () => ({ data: overrides.commits ?? [], error: null, isLoading: false, loadMore: overrides.onLoadMore ?? (() => {}), hasNextPage: overrides.hasNextPage ?? false, isLoadingMore: false }),
        useReviewInit: () => ({ init: initSpy, isPending: false, error: null, succeededAt: 0 }),
        useSessionRunning: () => overrides.running,
    }
}

/** Collapse 迁移后 aria-expanded 挂在面板头（antd v6）上（头行 label 只承载测试钩子） */
function expandedOf(row: HTMLElement): string | null {
    return row.closest('.ant-collapse-header')?.getAttribute('aria-expanded') ?? null
}

/** 打开范围下拉（uiarc DropdownMenu，触发器在 pointerdown 上开合，click 打不开；
 *  菜单项挂载在打开后的 portal） */
function openScopeDropdown() {
    fireEvent.pointerDown(screen.getByTestId('review-scope-switch'), { button: 0 })
}

/** 当前挂载的菜单项（Radix role=menuitem；子菜单触发器同 role 但带 aria-haspopup） */
function menuItems(): HTMLElement[] {
    return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
}

/** 找子菜单触发器（按文案匹配，「已提交」项） */
function submenuTrigger(): HTMLElement | undefined {
    return menuItems().find((el) => el.getAttribute('aria-haspopup') === 'menu')
}

describe('GitReviewView（hook 注入 v2）', () => {
    it('新卡的精确请求不被较旧、已挂载的总览阻断', () => {
        const target = { kind: 'turn', turnIndex: 4, archiveId: 'sealed-four' } as const
        const filesFor = vi.fn((requested: DiffTarget | null) => requested === target ? FILES_FOR(requested) : null)
        render(<GitReviewView sessionId="s1" target={target} deps={makeDeps({ overview: OVERVIEW, filesFor })} />)
        expect(filesFor).toHaveBeenCalledWith(target)
        expect(screen.queryByText('review.expiredTurn')).toBeNull()
        expect(screen.getAllByTestId('review-file-row')).toHaveLength(2)
    })

    it('精确卡的过期由文件查询确认，即使缓存总览编号相同', () => {
        const target = { kind: 'turn', turnIndex: 3, archiveId: 'expired-three' } as const
        const filesFor = (requested: DiffTarget | null) => ({ ...FILES_FOR(requested)!, files: [], turnExpired: true })
        render(<GitReviewView sessionId="s1" target={target} deps={makeDeps({ overview: OVERVIEW, filesFor })} />)
        expect(screen.getByText('review.expiredTurn')).toBeTruthy()
        expect(screen.queryByTestId('review-file-row')).toBeNull()
        expect(screen.getByTestId('review-scope-switch')).toBeTruthy()
    })
    it('header 统计 + 清单默认全收起；点开才发起 patch/contents 查询（懒加载）', () => {
        const queries: (string | null)[] = []
        render(
            <GitReviewView
                sessionId="s1"
                deps={makeDeps({ overview: OVERVIEW, contents: { before: 'old', after: 'new' }, onQuery: (p) => queries.push(p) })}
            />,
        )

        expect(screen.getByTestId('git-review-view')).toBeDefined()
        expect(screen.getByText('review.scope.lastTurn')).toBeDefined()
        expect(screen.getByText('2 个文件')).toBeDefined()
        const rows = screen.getAllByTestId('review-file-row')
        expect(rows).toHaveLength(2)
        expect(rows[0]!.textContent).toContain('b.ts')
        expect(rows[1]!.textContent).toContain('src/deep/')
        expect(rows[1]!.textContent).toContain('a.ts')

        // 默认全收起：无查询、无 diff 渲染
        expect(queries.filter((q) => q !== null)).toHaveLength(0)
        expect(expandedOf(rows[0]!)).toBe('false')
        expect(screen.queryByTestId('diff-viewer-stub')).toBeNull()

        // 点开即发起查询（target 由视图主体持有，查询只带 path）
        fireEvent.click(rows[0]!)
        const issued = queries.filter((q) => q !== null)
        expect(issued).toHaveLength(1)
        expect(issued[0]).toBe('b.ts')
        expect(expandedOf(rows[0]!)).toBe('true')
        expect(screen.getByTestId('diff-viewer-stub').getAttribute('data-path')).toBe('b.ts')
    })

    it('单击另一文件追加展开（多开不互斥；懒加载只对展开行发起查询）', () => {
        const queries: (string | null)[] = []
        render(
            <GitReviewView
                sessionId="s1"
                deps={makeDeps({ overview: OVERVIEW, contents: { before: '', after: 'new' }, onQuery: (p) => queries.push(p) })}
            />,
        )

        const rows = screen.getAllByTestId('review-file-row')
        fireEvent.click(rows[0]!)
        fireEvent.click(rows[1]!)
        expect(expandedOf(rows[0]!)).toBe('true')
        expect(expandedOf(rows[1]!)).toBe('true')
        expect(queries.at(-1)).toBe('src/deep/a.ts')

        // 再点同一行收起，另一行保持展开
        fireEvent.click(rows[1]!)
        expect(expandedOf(rows[1]!)).toBe('false')
        expect(expandedOf(rows[0]!)).toBe('true')
    })

    it('返回审查后重新打开当前目标里的文件，不把展开状态带到别的目标', () => {
        const deps = makeDeps({ overview: OVERVIEW, contents: { before: '', after: 'new' } })
        const onExpansionChange = vi.fn()
        const first = render(<GitReviewView sessionId="s1" target={TARGET_TURN} deps={deps}
            expansion={null} onExpansionChange={onExpansionChange} />)
        fireEvent.click(screen.getAllByTestId('review-file-row')[1]!)
        const saved = onExpansionChange.mock.lastCall?.[0]
        expect(saved?.paths).toEqual(['src/deep/a.ts'])
        first.unmount()

        const second = render(<GitReviewView sessionId="s1" target={TARGET_TURN} deps={deps} expansion={saved} />)
        expect(expandedOf(screen.getAllByTestId('review-file-row')[1]!)).toBe('true')
        second.rerender(<GitReviewView sessionId="s1" target={TARGET_STAGED} deps={deps} expansion={saved} />)
        expect(screen.getAllByTestId('review-file-row').every((row) => expandedOf(row) === 'false')).toBe(true)
    })

    it('滚动上一轮换轮：同名文件从收起开始，清单与新打开的 diff 均钉在已解析轮次', () => {
        const previousTurn: DiffTarget = { kind: 'turn', turnIndex: 3 }
        const nextTurn: DiffTarget = { kind: 'turn', turnIndex: 4 }
        const filesFor = vi.fn(FILES_FOR)
        const onQuery = vi.fn()
        const view = (overview: ReviewOverview) => (
            <GitReviewView sessionId="s1" deps={makeDeps({ overview, filesFor, onQuery })} />
        )
        const { rerender } = render(view(OVERVIEW))
        expect(filesFor).toHaveBeenLastCalledWith(previousTurn)
        fireEvent.click(screen.getAllByTestId('review-file-row')[0]!)
        expect(onQuery).toHaveBeenLastCalledWith('b.ts', previousTurn)

        // 单纯版本变化不是换轮，既有展开仍保留。
        rerender(view({ ...OVERVIEW, targetGeneration: 8 }))
        expect(expandedOf(screen.getAllByTestId('review-file-row')[0]!)).toBe('true')

        onQuery.mockClear()
        rerender(view({ ...OVERVIEW, turnIndex: 4, targetGeneration: 9 }))
        expect(filesFor).toHaveBeenLastCalledWith(nextTurn)
        const sameFile = screen.getAllByTestId('review-file-row')[0]!
        expect(expandedOf(sameFile)).toBe('false')
        expect(onQuery).not.toHaveBeenCalled()
        fireEvent.click(sameFile)
        expect(onQuery).toHaveBeenLastCalledWith('b.ts', nextTurn)
    })

    it('历史轮归档已过期时不展示最新轮文件，仍可切换到其他范围', () => {
        const filesFor = vi.fn(FILES_FOR)
        render(<GitReviewView sessionId="s1" target={{ kind: 'turn', turnIndex: 2 }}
            deps={makeDeps({ overview: OVERVIEW, filesFor })} />)

        expect(filesFor).toHaveBeenLastCalledWith(null)
        expect(screen.getByText('review.expiredTurn')).toBeDefined()
        expect(screen.queryByTestId('review-file-row')).toBeNull()
        openScopeDropdown()
        expect(menuItems().length).toBeGreaterThan(0)
    })

    it('总览身份未知或清单待定时不发起错轮查询、不覆盖已存展开，原轮清单就绪后恢复', () => {
        const turn: DiffTarget = { kind: 'turn', turnIndex: 3 }
        const saved = { targetKey: serializeTargetKey(turn), paths: ['b.ts'] }
        const filesFor = vi.fn(FILES_FOR)
        const onQuery = vi.fn()
        const onExpansionChange = vi.fn()
        const view = (overrides: Parameters<typeof makeDeps>[0]) => (
            <GitReviewView sessionId="s1" expansion={saved} onExpansionChange={onExpansionChange}
                deps={makeDeps({ filesFor, onQuery, ...overrides })} />
        )
        const { rerender } = render(view({ isLoading: true }))
        expect(filesFor).toHaveBeenLastCalledWith(null)
        expect(onExpansionChange).not.toHaveBeenCalled()

        rerender(view({ overview: { ...OVERVIEW, turnIndex: undefined } }))
        expect(filesFor).toHaveBeenLastCalledWith(null)
        expect(screen.queryByTestId('review-file-row')).toBeNull()
        fireEvent.click(screen.getByTestId('review-collapse-all'))
        expect(onExpansionChange).not.toHaveBeenCalled()
        expect(onQuery).not.toHaveBeenCalled()

        rerender(view({ overview: OVERVIEW, filesFor: () => null, filesLoading: true }))
        expect(onExpansionChange).not.toHaveBeenCalled()
        expect(onQuery).not.toHaveBeenCalled()

        rerender(view({ overview: OVERVIEW }))
        expect(expandedOf(screen.getAllByTestId('review-file-row')[0]!)).toBe('true')
        expect(onQuery).toHaveBeenLastCalledWith('b.ts', turn)
        expect(onExpansionChange).not.toHaveBeenCalled()
    })

    it('新轮总览到达但清单仍在加载，不清除旧轮存档；新轮清单就绪后才清除', () => {
        const saved = { targetKey: serializeTargetKey({ kind: 'turn', turnIndex: 3 }), paths: ['b.ts'] }
        const onExpansionChange = vi.fn()
        const nextOverview = { ...OVERVIEW, turnIndex: 4, targetGeneration: 8 }
        const view = (overrides: Parameters<typeof makeDeps>[0]) => (
            <GitReviewView sessionId="s1" expansion={saved} onExpansionChange={onExpansionChange}
                deps={makeDeps({ overview: nextOverview, ...overrides })} />
        )
        const { rerender } = render(view({ filesFor: () => null, filesLoading: true }))
        fireEvent.click(screen.getByTestId('review-collapse-all'))
        expect(onExpansionChange).not.toHaveBeenCalled()
        rerender(view({}))
        expect(onExpansionChange).toHaveBeenCalledExactlyOnceWith(null)
        expect(expandedOf(screen.getAllByTestId('review-file-row')[0]!)).toBe('false')
    })

    it('归档先于清单请求换轮时保留存档和刷新入口，失败的清单不触发展开', () => {
        const turn: DiffTarget = { kind: 'turn', turnIndex: 3 }
        const saved = { targetKey: serializeTargetKey(turn), paths: ['b.ts'] }
        const refetch = vi.fn()
        const onQuery = vi.fn()
        const onExpansionChange = vi.fn()
        render(<GitReviewView sessionId="s1" expansion={saved} onExpansionChange={onExpansionChange}
            deps={makeDeps({ overview: OVERVIEW, filesError: 'Failed to list review files', refetch, onQuery })} />)
        expect(screen.getByText('Failed to list review files')).toBeDefined()
        expect(screen.queryByTestId('review-file-row')).toBeNull()
        expect(onQuery).not.toHaveBeenCalled()
        expect(onExpansionChange).not.toHaveBeenCalled()
        fireEvent.click(screen.getByTestId('review-refresh'))
        expect(refetch).toHaveBeenCalledOnce()
    })

    it('展开行 patch 请求中：行头出 loading 指示（chevron 位置），就绪后还原', () => {
        const { rerender } = render(
            <GitReviewView
                sessionId="s1"
                deps={makeDeps({ overview: OVERVIEW, contents: { before: '', after: 'new' }, patchLoading: true })}
            />,
        )
        const rows = screen.getAllByTestId('review-file-row')
        fireEvent.click(rows[0]!)
        // 请求中：行头（collapse header 内）出现 loading 指示
        expect(rows[0]!.closest('.ant-collapse-header')!.querySelector('[data-testid="review-row-loading"]')).not.toBeNull()
        expect(rows[1]!.closest('.ant-collapse-header')!.querySelector('[data-testid="review-row-loading"]')).toBeNull()

        // 就绪：loading 指示还原为展开箭头
        rerender(
            <GitReviewView
                sessionId="s1"
                deps={makeDeps({ overview: OVERVIEW, contents: { before: '', after: 'new' }, patchLoading: false })}
            />,
        )
        expect(rows[0]!.closest('.ant-collapse-header')!.querySelector('[data-testid="review-row-loading"]')).toBeNull()
    })

    it('工具区「刷新」：触发总览 refetch（targetGeneration 变化 → 清单与展开行 diff 换键连带重拉）', () => {
        const refetch = vi.fn()
        render(<GitReviewView sessionId="s1" deps={makeDeps({ overview: OVERVIEW, refetch, contents: { before: '', after: 'new' } })} />)
        fireEvent.click(screen.getByTestId('review-refresh'))
        expect(refetch).toHaveBeenCalledTimes(1)
    })

    it('工具区「折叠全部」：多开状态一键全收', () => {
        render(<GitReviewView sessionId="s1" deps={makeDeps({ overview: OVERVIEW, contents: { before: '', after: 'new' } })} />)
        const rows = screen.getAllByTestId('review-file-row')
        fireEvent.click(rows[0]!)
        fireEvent.click(rows[1]!)
        expect(expandedOf(rows[0]!)).toBe('true')
        fireEvent.click(screen.getByTestId('review-collapse-all'))
        expect(expandedOf(rows[0]!)).toBe('false')
        expect(expandedOf(rows[1]!)).toBe('false')
    })

    it('清单刷新后已消失的文件自动收起：换数据再换回，原展开态不复活（幽灵清理）', () => {
        const base = { overview: OVERVIEW, contents: { before: '', after: 'new' } }
        const { rerender } = render(<GitReviewView sessionId="s1" deps={makeDeps(base)} />)
        const rows = screen.getAllByTestId('review-file-row')
        fireEvent.click(rows[1]!)
        expect(expandedOf(rows[1]!)).toBe('true')

        // 数据换版：src/deep/a.ts 从清单消失（幽灵 path 留在展开态里不可见）
        const filesAfter = TURN_FILES.filter((f) => f.path !== 'src/deep/a.ts')
        rerender(
            <GitReviewView
                sessionId="s1"
                deps={makeDeps({ ...base, filesFor: () => ({ files: filesAfter, truncated: false }) })}
            />,
        )

        // 清单恢复：若无幽灵清理，展开态残留会让该行无声复活
        rerender(<GitReviewView sessionId="s1" deps={makeDeps(base)} />)
        const restored = screen.getAllByTestId('review-file-row')
        expect(restored).toHaveLength(2)
        expect(expandedOf(restored[1]!)).toBe('false')
    })

    it('行操作「在标签页中打开」：调 workspaceStore.openFileTab，不冒泡切换展开', () => {
        render(<GitReviewView sessionId="s1" deps={makeDeps({ overview: OVERVIEW, contents: { before: '', after: '' } })} />)
        const rows = screen.getAllByTestId('review-file-row')
        const btn = rows[1]!.querySelector('button[aria-label="review.openInTab"]') as HTMLButtonElement
        fireEvent.click(btn)
        const s = useWorkspaceStore.getState().getSession('s1')
        expect(s.tabs.some((t) => t.mode === 'file' && t.filePath === 'src/deep/a.ts')).toBe(true)
        expect(expandedOf(rows[1]!)).toBe('false')
    })

    it('空清单：提示空态且无文件行', () => {
        render(
            <GitReviewView
                sessionId="s1"
                deps={makeDeps({ overview: OVERVIEW, filesFor: () => ({ files: [], truncated: false }) })}
            />,
        )
        expect(screen.queryByTestId('review-file-row')).toBeNull()
        // 上一轮档空清单：文案区分「无快照变化」与其他档「暂无变更」
        expect(screen.getByText('review.noSnapshotChanges')).toBeDefined()
    })

    it('非 git 目录：turn 档可用；切 staged 档出「一键 init」空态，点按调 init；下拉 git 系禁用且无「提交…」项', () => {
        const nonGit: ReviewOverview = {
            ...OVERVIEW,
            isGitRepository: false,
            unavailableScopes: { turn: false, uncommitted: true, unstaged: true, staged: true, commit: true },
        }
        // turn 档可用
        render(<GitReviewView sessionId="s1" deps={makeDeps({ overview: nonGit, contents: { before: 'a', after: 'b' } })} />)
        expect(screen.getAllByTestId('review-file-row')).toHaveLength(2)
        cleanup()

        // 切到 staged（受控 target）→ 一键 init 空态
        const onInit = vi.fn()
        render(<GitReviewView sessionId="s1" target={TARGET_STAGED} deps={makeDeps({ overview: nonGit, onInit })} />)
        expect(screen.queryByTestId('review-file-row')).toBeNull()
        fireEvent.click(screen.getByTestId('review-init-git'))
        expect(onInit).toHaveBeenCalledTimes(1)
        cleanup()

        // turn 档下拉：git 系禁用 + needsGit 后缀、无「已提交」子菜单
        render(<GitReviewView sessionId="s1" target={TARGET_TURN} deps={makeDeps({ overview: nonGit })} />)
        openScopeDropdown()
        const items = menuItems()
        const disabledOptions = items.filter((el) => el.hasAttribute('data-disabled'))
        expect(disabledOptions.length).toBe(3)
        expect(disabledOptions[0]!.textContent).toContain('review.needsGit')
        expect(items).toHaveLength(4) // 4 档，无 commits 项
        expect(submenuTrigger()).toBeUndefined()
    })

    it('commit 子菜单：展开「已提交」列 commit → 选中切 commit 档；根提交（无父）不可选', async () => {
        const onTargetChange = vi.fn()
        render(<GitReviewView sessionId="s1" target={TARGET_TURN} onTargetChange={onTargetChange} deps={makeDeps({ overview: OVERVIEW, commits: COMMITS, contents: { before: '', after: '' } })} />)

        openScopeDropdown()
        // Radix Sub：桌面 hover 展开、触屏与键盘 click 展开（内建，无需 antd 的 triggerSubMenuAction）
        const trigger = submenuTrigger()
        expect(trigger).toBeDefined()
        fireEvent.click(trigger!)
        await waitFor(() => expect(screen.getAllByTestId('review-commit-item')).toHaveLength(2))

        // 两行提交：正常提交可点、根提交（parentSha=null）菜单项禁用
        const items = screen.getAllByTestId('review-commit-item')
        const itemRow = (el: HTMLElement) => el.closest<HTMLElement>('[role="menuitem"]')!
        expect(itemRow(items[0]!).hasAttribute('data-disabled')).toBe(false)
        expect(itemRow(items[1]!).hasAttribute('data-disabled')).toBe(true) // 根提交 parentSha=null
        expect(items[0]!.textContent).toContain('feat: add login flow')

        fireEvent.click(itemRow(items[0]!))
        expect(onTargetChange).toHaveBeenCalledWith({ kind: 'commit', range: { base: 'bbbbbbb444444444444444444444444444444444', head: 'aaaaaaa444444444444444444444444444444444' } })
    })

    it('commit 列表滚动加载：哨兵进入视口自动翻页（无「加载更多」按钮）', async () => {
        // stub IO：捕获实例，测试手动派发「已进入视口」
        const observers: { cb: IntersectionObserverCallback; seen: boolean }[] = []
        vi.stubGlobal('IntersectionObserver', class {
            constructor(cb: IntersectionObserverCallback) { observers.push({ cb, seen: false }) }
            observe() {}
            disconnect() {}
            unobserve() {}
        })
        try {
            const onLoadMore = vi.fn()
            render(<GitReviewView sessionId="s1" target={TARGET_TURN} deps={makeDeps({ overview: OVERVIEW, commits: COMMITS, hasNextPage: true, onLoadMore })} />)

            openScopeDropdown()
            fireEvent.click(submenuTrigger()!)
            // 子菜单懒渲染，等 portal 挂载；无「加载更多」按钮，只有哨兵
            await waitFor(() => expect(screen.getByTestId('review-commit-sentinel')).toBeDefined())

            // 哨兵进入视口 → loadMore
            act(() => { observers[0]!.cb([{ isIntersecting: true } ] as IntersectionObserverEntry[], observers[0]! as unknown as IntersectionObserver) })
            expect(onLoadMore).toHaveBeenCalledTimes(1)
        } finally {
            vi.unstubAllGlobals()
        }
    })

    it('layout 切换：非受控内部翻转 + 受控回调（inspector viewState 持久化通道）', () => {
        // 受控：点按钮回调带新值，组件不自改
        const onLayoutChange = vi.fn()
        const { rerender } = render(
            <GitReviewView sessionId="s1" layout="unified" onLayoutChange={onLayoutChange} deps={makeDeps({ overview: OVERVIEW, contents: { before: '', after: '' } })} />,
        )
        fireEvent.click(screen.getByTestId('review-layout-toggle'))
        expect(onLayoutChange).toHaveBeenCalledWith('split')
        // 受控值更新后按钮 tooltip 目标反转为「统一」
        rerender(<GitReviewView sessionId="s1" layout="split" onLayoutChange={onLayoutChange} deps={makeDeps({ overview: OVERVIEW, contents: { before: '', after: '' } })} />)
        fireEvent.click(screen.getByTestId('review-layout-toggle'))
        expect(onLayoutChange).toHaveBeenLastCalledWith('unified')

        // 非受控：内部 state 翻转（按钮可连续点击）
        cleanup()
        render(<GitReviewView sessionId="s1" deps={makeDeps({ overview: OVERVIEW, contents: { before: '', after: '' } })} />)
        const btn = () => screen.getByTestId('review-layout-toggle')
        fireEvent.click(btn())
        fireEvent.click(btn())
        expect(onLayoutChange).toHaveBeenCalledTimes(2) // 非受控实例不触发受控回调
    })

    it('拉数失败：错误文案替代清单', () => {
        render(<GitReviewView sessionId="s1" deps={makeDeps({ overviewError: 'boom' })} />)
        expect(screen.getByText('boom')).toBeDefined()
    })

    it('档位切换（受控）：staged 档文件列表随档刷新，查询带对路径', () => {
        const queries: (string | null)[] = []
        render(
            <GitReviewView
                sessionId="s1"
                target={TARGET_STAGED}
                deps={makeDeps({ overview: OVERVIEW, contents: { before: 'x', after: 'y' }, onQuery: (p) => queries.push(p) })}
            />,
        )
        const rows = screen.getAllByTestId('review-file-row')
        expect(rows).toHaveLength(1)
        fireEvent.click(rows[0]!)
        expect(queries.filter((q) => q !== null)).toEqual(['staged-only.txt'])
    })

    it('无快照链：上一轮档在下拉中禁用；内容区诚实空态（不装数据）', () => {
        const noChain: ReviewOverview = { ...OVERVIEW, scopes: { ...OVERVIEW.scopes, turn: null } }
        render(
            <GitReviewView
                sessionId="s1"
                deps={makeDeps({ overview: noChain, filesFor: (t) => (t?.kind === 'turn' ? null : FILES_FOR(t)) })}
            />,
        )
        expect(screen.getAllByText('review.noSnapshot').length).toBeGreaterThanOrEqual(1)

        openScopeDropdown()
        // 禁用项：Radix 项带 data-disabled（且 aria-disabled="true"）
        const disabled = menuItems().find((el) => el.hasAttribute('data-disabled'))
        expect(disabled).not.toBeNull()
        expect(disabled!.textContent).toContain('review.scope.lastTurn')
    })

    it('重命名：清单行成对呈现旧名', () => {
        const renames = (t: DiffTarget | null) => ({
            files: t?.kind === 'turn'
                ? [entry({ path: 'after.txt', kind: 'rename' as const, additions: 0, deletions: 0, previousPath: 'before.txt' })]
                : STAGED_FILES,
            truncated: false,
        })
        render(
            <GitReviewView
                sessionId="s1"
                deps={makeDeps({ overview: OVERVIEW, filesFor: renames, contents: { before: 'r', after: 'r' } })}
            />,
        )
        const row = screen.getByTestId('review-file-row')
        expect(row.textContent).toContain('after.txt')
        expect(row.textContent).toContain('before.txt')
    })

    it('oversized 行：可展开并发 diff 拉取（hydration 后读侧现场合成 patch；无 ref 由 RowDiff 按结果降级 tooBig）', () => {
        const big = (t: DiffTarget | null) => ({
            files: t?.kind === 'turn'
                ? [
                    entry({ path: 'huge.ts', additions: 6000, deletions: 0, oversized: true }),
                    entry({ path: 'text.ts', additions: 2, deletions: 0 }),
                ]
                : STAGED_FILES,
            truncated: false,
        })
        const queries: (string | null)[] = []
        render(
            <GitReviewView
                sessionId="s1"
                deps={makeDeps({ overview: OVERVIEW, filesFor: big, contents: { before: '', after: '' }, onQuery: (p) => queries.push(p) })}
            />,
        )
        const rows = screen.getAllByTestId('review-file-row')
        // oversized 不再前置拦截：行有箭头，点击展开并发 patch 查询
        expect(rows[0]!.querySelector('.review-row-chevron')).not.toBeNull()
        fireEvent.click(rows[0]!)
        expect(expandedOf(rows[0]!)).toBe('true')
        expect(queries.filter((q) => q !== null)).toContain('huge.ts')
        // 行内「打开标签页」仍可用
        fireEvent.click(rows[0]!.querySelector('button[aria-label="review.openInTab"]') as HTMLButtonElement)
        const s = useWorkspaceStore.getState().getSession('s1')
        expect(s.tabs.some((t) => t.mode === 'file' && t.filePath === 'huge.ts')).toBe(true)
        // 文本行照常展开
        fireEvent.click(rows[1]!)
        expect(expandedOf(rows[1]!)).toBe('true')
    })

    it('patch 查询失败：行内渲染错误文案，行头 loading 指示还原（error 态不算 pending）', () => {
        const withBad = (t: DiffTarget | null) => ({
            files: t?.kind === 'turn'
                ? [entry({ path: 'bad.ts' }), entry({ path: 'text.ts', additions: 2, deletions: 0 })]
                : STAGED_FILES,
            truncated: false,
        })
        render(
            <GitReviewView
                sessionId="s1"
                deps={makeDeps({ overview: OVERVIEW, filesFor: withBad, contents: { before: '', after: '' }, patchError: 'rpc failed' })}
            />,
        )
        const rows = screen.getAllByTestId('review-file-row')
        fireEvent.click(rows[0]!)
        expect(expandedOf(rows[0]!)).toBe('true')
        // error 态 data 恒 undefined：pending 判据若含裸 !data，行头 loading 永不还原
        expect(screen.getByText('rpc failed')).toBeTruthy()
        expect(rows[0]!.querySelector('[data-testid="review-row-loading"]')).toBeNull()
    })

    it('非文本条目：整行不可展开（无箭头、点击不发查询不出占位）', () => {
        const withBin = (t: DiffTarget | null) => ({
            files: t?.kind === 'turn'
                ? [
                    entry({ path: '16pic.jpg', kind: 'add' as const, additions: 0, deletions: 0 }),
                    entry({ path: 'text.ts', additions: 2, deletions: 0 }),
                ]
                : STAGED_FILES,
            truncated: false,
        })
        const queries: (string | null)[] = []
        render(
            <GitReviewView
                sessionId="s1"
                deps={makeDeps({ overview: OVERVIEW, filesFor: withBin, contents: { before: '', after: 'x' }, onQuery: (p) => queries.push(p) })}
            />,
        )

        // 点开图片行：行不可展开——无查询、无 diff、无展开箭头
        const rows = screen.getAllByTestId('review-file-row')
        fireEvent.click(rows[0]!)
        expect(queries.filter((q) => q !== null)).toHaveLength(0)
        expect(expandedOf(rows[0]!)).toBe('false')
        expect(rows[0]!.querySelector('.review-row-chevron')).toBeNull()
        expect(screen.queryByTestId('diff-viewer-stub')).toBeNull()

        // 文本行照常发查询
        fireEvent.click(rows[1]!)
        expect(queries.at(-1)).toBe('text.ts')
    })

    it('diff 文件树面板：开合按钮显隐；点叶节点联动主列表展开对应行', () => {
        const queries: (string | null)[] = []
        render(
            <GitReviewView
                sessionId="s1"
                deps={makeDeps({ overview: OVERVIEW, contents: { before: '', after: '' }, onQuery: (p) => queries.push(p) })}
            />,
        )

        // 树常挂载（缓动动画载体）：收起态外壳 aria-hidden，点开后可见
        const treeBtn = screen.getByTestId('review-tree-toggle')
        const holder = screen.getByTestId('review-tree-holder')
        expect(holder.getAttribute('aria-hidden')).toBe('true')
        fireEvent.click(treeBtn)
        expect(holder.getAttribute('aria-hidden')).toBe('false')

        // 树按目录层级呈现：deep 目录 + 叶节点（默认全展开）
        expect(screen.getByText('deep')).toBeDefined()
        const panel = screen.getByTestId('review-tree-panel')
        // 叶节点标题含 kind 徽标字（textContent = 'Ma.ts'），按尾段匹配
        const leaf = [...panel.querySelectorAll('.ant-tree-title')].find((el) => (el.textContent ?? '').endsWith('a.ts'))!
        fireEvent.click(leaf.closest('.ant-tree-node-content-wrapper') ?? leaf)
        const rows = screen.getAllByTestId('review-file-row')
        const target = rows.find((r) => r.getAttribute('data-path') === 'src/deep/a.ts')!
        expect(expandedOf(target)).toBe('true')
        expect(queries.at(-1)).toBe('src/deep/a.ts')
    })

    it('桌面：分隔线可键盘操作——Enter 收起文件树并回报（树不卸载、aria-hidden），按钮重开', () => {
        render(
            <GitReviewView
                sessionId="s1"
                deps={makeDeps({ overview: OVERVIEW, contents: { before: '', after: '' } })}
            />,
        )
        const treeBtn = screen.getByTestId('review-tree-toggle')
        // 首开前分隔线处于收起态：不在无障碍树里
        expect(screen.queryByRole('separator', { name: 'review.fileList' })).toBeNull()
        fireEvent.click(treeBtn)
        const holder = screen.getByTestId('review-tree-holder')
        const panel = screen.getByTestId('review-tree-panel')

        // 分隔线以左栏名称（变更文件清单）进入无障碍树
        const divider = screen.getByRole('separator', { name: 'review.fileList' })
        fireEvent.keyDown(divider, { key: 'Enter' })
        // 分栏组回报收起 → 写回展开态：树容器与树面板都是原节点（不卸载），只对无障碍隐藏；按钮状态同步
        expect(holder.getAttribute('aria-hidden')).toBe('true')
        expect(screen.getByTestId('review-tree-holder')).toBe(holder)
        expect(screen.getByTestId('review-tree-panel')).toBe(panel)
        expect(treeBtn.getAttribute('aria-expanded')).toBe('false')
        // 收起态分隔线不可聚焦：退出无障碍树
        expect(screen.queryByRole('separator', { name: 'review.fileList' })).toBeNull()

        // 按钮重开：回到展开，仍是同一棵树，分隔线重新可操作
        fireEvent.click(treeBtn)
        expect(holder.getAttribute('aria-hidden')).toBe('false')
        expect(screen.getByTestId('review-tree-panel')).toBe(panel)
        expect(treeBtn.getAttribute('aria-expanded')).toBe('true')
        expect(screen.getByRole('separator', { name: 'review.fileList' })).toBe(divider)
    })

    it('移动端：不摆分栏，文件树走 Popover 弹层；点叶节点展开行并收起弹层', () => {
        mobile = true
        const queries: (string | null)[] = []
        render(
            <GitReviewView
                sessionId="s1"
                deps={makeDeps({ overview: OVERVIEW, contents: { before: '', after: '' }, onQuery: (p) => queries.push(p) })}
            />,
        )

        // 无分栏外壳（清单满宽），树按钮锚定 Popover
        expect(screen.queryByTestId('review-tree-holder')).toBeNull()
        const treeBtn = screen.getByTestId('review-tree-toggle')
        expect(treeBtn.getAttribute('aria-expanded')).toBe('false')
        fireEvent.click(treeBtn)
        expect(treeBtn.getAttribute('aria-expanded')).toBe('true')

        // 弹层内树面板呈现，点叶节点联动主列表展开对应行
        const panel = screen.getByTestId('review-tree-panel')
        const leaf = [...panel.querySelectorAll('.ant-tree-title')].find((el) => (el.textContent ?? '').endsWith('a.ts'))!
        fireEvent.click(leaf.closest('.ant-tree-node-content-wrapper') ?? leaf)
        const rows = screen.getAllByTestId('review-file-row')
        const target = rows.find((r) => r.getAttribute('data-path') === 'src/deep/a.ts')!
        expect(expandedOf(target)).toBe('true')
        expect(queries.at(-1)).toBe('src/deep/a.ts')
        // 点中有效文件后弹层收起
        expect(treeBtn.getAttribute('aria-expanded')).toBe('false')
    })

    it('文件树点文件：主列表展开后滚动定位到该行（用户无需自己找）', () => {
        // jsdom 未实现 scrollIntoView，桩掉捕获调用
        const scrollSpy = vi.fn()
        Element.prototype.scrollIntoView = scrollSpy
        vi.useFakeTimers()
        try {
            render(<GitReviewView sessionId="s1" deps={makeDeps({ overview: OVERVIEW, contents: { before: '', after: '' } })} />)
            fireEvent.click(screen.getByTestId('review-tree-toggle'))
            const panel = screen.getByTestId('review-tree-panel')
            const leaf = [...panel.querySelectorAll('.ant-tree-title')].find((el) => (el.textContent ?? '').endsWith('a.ts'))!
            fireEvent.click(leaf.closest('.ant-tree-node-content-wrapper') ?? leaf)

            // 展开动画结束后才定位（行头最终位置）
            vi.advanceTimersByTime(300)
            const rows = screen.getAllByTestId('review-file-row')
            const target = rows.find((r) => r.getAttribute('data-path') === 'src/deep/a.ts')!
            expect(scrollSpy).toHaveBeenCalledWith({ block: 'start' })
            expect(scrollSpy.mock.instances[0]).toBe(target)
        } finally {
            vi.useRealTimers()
            delete Element.prototype.scrollIntoView
        }
    })

    it('running→idle 翻转驱动 overview refetch（开着审查 tab 跑新轮次后自动刷新）', () => {
        const refetch = vi.fn()
        const { rerender } = render(<GitReviewView sessionId="s1" deps={makeDeps({ overview: OVERVIEW, running: true, refetch })} />)
        rerender(<GitReviewView sessionId="s1" deps={makeDeps({ overview: OVERVIEW, running: false, refetch })} />)
        expect(refetch).toHaveBeenCalledTimes(1)
        // idle→idle 不重复触发
        rerender(<GitReviewView sessionId="s1" deps={makeDeps({ overview: OVERVIEW, running: false, refetch })} />)
        expect(refetch).toHaveBeenCalledTimes(1)
    })
})
