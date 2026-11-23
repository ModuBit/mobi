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
 * MCP 拨测器（mcp-mgmt 票 02）：对清单 server 给出新鲜连接状态的单一入口。
 *
 * 形态（spec 决策 3）：daemon spawn 一次性 headless SDK query（进程内直连、不经
 * 会话登记管线，同 skill 内置名单采集形态）→ `mcpServerStatus()` 全表（含
 * tools / error / needs-auth）。
 *
 * - cwd 规则（invariant 单源 = node-core managedProbeDir 原语）：global（user scope）
 *   → `$TMPDIR/mobi-probe-mcp-<pid>` 按进程隔离托管目录，采前重建清孤儿、用完即删
 *   （原语 managed kind，独占形态）；workspace 视角 → 该 workspace 自己的 cwd
 *   （原语 unmanaged kind：接口上没有删除入口，类型钉死用户目录绝不清理）
 * - 缓存键 = claude CLI 版本 + 三档文件内容指纹（claude.json / .mcp.json / settings
 *   批准层；票 04 写面落盘后指纹自然变化触发重拨）。缓存为进程内存态——连接状态
 *   非版本确定量（依赖网络 / 凭据 / 远端健康），不落盘，冷启动恒 pending（前端轮询）
 * - 手动刷新（refresh）触发重拨，无自动轮询；管理页无「重连」按钮（拨测会话即开
 *   即关无持久连接可救，会话内重连归 pending #132）
 * - 清单对齐：SDK 全表按 name 对齐票 01 清单取 scope，清单外行（plugin 携带 /
 *   claude.ai connector / 系统名单）丢弃不猜（spec 决策 2）
 */
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { query } from '@anthropic-ai/claude-agent-sdk'
import type { McpServerStatus } from '@anthropic-ai/claude-agent-sdk'
import type { McpServerInfo, McpStatusResponse, McpStatusRow } from '@mobi/shared'
import { getClaudeExecutablePath } from '@mobi/node-core/claudeSdk/claudeExecutable'
import { childEnvWithoutDebugger } from '@mobi/node-core/utils/spawnMobiCli'
import { openPerProcessProbeArea, openUnmanagedProbeDir, type ProbeArea } from '@mobi/node-core/utils/managedProbeDir'
import { probeClaudeCliVersionCached } from '@mobi/node-core/claudeSdk/claudeVersion'
import { daemonLogger } from '../logger'
import { defaultMcpScanRoots, listGlobalMcpServers, listWorkspaceMcpServers, type McpScanRoots } from './mcpScanner'

/** 可注入的拨测器（测试 fake；生产 = 真 SDK query）。cwd 由服务按视角规则选择 */
export type McpProber = (cwd: string) => Promise<McpServerStatus[]>

/** 可注入的版本探针（测试 fake；生产 = spawn claude --version + 短 TTL memo） */
export type ClaudeVersionProber = () => Promise<string>

/** 拨测视角（与清单 API 同构：global = user 级；workspace = 该 cwd 三层） */
export type McpProbeView = { kind: 'global' } | { kind: 'workspace'; path: string }

/** 票 02 拨测可注入依赖（同构先例：SkillsBundledDeps） */
export interface McpStatusDeps {
    /** 扫描根 fixture（缺省生产值 = defaultMcpScanRoots） */
    roots?: McpScanRoots
    /** 拨测器（缺省生产值 = 真 SDK probe） */
    prober?: McpProber
    /** 版本探针（缺省生产值 = spawn claude --version） */
    versionProber?: ClaudeVersionProber
}

// ── 配置指纹 ──

/**
 * 三档文件内容指纹（纯函数）：对固定顺序的文件内容列表做 sha256。缺文件 = 长度 -1
 * 占位——存在性变化与内容变化同等翻转指纹（票 04 写面落盘后自然触发重拨）。
 */
export function configFingerprint(contents: readonly (string | null)[]): string {
    const hash = createHash('sha256')
    for (const content of contents) {
        hash.update(`${content === null ? -1 : content.length}:`)
        if (content !== null) hash.update(content)
        hash.update('\u0000')
    }
    return hash.digest('hex')
}

/** 视角对应的指纹文件族（三档配置源，顺序由构造固定）：claude.json + .mcp.json + settings 批准层 */
function fingerprintFilePaths(roots: McpScanRoots, view: McpProbeView): string[] {
    const paths = [
        roots.claudeJsonPath,
        join(roots.claudeConfigDir, 'settings.json'),
    ]
    if (roots.managedSettingsPath) paths.push(roots.managedSettingsPath)
    if (view.kind === 'workspace') {
        paths.push(
            join(view.path, '.mcp.json'),
            join(view.path, '.claude', 'settings.json'),
            join(view.path, '.claude', 'settings.local.json'),
        )
    }
    return paths
}

