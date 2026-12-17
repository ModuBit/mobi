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

import type { Database } from 'bun:sqlite'
import { randomUUID } from 'node:crypto'

import { CLEARABLE_RUNTIME_STATE_FIELDS as CLEARABLE_FIELDS, isObject, MetadataSchema } from '@mobi/shared'
import type { ClearableRuntimeStateField, SessionStatus } from '@mobi/shared/types'

import type { StoredSession, VersionedUpdateResult } from './types'
import { safeJsonParse } from './json'
import { updateVersionedField } from './versionedUpdates'

type DbSessionRow = {
    id: string
    tag: string | null
    namespace: string
    created_at: number
    updated_at: number
    metadata: string | null
    metadata_version: number
    agent_state: string | null
    agent_state_version: number
    runtime_state: string | null
    runtime_state_updated_at: number | null
    workspace_id: string | null
    pinned: number
    seq: number
    /** 保留状态（CHECK 约束保证三值） */
    status: string
    /** 最近一次状态迁移时刻 */
    status_updated_at: number | null
    /** 归档时刻；非归档为 null */
    archived_at: number | null
    /** 终结快照 JSON（{reason, trigger?, at?}）；null = 进程仍在或老数据未回填 */
    end_state: string | null
}

/**
 * 终结快照的解析/序列化单源（架构深化候选② + end_state 列合并）。
 *
 * DB 用单列承载「会话为什么结束」这一个概念：三字段同生同灭、无独立 SQL 过滤消费点，
 * 拆成三列只会随需求膨胀（准入标准：写者唯一/独立生命周期/需原子条件更新——
 * 后两条仍满足，但三字段本就是一个聚合，合并后概念内扩展不再加列）。
 * 列内是自由文本，非法/脏值按 null 处理（与 endReason 的 catch(null) 同一防御策略）。
 */
type StoredEndState = {
    reason: string
    trigger?: string
    at?: number
}

function parseEndState(raw: string | null): StoredEndState | null {
    if (!raw) return null
    const parsed = safeJsonParse(raw)
    if (!isObject(parsed)) return null
    const { reason, trigger, at } = parsed as Record<string, unknown>
    if (typeof reason !== 'string') return null
    return {
        reason,
        ...(typeof trigger === 'string' && { trigger }),
        ...(typeof at === 'number' && { at }),
    }
}

function serializeEndState(fields: { endReason: string; pauseTrigger?: string; endedAt: number }): string {
    return JSON.stringify({
        reason: fields.endReason,
        ...(fields.pauseTrigger !== undefined && { trigger: fields.pauseTrigger }),
        at: fields.endedAt,
    } satisfies StoredEndState)
}

/** DB CHECK 已限定三值；脏值（人工改库/旧库）按 dormant 窄化，防扩散 */
function toSessionStatus(value: string): SessionStatus {
    return value === 'online' || value === 'archived' ? value : 'dormant'
}

function toStoredSession(row: DbSessionRow): StoredSession {
    const endState = parseEndState(row.end_state)
    return {
        id: row.id,
        tag: row.tag,
        namespace: row.namespace,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        metadata: safeJsonParse(row.metadata),
        metadataVersion: row.metadata_version,
        agentState: safeJsonParse(row.agent_state),
        agentStateVersion: row.agent_state_version,
        runtimeState: safeJsonParse(row.runtime_state),
        runtimeStateUpdatedAt: row.runtime_state_updated_at,
        workspaceId: row.workspace_id,
        pinned: row.pinned === 1,
        seq: row.seq,
        status: toSessionStatus(row.status),
        statusUpdatedAt: row.status_updated_at,
        archivedAt: row.archived_at,
        endReason: endState?.reason ?? null,
        pauseTrigger: endState?.trigger ?? null,
        endedAt: endState?.at ?? null
    }
}

