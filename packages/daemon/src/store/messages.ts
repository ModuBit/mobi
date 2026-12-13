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

import { isObject, isQueueableUserSubmission, normalizeUserContent, unwrapRoleWrappedRecordEnvelope, type CommandLifecycleState, type ForkFromMetadata, type MessageCategory, type MessageLifecycle, type NativeMessageMetadata } from '@mobi/shared'

import type { StoredMessage } from './types'
import { getSession } from './sessions'
import { safeJsonParse } from './json'

type DbMessageRow = {
    id: string
    session_id: string
    content: string
    created_at: number
    seq: number
    local_id: string | null
    /** 上游 native 事实 JSON（{ nativeId?, nativeSessionId? }）；NULL = 未记录 */
    metadata: string | null
    /** 软删除时刻（rewind 截断）；NULL = 未删除 */
    deleted_at: number | null
    is_sidechain: number
    parent_tool_use_id: string | null
    category: string
    lifecycle: MessageLifecycle | null
    lifecycle_at: number | null
    position_at: number
}

/** 历史查询的 category 过滤条件（只返回 persistent 消息） */
const HISTORY_CATEGORY_FILTER = "category = 'persistent'"

/** 读取路径统一过滤软删除行（rewind 截断后不可见，行保留兜底可找回） */
const NOT_DELETED_FILTER = 'AND deleted_at IS NULL'

/** metadata JSON 中 nativeId 缺失的判定片段（first-write-wins 守卫） */
const NATIVE_ID_MISSING_GUARD = "json_extract(COALESCE(metadata, '{}'), '$.nativeId') IS NULL"

/** 解析 metadata 列 JSON（NULL / 损坏 → null，损坏时不当作已记录事实） */
function parseMetadata(raw: string | null): NativeMessageMetadata | null {
    return (safeJsonParse(raw) as NativeMessageMetadata | null) ?? null
}

/** 序列化 metadata（无有效字段 → null 列，避免落 '{}' 空对象噪音） */
function serializeMetadata(metadata: NativeMessageMetadata | null): string | null {
    if (!metadata || (metadata.nativeId === undefined && metadata.nativeSessionId === undefined && metadata.nativeAckAt === undefined)) {
        return null
    }
    return JSON.stringify(metadata)
}

/**
 * 合并 native 事实（first-write-wins）：只补空缺字段，已有值（含已有 nativeSessionId）不覆盖。
 * 供 addMessage 的 resume 重放更新分支使用（SQL COALESCE 语义的 TS 等价物，因需同时保两类 key）。
 */
function mergeMetadata(existing: NativeMessageMetadata | null, incoming: NativeMessageMetadata | null): NativeMessageMetadata {
    return {
        nativeId: existing?.nativeId ?? incoming?.nativeId,
        nativeSessionId: existing?.nativeSessionId ?? incoming?.nativeSessionId,
        nativeAckAt: existing?.nativeAckAt ?? incoming?.nativeAckAt,
    }
}

/**
 * 从 content（RawJSONLines 对象）中提取 isSidechain 标记
 * content 结构为 { content: { data: { isSidechain: boolean } }, parentToolUseId: string, ... }
 */
function extractIsSidechain(content: unknown): boolean {
    const c = content as { content?: { data?: { isSidechain?: boolean } } } | undefined
    return c?.content?.data?.isSidechain === true
}

/** 从 content 中提取 parentToolUseId */
function extractParentToolUseId(content: unknown): string | null {
    const c = content as { parentToolUseId?: string; content?: { data?: { parentToolUseId?: string } } } | undefined
    return c?.parentToolUseId ?? c?.content?.data?.parentToolUseId ?? null
}

/**
 * 边界消息识别（fork/rewind 入口判据「边界指针」的判定来源，fork-session spec §2）：
 * 两种边界——system:compact_boundary（压缩完成，新上下文起点）与 context-cleared 事件
 * （/clear 完成）。语义与 web 端 turnBoundary.isTurnStart 同源（两端各自实现：
 * web 端用于渲染裁剪，daemon 端用于边界指针维护），改动信封结构时须两端同步。
 */
export function isContextBoundaryContent(content: unknown): boolean {
    const record = unwrapRoleWrappedRecordEnvelope(content)
    if (!record) return false
    if (record.role !== 'agent' && record.role !== 'assistant') return false
    if (!isObject(record.content)) return false
    const { type, data } = record.content as { type?: unknown; data?: unknown }
    if (!isObject(data)) return false
    // microcompact_boundary（微压缩，上下文结构不变）不是边界，精确匹配排除
    return (type === 'event' && data.type === 'context-cleared')
        || (type === 'output' && data.type === 'system' && data.subtype === 'compact_boundary')
}

function toStoredMessage(row: DbMessageRow): StoredMessage {
    return {
        id: row.id,
        sessionId: row.session_id,
        content: safeJsonParse(row.content),
        createdAt: row.created_at,
        seq: row.seq,
        localId: row.local_id,
        metadata: parseMetadata(row.metadata),
        deletedAt: row.deleted_at,
        isSidechain: row.is_sidechain === 1,
        parentToolUseId: row.parent_tool_use_id,
        category: row.category,
        lifecycle: row.lifecycle,
        lifecycleAt: row.lifecycle_at,
        positionAt: row.position_at,
    }
}

