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

import { Database } from 'bun:sqlite'
import { chmodSync, closeSync, existsSync, mkdirSync, openSync } from 'node:fs'
import { dirname } from 'node:path'

import { MessageStore } from './messageStore'
import { ContextBoundaryStore } from './contextBoundary'
import { WorkspaceStore } from './workspaceStore'
import { PushStore } from './pushStore'
import { SessionForkStore } from './sessionFork'
import { migrateLegacyRefMessages } from './legacyRefMigration'
import { SessionStore } from './sessionStore'

export type {
    StoredMessage,
    StoredWorkspace,
    StoredPushSubscription,
    StoredSession,
    VersionedUpdateResult
} from './types'
export { MessageStore } from './messageStore'
export { ContextBoundaryStore } from './contextBoundary'
export { WorkspaceStore } from './workspaceStore'
export { PushStore } from './pushStore'
export { SessionForkStore } from './sessionFork'
export { SessionStore } from './sessionStore'

const SCHEMA_VERSION: number = 1
// 发布基线：0 表示未发布，schema 可直接修改无需迁移；
// 首次发布后设为当前 SCHEMA_VERSION，后续变更必须编写迁移脚本
const SCHEMA_RELEASE_BASELINE: number = 0
const REQUIRED_TABLES = [
    'sessions',
    'messages',
    'push_subscriptions',
    'workspaces'
] as const

/**
 * 存量库 sessions 表的人工迁移命令（部署时执行，代码内不做迁移）：
 * 三列时代 → end_state 单列（json_object 回填后删旧列）；更老的库直接补列。
 */
function mergeLegacyEndStateCommand(dbPath: string): string {
    return `'sqlite3 ${dbPath} "ALTER TABLE sessions ADD COLUMN end_state TEXT; `
        + `UPDATE sessions SET end_state = json_object('reason', end_reason, 'trigger', pause_trigger, 'at', ended_at) `
        + `WHERE end_reason IS NOT NULL; `
        + `ALTER TABLE sessions DROP COLUMN end_reason; ALTER TABLE sessions DROP COLUMN pause_trigger; `
        + `ALTER TABLE sessions DROP COLUMN ended_at;"'`
}

function addEndStateColumnCommand(dbPath: string): string {
    return `'sqlite3 ${dbPath} "ALTER TABLE sessions ADD COLUMN end_state TEXT"'`
}

export class Store {
    private readonly db: Database
    private readonly dbPath: string

    readonly sessions: SessionStore
    readonly messages: MessageStore
    readonly contextBoundary: ContextBoundaryStore
    readonly sessionFork: SessionForkStore
    readonly push: PushStore
    readonly workspaces: WorkspaceStore

    constructor(dbPath: string) {
        this.dbPath = dbPath
        if (dbPath !== ':memory:' && !dbPath.startsWith('file::memory:')) {
            const dir = dirname(dbPath)
            mkdirSync(dir, { recursive: true, mode: 0o700 })
            try {
                chmodSync(dir, 0o700)
            } catch {
                // 部分文件系统不支持权限设置（如 Docker volume），可安全忽略
            }

            if (!existsSync(dbPath)) {
                try {
                    const fd = openSync(dbPath, 'a', 0o600)
                    closeSync(fd)
                } catch {
                    // 文件可能已由并发进程创建，可安全忽略
                }
            }
        }

        this.db = new Database(dbPath, { create: true, readwrite: true, strict: true })
        this.db.run('PRAGMA journal_mode = WAL')
        this.db.run('PRAGMA synchronous = NORMAL')
        this.db.run('PRAGMA foreign_keys = ON')
        this.db.run('PRAGMA busy_timeout = 5000')
        this.initSchema()

        if (dbPath !== ':memory:' && !dbPath.startsWith('file::memory:')) {
            for (const path of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
                try {
                    chmodSync(path, 0o600)
                } catch {
                    // 部分文件系统不支持权限设置（如 Docker volume），可安全忽略
                }
            }
        }

        this.sessions = new SessionStore(this.db)
        this.messages = new MessageStore(this.db)
        this.contextBoundary = new ContextBoundaryStore(this.db)
        this.sessionFork = new SessionForkStore(this.db)
        this.push = new PushStore(this.db)
        this.workspaces = new WorkspaceStore(this.db)

        // ADR 0003 存量迁移：ref block 溯源消息 → mobi URI 动作链接（幂等，见 legacyRefMigration）
        const migrated = migrateLegacyRefMessages(this.db)
        if (migrated.rewritten > 0) {
            console.log(`[Store] legacy ref 消息迁移完成: scanned=${migrated.scanned} rewritten=${migrated.rewritten}`)
        }
    }