export function getOrCreateSession(
    db: Database,
    tag: string,
    metadata: unknown,
    agentState: unknown,
    namespace: string,
    runtimeState?: unknown,
    workspaceId?: string | null
): StoredSession {
    const existing = db.prepare(
        'SELECT * FROM sessions WHERE tag = ? AND namespace = ? ORDER BY created_at DESC LIMIT 1'
    ).get(tag, namespace) as DbSessionRow | undefined

    if (existing) {
        // resume 复用：归属（workspace_id）不重算——已存在 session 即使本次没带 workspaceId
        // 也保留原归属，避免重连时意外把手工归组改掉
        // 合并新 metadata 到已有 session（新增/更新字段覆盖旧值，旧字段保留）
        const existingMetadata = (safeJsonParse(existing.metadata) as Record<string, unknown>) ?? {}
        const newMetadata = (metadata as Record<string, unknown>) ?? {}
        const merged = { ...existingMetadata, ...newMetadata }

        // 无变化时跳过写入，避免高频重连产生无意义的 DB 更新和 SSE 通知
        if (JSON.stringify(merged) === JSON.stringify(existingMetadata)) {
            return toStoredSession(existing)
        }

        // metadata 合并属环境噪音写（CC 偶发 commands_changed 触发 capability 刷新等），
        // 不顶新 updated_at：侧栏相对时间与列表排序（web compareSessionsForList）都以
        // updated_at 为「最近真实交互」，ambient 写顶新会造成空闲多日的会话显示成
        // 「1 小时前」（2026-10-10 生产实锤）。真实交互（消息/runtime_state）各有自己的写点
        db.prepare(`
            UPDATE sessions
            SET metadata = @metadata,
                metadata_version = metadata_version + 1,
                seq = seq + 1
            WHERE id = @id
        `).run({
            id: existing.id,
            metadata: JSON.stringify(merged)
        })

        // 直接基于内存数据构造返回值，避免多余 DB 读取（updatedAt 保持行内原值）
        return {
            ...toStoredSession(existing),
            metadata: merged,
            metadataVersion: existing.metadata_version + 1,
            seq: existing.seq + 1,
        }
    }

    const now = Date.now()
    const id = randomUUID()

    const metadataJson = JSON.stringify(metadata)
    const agentStateJson = agentState === null || agentState === undefined ? null : JSON.stringify(agentState)
    const runtimeStateJson = runtimeState ? JSON.stringify(runtimeState) : null

    // 归属校验：workspaceId 必须指向同 namespace 的现存工作区（CLI 侧把它当硬失败）
    let workspaceIdVerified: string | null = null
    if (workspaceId) {
        const workspace = db.prepare('SELECT id FROM workspaces WHERE id = ? AND namespace = ?')
            .get(workspaceId, namespace) as { id: string } | undefined
        if (!workspace) throw new Error(`Workspace not found: ${workspaceId}`)
        workspaceIdVerified = workspace.id
    }

    db.prepare(`
        INSERT INTO sessions (
            id, tag, namespace, created_at, updated_at,
            metadata, metadata_version,
            agent_state, agent_state_version,
            runtime_state, runtime_state_updated_at,
            workspace_id, seq
        ) VALUES (
            @id, @tag, @namespace, @created_at, @updated_at,
            @metadata, 1,
            @agent_state, 1,
            @runtime_state, @runtime_state_updated_at,
            @workspace_id, 0
        )
    `).run({
        id,
        tag,
        namespace,
        created_at: now,
        updated_at: now,
        metadata: metadataJson,
        agent_state: agentStateJson,
        runtime_state: runtimeStateJson,
        runtime_state_updated_at: runtimeState ? now : null,
        workspace_id: workspaceIdVerified
    })

    const row = getSession(db, id)
    if (!row) {
        throw new Error('Failed to create session')
    }
    return row
}

export function updateSessionMetadata(
    db: Database,
    id: string,
    metadata: unknown,
    expectedVersion: number,
    namespace: string,
): VersionedUpdateResult<unknown | null> {
    // 元数据写**永不**更新 updated_at（生产实锤：空闲多日的会话被 meta 写顶到「最近」
    // 最前）——真交互写（消息/运行态 setRuntimeState 等）各自显式设置 updated_at，
    // 本函数没有也不该有 touch 用户，故不设旗标、在收口点直接禁止
    // 宿主和缓存经 Schema 投影，只能回写它们认识的字段。只补回旧行里 Schema 未声明的顶层字段，
    // 已知字段仍是全量替换（例如 fork 激活通过省略 forkFrom 清除它）。
    let value = metadata
    if (isObject(metadata) && !Array.isArray(metadata)) {
        try {
            const row = db.prepare('SELECT metadata FROM sessions WHERE id = ? AND namespace = ? AND metadata_version = ?')
                .get(id, namespace, expectedVersion) as { metadata: string | null } | undefined
            const previous = safeJsonParse(row?.metadata ?? null)
            if (isObject(previous) && !Array.isArray(previous)) {
                const unknownFields = Object.entries(previous).filter(([key]) => !Object.hasOwn(MetadataSchema.shape, key))
                value = { ...Object.fromEntries(unknownFields), ...metadata }
            }
        } catch {
            return { result: 'error' }
        }
    }
    return updateVersionedField({
        db,
        table: 'sessions',
        id,
        namespace,
        field: 'metadata',
        versionField: 'metadata_version',
        expectedVersion,
        value,
        encode: (value) => {
            const json = JSON.stringify(value)
            return json === undefined ? null : json
        },
        decode: safeJsonParse,
        setClauses: [
            'seq = seq + 1'
        ],
        params: {}
    })
}