export function addMessage(
    db: Database,
    sessionId: string,
    content: unknown,
    localId: string | null | undefined,
    category: MessageCategory = 'persistent',
    metadata: NativeMessageMetadata | null = null,
    /** 显式 position_at 覆盖（唯一调用场景：turn-diff 审查卡对齐本轮 result 行，见
     *  getResultPositionAt）——缺省 = now（落库时刻）。已存在行（resume 重放）
     *  的 UPDATE 分支不受影响：position_at 首写即定，不二次跳变 */
    positionAt?: number,
): StoredMessage {
    const now = Date.now()

    // 空串 localId 与缺失同义（API 直调方可传 ''）——统一归一为 null，
    // 防 id 分支退化成 '' 撞全局主键 / local_id 落入空串歧义
    if (localId === '') localId = null

    if (localId) {
        const existing = db.prepare(
            'SELECT * FROM messages WHERE session_id = ? AND local_id = ? LIMIT 1'
        ).get(sessionId, localId) as DbMessageRow | undefined
        if (existing) {
            // 相同 localId：更新内容（resume 重放，内容可能有增量变化）。
            // lifecycle 由新内容重新裁决：仍可排队 → 保留已有状态（已推进不复位为 queued，
            // 天然兼容未来终态 pushed/acked/... 均不复位）；不再可排队（如 CLI 回显）
            // → 归入非排队轨道（lifecycle=NULL）。
            // native 事实 first-write-wins：只补空缺，已有值不覆盖（对齐旧 native_id COALESCE 语义）
            const parentToolUseId = extractParentToolUseId(content)
            const stillQueueable = isQueueableUserSubmission(content, existing.local_id)
            const lifecycle: MessageLifecycle | null = stillQueueable
                ? (existing.lifecycle && existing.lifecycle !== 'queued' ? existing.lifecycle : 'queued')
                : null
            const mergedMetadata = mergeMetadata(parseMetadata(existing.metadata), metadata)
            db.prepare(
                `UPDATE messages
                 SET content = @content, parent_tool_use_id = @parent_tool_use_id,
                     category = @category, lifecycle = @lifecycle,
                     metadata = @metadata,
                     lifecycle_at = CASE
                         WHEN @lifecycle IS NULL THEN NULL
                         WHEN @lifecycle = 'queued' THEN created_at
                         ELSE lifecycle_at
                     END
                 WHERE id = @id`
            ).run({
                content: JSON.stringify(content),
                parent_tool_use_id: parentToolUseId,
                category: category,
                lifecycle: lifecycle,
                metadata: serializeMetadata(mergedMetadata),
                id: existing.id,
            })
            const updated = db.prepare('SELECT * FROM messages WHERE id = ?').get(existing.id) as DbMessageRow
            return toStoredMessage(updated)
        }
    }

    const msgSeqRow = db.prepare(
        'SELECT COALESCE(MAX(seq), 0) + 1 AS nextSeq FROM messages WHERE session_id = ?'
    ).get(sessionId) as { nextSeq: number }
    const msgSeq = msgSeqRow.nextSeq

    // id 分配：优先沿用 localId 保持行 id 稳定（Web 乐观回显按 id === localId 合并）。
    // 但 localId 的唯一性契约是会话内（UNIQUE(session_id, local_id)）——同会话复用已被
    // 上方 merge 分支消化，走到这里仍撞全局主键的必然是跨会话复用，此时退化为随机 id，
    // localId 仍写入 local_id 列保留绑定语义，不再炸 UNIQUE constraint 500
    const id = localId && db.prepare('SELECT 1 FROM messages WHERE id = ? LIMIT 1').get(localId)
        ? randomUUID()
        : localId ?? randomUUID()
    const json = JSON.stringify(content)
    const isSidechain = extractIsSidechain(content) ? 1 : 0
    const parentToolUseId = extractParentToolUseId(content)
    // 排队轨道的「唯一写入决策点」：denylist，CLI 来源永不排队。
    // lifecycle_at 记录当前态进入时刻（queued 时 = created_at）；position_at 初始 = created_at（push 时跳变）。
    const lifecycle: MessageLifecycle | null = isQueueableUserSubmission(content, localId) ? 'queued' : null

    db.prepare(`
        INSERT INTO messages (
            id, session_id, content, created_at, seq, local_id, metadata, is_sidechain,
            parent_tool_use_id, category, lifecycle, lifecycle_at, position_at
        ) VALUES (
            @id, @session_id, @content, @created_at, @seq, @local_id, @metadata, @is_sidechain,
            @parent_tool_use_id, @category, @lifecycle, @lifecycle_at, @position_at
        )
    `).run({
        id,
        session_id: sessionId,
        content: json,
        created_at: now,
        seq: msgSeq,
        local_id: localId ?? null,
        metadata: serializeMetadata(metadata),
        is_sidechain: isSidechain,
        parent_tool_use_id: parentToolUseId,
        category: category,
        lifecycle: lifecycle,
        lifecycle_at: lifecycle === 'queued' ? now : null,
        position_at: positionAt ?? now,
    })

    const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as DbMessageRow | undefined
    if (!row) {
        throw new Error('Failed to create message')
    }
    return toStoredMessage(row)
}

