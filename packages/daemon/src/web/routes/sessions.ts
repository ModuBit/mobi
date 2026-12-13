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

import { CLEARABLE_RUNTIME_STATE_FIELDS, decodeArchivedWorkspaceId, DEFAULT_STOP_KIND, STOP_KIND_VALUES, SESSION_CONFIG_FIELDS, normalizeUserContent, DiffTargetSchema, EFFORT_SESSION_LEVELS, PermissionModeSchema, StopBackgroundTaskRequestSchema, getPermissionModesForFlavor, isPermissionModeAllowedForFlavor, toSessionSummary, type SessionConfigFieldKey } from '@mobi/shared'
import { validateHomeDirPath } from '@mobi/shared/pathSecurity'
import { SessionCreationFieldsSchema } from '@mobi/shared/hostProtocol'
import { buildHostMetadata } from '@mobi/node-core/hostMetadata'
import { MAX_UPLOAD_BYTES } from '@mobi/shared/upload'
import { streamUpload, concatBytes } from '../utils/uploadStream'
import { safeDecodeHeader } from '../utils/headers'
import { Hono, type Context } from 'hono'
import { resolve } from 'node:path'
import { z } from 'zod'
import { checkWorkspaceAssignable, type SyncEngine, type Session, type OutputStyleSwitchOutcome, type ForkSessionResult } from '../../sync/syncEngine'
import { OutdatedSessionConfigError } from '../../sync/outdatedSessionConfigError'
import { isSessionRowDeletable } from '../../sync/sessionDeleteGuard'
import type { WebAppEnv } from '../middleware/auth'
import type { WebAppDeps } from '../appDeps'
import { toSummaryWithLiveState } from '../utils/sessionSummary'
import { requireSessionFromParam, requireSyncEngine } from './guards'
import { fileMetaHttpStatus, serveFileContent, type FileContentReader } from './serveFileContent'
import { serveVizDocument, tryRenderVizFragment } from './serveVizDocument'

/** PATCH /sessions/:id 通用 body：重命名 / 归入工作区 / 置顶共用一个端点，至少携带一项 */
const patchSessionSchema = z.object({
    name: z.string().min(1).max(255).optional(),
    /** 归属工作区（null = 移回「最近」）；缺省 = 不动归属 */
    workspaceId: z.string().nullable().optional(),
    /** 置顶（true = 进「置顶」分组，从「工作区」「最近」过滤掉）；缺省 = 不动置顶态 */
    pinned: z.boolean().optional()
})

const uploadDeleteSchema = z.object({
    path: z.string().min(1)
})

/** 游标分页 query（limit + cursor）：置顶 / 归档等按时间倒序的分页列表共用一套校验 */
const cursorPageQuery = (defaultLimit: number) => z.object({
    limit: z.coerce.number().min(1).max(100).optional().default(defaultLimit),
    cursor: z.coerce.number().optional()
})

/** 置顶会话分页 query（默认 20） */
const pinnedSessionsQuerySchema = cursorPageQuery(20)

/** 归档会话分页 query（归档页整页列表，默认页比主列表大一档） */
const archivedPageQuery = cursorPageQuery(50)

/** rewind 预检 body（对齐 effort 路由的 zod body 校验模式） */
const rewindDryRunSchema = z.object({
    nativeId: z.string().min(1)
})

/** rewind 执行 body */
const rewindSchema = z.object({
    nativeId: z.string().min(1),
    restoreFiles: z.boolean()
})

/** fork 创建 body：anchorNativeId = agent 回复消息的 nativeId（分叉锚点，fork-session spec §4.3） */
const forkSchema = z.object({
    anchorNativeId: z.string().min(1)
})

/**
 * forkSession 失败 reason → { HTTP 状态, 错误文案 }（fork-session spec 边界情况，单表映射）：
 * - 会话不存在（删除中/已删）→ 404；跨 namespace → 403
 * - 锚点校验 / turn 起点防御分支 → 400
 * - parent 无 nativeSessionId（激活无 resumeToken，服务端状态不支持）→ 409
 */
const FORK_FAILURE: Record<Exclude<ForkSessionResult, { ok: true }>['reason'], { status: 400 | 403 | 404 | 409; message: string }> = {
    'session-not-found': { status: 404, message: 'Session not found' },
    'access-denied': { status: 403, message: 'Session access denied' },
    'anchor-not-found': { status: 400, message: 'Anchor message not found' },
    'anchor-not-agent': { status: 400, message: 'Anchor must be an agent reply' },
    'anchor-before-boundary': { status: 400, message: 'Anchor message is before the last context boundary' },
    'turn-start-not-found': { status: 400, message: 'Turn start not found' },
    'parent-native-missing': { status: 409, message: 'Session has no native session id to fork from' },
    'fork-of-fork-forbidden': { status: 400, message: 'Fork sessions cannot be forked again' },
}

/** abort body：停止档位三档（批次 A）；取值单一来源 shared STOP_KIND_VALUES（勿手写副本），缺省 'turn' 只中断当前 turn */
const abortSchema = z.object({
    stopKind: z.enum(STOP_KIND_VALUES).default(DEFAULT_STOP_KIND)
})

const backgroundTaskSchema = z.strictObject({
    toolUseId: z.string().refine(id => id.trim().length > 0),
})

/**
 * 配置切换 apply 的结构化结果（深化候选⑥）：复用 syncEngine 的 OutputStyleSwitchOutcome
 * 形状（accepted:false + confirmed 区分 409（CLI 明确拒绝，副作用确定未发生）与
 * 502 + accepted:'unknown'（RPC 层异常，副作用未知，引导刷新确认而非盲目重试））。
 * apply 返回 void 或 accepted:true = 受理成功。
 */
type ConfigApplyOutcome = OutputStyleSwitchOutcome

/**
 * 会话配置切换路由工厂（深化候选②）：四个「改会话的一个配置项」端点共享的样板收口
 * （requireSyncEngine → requireSession → body 校验 → apply → 409）。
 * 字段的 schema / bodyKey / 生效语义声明在 shared SESSION_CONFIG_FIELDS（单一声明源）；
 * 逐字段差异（apply 目标、flavor 等前置校验、错误分层）以参数注入。
 * 对外路由路径保持历史形状（web API 兼容契约）。
 */