/**
 * 会话 metadata 簿记写的乐观并发配方（单一来源，advanceContextBoundarySeq /
 * markForkActivationError 等簿记写者共用）：读会话行 → buildNext 算增量字段 →
 * updateSessionMetadata CAS；version-mismatch 重试一次，仍失败放弃——
 * 簿记写是尽力而为：失败只损失一次推进/标记，后续事件或读侧会补上，不加锁。
 * 恒不动 updated_at（纯簿记，避免把会话在「最近」列表顶到最前）。
 *
 * @param buildNext 基于重读的会话行返回要叠加的增量字段（与既有 metadata 合并写入）；
 *                  返回 null 表示幂等跳过（无需写，视为成功，如单调守卫已满足）
 * @returns 是否写入成功（幂等跳过为 true；会话不存在 / 并发放弃为 false，调用方仅 warn）
 */
export function casUpdateSessionMetadataBestEffort(
    db: Database,
    sessionId: string,
    buildNext: (stored: StoredSession) => Record<string, unknown> | null,
): boolean {
    for (let attempt = 0; attempt < 2; attempt++) {
        const stored = getSession(db, sessionId)
        if (!stored) return false
        const next = buildNext(stored)
        if (next === null) return true

        const base = isObject(stored.metadata) ? stored.metadata : {}
        const result = updateSessionMetadata(
            db,
            sessionId,
            { ...base, ...next },
            stored.metadataVersion,
            stored.namespace,
        )
        if (result.result === 'success') return true
        if (result.result === 'error') return false
        // version-mismatch → 循环重试一次
    }
    return false
}

export function updateSessionAgentState(
    db: Database,
    id: string,
    agentState: unknown,
    expectedVersion: number,
    namespace: string
): VersionedUpdateResult<unknown | null> {
    const now = Date.now()
    const normalized = agentState ?? null

    return updateVersionedField({
        db,
        table: 'sessions',
        id,
        namespace,
        field: 'agent_state',
        versionField: 'agent_state_version',
        expectedVersion,
        value: normalized,
        encode: (value) => (value === null ? null : JSON.stringify(value)),
        decode: safeJsonParse,
        setClauses: ['updated_at = @updated_at', 'seq = seq + 1'],
        params: { updated_at: now }
    })
}

/**
 * 更新运行时状态（合并了 todos、teamState 等扩展状态）
 *
 * 采用 last-writer-wins，不按 runtime_state_updated_at 做时序裁决：
 * 合并已在调用方内存层完成（读 existing → merge → 整块写），db 层再比时间戳
 * 只会误伤——同一 assistant turn 的多条 delta 落在同一毫秒，严格小于的守卫会
 * 静默丢弃后到者（changes=0 不报错），导致 task 状态停滞且不推送 web。
 * 增量同步的顺序由单调递增的 seq 保证，与时间戳无关。
 */
export function setRuntimeState(
    db: Database,
    id: string,
    runtimeState: unknown,
    updatedAt: number,
    namespace: string
): boolean {
    try {
        const json = runtimeState === null || runtimeState === undefined ? null : JSON.stringify(runtimeState)
        const result = db.prepare(`
            UPDATE sessions
            SET runtime_state = @runtime_state,
                runtime_state_updated_at = @runtime_state_updated_at,
                updated_at = CASE WHEN updated_at > @updated_at THEN updated_at ELSE @updated_at END,
                seq = seq + 1
            WHERE id = @id
              AND namespace = @namespace
        `).run({
            id,
            runtime_state: json,
            runtime_state_updated_at: updatedAt,
            updated_at: updatedAt,
            namespace
        })

        return result.changes === 1
    } catch {
        return false
    }
}

/**
 * runtime_state 字段级合并写（所有「改一个字段」调用方的单点入口）。
 *
 * 读 DB 最新值 → 按 patch 合并 → 写回，整个函数同步完成（bun:sqlite 同步 API + JS 单线程），
 * 调用方之间不存在读-改-写交叠窗口——杜绝「各自持快照全量覆盖」丢字段
 * （#62：session-message 路径落库的 todos/backgroundTasks 曾被 sessionCache
 * 陈旧内存快照的 contextUsage/model 写覆盖）。
 *
 * patch 语义：出现的 key 覆盖（value === undefined 视为清除该字段），未出现的 key 保留 DB 现值。
 * 返回 null = 会话不存在（含 namespace 不匹配）或写库失败；
 * changed = 合并结果与现值是否不同（不变时跳过写库、seq 不推进，调用方据此省略广播）。
 */