/**
 * 按归属 result 行的 nativeId（= 落库 localId）查该行 position_at（turn-diff 审查卡的
 * 定位锚，positionBeforeResultId 协议的服务端实现）。锚定**具体行**而非「最新」：封口链
 * 异步期间下一轮 result 可能已落库，「最新」会锚错轮。调用方取该值 - 1 作卡片 position_at
 * ——排在 result 之前，与更早消息同毫秒撞刻时主时间线 tie-break（position_at DESC,
 * seq DESC + 升序 reverse）让 seq 更大的卡片自然夹在前一条与 result 之间；排队消息投喂的
 * position 地板是 MAX(position_at)+1（markMessagesPushed），恒在卡之后——queue 立即投喂
 * 场景下卡片不输给下一轮用户气泡。找不到（异常时序 / id 未落库 / 非 result 内容）返回
 * null，调用方退回默认落库时刻。
 */
export function getResultPositionAt(db: Database, sessionId: string, nativeId: string): number | null {
    const row = db.prepare(`
        SELECT position_at AS p FROM messages
        WHERE session_id = ? AND local_id = ? AND category = 'persistent' AND deleted_at IS NULL
          AND json_extract(content, '$.content.data.type') = 'result'
        LIMIT 1
    `).get(sessionId, nativeId) as { p: number } | undefined
    return row?.p ?? null
}

export function getMessages(
    db: Database,
    sessionId: string,
    limit: number = 200,
    beforeSeq?: number,
    excludeSidechain: boolean = false
): StoredMessage[] {
    const sidechainFilter = excludeSidechain ? 'AND is_sidechain = 0' : ''
    if (beforeSeq === undefined || beforeSeq === null || !Number.isFinite(beforeSeq)) {
        return queryByPosition(db, sessionId, limit, undefined, sidechainFilter)
    }
    const anchor = db.prepare(
        `SELECT position_at AS p, seq FROM messages WHERE session_id = ? AND seq = ?`
    ).get(sessionId, beforeSeq) as { p: number; seq: number } | undefined
    if (!anchor) {
        // 游标行已不存在（如排队消息被取消后物理删除）→ 停止翻页返回空，
        // 避免回退到 queryByPosition(undefined) 拿最新页造成重复消息/滚动错乱。
        // 注意此处不过滤 deleted_at：软删除行仍可作翻页坐标（rewind 后更早历史要继续可翻），
        // 页内行由 queryByPosition 的 NOT_DELETED_FILTER 保证不含软删除行
        return []
    }
    return queryByPosition(db, sessionId, limit, anchor, sidechainFilter)
}

/**
 * 按 position_at 分页查询消息。beforeSeq 是页内最老消息的 seq（可为任意 lifecycle，
 * 由 messageService.getMessagesPage 选定）。若该游标为 queued 消息且在翻页间隙被 push，
 * 其 position_at 跳变会让下一页与当前页重叠——由 Web 端 flattenMessagesPages 跨页 id 去重兜底。
 */
function queryByPosition(
    db: Database,
    sessionId: string,
    limit: number,
    before: { p: number; seq: number } | undefined,
    sidechainFilter: string
): StoredMessage[] {
    const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(200, limit)) : 200
    const beforeClause = before
        ? 'AND (position_at < @at OR (position_at = @at AND seq < @seq))'
        : ''
    const rows = db.prepare(`
        SELECT * FROM messages
        WHERE session_id = @sessionId AND category = 'persistent' ${sidechainFilter} ${beforeClause} ${NOT_DELETED_FILTER}
        ORDER BY position_at DESC, seq DESC
        LIMIT @limit
    `).all({
        sessionId,
        at: before?.p ?? null,
        seq: before?.seq ?? null,
        limit: safeLimit,
    }) as DbMessageRow[]
    return rows.reverse().map(toStoredMessage)
}

/** 绑定用户消息的 native 锚点到 metadata（push 时上报）。只补 nativeId 空缺的行——幂等，
 *  重复上报/重发不覆盖；已有 nativeSessionId 保留（message 事件可能先写入）。返回补写后的行
 *  （供事实处理 module 发布消息更新，Web 端据此刷新 rewind 判据——否则补写只落库、Web 端已渲染的行
 *  不更新，hover 不显 rewind icon，刷新才见）。 */
export function bindNativeIds(
    db: Database,
    sessionId: string,
    bindings: { localId: string; metadata: { nativeId: string; nativeSessionId?: string } }[],
): StoredMessage[] {
    if (bindings.length === 0) return []
    // json_set 的 SQL NULL 值会落成 json null，故 nativeSessionId 拆两条语句：
    // 仅在绑定确带值时才 set 该 key（COALESCE 保已有值，first-write-wins）
    const setNativeIdOnly = db.prepare(`
        UPDATE messages
        SET metadata = json_set(COALESCE(metadata, '{}'), '$.nativeId', @nativeId)
        WHERE session_id = @sid AND local_id = @localId AND ${NATIVE_ID_MISSING_GUARD}
    `)
    const setNativeIdWithSession = db.prepare(`
        UPDATE messages
        SET metadata = json_set(
            json_set(COALESCE(metadata, '{}'), '$.nativeId', @nativeId),
            '$.nativeSessionId', COALESCE(json_extract(COALESCE(metadata, '{}'), '$.nativeSessionId'), @nativeSessionId))
        WHERE session_id = @sid AND local_id = @localId AND ${NATIVE_ID_MISSING_GUARD}
    `)
    // local_id 有 UNIQUE INDEX（session_id, local_id），一行一 localId，回读补写后的完整行供广播
    const selectByLocalId = db.prepare(
        'SELECT * FROM messages WHERE session_id = ? AND local_id = ? LIMIT 1'
    )
    // 事务包裹：批次原子落库，避免逐条 autocommit 在中途失败时残留半批绑定（1:N 批内共享同一 nativeId）
    const run = db.transaction((): StoredMessage[] => {
        const bound: StoredMessage[] = []
        for (const b of bindings) {
            const stmt = b.metadata.nativeSessionId ? setNativeIdWithSession : setNativeIdOnly
            const result = stmt.run({
                nativeId: b.metadata.nativeId,
                nativeSessionId: b.metadata.nativeSessionId ?? null,
                sid: sessionId,
                localId: b.localId,
            })
            if (result.changes > 0) {
                const row = selectByLocalId.get(sessionId, b.localId) as DbMessageRow | undefined
                if (row) bound.push(toStoredMessage(row))
            }
        }
        return bound
    })
    return run()
}

