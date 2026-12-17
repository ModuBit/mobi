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
 * Web 前端 API 类型定义（唯一类型源）
 * 所有 API 相关类型统一在此文件定义，禁止在其他位置重复定义
 */

import type {
    AgentState,
    AttachmentMetadata,
    DecryptedMessage as ProtocolDecryptedMessage,
    ForkErrorMetadata,
    ForkFromMetadata,
    ForkedFromMetadata,
    NativeMessageMetadata,
    Session,
    SessionSummary,
    SyncEvent,
    WorktreeMetadata,
    PluginListInstance,
    PluginListResponse,
} from '@mobi/shared'
import type { WebSessionSpawnRequest } from '@mobi/shared/hostProtocol'

// ============ 从 @mobi/shared 重新导出 ============

export type {
    AgentState,
    AttachmentMetadata,
    ForkErrorMetadata,
    ForkFromMetadata,
    ForkedFromMetadata,
    NativeMessageMetadata,
    Session,
    SessionSummary,
    SyncEvent,
    WorktreeMetadata,
}

// ============ 插件安装清单（只读） ============

export type PluginInstance = PluginListInstance
export type PluginInventoryResponse = PluginListResponse
export type PluginSkillDefinition = PluginListInstance['skills'][number]
export type PluginMcpDefinition = PluginListInstance['mcpServers'][number]

// ============ 临时敏感信息（仅公开元数据） ============

/** 仅供页面内存使用：performance.now() 时间线上的到期点，不用于显示日期。 */
export type WithLocalSecretExpiry<T> = T & { localExpiry: number }

export interface TemporarySecretEntry {
    name: string
    expiresAt: number
}

export interface TemporarySecretRequest {
    id: string
    sessionId: string
    name: string
    purpose: string
    deadline: number
}

// ============ 消息类型 ============

// 消息发送状态
export type MessageStatus = 'sending' | 'sent' | 'queued' | 'failed'

// 扩展的解密消息（包含发送状态）
export type DecryptedMessage = ProtocolDecryptedMessage & {
    status?: MessageStatus
    originalText?: string
    /** 上游 agent 引擎的 native 事实（transcript 消息 uuid + 所属 session uuid），rewind 判据数据源 */
    metadata?: NativeMessageMetadata | null
}

// ============ 会话类型 ============

// 会话元数据摘要
export type SessionMetadataSummary = {
    path: string
    host: string
    version?: string
    name?: string
    os?: string
    summary?: { text: string; updatedAt: number }
    /** 会话当前所属上游 session uuid（rewind 判据与消息行 metadata.nativeSessionId 比对） */
    nativeSessionId?: string
    /** 上下文边界指针：最近一次 compact/clear 边界消息的 seq（rewind/fork 入口边界判据；缺失 = 存量会话未回填，按保守放行处理） */
    contextBoundarySeq?: number
    /** fork 激活簿记：存在 = 待激活分叉会话（fork 入口隐藏，fork-session spec §4.1） */
    forkFrom?: ForkFromMetadata
    /** fork 持久溯源：存在 = 本会话已是分叉会话（fork 入口隐藏，spec §2 fork 的 fork 禁止） */
    forkedFrom?: ForkedFromMetadata
    tools?: string[]
    flavor?: string | null
    worktree?: WorktreeMetadata
    gitBranch?: string
}

// 消息分页响应
export type MessagesResponse = {
    messages: DecryptedMessage[]
    page: {
        limit: number
        beforeSeq: number | null
        nextBeforeSeq: number | null
        hasMore: boolean
    }
}

// ============ 机器类型 ============

// executor 状态
export type ExecutorState = {
    status?: string
    pid?: number
    httpPort?: number
    startedAt?: number
    shutdownRequestedAt?: number
    shutdownSource?: string
    lastSpawnError?: {
        message: string
        pid?: number
        exitCode?: number | null
        signal?: string | null
        at: number
    } | null
}

// 机器信息
/** GET /api/daemon/status 返回形状（与 daemon-status SSE 事件 payload 同形，SSEProvider 直 patch） */
export type DaemonStatus = {
    status: 'ok' | 'starting'
    host: {
        hostname: string
        platform: string
        displayName?: string
        homeDir?: string
    }
    /** executor 运行时（daemon 上报：running / shutting-down / spawn 结果），启动早期为 null */
    executor: ExecutorState | null
}

// ============ 认证类型 ============

// ============ 启动/操作类型 ============