    /** 现有会话表和消息表共享同一连接；提交前不发布缓存、SSE 或宿主通知。 */
    writeSessionTransaction<T>(write: () => T): T {
        return this.db.transaction(write).immediate()
    }

    /** 不引入新列；使用 tag 索引按固定前缀查找首次创建提交。 */
    findCommittedSessionCreation(namespace: string, tagPrefix: string): { id: string; tag: string } | null {
        return (this.db.query(`SELECT id, tag FROM sessions WHERE namespace = ? AND tag GLOB ? LIMIT 1`)
            .get(namespace, `${tagPrefix}*`) as { id: string; tag: string } | null) ?? null
    }

    close(): void {
        this.db.close()
    }

    /**
     * 仅供测试使用：直接访问底层数据库连接
     * @internal
     */
    getDatabaseForTesting(): Database {
        return this.db
    }

    private initSchema(): void {
        const currentVersion = this.getUserVersion()
        if (currentVersion === 0) {
            this.createSchema()
            this.setUserVersion(SCHEMA_VERSION)
            return
        }

        // 数据迁移指南（SCHEMA_RELEASE_BASELINE > 0 时生效）：
        // 当需要修改 schema 时，按以下步骤操作：
        // 1. 使用 /db-schema change 生成迁移脚手架（自动递增 SCHEMA_VERSION）
        // 2. 实现对应的 migrateFromV{N}ToV{N+1}() 方法，使用 ALTER TABLE 或重建表
        // 3. 对于复杂迁移，使用事务包裹：BEGIN -> 执行迁移 -> COMMIT/ROLLBACK
        // 4. 同步更新 createSchema() 的建表语句（新安装时使用）
        //
        // 迁移分支模板：
        // if (currentVersion === N) {
        //     this.migrateFromVNToVNext()
        //     this.setUserVersion(SCHEMA_VERSION)
        //     return
        // }

        if (currentVersion !== SCHEMA_VERSION) {
            throw this.buildSchemaMismatchError(currentVersion)
        }

        this.assertRequiredTablesPresent()
    }

    private createSchema(): void {
        this.db.run(`
            CREATE TABLE IF NOT EXISTS sessions (
                id TEXT PRIMARY KEY,
                tag TEXT,
                namespace TEXT NOT NULL DEFAULT 'default',
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                metadata TEXT,
                metadata_version INTEGER DEFAULT 1,
                agent_state TEXT,
                agent_state_version INTEGER DEFAULT 1,
                runtime_state TEXT,
                runtime_state_updated_at INTEGER,
                workspace_id TEXT,
                pinned INTEGER DEFAULT 0,
                seq INTEGER DEFAULT 0,
                -- 会话保留状态（session-retention）：online（进程附着）/ dormant / archived
                status TEXT NOT NULL DEFAULT 'dormant' CHECK (status IN ('online', 'dormant', 'archived')),
                -- 最近一次状态迁移时刻：启动自愈的判活依据（重连过的行时间戳会被刷新）
                status_updated_at INTEGER,
                -- 归档时刻；非归档为 NULL
                archived_at INTEGER,
                -- 终结快照单列（{reason, trigger?, at?}）：终结原因/触发来源/时刻同生同灭，
                -- 是一个聚合事实而非三个查询维度，合并承载以防「来一个需求加几列」
                end_state TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_sessions_tag ON sessions(tag);
            CREATE INDEX IF NOT EXISTS idx_sessions_tag_namespace ON sessions(tag, namespace);
            CREATE INDEX IF NOT EXISTS idx_sessions_workspace ON sessions(workspace_id);
            CREATE INDEX IF NOT EXISTS idx_sessions_namespace_status ON sessions(namespace, status);
            CREATE INDEX IF NOT EXISTS idx_sessions_namespace_archived ON sessions(namespace, archived_at);

            CREATE TABLE IF NOT EXISTS workspaces (
                id TEXT PRIMARY KEY,
                namespace TEXT NOT NULL DEFAULT 'default',
                name TEXT NOT NULL,
                folders TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                seq INTEGER DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_workspaces_namespace ON workspaces(namespace);

            CREATE TABLE IF NOT EXISTS messages (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                content TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                seq INTEGER NOT NULL,
                local_id TEXT,
                -- native_id 物化列（STORED 生成列）：值恒等于 metadata.nativeId，供按锚点查询的索引。
                -- 部署前旧库的普通 TEXT 列（Phase 1 遗留）由人工 SQL DROP 后重建为本生成列
                native_id TEXT GENERATED ALWAYS AS (json_extract(metadata, '$.nativeId')) STORED,
                metadata TEXT,
                deleted_at INTEGER,
                is_sidechain INTEGER NOT NULL DEFAULT 0,
                parent_tool_use_id TEXT,
                category TEXT NOT NULL DEFAULT 'persistent',
                lifecycle TEXT,
                lifecycle_at INTEGER,
                position_at INTEGER NOT NULL,
                FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, seq);
            CREATE INDEX IF NOT EXISTS idx_messages_session_main ON messages(session_id, seq, is_sidechain);
            CREATE INDEX IF NOT EXISTS idx_messages_parent_tool ON messages(parent_tool_use_id);
            CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_local_id ON messages(session_id, local_id) WHERE local_id IS NOT NULL;
            CREATE INDEX IF NOT EXISTS idx_messages_native_id ON messages(session_id, native_id) WHERE native_id IS NOT NULL;
            CREATE INDEX IF NOT EXISTS idx_messages_session_position
                ON messages(session_id, position_at DESC, seq DESC);
            CREATE INDEX IF NOT EXISTS idx_messages_session_queued
                ON messages(session_id) WHERE lifecycle = 'queued';

            CREATE TABLE IF NOT EXISTS push_subscriptions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                namespace TEXT NOT NULL,
                endpoint TEXT NOT NULL,
                p256dh TEXT NOT NULL,
                auth TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                UNIQUE(namespace, endpoint)
            );
            CREATE INDEX IF NOT EXISTS idx_push_subscriptions_namespace ON push_subscriptions(namespace);
        `)
    }