export function mergeRuntimeState(
    db: Database,
    id: string,
    patch: Record<string, unknown>,
    updatedAt: number,
    namespace: string
): { merged: Record<string, unknown>; changed: boolean } | null {
    const row = getSessionByNamespace(db, id, namespace)
    if (!row) return null

    const current = (row.runtimeState as Record<string, unknown> | null) ?? {}
    const merged: Record<string, unknown> = { ...current }
    for (const [key, value] of Object.entries(patch)) {
        if (value === undefined) {
            delete merged[key]
        } else {
            merged[key] = value
        }
    }

    // 读写之间无 await，JSON 串相等即内容相等（spread 保持 key 序）
    if (JSON.stringify(merged) === JSON.stringify(current)) {
        return { merged, changed: false }
    }
    if (!setRuntimeState(db, id, merged, updatedAt, namespace)) return null
    return { merged, changed: true }
}

/** 合法的 runtimeState 可清理字段——白名单单源在 shared（CLEARABLE_RUNTIME_STATE_FIELDS），
 *  与路由 z.enum、web 清理按钮类型同源，新增字段不落此处 */
const CLEARABLE_RUNTIME_STATE_FIELDS = new Set(CLEARABLE_FIELDS)

/** clearRuntimeStateFields 结果：ok=请求被受理（会话存在且写库未失败）；
 *  changed=是否真的清除了字段（幂等空操作 ok=true changed=false） */
export type ClearRuntimeStateFieldsResult = { ok: boolean; changed: boolean }

/**
 * 清除 runtimeState 中的指定字段
 * 仅允许清除 CLEARABLE_RUNTIME_STATE_FIELDS 中的字段；
 * 请求字段都不存在/不合法是幂等成功（ok=true changed=false），不写库
 */
export function clearRuntimeStateFields(
    db: Database,
    id: string,
    fields: string[],
    namespace: string
): ClearRuntimeStateFieldsResult {
    const row = getSessionByNamespace(db, id, namespace)
    if (!row || !row.runtimeState) return { ok: row != null, changed: false }

    const runtimeState = row.runtimeState as Record<string, unknown>
    let changed = false

    for (const field of fields) {
        if (CLEARABLE_RUNTIME_STATE_FIELDS.has(field as ClearableRuntimeStateField) && field in runtimeState) {
            delete runtimeState[field]
            changed = true
        }
    }

    // 无可清除字段：幂等成功，不写库
    if (!changed) return { ok: true, changed: false }

    const now = Date.now()
    try {
        const result = db.prepare(`
            UPDATE sessions
            SET runtime_state = @runtime_state,
                runtime_state_updated_at = @runtime_state_updated_at,
                updated_at = CASE WHEN updated_at > @updated_at THEN updated_at ELSE @updated_at END,
                seq = seq + 1
            WHERE id = @id
              AND namespace = @namespace
        `).run({
            id,
            namespace,
            runtime_state: JSON.stringify(runtimeState),
            runtime_state_updated_at: now,
            updated_at: now,
        })
        return { ok: result.changes === 1, changed: result.changes === 1 }
    } catch {
        return { ok: false, changed: false }
    }
}

export function getSessionByClaudeSessionId(
    db: Database,
    nativeSessionId: string,
    namespace: string
): StoredSession | null {
    // 通过 json_extract 读取 metadata.nativeSessionId 字段查找
    // 全表扫描但 sessions 表数据量极小，性能可接受
    // 多条相同 nativeSessionId 时，取 updated_at 最新的一条；相同时取 rowid 最大（即最新插入）的一条
    const row = db.prepare(`
        SELECT * FROM sessions
        WHERE json_extract(metadata, '$.nativeSessionId') = ?
          AND namespace = ?
        ORDER BY updated_at DESC, rowid DESC
        LIMIT 1
    `).get(nativeSessionId, namespace) as DbSessionRow | undefined
    return row ? toStoredSession(row) : null
}

/**
 * 该 native 链 id 是否被**另一**会话绑定。
 * 删除会话时会连同历史链 id 的 transcript 一起处置（/clear 前的旧记录），但 fork 复制行
 * 可能仍带祖先链 id —— 祖先的 transcript 属于父会话，不能因子会话删除被连带删掉。
 */
export function isNativeSessionIdBoundElsewhere(
    db: Database,
    nativeSessionId: string,
    exceptSessionId: string
): boolean {
    return !!db.prepare(`
        SELECT 1 FROM sessions
        WHERE id != ? AND json_extract(metadata, '$.nativeSessionId') = ?
        LIMIT 1
    `).get(exceptSessionId, nativeSessionId)
}

export function getSession(db: Database, id: string): StoredSession | null {
    const row = db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as DbSessionRow | undefined
    return row ? toStoredSession(row) : null
}