/**
 * 指纹内容缓存（stat 签名短路）：getStatus 含 pending 相 3s 轮询与授权等待期长轮询，
 * 每拍全量重读（claude.json 可达 MB 级）+ 重哈希是同步阻塞；statSync（µs 级）签名
 * （mtimeMs:size）不变即复用上次内容——写面/CLI 落盘必然翻 mtime，语义等价。
 */
const fingerprintContentCache = new Map<string, { sig: string; content: string | null }>()

/** 读视角指纹：容错读（缺文件 = null 占位，不报错）后过纯函数 */
function readFingerprint(roots: McpScanRoots, view: McpProbeView): string {
    const contents = fingerprintFilePaths(roots, view).map(path => {
        let sig: string
        try {
            const st = statSync(path)
            sig = `${st.mtimeMs}:${st.size}`
        } catch {
            sig = 'missing'
        }
        const cached = fingerprintContentCache.get(path)
        if (cached && cached.sig === sig) return cached.content
        let content: string | null = null
        if (sig !== 'missing') {
            try {
                content = readFileSync(path, 'utf-8')
            } catch {
                content = null
            }
        }
        fingerprintContentCache.set(path, { sig, content })
        return content
    })
    return configFingerprint(contents)
}

// ── 真拨测器 ──

/**
 * 真拨测器：一次性 headless SDK query（cwd 即拨测 cwd——workspace 拨测直接用
 * workspace 路径，托管目录的建删归服务层，本函数不清理任何目录）。
 *
 * mcpServerStatus 是 control request（需活着的 CLI 传输通道），与 supportedCommands
 * 的 SDK 端缓存不同——必须在流关闭前采样。实现：读完整个流（防断流漏子进程），
 * 在首个模型回帧处就地采样——await 卡在 drain 循环内，迭代器未走完 = 流必然未闭，
 * control request 有活进程可答；连接在 CLI 启动期发起，经一次完整 LLM 往返后
 * 快速失败态已收束，慢连接以 pending 呈现（五态词汇本义）。
 */
export async function probeMcpServers(cwd: string): Promise<McpServerStatus[]> {
    // 编译态二进制内没有 node_modules，SDK 自动解析 native CLI 必失败——必须显式传
    // 提取路径（session 侧同款先例；dev 态返回 undefined 交 SDK 自动解析，语义不变）
    const claudeExecutable = await getClaudeExecutablePath()
    const q = query({
        // 一轮极短 turn：只为拿到活着 CLI 进程与其 MCP 连接结果，不消耗结果内容
        prompt: 'Reply with just: OK',
        options: {
            cwd,
            permissionMode: 'bypassPermissions',
            maxTurns: 1,
            pathToClaudeCodeExecutable: claudeExecutable,
            env: childEnvWithoutDebugger(),
        },
    })

    let frames = 0
    let initVersion: string | null = null
    let rows: McpServerStatus[] | null = null
    for await (const message of q) {
        frames += 1
        if (message.type === 'system' && message.subtype === 'init') {
            initVersion = (message as { claude_code_version?: string }).claude_code_version ?? null
        }
        if (!rows && (message.type === 'assistant' || message.type === 'result')) {
            rows = await q.mcpServerStatus()
        }
    }
    if (!rows) throw new Error('probe: 流在模型回帧前结束，未取得 MCP 状态（拨测会话本身失败）')
    daemonLogger.info(`[mcp] 拨测完成（cwd=${cwd}）：CLI v${initVersion ?? '?'}，${frames} 帧，${rows.length} server`)
    return rows
}

// ── 清单对齐 ──

/**
 * SDK 全表 → 状态行：按 name 对齐票 01 清单取 scope（SDK scope 字段与 mobi 的
 * local>project>user 裁决词汇不同源，不直接采用）；清单外行（plugin 携带 /
 * claude.ai connector / 系统名单）丢弃不猜。行按名排序（与清单同序约定）。
 */
export function alignStatusRows(probeRows: readonly McpServerStatus[], inventory: readonly McpServerInfo[]): McpStatusRow[] {
    // 系统名单（mobi-core / mobi-apps）是会话宿主进程内注入的 createSdkMcpServer，
    // headless 拨测会话里物理不存在，永不参与对齐（防同名误标 scope=system）
    const byName = new Map(inventory.filter(server => server.scope !== 'system').map(server => [server.name, server]))
    const rows: McpStatusRow[] = []
    for (const row of probeRows) {
        const info = byName.get(row.name)
        if (!info) continue
        const out: McpStatusRow = { name: info.name, scope: info.scope, status: row.status }
        if (row.error) out.error = row.error
        if (row.tools?.length) {
            out.tools = row.tools.map(tool => (tool.description !== undefined ? { name: tool.name, description: tool.description } : { name: tool.name }))
        }
        rows.push(out)
    }
    rows.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    return rows
}

// ── 服务（缓存 + pending 流转） ──

/** 缓存条目 = 已落定的响应相（resolved / error）；pending 不入缓存，由 inflight 表达 */
type McpStatusCacheEntry = Extract<McpStatusResponse, { phase: 'resolved' | 'error' }>