/** 标记 CC 已接收（isReplay 回显）。按 native_id 生成列索引查询，first-write-wins：
 *  重复 ack / 无此 nativeId 行返回空数组。合并批 1:N（多行共享同一 nativeId）全部命中，
 *  返回全部更新后的行（供事实处理 module 逐行发布，Web 刷新 rewind 判据——只广播一行会让批内
 *  其余行的 nativeAckAt 不实时更新，rewind 入口「刷新才见」）。ackAt 落 metadata.nativeAckAt
 *  （与 nativeId/nativeSessionId 同族 JSON）。 */
export function markMessagesAcked(
    db: Database,
    sessionId: string,
    nativeId: string,
    ackAt: number,
): StoredMessage[] {
    const result = db.prepare(`
        UPDATE messages
        SET metadata = json_set(COALESCE(metadata, '{}'), '$.nativeAckAt', @ackAt)
        WHERE session_id = @sid AND native_id = @nativeId
          AND json_extract(COALESCE(metadata, '{}'), '$.nativeAckAt') IS NULL
    `).run({ ackAt, sid: sessionId, nativeId })
    if (result.changes === 0) return []
    const rows = db.prepare(
        'SELECT * FROM messages WHERE session_id = ? AND native_id = ?'
    ).all(sessionId, nativeId) as DbMessageRow[]
    return rows.map(toStoredMessage)
}

/** attach 补写：该会话所有缺 nativeSessionId 的行补上新 session id。幂等（重复上报无行可补）。
 *  含误补旧行（/clear 前消息）——设计如此：deploy 后存量自愈靠它，误判可 rewind 的行由 CLI 预检拒绝。
 *  另做 fork 链收编（rewind-remediation 票 02）：fork 会话复制行历史上带 parent 链 id（spec §5.1
 *  旧语义），激活换链后 web 链判据按 nativeSessionId 归链——残留 parent 链 id 会把激活后第一条
 *  新用户消息误判成链首（rewind 入口隐藏）。attach 是「会话链 id 建立」的唯一时点，把仍带
 *  parent 链 id 的行一并收编到新链（幂等；sessions 表不可达时跳过——模块级裸表测试场景）。
 *  返回补写+收编后的行（供事实处理 module 发布消息更新，Web 端刷新 rewind 判据）。 */
export function attachNativeSessionId(
    db: Database,
    sessionId: string,
    nativeSessionId: string,
): StoredMessage[] {
    const run = db.transaction((): StoredMessage[] => {
        const changed = new Map<string, StoredMessage>()
        const stmt = db.prepare(
            `UPDATE messages SET metadata = json_set(COALESCE(metadata, '{}'), '$.nativeSessionId', ?) WHERE id = ?`
        )
        // 改写一批行到新链 id 并入 changed（补写与收编两条来源共用）：事务内行未被并发修改，
        // TS 侧合并 overlay 避免二次回读
        const adopt = (rows: DbMessageRow[]): void => {
            for (const row of rows) {
                stmt.run(nativeSessionId, row.id)
                const merged = { ...parseMetadata(row.metadata), nativeSessionId }
                changed.set(row.id, { ...toStoredMessage(row), metadata: merged })
            }
        }

        // 补写：缺链 id 的行
        adopt(db.prepare(`
            SELECT * FROM messages
            WHERE session_id = ? AND json_extract(COALESCE(metadata, '{}'), '$.nativeSessionId') IS NULL
        `).all(sessionId) as DbMessageRow[])

        // fork 链收编：仍带任一祖先链 id 的存量复制行改写为新链 id（沿 forkFrom 逐级
        // 上溯溯源收口，非启发式猜——存量多级 fork 的孙会话复制行带的是祖父链 id，
        // 只看直接 parent 会漏收编）
        const ancestorIds = readForkAncestorNativeIds(db, sessionId)
            .filter((id) => id !== nativeSessionId)
        if (ancestorIds.length > 0) {
            adopt(db.prepare(`
                SELECT * FROM messages
                WHERE session_id = ? AND json_extract(COALESCE(metadata, '{}'), '$.nativeSessionId') IN (${ancestorIds.map(() => '?').join(',')})
            `).all(sessionId, ...ancestorIds) as DbMessageRow[])
        }

        return [...changed.values()]
    })
    return run()
}