/** 宿主路由只需命名空间和会话状态，不反序列化会话正文。 */
export function getSessionRouting(db: Database, id: string): Pick<StoredSession, 'namespace' | 'status'> | null {
    const row = db.query('SELECT namespace, status FROM sessions WHERE id = ?').get(id) as Pick<DbSessionRow, 'namespace' | 'status'> | null
    return row ? { namespace: row.namespace, status: toSessionStatus(row.status) } : null
}

export function getSessionByNamespace(db: Database, id: string, namespace: string): StoredSession | null {
    const row = db.prepare(
        'SELECT * FROM sessions WHERE id = ? AND namespace = ?'
    ).get(id, namespace) as DbSessionRow | undefined
    return row ? toStoredSession(row) : null
}

export function getSessions(db: Database): StoredSession[] {
    const rows = db.prepare('SELECT * FROM sessions ORDER BY updated_at DESC').all() as DbSessionRow[]
    return rows.map(toStoredSession)
}

export function getRecentSessions(db: Database, limit: number): StoredSession[] {
    const rows = db.prepare(
        'SELECT * FROM sessions ORDER BY updated_at DESC LIMIT ?'
    ).all(limit) as DbSessionRow[]
    return rows.map(toStoredSession)
}

export function getSessionsByNamespace(db: Database, namespace: string): StoredSession[] {
    const rows = db.prepare(
        'SELECT * FROM sessions WHERE namespace = ? ORDER BY updated_at DESC'
    ).all(namespace) as DbSessionRow[]
    return rows.map(toStoredSession)
}

export function deleteSession(db: Database, id: string, namespace: string): boolean {
    const result = db.prepare(
        'DELETE FROM sessions WHERE id = ? AND namespace = ?'
    ).run(id, namespace)
    return result.changes > 0
}

/**
 * 会话终结落库（票 1.1）：endReason / pauseTrigger / endedAt 一次写入。
 * 幂等语义：同值重写无害；namespace 不匹配（会话行不存在）返回 false。
 * 会话再次激活（唤醒）时由调用方负责清字段（endReason=null 重生）。
 */
export function markSessionEnded(
    db: Database,
    id: string,
    namespace: string,
    fields: { endReason: string; pauseTrigger?: string; endedAt: number }
): boolean {
    const result = db.prepare(
        `UPDATE sessions
         SET end_state = ?, updated_at = ?
         WHERE id = ? AND namespace = ?`
    ).run(
        serializeEndState(fields),
        fields.endedAt,
        id,
        namespace
    )
    return result.changes > 0
}

/** 会话复活（唤醒）时清终结快照（票 1.1：pause → 重新活跃） */
export function clearSessionEnd(
    db: Database,
    id: string,
    namespace: string
): boolean {
    const result = db.prepare(
        `UPDATE sessions
         SET end_state = NULL
         WHERE id = ? AND namespace = ?`
    ).run(id, namespace)
    return result.changes > 0
}

// ============ 会话保留状态（session-retention） ============

export type SessionStatusWrite = {
    status: SessionStatus
    /** 迁移时刻（缺省 now）；同时作为 status_updated_at */
    at?: number
    /** 归档时同语句清除置顶（归档会话不占「置顶」分组） */
    clearPinned?: boolean
}

/**
 * 会话保留状态的唯一写入口。`archived_at` 与 `status` 同语句写入：
 * 归档写时刻，任何非归档迁移清空。刻意不动 `updated_at`——保留状态不是
 * 「最近一次真实交互」，顶新会把归档/取消归档混进列表排序。
 */
export function setSessionStatus(
    db: Database,
    id: string,
    namespace: string,
    write: SessionStatusWrite
): boolean {
    const at = write.at ?? Date.now()
    const archivedAt = write.status === 'archived' ? at : null
    const result = db.prepare(
        `UPDATE sessions
         SET status = ?, status_updated_at = ?, archived_at = ?, pinned = CASE WHEN ? THEN 0 ELSE pinned END
         WHERE id = ? AND namespace = ?`
    ).run(write.status, at, archivedAt, write.clearPinned ? 1 : 0, id, namespace)
    return result.changes > 0
}

/**
 * 启动自愈：daemon 重启后，宽限期结束时仍是 online 且时间戳早于启动时刻的行
 * （没等到会话子进程重连）才回落 dormant。重连过的行由附着事件刷新时间戳，
 * 不会被误降；archived 行不参与。
 */
export function reconcileStartupSessionStatus(
    db: Database,
    startupAt: number,
    now: number = Date.now()
): string[] {
    const rows = db.prepare(
        `UPDATE sessions
         SET status = 'dormant', status_updated_at = ?
         WHERE status = 'online' AND (status_updated_at IS NULL OR status_updated_at < ?)
         RETURNING id`
    ).all(now, startupAt) as Array<{ id: string }>
    return rows.map(row => row.id)
}

