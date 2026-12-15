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
 * 宿主协议：daemon 与外界（daemon / web / session）的类型契约单一来源——
 * executor 状态上报、spawn 请求/响应、worktree 形状。
 *
 * 这些类型本就是跨进程协议（socket RPC / HTTP webhook），不依赖任何端侧实现；
 * 原先散在 cli 的 api/types 与 modules/common/rpcTypes，personal-agent-rewrite
 * 解缠阶段下沉至此，cli 侧原位置改为 re-export（搬迁票删除 re-export）。
 */

import { z } from 'zod'
import { EFFORT_SESSION_LEVELS, type EffortLevel, type PermissionMode } from './modes'
import { MetadataSchema, PermissionModeSchema } from './schemas'
import { UserContentBlockSchema } from './userContentSchema'

// —— executor 状态上报协议 ——

/** 机器静态能力与身份（host 名、平台、版本、目录布局） */
export const HostMetadataSchema = z.object({
    host: z.string(),
    platform: z.string(),
    mobiCliVersion: z.string(),
    displayName: z.string().optional(),
    homeDir: z.string(),
    mobiHomeDir: z.string(),
    mobiLibDir: z.string()
})

export type HostMetadata = z.infer<typeof HostMetadataSchema>

// —— executor 状态上报（运行时状态机）——
// Schema 定义在 schemas.ts（协议 schema 单一来源，daemon-status 事件 payload 复用），
// 此处 re-export 保持本文件作为宿主协议类型入口的稳定性

export { ExecutorStateSchema, type ExecutorState } from './schemas'

// —— spawn 契约（daemon executor ↔ 会话子进程）——

/** 启动时只交给正式冷启动宿主；宿主取走后不得让 SDK 或工具继承。 */
export const SESSION_CREATION_TAG_ENV = 'MOBI_SESSION_CREATION_TAG'

/** 严格恢复宿主的原 Mobi 行 ID；与原生恢复 ID、创建 tag 分离，启动后消费即清。 */
export const SESSION_EXISTING_ID_ENV = 'MOBI_EXISTING_SESSION_ID'

/** 恢复注册只能刷新宿主环境，不接受会话身份、内容或已冻结的附加目录。 */
export const SessionHostMetadataSchema = MetadataSchema.pick({
    path: true,
    host: true,
    version: true,
    os: true,
    homeDir: true,
    mobiHomeDir: true,
    mobiLibDir: true,
    mobiToolsDir: true,
    startedFromDaemon: true,
    hostPid: true,
    startedBy: true,
    lifecycleState: true,
    lifecycleStateSince: true,
    flavor: true,
    worktree: true,
    gitBranch: true,
})
export type SessionHostMetadata = z.infer<typeof SessionHostMetadataSchema>

/** POST /cli/sessions 严格注册：只绑定原行。客户端不发 tag，旧版 daemon 因缺少必填 tag 而拒绝。 */
export const RegisterExistingSessionRequestSchema = z.object({
    existingSessionId: z.string().min(1),
    metadata: SessionHostMetadataSchema,
})
export type RegisterExistingSessionRequest = z.infer<typeof RegisterExistingSessionRequestSchema>

/** 宿主注册端点确认该尝试不能再提交。未知失败或普通冲突不得返回这个组合。 */
export const SESSION_CREATION_REVOKED = { status: 409, code: 'session_creation_revoked' } as const

/** 热认领与普通新建向宿主交付同一组会话配置。 */
const newSessionConfig = {
    model: z.string().optional(),
    effort: z.enum(EFFORT_SESSION_LEVELS).optional(),
    fastMode: z.boolean().optional(),
    outputStyle: z.string().optional(),
    permissionMode: PermissionModeSchema.optional(),
}