function registerSessionConfigRoute<K extends SessionConfigFieldKey>(
    app: Hono<WebAppEnv>,
    getSyncEngine: () => SyncEngine | null,
    opts: {
        /** URL 路径段（历史路由形状，web API 兼容契约） */
        path: string
        field: K
        /** 字段特有前置校验（如 permission-mode 的 flavor 规则）；返回 string = 400 错误消息 */
        validate?: (
            value: z.infer<(typeof SESSION_CONFIG_FIELDS)[K]['schema']>,
            session: Session
        ) => string | null
        apply: (engine: SyncEngine, sessionId: string, value: z.infer<(typeof SESSION_CONFIG_FIELDS)[K]['schema']>) => Promise<ConfigApplyOutcome | void>
    }
): void {
    const field = SESSION_CONFIG_FIELDS[opts.field]
    const bodySchema = z.object({ [field.bodyKey]: field.schema })

    app.post(`/sessions/:id/${opts.path}`, async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        // 休眠会话放行（dormancy spec §C.9）：配置切换在休眠下只暂存 DB，活跃才推进程；
        // 归档禁写（票 11 补挂）：归档是用户终态，静默改写配置是暗坑
        const sessionResult = requireSessionFromParam(c, engine, { requireActive: false, requireWritable: true })
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const body = await c.req.json().catch(() => null)
        const parsed = bodySchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }

        const value = parsed.data[field.bodyKey] as z.infer<(typeof SESSION_CONFIG_FIELDS)[K]['schema']>
        if (opts.validate) {
            const invalid = opts.validate(value, sessionResult.session)
            if (invalid) {
                return c.json({ error: invalid }, 400)
            }
        }

        // 休眠会话：只暂存 DB runtimeState（字段 key 与 runtimeState 同名），唤醒 spawn 时经
        // spawn 选项带回；session-updated SSE 让 web 乐观显示。无 CLI 受理环节，直接 ok
        if (!sessionResult.session.active) {
            engine.applyDormantSessionConfig(sessionResult.sessionId, { [opts.field]: value } as Parameters<SyncEngine['applyDormantSessionConfig']>[1])
            return c.json({ ok: true })
        }

        try {
            const outcome = await opts.apply(engine, sessionResult.sessionId, value)
            if (outcome && outcome.accepted === false) {
                // 结构化分层（深化候选⑥）：confirmed 由 CLI 明确回答支撑，不再反解错误文案
                if (outcome.confirmed) {
                    return c.json({ error: outcome.reason }, 409)
                }
                return c.json({ error: outcome.reason, accepted: 'unknown' }, 502)
            }
            return c.json({ ok: true })
        } catch (error) {
            const message = error instanceof Error ? error.message : `Failed to apply ${opts.field}`
            // 业务失败可带结构化 code（如「会话进程版本落后」），web 按码选文案；
            // 没码的是普通失败，保持既有形状
            const code = error instanceof OutdatedSessionConfigError ? error.code : null
            return c.json(code ? { error: message, code } : { error: message }, 409)
        }
    })
}