// ============ 删除墓碑（session-retention 票 07） ============

export type SessionTombstone = {
    sessionId: string
    nativeSessionId: string | null
    deletedAt: number
}

/**
 * 删除墓碑表。**惰性建表**（INSERT 前CREATE IF NOT EXISTS）：加入 REQUIRED_TABLES 会要求
 * 全部存量库再做一次迁移引导，而墓碑是事后排查用的辅助事实，不值得那个成本。
 */
export function addSessionTombstone(
    db: Database,
    tombstone: SessionTombstone
): void {
    db.run(`CREATE TABLE IF NOT EXISTS session_tombstones (
        session_id TEXT PRIMARY KEY,
        native_session_id TEXT,
        deleted_at INTEGER NOT NULL
    )`)
    db.prepare(
        'INSERT OR REPLACE INTO session_tombstones (session_id, native_session_id, deleted_at) VALUES (?, ?, ?)'
    ).run(tombstone.sessionId, tombstone.nativeSessionId, tombstone.deletedAt)
}

/** 查墓碑（native id 复用识别 / 事后排查）；表不存在视为空 */
export function getSessionTombstone(db: Database, sessionId: string): SessionTombstone | null {
    try {
        const row = db.prepare(
            'SELECT session_id, native_session_id, deleted_at FROM session_tombstones WHERE session_id = ?'
        ).get(sessionId) as { session_id: string; native_session_id: string | null; deleted_at: number } | undefined
        return row
            ? { sessionId: row.session_id, nativeSessionId: row.native_session_id, deletedAt: row.deleted_at }
            : null
    } catch {
        return null
    }
}

// ============ 工作区归属相关 ============

export type WorkspaceSessionsResult = {
    sessions: StoredSession[]
    nextCursor: number | null
    hasMore: boolean
    /** 该分组会话总数（不受 cursor 影响，用于前端显示「真实剩余」而非本地已加载剩余） */
    total: number
}

/** 归档会话分页的组计数行：workspaceId 为 null 表示未归入工作区 */
export type ArchivedWorkspaceCount = { workspaceId: string | null; count: number }

/**
 * 会话分页查询的共享实现（getSessionsByWorkspace / getUnboundSessions /
 * getPinnedSessions / getArchivedSessions 复用）。
 *
 * 排序列由 orderColumn 声明（updated_at=主列表活跃序；archived_at=归档时间序），
 * 游标条件 / ORDER BY / nextCursor 取值随之统一——分页语义只写这一处。
 *
 * 单语句同时取分页数据与全集总数：内层 CTE 用 COUNT(*) OVER() 算全集
 * （仅按 whereSql 过滤，不含 cursor/LIMIT），外层套 cursor 过滤与分页。
 * 用单语句而非「SELECT + 独立 COUNT」是为了快照一致——SQLite WAL 下两条独立语句
 * 各自取读快照，中间若有 CLI 写入 session，COUNT 与分页 SELECT 会基于不同快照，
 * 致 total 与累计行数偏差、前端 remainingCount 失真。单语句天然同一快照，无竞态。
 *
 * 已知限制（记录而非修复）：游标为 `排序列 < cursor`，同一毫秒的会话在跨页
 * 边界会被整批跳过（tie-skip）。理论上可用 (排序列, seq) 元组游标消除，但那会
 * 改变 nextCursor 的结构语义（web 端按单数字 cursor 透传），风险大于收益，故保持现状。
 */
function paginateSessions(
    db: Database,
    whereSql: string,
    params: Array<string | number | null>,
    cursor: number | null,
    limit: number = 20,
    orderColumn: 'updated_at' | 'archived_at' = 'updated_at'
): WorkspaceSessionsResult {
    const cursorCondition = cursor ? `AND ${orderColumn} < ?` : ''
    const sql = `
        WITH counted AS (
            SELECT *, COUNT(*) OVER() AS total_count
            FROM sessions
            WHERE ${whereSql}
        )
        SELECT * FROM counted
        WHERE 1=1 ${cursorCondition}
        ORDER BY ${orderColumn} DESC
        LIMIT ?
    `

    const rows = cursor
        ? db.prepare(sql).all(...params, cursor, limit) as (DbSessionRow & { total_count: number })[]
        : db.prepare(sql).all(...params, limit) as (DbSessionRow & { total_count: number })[]

    const sessions = rows.map(toStoredSession)
    const hasMore = rows.length === limit
    const nextCursor = hasMore && rows.length > 0
        ? rows[rows.length - 1][orderColumn]
        : null
    // 全集总数从首行取（同一结果集所有行的 total_count 一致）；空结果集时为 0。
    // 例外（V5）：带 cursor 的空页通常是「剩余会话 updated_at 被顶到 cursor 之上」的瞬时
    // 边界——total 若归 0，前端 remainingCount 归 0、「展开更多」消失但会话尚未加载完。
    // 此时补一次同条件 COUNT（快照可能略有偏移，可接受）保住全集数
    let total = rows.length > 0 ? rows[0].total_count : 0
    if (rows.length === 0 && cursor !== null) {
        const counted = db.prepare(
            `SELECT COUNT(*) AS cnt FROM sessions WHERE ${whereSql}`
        ).get(...params) as { cnt: number } | undefined
        total = counted?.cnt ?? 0
    }

    return { sessions, nextCursor, hasMore, total }
}