    private getUserVersion(): number {
        const row = this.db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined
        return row?.user_version ?? 0
    }

    private setUserVersion(version: number): void {
        if (!Number.isInteger(version) || version < 0) {
            throw new Error(`Invalid schema version: ${version}`)
        }
        this.db.run(`PRAGMA user_version = ${version}`)
    }

    private assertRequiredTablesPresent(): void {
        const placeholders = REQUIRED_TABLES.map(() => '?').join(', ')
        const rows = this.db.prepare(
            `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${placeholders})`
        ).all(...REQUIRED_TABLES) as Array<{ name: string }>
        const existing = new Set(rows.map((row) => row.name))
        const missing = REQUIRED_TABLES.filter((table) => !existing.has(table))

        if (missing.length > 0) {
            throw new Error(
                `SQLite schema is missing required tables (${missing.join(', ')}). ` +
                'For databases created before the workspace-entity feature, stop the daemon and run ' +
                '`bun scripts/migrate-workspaces.ts` to migrate; otherwise back up and rebuild the database.'
            )
        }

        // 「工作区实体化」前的存量库 user_version 同为 1（BASELINE=0 未发布期），版本号无法区分新旧 schema，
        // sessions 列存在性是唯一判别器：旧 group_key schema 若在此放行，
        // 会在 WorkspaceCache.warmup 的 SELECT * FROM workspaces 处崩溃且报错无引导
        const sessionColumns = this.db.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>
        if (!sessionColumns.some(column => column.name === 'workspace_id')) {
            throw new Error(
                `Detected legacy 'group_key' sessions schema (sessions has no workspace_id column) at ${this.dbPath}. ` +
                'Stop the daemon, then run `bun scripts/migrate-workspaces.ts` to migrate the database before starting this version.'
            )
        }

        // 「工作区实体化之后、native_id 之前」的存量库 user_version 同为 1（BASELINE=0 未发布期），版本号无法区分，
        // 列存在性是唯一判别器：缺列放行会在首个引用 native_id 的 SQL 处报无引导错误。
        // 不做代码内迁移（用户决策：部署时人工补列），此处只负责引导
        // table_xinfo 额外暴露 hidden 列（STORED 生成列 hidden=3），用于区分普通列 vs 生成列
        const messageColumns = this.db.prepare('PRAGMA table_xinfo(messages)').all() as Array<{ name: string; hidden?: number }>
        const nativeIdCol = messageColumns.find(column => column.name === 'native_id')
        if (!nativeIdCol) {
            throw new Error(
                `Detected legacy messages schema (messages has no native_id column) at ${this.dbPath}. ` +
                'Stop the daemon, then run ' +
                `'sqlite3 ${this.dbPath} "ALTER TABLE messages ADD COLUMN native_id TEXT"' and restart.`
            )
        }

        // 「native_id 之后、metadata 之前」的存量库同理（BASELINE=0 未发布期版本号无法区分）：
        // 缺列放行会在首个引用 metadata 的 SQL 处报无引导错误。不做代码内迁移（部署时人工补列），此处只负责引导。
        // 先于 native_id 生成列检测——生成列定义依赖 metadata，缺 metadata 时无从判定生成列
        if (!messageColumns.some(column => column.name === 'metadata')) {
            throw new Error(
                `Detected legacy messages schema (messages has no metadata column) at ${this.dbPath}. ` +
                'Stop the daemon, then run ' +
                `'sqlite3 ${this.dbPath} "ALTER TABLE messages ADD COLUMN metadata TEXT; ALTER TABLE messages ADD COLUMN deleted_at INTEGER;"' and restart.`
            )
        }

        // 「machine 概念退场前」的存量库 user_version 同为 1（BASELINE=0 未发布期），版本号无法区分，
        // machine_id 列存在性是唯一判别器：放行会在 workspaces INSERT / WorkspaceCache 读处处错。
        // 不做代码内迁移（沿用 workspace_id 先例：部署时跑迁移脚本），此处只负责引导
        for (const table of ['sessions', 'workspaces'] as const) {
            const columns = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
            if (columns.some(column => column.name === 'machine_id')) {
                throw new Error(
                    `Detected legacy ${table} schema (${table} still has a machine_id column) at ${this.dbPath}. ` +
                    'Stop daemon, then run `bun scripts/migrate-remove-machine.ts --confirm ' + this.dbPath + '` to migrate before starting this version.'
                )
            }
        }

        // native_id 必须是 STORED 生成列（值恒等于 metadata.nativeId）。Phase 1 遗留的普通 TEXT 列
        //（ADD COLUMN 建列）hidden=0：代码只写 metadata 不写 native_id，普通列恒 NULL，
        // markMessagesAcked 的 WHERE native_id=@nativeId 永不命中 → nativeAckAt 静默失效（rewind 判据落空）
        if (nativeIdCol.hidden !== 3) {
            throw new Error(
                `Detected messages.native_id is not a STORED generated column (hidden=${nativeIdCol.hidden ?? 0}) at ${this.dbPath}. ` +
                'Stop the daemon, then rebuild the column as ' +
                `'native_id TEXT GENERATED ALWAYS AS (json_extract(metadata, '$.nativeId')) STORED' ` +
                '(drop the plain column and recreate, since SQLite cannot ALTER a plain column into a generated one), then restart.'
            )
        }

        // 「SessionEndReason 之前」的存量库 user_version 同为 1（BASELINE=0 未发布期）：缺列放行会在
        // markSessionEnded 的 UPDATE sessions SET end_state=... 处报无引导错误。沿用 native_id 先例
        // （部署时人工补列），此处只负责引导。
        // 终结快照已由三列（end_reason/pause_trigger/ended_at）合并为 end_state 单列：
        // 存量库既有三列时走合并迁移（回填 → 删旧列），更老的库直接补列
        if (!sessionColumns.some(column => column.name === 'end_state')) {
            const hasLegacyTriple = sessionColumns.some(column => column.name === 'end_reason')
            const command = hasLegacyTriple
                ? mergeLegacyEndStateCommand(this.dbPath)
                : addEndStateColumnCommand(this.dbPath)
            throw new Error(
                `Detected legacy sessions schema (sessions has no end_state column) at ${this.dbPath}. `
                + `Stop the daemon, then run ${command} and restart.`
            )
        }

        // 会话保留状态三列（session-retention）：早于该特性的存量库 user_version 同为 1，
        // 版本号无法区分，列存在性是唯一判别器。部署前人工补列（scripts/migrate-session-status.ts）。
        // 刻意放在检查链末尾——更老时代的迁移（workspaces/native_id/metadata/machine/end_state）
        // 引导优先触发，跑完那些迁移再由本引导收尾（migrate-remove-machine 重建的表已含三列）
        if (!sessionColumns.some(column => column.name === 'status')) {
            throw new Error(
                `Detected sessions schema without retention columns (sessions has no status column) at ${this.dbPath}. ` +
                'Stop the daemon, then run `bun scripts/migrate-session-status.ts` to migrate the database before starting this version.'
            )
        }
    }

    private buildSchemaMismatchError(currentVersion: number): Error {
        const location = (this.dbPath === ':memory:' || this.dbPath.startsWith('file::memory:'))
            ? 'in-memory database'
            : this.dbPath
        const base = `SQLite schema version mismatch for ${location}. Expected ${SCHEMA_VERSION}, found ${currentVersion}.`
        if (SCHEMA_RELEASE_BASELINE === 0) {
            return new Error(
                `${base} Database was created with an unreleased schema — delete the database file and restart.`
            )
        }
        return new Error(
            `${base} This build does not run compatibility migrations. ` +
            'Back up and rebuild the database, or run an offline migration to the expected schema version.'
        )
    }
}