export type SpawnRequest = WebSessionSpawnRequest

export type SpawnResponse =
    | { type: 'success'; sessionId: string }
    | { type: 'error'; message: string }

// ============ Git 类型 ============

export type GitStatusResponse = {
    files: GitStatusFile[]
    branch: string
    ahead: number
    behind: number
}

export type GitStatusFile = {
    path: string
    status: string
    staged: boolean
}

// ============ 文件类型 ============

export type DirectoryEntry = {
    name: string
    type: 'file' | 'directory' | 'other'
    size?: number
    modified?: number
}

export type ListDirectoryResponse = {
    success: boolean
    entries?: DirectoryEntry[]
    /** 树浏览：条目数达到上限被截断（搜索路径不置位） */
    truncated?: boolean
    /** 树浏览：截断前的条目总数，用于前端「共 N 项」提示 */
    total?: number
    error?: string
}

export type ListFilesEntry = {
    name: string
    type: 'file' | 'directory' | 'other'
    size?: number
    modified?: number
    /** 完整相对路径（ripgrep 模式时返回） */
    path?: string
}

export type ListFilesResponse = {
    success: boolean
    entries?: ListFilesEntry[]
    error?: string
}

export type UploadFileResponse = {
    success: boolean
    path?: string
    error?: string
}

export type DeleteUploadResponse = {
    success: boolean
    error?: string
}

// ============ 工作区类型（会话按工作区 / 「最近」组织） ============

import type { Workspace, WorkspaceFolder } from '@mobi/shared'

export type { Workspace, WorkspaceFolder }

/** 工作区会话分页响应（daemon 返回完整 Session） */
export interface WorkspaceSessionsResponse {
    sessions: Session[]
    nextCursor: number | null
    hasMore: boolean
    /** 工作区会话总数（不受游标影响） */
    total: number
}

/** hook 内部的归一化分页结构（workspaceSessions 缓存只存 ID，完整 Session 进全局 sessions 缓存） */
export interface WorkspaceSessionsPage {
    sessionIds: string[]
    nextCursor: number | null
    hasMore: boolean
    /** 工作区会话总数（不受游标影响，用于前端显示「真实剩余」） */
    total: number
}

/** 归档列表分页页（useArchivedSessions 的 InfiniteQuery 页结构；归档页自持完整 Session） */
export interface ArchivedSessionsPage {
    sessions: Session[]
    nextCursor: number | null
    hasMore: boolean
    /** 该 namespace 归档全集总数（不受游标影响） */
    total: number
    /** 各工作区归档数真实总数（组头计数；workspaceId=null 表示未归入工作区） */
    /** 各工作区归档总数：仅首页响应携带（分页期间不变，daemon 不重复计算） */
    workspaceCounts?: Array<{ workspaceId: string | null; count: number }>
}

/** daemon 归档范围批量操作的逐条结果（批量删除/批量取消归档共用形状） */
export interface ArchivedBatchItemResult {
    sessionId: string
    ok: boolean
    error?: string
}

/** 归档范围批量删除响应（范围按过滤条件声明，非「已加载页」） */
export interface ArchivedBatchResponse {
    results: ArchivedBatchItemResult[]
    deleted: number
}

// ============ SDK 元数据（来自 SDK initializationResult） ============

import type {
    SDKMetadata as SDKMetadataBase,
    SlashCommand,
    ModelInfo,
    AgentInfo as AgentInfoBase,
    AccountInfo as AccountInfoBase
} from '@mobi/shared'

export type SDKMetadata = SDKMetadataBase
export type Command = SlashCommand
export type ModelOption = ModelInfo
export type AgentInfo = AgentInfoBase
export type AccountInfo = AccountInfoBase

export type SDKMetadataResponse = {
    success: boolean
    metadata?: SDKMetadata
    error?: string
}

/** 文件树节点 */
export type FileNode = {
    name: string
    path: string
    type: 'file' | 'directory'
    /** 文件大小（字节）；目录无此字段（stat 出的目录条目大小无意义） */
    size?: number
    /** 修改时间（毫秒时间戳） */
    modified?: number
}

// ============ MCP 管理页（mcp-mgmt 票 02 拨测状态面） ============
// 状态协议已随票 02 落 shared 单源（mcpStatus.ts）：McpStatusState / McpStatusRow /
// McpStatusResponse（phase 三相 discriminated union）直引 @mobi/shared，web 侧不持副本。