/**
 * 按工作区分页查询会话（SQL 按 updated_at 游标；前端再按 active→updatedAt 排序展示）。
 * 置顶会话不进「工作区」分组（在「置顶」区展示）；归档会话从所有主列表分组消失
 * （数据源是归档页，见 getArchivedSessions）。
 * 快照一致语义见 paginateSessions 注释。
 */
export function getSessionsByWorkspace(
    db: Database,
    namespace: string,
    workspaceId: string,
    cursor: number | null,
    limit: number = 20
): WorkspaceSessionsResult {
    return paginateSessions(
        db, 'namespace = ? AND workspace_id = ? AND pinned = 0 AND status != \'archived\'', [namespace, workspaceId], cursor, limit)
}

/**
 * 游离会话分页查询（workspace_id IS NULL），「最近」区数据源。
 * 置顶会话不进「最近」（在「置顶」区展示）；归档会话不进任何主列表分组。
 * 快照一致语义见 paginateSessions 注释。
 */
export function getUnboundSessions(
    db: Database,
    namespace: string,
    cursor: number | null,
    limit: number = 20
): WorkspaceSessionsResult {
    return paginateSessions(
        db, 'namespace = ? AND workspace_id IS NULL AND pinned = 0 AND status != \'archived\'', [namespace], cursor, limit)
}

/**
 * 置顶会话分页查询（跨工作区/游离），「置顶」区数据源。
 * 归档会在同语句清除置顶，理论上不会有归档行残留；条件仍显式排除以防改库/旧数据。
 * 快照一致语义见 paginateSessions 注释。
 */
export function getPinnedSessions(
    db: Database,
    namespace: string,
    cursor: number | null,
    limit: number = 20
): WorkspaceSessionsResult {
    return paginateSessions(db, 'namespace = ? AND pinned = 1 AND status != \'archived\'', [namespace], cursor, limit)
}

/**
 * 归档范围过滤条件的共享组装（分页列表与范围批量操作的候选集同源）。
 * workspaceId 三态：undefined=全部归档；null=未归入工作区；string=指定工作区。
 */
function buildArchivedWhere(namespace: string, workspaceId: string | null | undefined): { sql: string; params: Array<string | number | null> } {
    // archived_at 显式非空是「归档范围」的一部分，不是分页列表的私有条件：组计数与
    // 批量操作的 id 快照也必须用同一范围，否则脏行（status='archived' 但 archived_at
    // 为 NULL）会进计数/候选集却不出现在列表里——计数对不上、批量删掉用户没见过的行
    const conditions = ['namespace = ?', 'status = \'archived\'', 'archived_at IS NOT NULL']
    const params: Array<string | number | null> = [namespace]
    if (workspaceId === null) {
        conditions.push('workspace_id IS NULL')
    } else if (workspaceId !== undefined) {
        conditions.push('workspace_id = ?')
        params.push(workspaceId)
    }
    return { sql: conditions.join(' AND '), params }
}

/**
 * 归档会话分页列表（归档页数据源）：按归档时间倒序游标分页（归档量大时前端
 * 虚拟滚动 + 触底加载，不再一次性全量）。项目过滤下推（workspaceId 三态）——
 * 前端过滤视图以全集分页，不是「已加载页内再筛」。archived_at 非空条件在
 * buildArchivedWhere 内（与组计数/批量范围同源）。
 */
export function getArchivedSessions(
    db: Database,
    namespace: string,
    workspaceId: string | null | undefined,
    cursor: number | null,
    limit: number = 50
): WorkspaceSessionsResult {
    const where = buildArchivedWhere(namespace, workspaceId)
    return paginateSessions(db, where.sql, where.params, cursor, limit, 'archived_at')
}