/** 拨测状态服务（票 02）：getStatus 是 GET /api/mcp/status 的唯一业务入口 */
export interface McpStatusService {
    getStatus(view: McpProbeView, opts?: { refresh?: boolean }): Promise<McpStatusResponse>
}

/** 视角键（拨测缓存与 OAuth 顶替索引共用同一编码，防两把键漂移） */
export function viewKey(view: McpProbeView): string {
    return view.kind === 'global' ? 'global' : `ws:${view.path}`
}

/** global 视角拨测用的共享托管区（按拨测开一次性子目录——并发拨测共存，见构造处注释） */
function openProbeArea(): ProbeArea {
    const area = openPerProcessProbeArea('mobi-probe-mcp')
    // 区根构造期一次性重建（清上一任同 pid 的崩溃残留；此刻本进程无在途拨测，重建
    // 不拆并发使用者）——「重建会拆掉并行使用者的目录」原语警告由这个单点满足，
    // 并发期只开子目录不动区根。拨测子目录无 pidfile 类孤儿凭据（probe 即开即关），
    // 不设运行期回收协议；残留仅限进程崩溃瞬间的空目录
    rmSync(area.root, { recursive: true, force: true })
    return area
}

/**
 * 缓存键 = 视角 + claude CLI 版本 + 三档文件内容指纹。缓存与拨测在途均按此键控：
 * 同键共享一次拨测（并发去重），键失效（版本 / 任一配置文件变化）自然重拨。
 */
export function createMcpStatusService(deps: McpStatusDeps = {}): McpStatusService {
    const roots = (): McpScanRoots => deps.roots ?? defaultMcpScanRoots()
    const prober = deps.prober ?? probeMcpServers
    const versionProber = deps.versionProber ?? probeClaudeCliVersionCached
    const area = openProbeArea()

    const cache = new Map<string, McpStatusCacheEntry>()
    const inflight = new Map<string, Promise<void>>()

    /** 结果落缓存 + 视角内旧键淘汰：键含版本/指纹，翻新即换键——旧条目永不访问，
     *  长驻进程下无界累积（写入后清，读路径无空洞窗口） */
    function cacheSet(vkPrefix: string, key: string, entry: McpStatusCacheEntry): void {
        cache.set(key, entry)
        for (const k of [...cache.keys()]) {
            if (k !== key && k.startsWith(vkPrefix)) cache.delete(k)
        }
    }

    /** 启动一次拨测（后台跑，不阻塞本次响应）：结果写缓存，托管目录用完即删 */
    function startProbe(key: string, view: McpProbeView): void {
        const vkPrefix = `${viewKey(view)}|`
        const task = (async () => {
            // cwd 视角规则收口在原语形状上：global → 共享托管区按拨测开一次性子目录
            // （createDir 并发共存——独占重建形态会把在途 probe 的 cwd 整个 rm 掉：
            // 拨测在途时配置变化 → 新指纹键 → 新拨测重建 = 拆掉前者的目录）；workspace
            // → 用户目录直用（unmanaged kind，接口上没有删除入口——「用户目录绝不 rm」
            // 由类型钉死）。tag 用 randomUUID（前置约定：新鲜唯一，见原语文件头）
            const cwd = view.kind === 'workspace'
                ? openUnmanagedProbeDir(view.path)
                : area.createDir(randomUUID())
            try {
                const probeRows = await prober(cwd.path)
                const r = roots()
                const inventory = view.kind === 'global' ? listGlobalMcpServers(r) : listWorkspaceMcpServers(r, view.path)
                cacheSet(vkPrefix, key, { phase: 'resolved', probedAt: Date.now(), servers: alignStatusRows(probeRows, inventory) })
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error)
                daemonLogger.warn(`[mcp] 拨测失败（cwd=${cwd.path}）：${message}`)
                // error 相缓存：轮询得到确定失败而非无限 pending，refresh 才重试
                cacheSet(vkPrefix, key, { phase: 'error', error: message })
            } finally {
                if (cwd.kind === 'managed') cwd.dispose()
                inflight.delete(key)
            }
        })()
        inflight.set(key, task)
    }

    async function getStatus(view: McpProbeView, opts?: { refresh?: boolean }): Promise<McpStatusResponse> {
        const r = roots()
        const version = await versionProber()
        const key = `${viewKey(view)}|${version}|${readFingerprint(r, view)}`

        if (opts?.refresh === true) {
            // 手动刷新 = 无视缓存强制重拨；同键在途则并入（同键即同配置同版本，结果一致）
            cache.delete(key)
            if (!inflight.has(key)) startProbe(key, view)
            return { phase: 'pending' }
        }

        const cached = cache.get(key)
        if (cached) return cached
        if (inflight.has(key)) return { phase: 'pending' }

        startProbe(key, view)
        return { phase: 'pending' }
    }

    return { getStatus }
}