/** fork 会话的全部祖先链 id（沿 sessions.metadata.forkFrom 逐级上溯，含直接 parent 的
 *  nativeSessionId）；非 fork 会话 → 空数组。复用 sessions store 的读取口径（getSession：
 *  列结构 + metadata 解析单一来源）。环状脏数据（A fork B、B fork A）由 visited 防护截断。 */
function readForkAncestorNativeIds(db: Database, sessionId: string): string[] {
    const ids: string[] = []
    const visited = new Set<string>([sessionId])
    let current: string | null = sessionId
    try {
        while (current !== null) {
            const session = getSession(db, current)
            const metadata = session?.metadata
            const forkFrom = isObject(metadata) ? (metadata as { forkFrom?: ForkFromMetadata }).forkFrom : undefined
            const parentSessionId = forkFrom?.parentSessionId
            if (!forkFrom || typeof parentSessionId !== 'string' || visited.has(parentSessionId)) break
            ids.push(forkFrom.parentNativeId)
            visited.add(parentSessionId)
            current = parentSessionId
        }
        return ids
    } catch (e) {
        // 模块级裸表测试（无 sessions 表）——跳过收编，语义退回纯补写；
        // 其余错误（db locked / IO 等，生产环境）如实上抛，不让收编静默失效
        if (!(e instanceof Error) || !e.message.includes('no such table')) throw e
        return []
    }
}

/** 软删除：seq >= fromSeq 且未删的行打 deleted_at（rewind 截断；行保留兜底可找回）。
 *  maxSeq（可选上界）：只删 seq <= maxSeq 的行——rewind 受理时点已存在的行（M3 防御：
 *  截断回报迟到时，受理后新发的消息 seq 更大，无上界会误删）。
 *  幂等：已删行不再计入。返回删除行数。 */
export function softDeleteMessagesFrom(
    db: Database,
    sessionId: string,
    fromSeq: number,
    maxSeq?: number,
): number {
    const result = db.prepare(
        `UPDATE messages SET deleted_at = @now
         WHERE session_id = @sid AND seq >= @fromSeq AND deleted_at IS NULL
         ${maxSeq !== undefined ? 'AND seq <= @maxSeq' : ''}`
    ).run({ now: Date.now(), sid: sessionId, fromSeq, maxSeq: maxSeq ?? null })
    return result.changes
}

/** markMessagesPushed 结果：实际推进的 localId + 实际写入的 position_at（供 SSE 广播，Web 端据此原地更新排序） */
export type MarkPushedResult = { localIds: string[]; positionAt: number }

/** position 排序域（与 queryByPosition 主时间线一致）：地板只看会话主时间线的行，由既有过滤条件组合而成 */
const POSITION_TIMELINE_FILTER = `${HISTORY_CATEGORY_FILTER} ${NOT_DELETED_FILTER} AND is_sidechain = 0`

/**
 * 把 localId 对应的 queued 消息推进为 pushed：写 lifecycle/lifecycle_at + 跳 position_at。
 * 返回实际更新的 localId 与实际写入的 position_at。
 *
 * position 地板：position_at = max(pushedAt, 时间线当前 MAX(position_at) + 1)，事务内原子计算。
 * pushedAt 来自 CLI 时钟（messages-facts pushed fact.at），而时间线内相邻消息（如同批 flush 的
 * result）的 position_at 是 daemon 落库时刻——跨时钟比较不保证严格大于，且同毫秒 tie 时 seq 决胜
 * （排队消息 seq 是入队时分配的旧值）必排到 result 之前。max+1 把排序正确性收归 daemon 单点：
 * 消费时刻的排队消息必然严格排在时间线所有既有消息（含同批 flush 的 result）之后，与任何
 * 时钟域、传输延迟无关。pushedAt 正常（晚于全部既有行）时行为不变。
 */
export function markMessagesPushed(
    db: Database,
    sessionId: string,
    localIds: string[],
    pushedAt: number
): MarkPushedResult {
    if (localIds.length === 0) return { localIds: [], positionAt: pushedAt }
    // 事务包裹：MAX 读取与 UPDATE 原子，防并发写入插在两者之间造成 position 重复/回退
    const run = db.transaction((): MarkPushedResult => {
        // 候选 = 仍 queued 的；first-write-wins：已推进的不动（position_at 已是 push 时刻，不能二次跳变）
        const rows = db.prepare(
            `SELECT local_id FROM messages
             WHERE session_id = ? AND local_id IN (${localIds.map(() => '?').join(',')})
               AND lifecycle = 'queued'`
        ).all(sessionId, ...localIds) as { local_id: string }[]
        const candidates = rows.map(r => r.local_id)
        if (candidates.length === 0) return { localIds: [], positionAt: pushedAt }
        const maxRow = db.prepare(
            `SELECT MAX(position_at) AS p FROM messages WHERE session_id = ? AND ${POSITION_TIMELINE_FILTER}`
        ).get(sessionId) as { p: number | null }
        const effectiveAt = Math.max(pushedAt, (maxRow.p ?? 0) + 1)
        // lifecycle_at = pushedAt（真实进入 pushed 态的时刻，见本文件「lifecycle_at 记录当前态
        // 进入时刻」不变量）；position_at 才用地板修正后的 effectiveAt——广播 positionAt 亦然
        const result = db.prepare(
            `UPDATE messages
             SET lifecycle = 'pushed', lifecycle_at = ?, position_at = ?
             WHERE session_id = ? AND lifecycle = 'queued' AND local_id IN (${candidates.map(() => '?').join(',')})`
        ).run(pushedAt, effectiveAt, sessionId, ...candidates)
        void result
        return { localIds: candidates, positionAt: effectiveAt }
    })
    return run()
}