/** POST /api/sessions/spawn：网页新建请求，不包含执行器内部的唤醒或恢复选项。 */
export const WebSessionSpawnRequestSchema = z.object({
    directory: z.string().min(1),
    agent: z.enum(['claude']).optional(),
    ...newSessionConfig,
    sessionType: z.enum(['simple', 'worktree']).optional(),
    worktreeName: z.string().optional(),
    // 冷启动不传空串；热启动和幂等比较也应把精确空串视为未指定，不改写非空 ID。
    workspaceId: z.string().transform(id => id === '' ? undefined : id).optional(),
    // 旧调用仍可不带创建标识；只有一并提交首消息时必须指定。
    creationId: z.uuid().transform(id => id.toLowerCase()).optional(),
    firstMessage: z.object({ localId: z.string().min(1).max(128), content: z.array(UserContentBlockSchema).min(1) }).optional(),
}).refine(input => !input.firstMessage || input.creationId !== undefined)
export type WebSessionSpawnRequest = z.infer<typeof WebSessionSpawnRequestSchema>

/** 仅 daemon 与同机待命宿主使用：stdin / stdout 各自以 JSONL 传输。 */
export const SESSION_PREWARM_COMMAND = '--internal-session-prewarm'
export const SessionPrewarmCommandSchema = z.object({
    type: z.literal('claim'),
    id: z.string().min(1),
    cwd: z.string().min(1),
    workspaceId: z.string().optional(),
    additionalDirectories: z.array(z.string()),
    ...newSessionConfig,
})
export type SessionPrewarmCommand = z.infer<typeof SessionPrewarmCommandSchema>

export const SessionPrewarmEventSchema = z.union([
    z.object({ type: z.literal('ready') }),
    z.object({ type: z.literal('claim_result'), id: z.string(), ok: z.literal(true) }),
    z.object({ type: z.literal('claim_result'), id: z.string(), ok: z.literal(false), reason: z.string().regex(/^[a-z][a-z0-9_]{0,79}$/) }),
    z.object({ type: z.literal('committed'), id: z.string(), sessionId: z.string().min(1) }),
])
export type SessionPrewarmEvent = z.infer<typeof SessionPrewarmEventSchema>

export interface SpawnSessionOptions {
    directory: string
    /**
     * mobi 会话行 id（daemon 唤醒/激活路径携带，Web 新建路径尚无行 id 缺省）。
     * executor spawn 查重键之一：同一行已有活 child（含 webhook 尚未到达的在途 child）
     * 时不盲 spawn 第二个进程——#108 首条消息唤醒竞态的闸
     */
    sessionId?: string
    resumeSessionId?: string
    approvedNewDirectoryCreation?: boolean
    agent?: 'claude'  // Mobi 当前仅支持 Claude
    model?: string
    effort?: EffortLevel  // reasoning effort (low | medium | high | xhigh | max)
    /** 快速模式预设（创建时携带）：经 flag 层注入，不写 settings 文件 */
    fastMode?: boolean
    outputStyle?: string  // CC output style（Default/Proactive/Concise/Explanatory/Learning 或自定义名）
    permissionMode?: PermissionMode
    token?: string
    sessionType?: 'simple' | 'worktree'
    worktreeName?: string
    /** 归属工作区 id（Web spawn 透传；缺省 = 游离） */
    workspaceId?: string
}

export type SpawnSessionResult =
    | { type: 'success'; sessionId: string }
    | { type: 'requestToApproveDirectoryCreation'; directory: string }
    | { type: 'error'; errorMessage: string }
    | { type: 'already-running' }
    /** 预算闸到顶（票 2.1 SessionGovernor yield）：硬上限不破，spawn 方放弃——
     *  消费方据此提示「等待资源」而非静默失败（错误归因见 spawnResultMapping） */
    | { type: 'governor-yielded' }

// —— worktree 形状（executor 创建结果 ↔ 会话侧环境感知共用）——

export type WorktreeInfo = {
    basePath: string;
    worktreePath: string;
    branch: string;
    name: string;
    createdAt: number;
};

// —— session-started webhook（session → executor controlServer，Q3 spawn 判据）——

/** 会话自报端点路径（executor controlServer 与会话侧客户端共用单一来源） */
export const RUNNER_SESSION_STARTED_PATH = '/session-started'

/**
 * 会话自报请求体。注意 controlServer 侧校验刻意宽松（metadata 直传透传、
 * 不做 strip）——此类型只约束客户端构造侧；若未来收紧服务端校验，
 * 必须先核对 MetadataSchema 字段完整性（zod strip 会静默裁字段）。
 */
export interface SessionStartedWebhookBody {
    sessionId: string
    metadata: import('./schemas').Metadata
}