export function createSessionsRoutes(
    // 依赖形直接取自 WebAppDeps（候选①声明源）：字段改名/增删在装配处暴露
    deps: Pick<WebAppDeps, 'getSyncEngine' | 'backgroundTaskTracker' | 'store'>,
): Hono<WebAppEnv> {
    const { getSyncEngine, backgroundTaskTracker } = deps
    const app = new Hono<WebAppEnv>()

    /**
     * dormancy 阻塞响应的单一收口（/sessions/:id/dormant 与 DELETE /sessions/:id 两路由共用）：
     * 调 engine.dormantSession 并把结果统一编成响应——阻塞 → 409 { error, blockers }（web
     * extractBlockers 消费此契约，形状/error 文案必须单点维护）；异常（RPC 编排失败）→
     * 409 { error }（与 /dormant 口径一致：休眠未确认完成一律按冲突反馈，不穿透 500）。
     * 返回 null = 休眠成功/幂等成功，调用方可继续后续步骤（删除等）。
     */
    async function attemptDormancyOrRespond(c: Context<WebAppEnv>, engine: SyncEngine, sessionId: string): Promise<Response | null> {
        try {
            const result = await engine.dormantSession(sessionId)
            if (!result.ok) {
                return c.json({ error: 'Session has work in progress', blockers: result.blockers ?? [] }, 409)
            }
            return null
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Failed to dorm the session'
            return c.json({ error: message }, 409)
        }
    }

    // ── spawn（原 POST /machines/:id/spawn，机器维度删除后迁入 sessions 资源域）──

    const spawnBodySchema = z.object({
        directory: z.string().min(1),
        agent: z.enum(['claude']).optional(),  // Mobi 当前仅支持 Claude
        model: z.string().optional(),
        effort: z.enum(EFFORT_SESSION_LEVELS).optional(),
        fastMode: z.boolean().optional(),
        outputStyle: z.string().optional(),
        permissionMode: PermissionModeSchema.optional(),
        sessionType: z.enum(['simple', 'worktree']).optional(),
        worktreeName: z.string().optional(),
        workspaceId: z.string().optional(),
        ...SessionCreationFieldsSchema.shape,
    }).refine(input => !input.firstMessage || input.creationId !== undefined)

    app.post('/sessions/spawn', async (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ error: 'Not connected' }, 503)
        }

        const body = await c.req.json().catch(() => null)
        const parsed = spawnBodySchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }

        // 归属校验前置：workspaceId 必须指向同 namespace 的现存工作区
        // （404 存在性在前，与 POST /cli/sessions 约定一致），杜绝派生出绑定不存在工作区的幽灵会话
        if (parsed.data.workspaceId) {
            const namespace = c.get('namespace')
            const assignable = checkWorkspaceAssignable(engine, parsed.data.workspaceId, namespace)
            if (assignable === 'not_found') {
                return c.json({ error: 'Workspace not found' }, 404)
            }
        }

        // 安全校验：directory 必须在本机 homeDir 内（单机后 homeDir 直源宿主静态身份，
        // 与 daemon 进程同机等价，不再经 machines 行 metadata 中转）
        const homeDir = buildHostMetadata().homeDir
        const validation = validateHomeDirPath(parsed.data.directory, homeDir)
        if (!validation.valid) {
            return c.json({ error: validation.error }, 403)
        }

        if (parsed.data.creationId) {
            if (parsed.data.firstMessage && !normalizeUserContent(parsed.data.firstMessage.content)) {
                return c.json({ error: 'Message requires text or attachments' }, 400)
            }
            const result = await engine.createWebSession(c.get('namespace'), { ...parsed.data, creationId: parsed.data.creationId })
            return result.type === 'conflict' ? c.json(result, 409) : c.json(result)
        }

        const result = await engine.spawnSession(
            parsed.data.directory,
            {   // 选项对象化（深化候选②）：resumeSessionId 等缺省字段不再靠 undefined 占位对位
                agent: parsed.data.agent,
                model: parsed.data.model,
                permissionMode: parsed.data.permissionMode,
                sessionType: parsed.data.sessionType,
                worktreeName: parsed.data.worktreeName,
                effort: parsed.data.effort,
                fastMode: parsed.data.fastMode,
                outputStyle: parsed.data.outputStyle,
                workspaceId: parsed.data.workspaceId,
            }
        )
        return c.json(result)
    })

    app.get('/sessions', (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const getPendingCount = (s: Session) => s.agentState?.requests ? Object.keys(s.agentState.requests).length : 0

        const namespace = c.get('namespace')
        // 归档会话从主列表消失（数据源是归档页）；includeArchived=1 才返回全部。
        // 缓存是全量投影，过滤在响应边界做，不动缓存内容
        const includeArchived = c.req.query('includeArchived') === '1'
        const sessions = engine.getSessionsByNamespace(namespace)
            .filter(s => includeArchived || s.status !== 'archived')
            .sort((a, b) => {
                // Active sessions first
                if (a.active !== b.active) {
                    return a.active ? -1 : 1
                }
                // Within active sessions, sort by pending requests count
                const aPending = getPendingCount(a)
                const bPending = getPendingCount(b)
                if (a.active && aPending !== bPending) {
                    return bPending - aPending
                }
                // Then by updatedAt
                return b.updatedAt - a.updatedAt
            })
            .map(toSessionSummary)

        return c.json({ sessions })
    })

    // GET /sessions/pinned - 置顶会话分页（跨工作区/游离，「置顶」区数据源）。
    // 注意：此路由必须注册在 /sessions/:id 之前，否则单段路径 pinned 会被按 :id 拦截
    // （同类坑见 cli.ts 与 workspaces.ts 的两段路径注释）
    app.get('/sessions/pinned', (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const parsed = pinnedSessionsQuerySchema.safeParse(c.req.query())
        if (!parsed.success) {
            return c.json({ error: 'Invalid query parameters' }, 400)
        }

        const namespace = c.get('namespace')
        const result = engine.getPinnedSessions(namespace, parsed.data.cursor ?? null, parsed.data.limit)

        // 与工作区/「最近」分页一致：存储字段以分页行为准，仅叠加内存态（active/running/mode）
        const sessions = result.sessions.map(stored => toSummaryWithLiveState(engine, stored))

        return c.json({
            sessions,
            nextCursor: result.nextCursor,
            hasMore: result.hasMore,
            total: result.total
        })
    })

    // GET /sessions/archived - 归档会话分页列表（归档页数据源，归档时间倒序游标）。
    // 同 /sessions/pinned 的坑：必须注册在 /sessions/:id 之前。
    // workspaceCounts 是各工作区归档数的真实总数（GROUP BY 全集）：分页过程中不变，
    // 只在首页（无 cursor）计算并下发，后续页省掉一次全表聚合。
    app.get('/sessions/archived', (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const parsed = archivedPageQuery.safeParse({
            limit: c.req.query('limit'),
            cursor: c.req.query('cursor'),
        })
        if (!parsed.success) {
            return c.json({ error: 'Invalid pagination parameters' }, 400)
        }

        const namespace = c.get('namespace')
        const result = engine.getArchivedSessions(
            namespace,
            decodeArchivedWorkspaceId(c.req.query('workspaceId')),
            parsed.data.cursor ?? null,
            parsed.data.limit,
        )
        return c.json({
            sessions: result.sessions.map(stored => toSummaryWithLiveState(engine, stored)),
            nextCursor: result.nextCursor,
            hasMore: result.hasMore,
            total: result.total,
            // 仅首页下发：分页期间不变，避免每页一次 GROUP BY 全表聚合
            workspaceCounts: parsed.data.cursor === undefined
                ? engine.getArchivedWorkspaceCounts(namespace)
                : undefined,
        })
    })

    // DELETE /sessions/archived - 归档范围批量删除（页级「全部删除」/ 组级删除全部）：
    // 范围以过滤条件声明（不是「已加载页」），逐条走单条删除编排，聚合逐条结果。
    // 归档会话必非 active（归档前置休眠且为用户终态），不再逐条走休眠 gate
    app.delete('/sessions/archived', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const namespace = c.get('namespace')
        const results = await engine.deleteArchivedSessions(namespace, decodeArchivedWorkspaceId(c.req.query('workspaceId')))
        return c.json({ results, deleted: results.filter(r => r.ok).length })
    })

    // POST /sessions/archived/unarchive - 归档范围批量取消归档（组级动作），同范围语义
    app.post('/sessions/archived/unarchive', (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const namespace = c.get('namespace')
        const results = engine.unarchiveArchivedSessions(namespace, decodeArchivedWorkspaceId(c.req.query('workspaceId')))
        return c.json({ results, unarchived: results.filter(r => r.ok).length })
    })

    app.get('/sessions/:id', (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        return c.json({ session: sessionResult.session })
    })

    app.post('/sessions/:id/resume', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        // 归档会话禁唤醒（票 11）：取消归档才是回到 dormant 的唯一路径
        const sessionResult = requireSessionFromParam(c, engine, { requireWritable: true })
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const namespace = c.get('namespace')
        const result = await engine.reviveSession(sessionResult.sessionId, { namespace })
        if (result.type === 'error') {
            const status: 200 | 401 | 403 | 404 | 500 | 503 =
                result.code === 'executor_not_ready' ? 503
                    : result.code === 'access_denied' ? 403
                        : result.code === 'session_not_found' ? 404
                            : 500
            return c.json({ error: result.message, code: result.code }, status)
        }

        return c.json({ type: 'success', sessionId: result.sessionId })
    })

    // 手动休眠（dormancy spec §D.11）：CLI gate 自查 → 通过即退出进程释放资源；
    // 阻塞（审批待处理/turn 运行中等）返回逐项 blocker，web toast 明确反馈不静默。
    // requireActive:false：对已休眠会话重复休眠 = 幂等成功（engine 侧判定）
    app.post('/sessions/:id/dormant', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine, { requireActive: false })
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        // 阻塞/异常响应编排收口在 attemptDormancyOrRespond（与 DELETE 路由共用）
        const blocked = await attemptDormancyOrRespond(c, engine, sessionResult.sessionId)
        return blocked ?? c.json({ ok: true })
    })

    app.post('/sessions/:id/upload', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        // 归档会话禁写资源（票 11）：requireWritable 由守卫选项承载
        const sessionResult = requireSessionFromParam(c, engine, { requireWritable: true })
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const sessionId = sessionResult.sessionId

        // 元信息走 header（body 纯二进制流，非 multipart）：filename + Content-Length
        const filename = safeDecodeHeader(c.req.header('X-Mobi-Filename'))
        const totalSize = Number(c.req.header('Content-Length') ?? 0)
        if (!filename) {
            return c.json({ success: false, error: 'Filename required (X-Mobi-Filename header)' }, 400)
        }
        if (!Number.isFinite(totalSize) || totalSize <= 0) {
            return c.json({ success: false, error: 'Invalid Content-Length' }, 400)
        }
        // 第一道闸：daemon 预校验总大小，超限直接 413 不开始传（省带宽）
        if (totalSize > MAX_UPLOAD_BYTES) {
            return c.json({ success: false, error: 'File too large (max 50MB)' }, 413)
        }

        const reader = c.req.raw.body?.getReader()
        if (!reader) {
            return c.json({ success: false, error: 'No request body' }, 400)
        }

        try {
            const path = await streamUpload(
                reader,
                filename,
                totalSize,
                (fn, p, off, chunk) => engine.executionAccess.uploadFileRange(sessionId, fn, p, off, chunk, totalSize),
                (p) => engine.executionAccess.deleteUploadFile(sessionId, p),
            )
            return c.json({ success: true, path })
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to upload file'
            }, 500)
        }
    })

    // save-file：inspector 编辑后保存回原文件（覆盖已存在 + etag OCC）。
    // body 为 octet-stream；path/baseEtag 走 header；一次性聚合（编辑文件 <1MB，不分片）。
    app.post('/sessions/:id/save-file', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine

        // 休眠会话放行（dormancy：冷编辑器自动保存不唤醒；写边界由 daemon 注入 cwd）；
        // 归档会话禁写文件（票 11）——两者语义分层，由守卫选项各自表达
        const sessionResult = requireSessionFromParam(c, engine, { requireActive: false, requireWritable: true })
        if (sessionResult instanceof Response) return sessionResult

        const path = safeDecodeHeader(c.req.header('X-Mobi-Path'))
        const baseEtag = c.req.header('X-Mobi-Base-Etag') ?? ''
        if (!path) {
            return c.json({ success: false, error: 'Path required (X-Mobi-Path header)' }, 400)
        }

        // 第一道闸：Content-Length 预校验（对称 upload 路由），超限直接 413 不读 body，省带宽
        const totalSize = Number(c.req.header('Content-Length') ?? 0)
        if (!Number.isFinite(totalSize) || totalSize < 0) {
            return c.json({ success: false, error: 'Invalid Content-Length' }, 400)
        }
        if (totalSize > MAX_UPLOAD_BYTES) {
            return c.json({ success: false, error: 'File too large (max 50MB)' }, 413)
        }

        const reader = c.req.raw.body?.getReader()
        if (!reader) {
            return c.json({ success: false, error: 'No request body' }, 400)
        }

        // 第二道闸：累积字节校验（防 Content-Length 缺失/伪造绕过预校验），超限中途 413，
        // 避免无界缓冲耗尽内存（旧逻辑把整个 body 无限制 push 到 parts[] 再 concatBytes）
        const parts: Uint8Array[] = []
        let received = 0
        for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            if (value) {
                received += value.byteLength
                if (received > MAX_UPLOAD_BYTES) {
                    return c.json({ success: false, error: 'File too large (max 50MB)' }, 413)
                }
                parts.push(value)
            }
        }
        const content = concatBytes(parts)

        try {
            const res = await engine.executionAccess.saveFile(sessionResult.sessionId, path, content, baseEtag)
            if (!res.success && (res as { conflict?: boolean }).conflict) {
                return c.json(res, 409)
            }
            if (!res.success) {
                return c.json(res, 500)
            }
            return c.json(res, 200)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to save file',
            }, 500)
        }
    })

    app.post('/sessions/:id/upload/delete', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine, { requireWritable: true })
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const body = await c.req.json().catch(() => null)
        const parsed = uploadDeleteSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }

        try {
            const result = await engine.executionAccess.deleteUploadFile(sessionResult.sessionId, parsed.data.path)
            if (!result.success) {
                return c.json(result, 400)
            }
            return c.json(result)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to delete upload'
            }, 500)
        }
    })

    // upload/replace：同 path 原子替换已上传文件（画板重编辑等「编辑已有上传」场景）。
    // body 为 octet-stream 全量内容（替换产物小，不分片），path 走 header；
    // 闸门组对齐 save-file（Content-Length 预校验 + 累积字节兜底）
    app.post('/sessions/:id/upload/replace', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine, { requireWritable: true })
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const path = safeDecodeHeader(c.req.header('X-Mobi-Path'))
        if (!path) {
            return c.json({ success: false, error: 'Path required (X-Mobi-Path header)' }, 400)
        }

        const totalSize = Number(c.req.header('Content-Length') ?? 0)
        if (!Number.isFinite(totalSize) || totalSize < 0) {
            return c.json({ success: false, error: 'Invalid Content-Length' }, 400)
        }
        if (totalSize > MAX_UPLOAD_BYTES) {
            return c.json({ success: false, error: 'File too large (max 50MB)' }, 413)
        }

        const reader = c.req.raw.body?.getReader()
        if (!reader) {
            return c.json({ success: false, error: 'No request body' }, 400)
        }

        const parts: Uint8Array[] = []
        let received = 0
        for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            if (value) {
                received += value.byteLength
                if (received > MAX_UPLOAD_BYTES) {
                    return c.json({ success: false, error: 'File too large (max 50MB)' }, 413)
                }
                parts.push(value)
            }
        }

        try {
            const result = await engine.executionAccess.replaceUploadFile(sessionResult.sessionId, path, concatBytes(parts))
            if (!result.success) {
                return c.json(result, 400)
            }
            return c.json(result)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to replace upload'
            }, 500)
        }
    })

    app.post('/sessions/:id/abort', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine, { requireActive: true })
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        // 停止是破坏性操作：body 缺失/非法时回落默认档（'turn'），不因档位解析失败而拒绝中断
        const body = await c.req.json().catch(() => null)
        const parsed = abortSchema.safeParse(body ?? {})
        const stopKind = parsed.success ? parsed.data.stopKind : DEFAULT_STOP_KIND

        await engine.abortSession(sessionResult.sessionId, stopKind)
        return c.json({ ok: true })
    })

    app.post('/sessions/:id/background-task', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine

        const sessionResult = requireSessionFromParam(c, engine, { requireWritable: true })
        if (sessionResult instanceof Response) return sessionResult

        const parsed = backgroundTaskSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid background task request' }, 400)

        const backgrounded = await engine.backgroundTask(sessionResult.sessionId, parsed.data.toolUseId)
        return c.json({ backgrounded })
    })

    // 停止后台任务
    app.post('/sessions/:id/stop-task', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine

        const sessionResult = requireSessionFromParam(c, engine, { requireActive: true })
        if (sessionResult instanceof Response) return sessionResult

        const parsed = StopBackgroundTaskRequestSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid task stop request' }, 400)

        const { taskId, workflow } = parsed.data
        if (!await engine.stopTask(sessionResult.sessionId, taskId, workflow)) {
            return c.json({ error: 'Task target is no longer available' }, 409)
        }
        return c.json({ ok: true })
    })

    // 用户归档（session-retention 票 04）：前置休眠 + status=archived（清置顶）。
    // namespace 越权校验在此（requireSessionFromParam 单源）；不要求 requireActive——
    // 休眠后的会话、已归档的会话（幂等）都要能响应；前置休眠的 gate 阻塞由
    // engine.archiveSession 判定后以 409 blockers 透出
    app.post('/sessions/:id/archive', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        try {
            const result = await engine.archiveSession(sessionResult.sessionId)
            if (!result.ok) {
                if (result.reason === 'not-found') {
                    return c.json({ error: 'Session not found' }, 404)
                }
                if (result.reason === 'write-failed') {
                    // 落库失败是服务端故障，不能伪装成 404（会话行仍在列表里）
                    return c.json({ error: 'Failed to archive the session' }, 500)
                }
                // blockers 是休眠 gate 的逐项原因（透传给 web toast）
                return c.json({ error: 'Session has work in progress', blockers: result.blockers }, 409)
            }
            return c.json({ ok: true })
        } catch (error) {
            // 与 /dormant 同口径：归档未确认完成一律按冲突反馈，不穿透 500
            const message = error instanceof Error ? error.message : 'Failed to archive the session'
            return c.json({ error: message }, 409)
        }
    })

    // 取消归档：回 dormant（不自动唤醒、不恢复置顶）。非归档行幂等成功
    app.post('/sessions/:id/unarchive', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const ok = engine.unarchiveSession(sessionResult.sessionId)
        return ok ? c.json({ ok: true }) : c.json({ error: 'Failed to unarchive the session' }, 409)
    })

    registerSessionConfigRoute(app, getSyncEngine, {
        path: 'permission-mode',
        field: 'permissionMode',
        validate: (mode, session) => {
            const flavor = session.metadata?.flavor ?? 'claude'
            if (getPermissionModesForFlavor(flavor).length === 0) {
                return 'Permission mode not supported for session flavor'
            }
            if (!isPermissionModeAllowedForFlavor(mode, flavor)) {
                return 'Invalid permission mode for session flavor'
            }
            return null
        },
        apply: (engine, sessionId, mode) => engine.applySessionConfig(sessionId, { permissionMode: mode }),
    })

    registerSessionConfigRoute(app, getSyncEngine, {
        path: 'model',
        field: 'model',
        apply: (engine, sessionId, model) => engine.applySessionConfig(sessionId, { model }),
    })

    registerSessionConfigRoute(app, getSyncEngine, {
        path: 'effort',
        field: 'effort',
        apply: (engine, sessionId, effort) => engine.applySessionConfig(sessionId, { effort }),
    })

    // 快速模式开关（live）：转 flag 层即时生效，无需重启会话
    registerSessionConfigRoute(app, getSyncEngine, {
        path: 'fast-mode',
        field: 'fastMode',
        apply: (engine, sessionId, fastMode) => engine.applySessionConfig(sessionId, { fastMode }),
    })

    // output style 切换（/clear 语义）：错误分层有用户数据安全语义——CLI 明确拒绝
    // （结构化 accepted:false，深化候选⑥）→ 409 带原因；RPC 层异常（unconfirmed：
    // 超时/断连/响应畸形）副作用未知 → 502 + accepted:'unknown'，前端提示刷新确认
    // 而非重试（重试 = 再触发 /clear 多丢一轮上下文）
    registerSessionConfigRoute(app, getSyncEngine, {
        path: 'output-style',
        field: 'outputStyle',
        apply: (engine, sessionId, style) => engine.switchOutputStyle(sessionId, style),
    })

    // rewind 预检：透传 CLI RPC 结果（{ canRewind, canRestoreFiles }），Web 据此渲染两选项/降级单选项弹窗
    app.post('/sessions/:id/rewind/dry-run', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine

        // 归档 409 优先于 inactive 409（排序语义收口在 guards.requireSession）——
        // 归档会话连 rewind 预测都不给（票 11）
        const sessionResult = requireSessionFromParam(c, engine, { requireActive: true, requireWritable: true })
        if (sessionResult instanceof Response) return sessionResult

        const body = await c.req.json().catch(() => null)
        const parsed = rewindDryRunSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body: nativeId is required' }, 400)
        }

        try {
            const result = await engine.rewindDryRun(sessionResult.sessionId, parsed.data.nativeId)
            return c.json(result)
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Failed to rewind dry-run'
            return c.json({ error: message }, 409)
        }
    })

    // rewind 执行：闸门（该会话在途后台任务 → 409）通过即转发 CLI RPC 受理（202）。
    // 结果不经本响应返回——CLI 截断/文件恢复经 socket 两段回报（rewind-truncated → rewind-completed）→ SSE 推 Web
    app.post('/sessions/:id/rewind', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine

        // 归档 409 优先于 inactive 409（排序语义收口在 guards.requireSession）
        const sessionResult = requireSessionFromParam(c, engine, { requireActive: true, requireWritable: true })
        if (sessionResult instanceof Response) return sessionResult

        const body = await c.req.json().catch(() => null)
        const parsed = rewindSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body: nativeId and restoreFiles are required' }, 400)
        }

        if (backgroundTaskTracker?.hasActive(sessionResult.sessionId)) {
            return c.json({ error: 'session has background tasks in flight' }, 409)
        }

        try {
            const result = await engine.rewind(sessionResult.sessionId, parsed.data.nativeId, parsed.data.restoreFiles) as
                | { accepted?: unknown; reason?: unknown }
                | null
                | undefined
            // CLI 干净拒绝（busy / 文件回滚失败等闸门拒绝）→ 409 透传 reason。
            // 此前恒 202 会吞掉拒绝结果——Web 误入 rewind 生命周期干等 90s 超时
            if (result && typeof result === 'object' && result.accepted === false) {
                const reason = typeof result.reason === 'string' && result.reason.length > 0 ? result.reason : 'rewind rejected'
                return c.json({ error: reason }, 409)
            }
            return c.json({ accepted: true }, 202)
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Failed to rewind'
            return c.json({ error: message }, 409)
        }
    })

    // fork 会话创建：建待激活会话行 + 复制锚点 turn + 溯源消息（fork-session spec §5.1）。
    // 纯 daemon 侧动作，不要求会话 active（CLI 离线时点 fork 允许），不碰 CLI RPC。
    // 成功响应 { sessionId } = 新会话 id（web 跳转用）；失败带 reason code 供 web 归因
    app.post('/sessions/:id/fork', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) return sessionResult

        const body = await c.req.json().catch(() => null)
        const parsed = forkSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body: anchorNativeId is required' }, 400)
        }

        const result = engine.forkSession(sessionResult.sessionId, parsed.data.anchorNativeId, c.get('namespace'))
        if (!result.ok) {
            const failure = FORK_FAILURE[result.reason]
            return c.json({ error: failure.message, code: result.reason }, failure.status)
        }

        return c.json({ sessionId: result.sessionId })
    })

    // 清除 session runtimeState 中的指定字段。归档禁写（票 11 补挂）：runtimeState
    // 是会话写面（effort/fastMode 等都住在里面）
    app.patch('/sessions/:id/runtime-state', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine, { requireWritable: true })
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const body = await c.req.json().catch(() => null)
        // 白名单单源：shared CLEARABLE_RUNTIME_STATE_FIELDS（与 store 集合、web 按钮类型同源）
        const schema = z.object({
            clearFields: z.array(z.enum(CLEARABLE_RUNTIME_STATE_FIELDS)).min(1),
        })
        const parsed = schema.safeParse(body)
        if (!parsed.success) {
            return c.json({ error: `Invalid body: clearFields must be a non-empty array of valid field names (${CLEARABLE_RUNTIME_STATE_FIELDS.join(', ')})` }, 400)
        }

        const namespace = c.get('namespace')
        const cleared = engine.clearRuntimeStateFields(
            sessionResult.sessionId,
            parsed.data.clearFields,
            namespace
        )

        return c.json({ ok: cleared })
    })

    // PATCH /sessions/:id：重命名（{name}）与归入工作区（{workspaceId: string|null}）共用端点，至少携带一项。
    // 注意非原子：workspaceId 先应用，rename 失败（如版本冲突 409）时归属已变更，不回滚。
    app.patch('/sessions/:id', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const body = await c.req.json().catch(() => null)
        const parsed = patchSessionSchema.safeParse(body)
        if (!parsed.success || (
            parsed.data.name === undefined
            && parsed.data.workspaceId === undefined
            && parsed.data.pinned === undefined
        )) {
            return c.json({ error: 'Invalid body: name, workspaceId or pinned is required' }, 400)
        }

        // 归入工作区 / 移回「最近」；目标工作区须为同 namespace 的现存工作区
        // （单机语义下机器恒匹配，只判存在性——ticket-25）
        if (parsed.data.workspaceId !== undefined) {
            const namespace = c.get('namespace')
            if (parsed.data.workspaceId !== null) {
                const assignable = checkWorkspaceAssignable(engine, parsed.data.workspaceId, namespace)
                if (assignable === 'not_found') {
                    return c.json({ error: 'Workspace not found' }, 404)
                }
            }
            const ok = engine.setSessionWorkspace(sessionResult.sessionId, parsed.data.workspaceId, namespace)
            if (!ok) {
                return c.json({ error: 'Session not found' }, 404)
            }
        }

        if (parsed.data.name !== undefined) {
            try {
                await engine.renameSession(sessionResult.sessionId, parsed.data.name)
            } catch (error) {
                const message = error instanceof Error ? error.message : 'Failed to rename session'
                // Map concurrency/version errors to 409 conflict
                if (message.includes('concurrently') || message.includes('version')) {
                    return c.json({ error: message }, 409)
                }
                return c.json({ error: message }, 500)
            }
        }

        // 置顶 / 取消置顶（纯展示维度分组：置顶进「置顶」区，取消后回原分组）
        if (parsed.data.pinned !== undefined) {
            const ok = engine.setSessionPinned(sessionResult.sessionId, parsed.data.pinned, c.get('namespace'))
            if (!ok) {
                return c.json({ error: 'Session not found' }, 404)
            }
        }

        return c.json({ ok: true })
    })

    app.delete('/sessions/:id', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        // 守卫单一来源 sessionDeleteGuard：fork 行未激活（forkFrom 在场且非 running）不算 active，可删。
        // 常规 active 会话不再直接 409——删除是明确意图，先自动休眠（CLI gate 自查会挡住
        // 运行中/审批待处理的会话，blockers 逐项透传给 web toast）；休眠成功即翻 inactive
        // （休眠收尾经 handleSessionEnd 同步翻 inactive），随后删除自然过 sessionCache 的同源守卫。
        // 阻塞/异常响应编排与 /dormant 路由共用 attemptDormancyOrRespond
        if (!isSessionRowDeletable(sessionResult.session)) {
            const blocked = await attemptDormancyOrRespond(c, engine, sessionResult.sessionId)
            if (blocked) {
                return blocked
            }
        }

        try {
            // 删除语义的唯一编排点在 engine（票 10）：transcript / worktree / 墓碑 /
            // 快照清理全部由 engine.deleteSession 编排，routes 只做响应组装
            const { transcriptDeleted, transcriptRetainedReason, retainedWorktree } = await engine.deleteSession(sessionResult.sessionId)
            return c.json({
                ok: true,
                ...(retainedWorktree ? { retainedWorktree } : {}),
                // transcript 诚实告知（票 07）：未删除时前端展示原因
                transcriptDeleted,
                ...(transcriptRetainedReason ? { transcriptRetainedReason } : {})
            })
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Failed to delete session'
            // Map "active session" error to 409 conflict (race condition: session became active)
            if (message.includes('active')) {
                return c.json({ error: message }, 409)
            }
            return c.json({ error: message }, 500)
        }
    })

    app.get('/sessions/:id/search-files', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const query = c.req.query('query') ?? ''
        if (!query) {
            return c.json({ success: false, error: 'Query parameter is required' }, 400)
        }
        const type = c.req.query('type') as 'file' | 'directory' | undefined

        try {
            const result = await engine.executionAccess.searchSessionFiles(sessionResult.sessionId, query, type)
            return c.json(result)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to search files'
            }, 500)
        }
    })

    app.get('/sessions/:id/list-directory', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const path = c.req.query('path') ?? ''
        if (!path) {
            return c.json({ success: false, error: 'Path parameter is required' }, 400)
        }

        // 可选 prefix：大目录下收窄候选集，避免匹配项被 MAX_RESULTS 截断
        const prefix = c.req.query('prefix') ?? undefined

        try {
            const result = await engine.executionAccess.listSessionDirectory(sessionResult.sessionId, path, prefix)
            return c.json(result)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to list directory'
            }, 500)
        }
    })

    app.get('/sessions/:id/read-file', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const path = c.req.query('path') ?? ''
        if (!path) {
            return c.json({ success: false, error: 'Path parameter is required' }, 400)
        }
        const download = c.req.query('download') === '1'

        // 共享文件服务逻辑（meta/304/Range/stream）抽至 serveFileContent，
        // 与 serve-file（HTML 预览静态资源）复用。
        return serveFileContent(c, {
            readFileMeta: (p) => engine.executionAccess.readFileMeta(sessionResult.sessionId, p),
            readFileRange: (p, o, l) => engine.executionAccess.readFileRange(sessionResult.sessionId, p, o, l),
        }, path, { download })
    })

    // 静态资源服务（HTML 预览用）：相对 cwd 的 path 段形式（splat），相对路径基准交给浏览器原生解析。
    // 安全边界=CLI 读边界（cwd ∪ home−黑名单 ∪ extra read roots，由 readFileMeta/readFileRange
    // RPC 端的 validateReadPath 单源强制，本端不做第二份判定），nosniff 防 MIME 嗅探。
    // 注意边界比旧版「严格 cwd」宽：home 下可读文件均可被内联渲染，残留外带通道
    // （script src 拼数据）的作用面随之扩大——这是与「/tmp 可预览」一起接受的取舍。
    // download=1 强制 attachment——供「下载」入口，避免 HTML 在 top-level 打开时脱离 sandbox 同源执行。
    // 与 read-file 共享 serveFileContent 的 meta/304/Range/stream 逻辑，仅 path 来源与安全策略不同。
    app.get('/sessions/:id/serve-file/:path{.*}', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        // :path{.*} 捕获 serve-file/ 之后的剩余路径（含子目录），相对路径基准交给浏览器原生解析
        const relPath = c.req.param('path') ?? ''
        if (!relPath) {
            return c.json({ success: false, error: 'Path parameter is required' }, 400)
        }

        const cwd = sessionResult.session.metadata?.path
        if (!cwd) {
            return c.json({ success: false, error: 'Session working directory unknown' }, 500)
        }

        // resolve 已规范化 ..（含 ../etc 形式）；POSIX 语义下绝对路径（如 /tmp 下的
        // extra read root）直接采用。边界权威单源在 CLI validateReadPath（读边界 =
        // cwd ∪ home−黑名单 ∪ extra read roots，经 readFileMeta/readFileRange RPC
        // 强制）——本端不再复制一份更严的 cwd 策略：双头策略曾把「read-file 能读、
        // 预览 403」的不一致暴露给用户（/tmp HTML 无法预览，2026-09-20）。
        const absPath = resolve(cwd, relPath)

        // download=1：top-level 打开会脱离 sandbox（同源执行），强制 attachment 触发下载而非渲染
        const download = c.req.query('download') === '1'
        // 读边界 RPC 的接线单源（viz 档与普通档共用同一份闭包；FileContentReader 形状变化只改这里）
        const reader: FileContentReader = {
            readFileMeta: (p) => engine.executionAccess.readFileMeta(sessionResult.sessionId, p),
            readFileRange: (p, o, l) => engine.executionAccess.readFileRange(sessionResult.sessionId, p, o, l),
        }
        // viz=1：viz 档（visualize-runtime 票 02）——文件是 HTML fragment，经
        // serveVizDocument 校验 + 组装（token/工具类/交互运行时内联）后返回完整沙箱文档。
        // 主题与回灌桥由 web SandboxHtmlFrame 注入（复用 app 档机制），daemon 不感知。
        if (c.req.query('viz') === '1') {
            return serveVizDocument(c, reader, absPath)
        }
        return serveFileContent(c, reader, absPath, {
            download,
            // 普通预览也装配 viz 片段；范围请求与下载仍使用原始字节。
            renderSmallHtml: bytes => tryRenderVizFragment(bytes, absPath),
            extraHeaders: { 'x-content-type-options': 'nosniff' },
            // HTML 文档的 CSP 已下沉 serveFileContent 按 mime 恒注（通道无关，capability 面
            // 注释在其定义处）。本通道（sandbox iframe 预览）的 iframe 语义：
            // 保留 allow-same-origin 是为了让同目录/子目录的 CSS/JS 子资源不被 Chrome ORB
            // 拦截（sandboxed opaque origin 的跨源 no-cors 子资源会被丢弃），脚本获得 mobi
            // origin 能力后由 CSP 重新收窄到「只加载资源、不联网」。
        })
    })

    // 文件元信息（mime/size/etag），轻量 stat 不下载内容——供 web 大小判断/协商缓存先行
    app.get('/sessions/:id/file-meta', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        const path = c.req.query('path') ?? ''
        if (!path) {
            return c.json({ success: false, error: 'Path parameter is required' }, 400)
        }

        try {
            const meta = await engine.executionAccess.readFileMeta(sessionResult.sessionId, path)
            if (!meta.success) {
                // 结构化 code → 状态码分流单点在 fileMetaHttpStatus（与 serveFileContent 共用）
                return c.json({ success: false, error: meta.error ?? 'Failed to read file meta' }, fileMetaHttpStatus(meta.code))
            }
            return c.json({ success: true, meta: meta.meta, writable: meta.writable })
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to read file meta',
            }, 500)
        }
    })

    // ── 审查重写 v2（DiffTarget 统一模型，六方法）：daemon 纯转发。六条路由的
    // 「守卫 → body 解析 → engine 调用 → 错误兜底」同构样板收为方法表 + 注册循环
    // （与 CLI 侧 GIT_REVIEW_HANDLERS 表驱动同款收口）；wire 契约（方法/校验错误
    // 文案/兜底文案/状态码）不变 ──

    /** git-review 路由表条目：run 的 args 以 never 反变收窄（各条目自带参数形状注解，
     *  表外零断言） */
    type GitReviewRouteDef = {
        path: string
        verb: 'get' | 'post'
        /** 兜底文案（error.message 缺省时；与 CLI 侧 handler error 同一事实） */
        fallback: string
        /** 400 校验文案（无 body 校验的路由为 null） */
        invalidError: string | null
        /** body → engine 调用参数；返回 null = 校验失败（仅 invalidError 非 null 的路由） */
        parse: (body: unknown) => unknown[] | null
        run: (engine: SyncEngine, sessionId: string, args: never) => Promise<unknown>
    }

    const GIT_REVIEW_ROUTES: readonly GitReviewRouteDef[] = [
        {
            path: 'overview',
            verb: 'get',
            fallback: 'Failed to collect review overview',
            invalidError: null,
            parse: () => [],
            run: (engine, sessionId) => engine.executionAccess.gitReviewOverview(sessionId),
        },
        {
            path: 'files',
            verb: 'post',
            fallback: 'Failed to list review files',
            invalidError: 'Invalid diff target',
            parse: (body) => {
                const parsed = DiffTargetSchema.safeParse(body)
                return parsed.success ? [parsed.data] : null
            },
            run: (engine, sessionId, args: [z.infer<typeof DiffTargetSchema>]) => engine.executionAccess.gitReviewFiles(sessionId, args[0]),
        },
        {
            path: 'diff',
            verb: 'post',
            fallback: 'Failed to read review diff',
            invalidError: 'Invalid review diff query',
            parse: (body) => {
                const b = body as { target?: unknown; path?: unknown } | null
                const parsedTarget = DiffTargetSchema.safeParse(b?.target)
                if (!parsedTarget.success || typeof b?.path !== 'string' || b.path.length === 0) return null
                return [parsedTarget.data, b.path]
            },
            run: (engine, sessionId, args: [z.infer<typeof DiffTargetSchema>, string]) => engine.executionAccess.gitReviewDiff(sessionId, args[0], args[1]),
        },
        {
            path: 'contents',
            verb: 'post',
            fallback: 'Failed to read review contents',
            invalidError: 'Invalid review contents query',
            parse: (body) => {
                const b = body as { target?: unknown; path?: unknown } | null
                const parsedTarget = DiffTargetSchema.safeParse(b?.target)
                if (!parsedTarget.success || typeof b?.path !== 'string' || b.path.length === 0) return null
                return [parsedTarget.data, b.path]
            },
            run: (engine, sessionId, args: [z.infer<typeof DiffTargetSchema>, string]) => engine.executionAccess.gitReviewContents(sessionId, args[0], args[1]),
        },
        {
            path: 'commits',
            verb: 'post',
            fallback: 'Failed to list commits',
            invalidError: null,
            parse: (body) => {
                const cursor = (body as { cursor?: unknown } | null)?.cursor
                return [typeof cursor === 'string' ? cursor : undefined]
            },
            run: (engine, sessionId, args: [string | undefined]) => engine.executionAccess.gitReviewCommits(sessionId, args[0]),
        },
        {
            path: 'init',
            verb: 'post',
            fallback: 'Failed to initialize git repository',
            invalidError: null,
            parse: () => [],
            run: (engine, sessionId) => engine.executionAccess.gitReviewInit(sessionId),
        },
    ]

    for (const def of GIT_REVIEW_ROUTES) {
        const handler = async (c: Context) => {
            const engine = requireSyncEngine(c, getSyncEngine)
            if (engine instanceof Response) return engine
            const sessionResult = requireSessionFromParam(c, engine)
            if (sessionResult instanceof Response) return sessionResult
            const body = def.verb === 'post' ? await c.req.json().catch(() => null) : null
            const args = def.parse(body)
            if (args === null && def.invalidError !== null) {
                return c.json({ success: false, error: def.invalidError }, 400)
            }
            try {
                return c.json(await def.run(engine, sessionResult.sessionId, args as never))
            } catch (error) {
                return c.json({ success: false, error: error instanceof Error ? error.message : def.fallback }, 500)
            }
        }
        if (def.verb === 'get') app.get(`/sessions/:id/git-review/${def.path}`, handler)
        else app.post(`/sessions/:id/git-review/${def.path}`, handler)
    }

    app.get('/sessions/:id/metadata', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        // Session must exist but doesn't need to be active
        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }

        // SWR（stale-while-revalidate）：
        // - 有缓存：立即返回（web 不阻塞），同时后台异步刷新。刷新仅在内容变化时写库 + 发 SSE，
        //   web 收到 sdk-metadata-refreshed 自动 refetch 拿到新值。会话不活跃时 RPC 静默失败，web 继续用缓存。
        // - 无缓存：阻塞刷新一次（首次打开必须等），写库后返回。
        //   这样 new/resume/reconnect 三种「打开」都能在会话存活时拿到最新 commands/agents/models，
        //   不再因「DB 非空即短路」永久返回陈旧缓存（旧会话看不到新增的 .claude/commands）。
        const sdkMetadata = sessionResult.session.metadata?.sdkMetadata
        if (sdkMetadata && Object.keys(sdkMetadata).length > 0) {
            void engine.refreshSDKMetadataBackground(sessionResult.sessionId)
            return c.json({ success: true, metadata: sdkMetadata })
        }

        // 无缓存：RPC 让 CLI 通过 SDK 提取完整 metadata（阻塞）
        try {
            const result = await engine.refreshMetadata(sessionResult.sessionId)

            // 存入完整 metadata，后续所有字段都可直接从 DB 读取
            if (result.success && result.metadata) {
                engine.updateSDKMetadata(sessionResult.sessionId, result.metadata)
            }

            return c.json({ success: true, metadata: result.metadata ?? {} })
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to get metadata'
            })
        }
    })

    return app
}