/** 按 nativeId 把 pushed 消息推进为 acked（CC 回显确认）。单条 UPDATE ... RETURNING 原子推进，
 *  first-write-wins：仅 pushed 可推进，queued/终态不动（单调性）；时间戳由调用方传接收时刻。
 *  返回实际推进的全部行 id（合并批 1:N 全量返回）。 */
export function advanceMessagesAcked(
    db: Database,
    sessionId: string,
    nativeId: string,
    ackedAt: number
): string[] {
    const rows = db.prepare(
        `UPDATE messages SET lifecycle = 'acked', lifecycle_at = ?
         WHERE session_id = ? AND native_id = ? AND lifecycle = 'pushed'
         RETURNING id`
    ).all(ackedAt, sessionId, nativeId) as { id: string }[]
    return rows.map(r => r.id)
}

/** 按 nativeId 单调推进 lifecycle 至目标态（processing/done/cancelled/discarded/refused——CC command_lifecycle
 *  状态，取值单源 CommandLifecycleState；withdrawn——撤回留档，仅 daemon 内部使用）。
 *  单调性（CASE 内联防注入）：processing(rank 3) 可从 queued/pushed/acked 推进；终态(rank 4，含 refused)
 *  可从 queued/pushed/acked/processing 推进（withdrawn 走同档——queued/pushed/acked/processing 可撤回，
 *  已终态行不可），但已处终态(含 withdrawn)不被覆盖、processing 不回退——
 *  乱序帧安全。单语句 UPDATE RETURNING 原子推进，返回实际推进行 id（供事实处理 module 回读并发布）。 */
export function advanceMessagesLifecycle(
    db: Database,
    sessionId: string,
    nativeId: string,
    state: CommandLifecycleState | 'withdrawn',
    at: number
): string[] {
    const rows = db.prepare(
        `UPDATE messages SET lifecycle = @state, lifecycle_at = @at
         WHERE session_id = @sid AND native_id = @nativeId
           AND lifecycle IS NOT NULL AND lifecycle != 'withdrawn'
           AND (CASE lifecycle WHEN 'queued' THEN 0 WHEN 'pushed' THEN 1 WHEN 'acked' THEN 2
                WHEN 'processing' THEN 3 ELSE 4 END)
               < (CASE WHEN @state = 'processing' THEN 3 ELSE 4 END)
         RETURNING id`
    ).all({ state, at, sid: sessionId, nativeId }) as { id: string }[]
    return rows.map(r => r.id)
}

/** 按 id 集合回读行（advance* 只返回 id，广播需完整行——P3 消费 lifecycle/lifecycleAt 载荷）。
 *  按 seq 升序返回，与广播顺序一致。 */
export function getMessagesByIds(
    db: Database,
    sessionId: string,
    ids: string[]
): StoredMessage[] {
    if (ids.length === 0) return []
    const rows = db.prepare(
        `SELECT * FROM messages WHERE session_id = ? AND id IN (${ids.map(() => '?').join(',')}) ORDER BY seq ASC`
    ).all(sessionId, ...ids) as DbMessageRow[]
    return rows.map(toStoredMessage)
}

/** 按 nativeId 定位未删批首行（LIMIT 1，合并批 1:N——collectBatch 可把多条消息并成一 push
 *  共享 nativeId，批首行 seq 即最小 seq）；软删除行不可见——撤回/rewind 已截断的行查不到，
 *  天然幂等（重复 withdrawn fact 不重复受理）。撤回以此定位目标：事实处理 module
 *  只用首行的 seq/localId/content，软删除自最小 seq 起且无上界，
 *  单行定位不改变批语义（I4）。 */
export function getMessagesByNativeId(
    db: Database,
    sessionId: string,
    nativeId: string
): StoredMessage[] {
    const rows = db.prepare(
        `SELECT * FROM messages WHERE session_id = ? AND native_id = ? AND deleted_at IS NULL ORDER BY seq ASC LIMIT 1`
    ).all(sessionId, nativeId) as DbMessageRow[]
    return rows.map(toStoredMessage)
}

/**
 * 该会话消息上出现过的全部 native 链 id（去重）。
 *
 * /clear 会把会话换到新链，旧链的 jsonl 仍是本会话产生过的对话记录——删除会话时必须
 * 一并处置，否则 API 报「transcriptDeleted: true」而旧记录还躺在磁盘上。fork 复制行
 * 可能仍带祖先链 id，调用方须再用 `isNativeSessionIdBoundElsewhere` 排除仍被其它
 * 存活会话绑定的 id（祖先 transcript 属于父会话，不能因子会话删除被连带删掉）。
 */
export function getSessionNativeSessionIds(db: Database, sessionId: string): string[] {
    const rows = db.prepare(`
        SELECT DISTINCT json_extract(metadata, '$.nativeSessionId') AS nid
        FROM messages
        WHERE session_id = ? AND json_extract(metadata, '$.nativeSessionId') IS NOT NULL
    `).all(sessionId) as Array<{ nid: string }>
    return rows.map(row => row.nid)
}