/** 归档会话按工作区的组计数（归档页组头「N 个会话」的真实总数，不受分页影响） */
export function getArchivedWorkspaceCounts(db: Database, namespace: string): ArchivedWorkspaceCount[] {
    // 范围与列表同源（buildArchivedWhere）：组头计数必须与可见行对得上
    const where = buildArchivedWhere(namespace, undefined)
    const rows = db.prepare(
        `SELECT workspace_id, COUNT(*) AS cnt FROM sessions WHERE ${where.sql} GROUP BY workspace_id`
    ).all(...where.params) as Array<{ workspace_id: string | null; cnt: number }>
    return rows.map(row => ({ workspaceId: row.workspace_id, count: row.cnt }))
}

/**
 * 归档范围批量操作的候选 id（归档时间倒序）。范围条件与分页列表同源
 * （buildArchivedWhere）。轻量投影（只取 id）——批量删除/取消归档的逐条处置按 id 回查完整行。
 */
export function getArchivedSessionIds(
    db: Database,
    namespace: string,
    workspaceId?: string | null
): string[] {
    const where = buildArchivedWhere(namespace, workspaceId)
    const rows = db.prepare(
        `SELECT id FROM sessions WHERE ${where.sql} ORDER BY archived_at DESC`
    ).all(...where.params) as Array<{ id: string }>
    return rows.map(row => row.id)
}

/** setSessionWorkspace 的三态结果（幂等语义见函数注释） */
export type SetSessionWorkspaceResult =
    | 'changed'   // 归属变化，已写入（seq/updated_at 递增，调用方需广播）
    | 'noop'      // 归属未变化，幂等跳过（不递增 seq，无需广播）
    | 'not_found' // 会话不存在，或目标工作区不存在 / 跨 namespace

/**
 * 归入工作区 / 解绑（纯改归属，不动 metadata）；workspaceId 须存在且同 namespace。
 * updated_at + seq 成对递增，与 sessions 变更范式一致（SSE 增量同步靠 seq 感知）。
 * 幂等：重归入同一工作区（workspace_id 未变）不递增 seq/updated_at，避免无意义的 SSE 扰动
 * ——`IS NOT ?` 同时覆盖 null 与非 null 两种「目标与现值相同」的情形（SQLite 的
 * 严格不等号对 NULL 恒为 NULL，IS NOT 才能正确比较）。
 */
export function setSessionWorkspace(
    db: Database,
    id: string,
    workspaceId: string | null,
    namespace: string
): SetSessionWorkspaceResult {
    if (workspaceId) {
        const workspace = db.prepare('SELECT id FROM workspaces WHERE id = ? AND namespace = ?')
            .get(workspaceId, namespace) as { id: string } | undefined
        if (!workspace) return 'not_found'
    }
    const result = db.prepare(
        'UPDATE sessions SET workspace_id = ?, updated_at = ?, seq = seq + 1 WHERE id = ? AND namespace = ? AND workspace_id IS NOT ?'
    ).run(workspaceId, Date.now(), id, namespace, workspaceId)
    if (result.changes > 0) return 'changed'
    // changes=0 有两种可能：幂等跳过（会话在、归属没变）或会话不存在，需区分
    return db.prepare('SELECT 1 FROM sessions WHERE id = ? AND namespace = ?')
        .get(id, namespace) ? 'noop' : 'not_found'
}

/** setSessionPinned 的三态结果（幂等语义与 setSessionWorkspace 一致） */
export type SetSessionPinnedResult =
    | 'changed'   // 置顶态变化，已写入（seq 递增、updated_at 不动，调用方需广播）
    | 'noop'      // 置顶态未变化，幂等跳过（不递增 seq，无需广播）
    | 'not_found' // 会话不存在或跨 namespace

/**
 * 置顶 / 取消置顶。置顶是纯展示维度的分组（不改归属）：置顶 → 会话进「置顶」分组，
 * 同时从「工作区」「最近」过滤掉；取消置顶反向。归属（workspace_id）原样保留——
 * 取消置顶后回到原分组。
 * 只递增 seq（变更代数，供 SSE 广播感知），**不动 updated_at**：分组排序与游标
 * 分页都以 updated_at 为据（paginateSessions），置顶往返若刷新它，会话会窜到
 * 分组最前，破坏原有排序。
 * 幂等：置顶态未变化时不递增 seq，避免无意义的 SSE 扰动。
 */
export function setSessionPinned(
    db: Database,
    id: string,
    pinned: boolean,
    namespace: string
): SetSessionPinnedResult {
    const target = pinned ? 1 : 0
    const result = db.prepare(
        'UPDATE sessions SET pinned = ?, seq = seq + 1 WHERE id = ? AND namespace = ? AND pinned IS NOT ?'
    ).run(target, id, namespace, target)
    if (result.changes > 0) return 'changed'
    return db.prepare('SELECT 1 FROM sessions WHERE id = ? AND namespace = ?')
        .get(id, namespace) ? 'noop' : 'not_found'
}