/** command_lifecycle 终态的 terminal_reason 落档（metadata.terminalReason，与 nativeAckAt 双写
 *  同构）：只写本次推进命中的行（ids 来自 advanceMessagesLifecycle 的 RETURNING，避免同
 *  nativeId 已终态未推进行被迟到帧补写）。first-write-wins：已有 reason 不被覆盖。
 *  返回实际写入行数。 */
export function markTerminalReason(
    db: Database,
    sessionId: string,
    ids: string[],
    reason: string
): number {
    if (ids.length === 0) return 0
    const placeholders = ids.map(() => '?').join(',')
    const result = db.prepare(
        `UPDATE messages
         SET metadata = json_set(COALESCE(metadata, '{}'), '$.terminalReason', ?)
         WHERE session_id = ? AND id IN (${placeholders})
           AND json_extract(COALESCE(metadata, '{}'), '$.terminalReason') IS NULL`
    ).run(reason, sessionId, ...ids)
    return result.changes
}

/** 从 user 消息 content 信封提取撤回回填载荷（SSE message-withdrawn，批次 A）：
 *  - blocks：信封内层经 normalizeUserContent 归一的 UserContentBlock[]（web composer 直接还原输入）
 *  - originalText：text block 纯文本拼接——daemon 不存 originalText 原始字段（grep 全仓核实，
 *    web 端 originalText 是发送时本地态），此处为 daemon 侧唯一来源，供 web normalize 失败时兜底
 *  非 user 信封 / 无法归一 → blocks 空、originalText null（web 端回退空 composer，不抛错）。 */
export function extractWithdrawnContent(content: unknown): { blocks: unknown[]; originalText: string | null } {
    const inner = unwrapRoleWrappedRecordEnvelope(content)?.content
    const blocks = normalizeUserContent(inner)
    if (!blocks) return { blocks: [], originalText: null }
    const text = blocks.filter(b => b.type === 'text').map(b => b.text).join('\n')
    return { blocks, originalText: text.length > 0 ? text : null }
}

/** 仍排队（lifecycle='queued'）的 user 消息，用于悬浮条钉最新页。 */
export function getUnsubmittedLocalMessages(db: Database, sessionId: string): StoredMessage[] {
    const rows = db.prepare(
        `SELECT * FROM messages WHERE session_id = ? AND lifecycle = 'queued' ${NOT_DELETED_FILTER} ORDER BY seq ASC`
    ).all(sessionId) as DbMessageRow[]
    return rows.map(toStoredMessage)
}

/** 锚 seq 之后是否仍存在 daemon 层排队（lifecycle='queued'）的未删行——撤回守卫 1b（批次 A）：
 *  用户连发场景下后续消息 B 尚未到 CLI（daemon 排队中），撤回 A 的无上界软删会连带删掉 B。
 *  LIMIT 1 探测即返回，O(1)。 */
export function hasQueuedMessagesAfter(db: Database, sessionId: string, seq: number): boolean {
    const row = db.prepare(
        `SELECT 1 FROM messages
         WHERE session_id = ? AND seq > ? AND lifecycle = 'queued' AND deleted_at IS NULL
         LIMIT 1`
    ).get(sessionId, seq)
    // bun:sqlite 的 .get() 无命中返回 null（非 undefined）
    return row !== null && row !== undefined
}

/** 删除一条仍排队（queued）的消息；已推进（pushed 及之后）则不删。 */
export function cancelQueuedMessage(
    db: Database,
    sessionId: string,
    localId: string
): { cancelled: boolean; submitted: boolean } {
    const row = db.prepare(
        `SELECT lifecycle FROM messages WHERE session_id = ? AND local_id = ?`
    ).get(sessionId, localId) as { lifecycle: MessageLifecycle | null } | undefined
    if (!row) return { cancelled: false, submitted: false }
    if (row.lifecycle && row.lifecycle !== 'queued') return { cancelled: false, submitted: true }
    // TOCTOU：SELECT 与 DELETE 之间可能被 markMessagesPushed 推进，用 changes 判定真实结果
    const result = db.prepare(
        `DELETE FROM messages WHERE session_id = ? AND local_id = ? AND lifecycle = 'queued'`
    ).run(sessionId, localId)
    return { cancelled: result.changes > 0, submitted: result.changes === 0 }
}

/** 批量删除仍排队（queued）的消息（停止并清空队列，批次 A）；返回删除行数。
 *  已推进（pushed 及之后）与 null 轨道不受影响——CC 层的取消走 command_lifecycle 帧回流。 */
export function cancelAllQueuedMessages(db: Database, sessionId: string): number {
    const result = db.prepare(
        `DELETE FROM messages WHERE session_id = ? AND lifecycle = 'queued'`
    ).run(sessionId)
    return result.changes
}

/** 查询某 localId 消息的提交状态（非破坏性）。exists=false 表示 DB 中无此消息。 */
export function getMessageSubmitState(
    db: Database,
    sessionId: string,
    localId: string
): { exists: boolean, submitted: boolean } {
    const row = db.prepare(
        `SELECT lifecycle FROM messages WHERE session_id = ? AND local_id = ?`
    ).get(sessionId, localId) as { lifecycle: MessageLifecycle | null } | undefined
    if (!row) return { exists: false, submitted: false }
    return { exists: true, submitted: Boolean(row.lifecycle && row.lifecycle !== 'queued') }
}

/**
 * 按 seq 增量查询（seq > afterSeq）。
 *
 * 与 getMessages 的 position_at 排序**有意不同**：本函数服务 CLI REST 代理
 * `/cli/sessions/:id/messages` 的「拉取某 seq 之后全部消息」回填场景，需要稳定、
 * 单调、不受排队消费影响的捕获点，故按 seq；而 getMessages 服务 Web 分页，需要
 * 排队感知（运行中消费的消息排在 turn 之后），故按 position_at。两者面向不同消费者，
 * 不要强行统一（见 P6）。
 */
export function getMessagesAfter(
    db: Database,
    sessionId: string,
    afterSeq: number,
    limit: number = 200
): StoredMessage[] {
    const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(200, limit)) : 200
    const safeAfterSeq = Number.isFinite(afterSeq) ? afterSeq : 0

    const rows = db.prepare(
        `SELECT * FROM messages WHERE ${HISTORY_CATEGORY_FILTER} AND session_id = ? AND seq > ? ${NOT_DELETED_FILTER} ORDER BY seq ASC LIMIT ?`
    ).all(sessionId, safeAfterSeq, safeLimit) as DbMessageRow[]

    return rows.map(toStoredMessage)
}

const SIDECHAIN_MESSAGE_LIMIT = 200

export function getSidechainMessages(
    db: Database,
    sessionId: string,
    parentToolUseId: string
): StoredMessage[] {
    const rows = db.prepare(
        `SELECT * FROM messages WHERE ${HISTORY_CATEGORY_FILTER} AND session_id = ? AND parent_tool_use_id = ? ${NOT_DELETED_FILTER} ORDER BY seq DESC LIMIT ?`
    ).all(sessionId, parentToolUseId, SIDECHAIN_MESSAGE_LIMIT) as DbMessageRow[]
    return rows.reverse().map(toStoredMessage)
}

/** 已撤销的用户消息也算历史，不把旧会话当成新会话重新命名。 */
export function hasEarlierUserMessage(db: Database, sessionId: string, seq: number): boolean {
    return db.prepare(
        `SELECT 1 FROM messages WHERE session_id = ? AND seq < ? AND is_sidechain = 0
            AND ${HISTORY_CATEGORY_FILTER} AND json_extract(content, '$.role') = 'user' LIMIT 1`
    ).get(sessionId, seq) != null
}

export function getMaxSeq(db: Database, sessionId: string): number {
    const row = db.prepare(
        'SELECT COALESCE(MAX(seq), 0) AS maxSeq FROM messages WHERE session_id = ?'
    ).get(sessionId) as { maxSeq: number } | undefined
    return row?.maxSeq ?? 0
}

/**
 * 最近一条边界行的 seq（contextBoundarySeq 惰性回填的扫描源，fork-session spec §2）：
 * 按未删行 seq 降序逐行判定 isContextBoundaryContent，命中即返回；无边界返回 0。
 * 软删行不计入——与读取路径同口径（rewind 截断跨过边界行时，指针回填落到更早边界或 0）。
 * 仅在字段缺失的回填路径调用（一次性 O(n) 扫描），热路径不经过此处。
 * iterate 流式逐行判定、命中即止——行 content 可达数十 KB，.all() 会把全表物化进内存。
 */
export function findLatestBoundarySeq(db: Database, sessionId: string): number {
    const rows = db.prepare(
        'SELECT seq, content FROM messages WHERE session_id = ? AND deleted_at IS NULL ORDER BY seq DESC'
    ).iterate(sessionId)
    for (const row of rows as IterableIterator<{ seq: number; content: string }>) {
        // for..of 提前返回自动 IteratorClose，游标即止
        if (isContextBoundaryContent(safeJsonParse(row.content))) {
            return row.seq
        }
    }
    return 0
}

export function mergeSessionMessages(
    db: Database,
    fromSessionId: string,
    toSessionId: string
): { moved: number; oldMaxSeq: number; newMaxSeq: number } {
    if (fromSessionId === toSessionId) {
        return { moved: 0, oldMaxSeq: 0, newMaxSeq: 0 }
    }

    const oldMaxSeq = getMaxSeq(db, fromSessionId)
    const newMaxSeq = getMaxSeq(db, toSessionId)

    try {
        db.exec('BEGIN')

        if (newMaxSeq > 0 && oldMaxSeq > 0) {
            db.prepare(
                'UPDATE messages SET seq = seq + ? WHERE session_id = ?'
            ).run(oldMaxSeq, toSessionId)
        }

        const collisions = db.prepare(`
            SELECT local_id FROM messages
            WHERE session_id = ? AND local_id IS NOT NULL
            INTERSECT
            SELECT local_id FROM messages
            WHERE session_id = ? AND local_id IS NOT NULL
        `).all(toSessionId, fromSessionId) as Array<{ local_id: string }>

        if (collisions.length > 0) {
            const localIds = collisions.map((row) => row.local_id)
            const placeholders = localIds.map(() => '?').join(', ')
            db.prepare(
                `UPDATE messages SET local_id = NULL WHERE session_id = ? AND local_id IN (${placeholders})`
            ).run(fromSessionId, ...localIds)
        }

        const result = db.prepare(
            'UPDATE messages SET session_id = ? WHERE session_id = ?'
        ).run(toSessionId, fromSessionId)

        db.exec('COMMIT')
        return { moved: result.changes, oldMaxSeq, newMaxSeq }
    } catch (error) {
        db.exec('ROLLBACK')
        throw error
    }
}
