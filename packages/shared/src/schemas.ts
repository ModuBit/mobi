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

import { z } from 'zod'
import { PERMISSION_MODES, EFFORT_SESSION_LEVELS } from './modes'
import { isResumableEndReason, SessionEndReasonSchema, SessionPauseTriggerSchema } from './sessionEnd'

// —— executor 状态上报（运行时状态机；hostProtocol re-export 保持协议入口）——

export const ExecutorStateSchema = z.object({
    status: z.union([z.enum(['running', 'shutting-down']), z.string()]),
    pid: z.number().optional(),
    httpPort: z.number().optional(),
    startedAt: z.number().optional(),
    shutdownRequestedAt: z.number().optional(),
    shutdownSource: z.union([z.enum(['mobile-app', 'cli', 'os-signal', 'unknown']), z.string()]).optional(),
    lastSpawnError: z.object({
        message: z.string(),
        pid: z.number().optional(),
        exitCode: z.number().nullable().optional(),
        signal: z.string().nullable().optional(),
        at: z.number()
    }).nullable().optional()
})

export type ExecutorState = z.infer<typeof ExecutorStateSchema>
// Usage statistics for assistant messages（ticket-12 下沉：node-core api/types 与 cli claude/types 共用）
export const UsageSchema = z.object({
  input_tokens: z.number().int().nonnegative(),
  cache_creation_input_tokens: z.number().int().nonnegative().nullable().optional(),
  cache_read_input_tokens: z.number().int().nonnegative().nullable().optional(),
  output_tokens: z.number().int().nonnegative(),
  service_tier: z.string().nullable().optional(),
});

export const PermissionModeSchema = z.enum(PERMISSION_MODES)

const MetadataSummarySchema = z.object({
    text: z.string(),
    updatedAt: z.number()
})

const WorktreeMetadataSchema = z.object({
    basePath: z.string(),
    branch: z.string(),
    name: z.string(),
    worktreePath: z.string().optional(),
    createdAt: z.number().optional()
})

export type WorktreeMetadata = z.infer<typeof WorktreeMetadataSchema>

// ============ 工作区相关 Schema ============

/** 工作区源文件夹（primary 即 CC 的 cwd） */
export const WorkspaceFolderSchema = z.object({
    path: z.string(),
    primary: z.boolean()
})

export type WorkspaceFolder = z.infer<typeof WorkspaceFolderSchema>

/**
 * 工作区 folders 校验错误码：校验规则跨端共享（web 表单门禁 + daemon API 守卫），
 * 但文案是各端展示层的事——daemon 用 WORKSPACE_FOLDERS_ERROR_MESSAGES 出英文 400 文案，
 * web 按码映射 i18n key
 */
export type WorkspaceFoldersError =
    | 'empty'          // 列表为空
    | 'empty_path'     // 存在空路径 / 纯空白路径（空文件夹曾可建出工作区）
    | 'no_primary'     // 无主目录
    | 'multi_primary'  // 多个主目录

/** daemon 400 响应文案（web 不用，见 WorkspaceFoldersError 注释） */
export const WORKSPACE_FOLDERS_ERROR_MESSAGES: Record<WorkspaceFoldersError, string> = {
    empty: 'At least one folder is required',
    empty_path: 'Every folder path is required',
    no_primary: 'Exactly one primary folder is required',
    multi_primary: 'Exactly one primary folder is required',
}

/** 校验工作区文件夹列表：≥1 项、每项 path trim 非空、恰一项 primary；返回错误码或 null */
export function validateWorkspaceFolders(folders: WorkspaceFolder[]): WorkspaceFoldersError | null {
    if (folders.length === 0) return 'empty'
    if (folders.some(f => !f.path.trim())) return 'empty_path'
    const primaries = folders.filter(f => f.primary)
    if (primaries.length === 0) return 'no_primary'
    if (primaries.length > 1) return 'multi_primary'
    return null
}

/** 工作区实体（folders 是宿主本地路径；machineId 已随 machine 概念移除彻底退场） */
export const WorkspaceSchema = z.object({
    id: z.string(),
    namespace: z.string(),
    name: z.string(),
    folders: z.array(WorkspaceFolderSchema),
    createdAt: z.number(),
    updatedAt: z.number(),
    seq: z.number()
})

export type Workspace = z.infer<typeof WorkspaceSchema>

// ============ SDK 相关 Schema ============

/** SDK 斜杠命令信息 */
const SlashCommandSchema = z.object({
    name: z.string(),
    description: z.string(),
    argumentHint: z.string(),
    /** CC 内置命令标记（SDK 0.3.277+）；user/project/plugin/MCP 定义的命令无此字段，旧快照兼容缺省 */
    builtin: z.boolean().optional()
})

export type SlashCommand = z.infer<typeof SlashCommandSchema>

/** SDK 子代理信息 */
const AgentInfoSchema = z.object({
    name: z.string(),
    description: z.string(),
    model: z.string().optional()
})

export type AgentInfo = z.infer<typeof AgentInfoSchema>

/** SDK 模型信息 */
const ModelInfoSchema = z.object({
    value: z.string(),
    resolvedModel: z.string().optional(),
    displayName: z.string(),
    description: z.string(),
    supportsEffort: z.boolean().optional(),
    supportedEffortLevels: z.array(z.string()).optional(),
    supportsAdaptiveThinking: z.boolean().optional(),
    supportsFastMode: z.boolean().optional(),
    supportsAutoMode: z.boolean().optional(),
})

export type ModelInfo = z.infer<typeof ModelInfoSchema>

/** SDK 账户信息 */
const AccountInfoSchema = z.object({
    email: z.string().optional(),
    organization: z.string().optional(),
    subscriptionType: z.string().optional(),
    tokenSource: z.string().optional(),
    apiKeySource: z.string().optional(),
    apiProvider: z.string().optional()
})

export type AccountInfo = z.infer<typeof AccountInfoSchema>

/** SDK 快速模式状态 */
export const FastModeStateSchema = z.enum(['off', 'cooldown', 'on'])

export type FastModeState = z.infer<typeof FastModeStateSchema>

/** 快速模式此刻不可用的原因（SDK 枚举；只在 state 非 on 时可能出现） */
export const FastModeDisabledReasonSchema = z.enum([
    'free', 'preference', 'extra_usage_disabled', 'network_error', 'unknown',
    'not_first_party', 'disabled_by_env', 'model_not_allowed', 'sdk_opt_in_required', 'pending',
])

export type FastModeDisabledReason = z.infer<typeof FastModeDisabledReasonSchema>

/** SDK 元数据（来自 initializationResult） */
const SDKMetadataSchema = z.object({
    commands: z.array(SlashCommandSchema).optional(),
    agents: z.array(AgentInfoSchema).optional(),
    outputStyle: z.string().optional(),
    availableOutputStyles: z.array(z.string()).optional(),
    models: z.array(ModelInfoSchema).optional(),
    account: AccountInfoSchema.optional(),
    fastModeState: FastModeStateSchema.optional(),
    /** 协议能力名集合（system/init.capabilities，开放集合）。**SDK 通道实为收窄集合**
     *  （2026-10-28 E2E 实锤：initialize 控制响应只回基础值，新能力只在流侧 init 帧广播
     *  而 SDK 流不透传）——经 SDK 取数的 mobi 拿不到新能力名，web 不应据此做新能力
     *  feature-detect（mobi 的 claude 二进制随包分发、版本受控，恒以随包版本为准） */
    capabilities: z.array(z.string()).optional()
})

export type SDKMetadata = z.infer<typeof SDKMetadataSchema>

// ============ 元数据 Schema ============

/**
 * fork 激活簿记（点 fork 时写入，激活成功后清除，fork-session spec §5.1）。
 * CLI 激活时据此组装 forkSession/resumeSessionAt/sessionId 三个 SDK option。
 */
const ForkFromMetadataSchema = z.object({
    /** parent 的 mobi 会话行 id（溯源消息 ref / 激活预检的目标会话） */
    parentSessionId: z.string(),
    /** parent 当前 native session id（激活时作 resumeToken） */
    parentNativeId: z.string(),
    /** 分叉锚点消息的 native id（激活时作 resumeSessionAt） */
    anchorNativeId: z.string(),
})

export type ForkFromMetadata = z.infer<typeof ForkFromMetadataSchema>

/** fork 持久溯源（终身保留；存在即禁止再次 fork，fork 入口判据与「fork 自」系统消息消费） */
const ForkedFromMetadataSchema = z.object({
    /** parent 的 mobi 会话行 id */
    sessionId: z.string(),
})

export type ForkedFromMetadata = z.infer<typeof ForkedFromMetadataSchema>

/**
 * fork 激活失败错误态（fork-session spec §5.3）。
 *
 * 契约：CLI 激活预检/激活失败时写入（ticket 04 对接），激活成功或用户删除会话时清除。
 * ⚠️ 失败时必须保留 forkFrom（不清除）——web 的待激活判定与 daemon 的删除守卫都以 forkFrom
 * 在场为「未激活」依据；forkError 只是叠加的失败标记，不是替代。
 */
const ForkErrorMetadataSchema = z.object({
    /** 失败原因码（稳定契约，web 按码映射文案；未知码回退通用文案）。已知码见 FORK_ERROR_CODES */
    code: z.string(),
    /** 失败时刻（epoch ms） */
    at: z.number(),
    /** 附加调试细节（可选，UI 不直接展示） */
    detail: z.string().optional(),
})

export type ForkErrorMetadata = z.infer<typeof ForkErrorMetadataSchema>

/**
 * fork 激活失败原因码已知集合（web 文案映射用；生产方 ticket 04 按此取值，新增码时同步扩展）。
 * code 字段本身保持松散 string——schema 不硬拒未知码，老 web 端遇新码回退通用文案（向前兼容）。
 * - 'anchor-invalidated'：激活预检失败，锚点已不在 parent transcript 上（parent rewind 深于锚点）
 * - 'parent-transcript-missing'：激活预检失败，parent transcript 文件缺失
 * - 'activation-failed'：resume spawn / fork query 执行失败（如 CLI 离线），恢复后重发消息即重试
 */
export const FORK_ERROR_CODES = ['anchor-invalidated', 'parent-transcript-missing', 'activation-failed'] as const

export type ForkErrorCode = (typeof FORK_ERROR_CODES)[number]

export const MetadataSchema = z.object({
    path: z.string(),
    host: z.string(),
    version: z.string().optional(),
    name: z.string().optional(),
    os: z.string().optional(),
    summary: MetadataSummarySchema.optional(),
    nativeSessionId: z.string().optional(),
    /** 上下文边界指针：最近一次 compact/clear 边界消息的 seq（O(1) 边界判定，fork/rewind 入口共用；缺失=未回填） */
    contextBoundarySeq: z.number().optional(),
    /** fork 激活簿记：激活成功后清除（fork-session spec §5.1）。必须声明——否则 sessionCache 的 zod strip 会裁掉（ticket 02 先例） */
    forkFrom: ForkFromMetadataSchema.optional(),
    /** fork 持久溯源：终身保留，存在即禁止再次 fork（fork-session spec §2） */
    forkedFrom: ForkedFromMetadataSchema.optional(),
    /** fork 激活失败错误态：失败时保留 forkFrom 并叠加本字段（激活成功或删除时清除，fork-session spec §5.3；ticket 04 写入） */
    forkError: ForkErrorMetadataSchema.optional(),
    tools: z.array(z.string()).optional(),
    /** SDK 元数据（来自 initializationResult） */
    sdkMetadata: SDKMetadataSchema.optional(),
    homeDir: z.string().optional(),
    mobiHomeDir: z.string().optional(),
    mobiLibDir: z.string().optional(),
    mobiToolsDir: z.string().optional(),
    startedFromDaemon: z.boolean().optional(),
    hostPid: z.number().optional(),
    // 新值为 'daemon'；'runner' 是历史落库值的读侧容错（spawned CLI 写入 metadata JSON，
    // 存量会话行仍携带），勿删——删了旧会话 metadata 解析会被 strip/报错
    startedBy: z.enum(['daemon', 'runner', 'terminal']).optional(),
    lifecycleState: z.string().optional(),
    lifecycleStateSince: z.number().optional(),
    archivedBy: z.string().optional(),
    archiveReason: z.string().optional(),
    flavor: z.string().nullish(),
    worktree: WorktreeMetadataSchema.optional(),
    /** Git 当前分支（session 启动及 local→remote 切换时采集） */
    gitBranch: z.string().optional(),
    /** 创建会话时冻结的额外工作目录（resume 回放用；已过滤不存在的路径） */
    additionalDirectories: z.array(z.string()).optional(),
})

export type Metadata = z.infer<typeof MetadataSchema>

const SDKUIHintsSchema = z.object({
    title: z.string().optional(),
    displayName: z.string().optional(),
    description: z.string().optional(),
    decisionReason: z.string().optional(),
    blockedPath: z.string().optional(),
    agentID: z.string().optional(),
    agentDescription: z.string().optional(),
    agentSubagentType: z.string().optional(),
    /** SDK 0.3.268 审批 hint：不可被单键误批——web 审批默认视觉重心落拒绝项（upstream-suggestions ⑤） */
    defaultToNo: z.boolean().optional(),
    /** SDK 0.3.268 审批 hint：不得提供持久「不再询问」档（规则会超出本 ask 的授权范围）——
     *  web 隐藏全部持久档（含 fallback 字面档与 Edit 全部允许） */
    suppressAlwaysAllowRule: z.boolean().optional(),
})

export type SDKUIHints = z.infer<typeof SDKUIHintsSchema>

/** SDK 权限更新建议（与 @anthropic-ai/claude-agent-sdk 的 PermissionUpdate 结构对齐） */
const PermissionBehaviorSchema = z.enum(['allow', 'deny', 'ask'])

const PermissionUpdateDestinationSchema = z.enum([
    'userSettings', 'projectSettings', 'localSettings', 'session', 'cliArg'
])

const PermissionRuleValueSchema = z.object({
    toolName: z.string(),
    ruleContent: z.string().optional(),
})

export const PermissionUpdateSchema = z.discriminatedUnion('type', [
    z.object({
        type: z.literal('addRules'),
        rules: z.array(PermissionRuleValueSchema),
        behavior: PermissionBehaviorSchema,
        destination: PermissionUpdateDestinationSchema,
    }),
    z.object({
        type: z.literal('replaceRules'),
        rules: z.array(PermissionRuleValueSchema),
        behavior: PermissionBehaviorSchema,
        destination: PermissionUpdateDestinationSchema,
    }),
    z.object({
        type: z.literal('removeRules'),
        rules: z.array(PermissionRuleValueSchema),
        behavior: PermissionBehaviorSchema,
        destination: PermissionUpdateDestinationSchema,
    }),
    z.object({
        type: z.literal('setMode'),
        mode: PermissionModeSchema,
        destination: PermissionUpdateDestinationSchema,
    }),
    z.object({
        type: z.literal('addDirectories'),
        directories: z.array(z.string()),
        destination: PermissionUpdateDestinationSchema,
    }),
    z.object({
        type: z.literal('removeDirectories'),
        directories: z.array(z.string()),
        destination: PermissionUpdateDestinationSchema,
    }),
])

export type PermissionUpdate = z.infer<typeof PermissionUpdateSchema>
export type PermissionUpdateDestination = z.infer<typeof PermissionUpdateDestinationSchema>

/**
 * 审批/elicitation 表单 answers 值类型（批次 C，spec D3）：
 * flat string/string[]（AskUserQuestion 等既有消费）+ number/boolean（elicitation 表单值）
 * + 嵌套格式（request_user_input）。elicitation cli 端按 requestedSchema 转型后组 content。
 */
export type PermissionAnswers =
    | Record<string, string | number | boolean | string[]>
    | Record<string, { answers: string[] }>

/**
 * AskUserQuestion 的 skipped 标注枚举（ask_user_question_unanswered_v1；CC 开放演进，
 * 未来可能扩展第四值）。跨包 wire 契约（web→daemon HTTP、daemon→session RPC）单源——
 * 曾在 4 包 5 处字面量双写，CC 扩枚举时漏改任意一处即各层判定不一致且难察觉
 * （漏 session 剥除层=合法值被剥、漏 daemon 入口=整答 400、漏类型=编译器说谎）。
 */
export const UnansweredValueSchema = z.enum(['skipped', 'replied_in_chat', 'dismissed'])

export type UnansweredValue = z.infer<typeof UnansweredValueSchema>

/** annotations 整体形状（按题面文本 key，与 answers 同口径） */
export const PermissionAnnotationsSchema = z.record(
    z.string(),
    z.object({ unanswered: UnansweredValueSchema })
)

export type PermissionAnnotations = z.infer<typeof PermissionAnnotationsSchema>

/**
 * MCP elicitation 借道 agentState.requests 通道时使用的合成工具名（批次 C，spec D1）。
 * elicitation 条目与普通审批在类型上不可区分，cli/web 运行时都靠该名判断——
 * 单一来源在 shared，两端字面量漂移即编译错误（此前双字面量仅靠注释同步）。
 */
export const ELICITATION_TOOL_NAME = 'mcp_elicitation'

export const AgentStateRequestSchema = z.object({
    tool: z.string(),
    arguments: z.unknown(),
    createdAt: z.number().nullish(),
    sdkHints: SDKUIHintsSchema.optional(),
    suggestions: z.array(PermissionUpdateSchema).optional(),
})

export type AgentStateRequest = z.infer<typeof AgentStateRequestSchema>

export const AgentStateSchema = z.object({
    controlledByUser: z.boolean().nullish(),
    requests: z.record(z.string(), AgentStateRequestSchema).nullish()
})

export type AgentState = z.infer<typeof AgentStateSchema>

export const TodoItemSchema = z.object({
    content: z.string(),
    status: z.enum(['pending', 'in_progress', 'completed']),
    activeForm: z.string()
})

export type TodoItem = z.infer<typeof TodoItemSchema>

export const TodosSchema = z.array(TodoItemSchema)

export const TaskItemSchema = z.object({
    id: z.string(),
    subject: z.string(),
    description: z.string().optional(),
    status: z.enum(['pending', 'in_progress', 'completed', 'deleted']),
    activeForm: z.string().optional(),
    owner: z.string().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
})

export type TaskItem = z.infer<typeof TaskItemSchema>

export const TasksSchema = z.array(TaskItemSchema)

export const LOCAL_WORKFLOW_TASK_TYPE = 'local_workflow'

/** 活跃 Workflow 的 runId；用来拒绝指向同一 taskId 上一个 run 的命令。 */
export function extractLiveWorkflowRunIds(tasks: unknown): Map<string, string> {
    const runs = new Map<string, string>()
    if (!Array.isArray(tasks)) return runs
    for (const item of tasks) {
        if (typeof item !== 'object' || item === null) continue
        const { task_type, task_id, run_id, ambient } = item as Record<string, unknown>
        if (task_type === LOCAL_WORKFLOW_TASK_TYPE && ambient !== true
            && typeof task_id === 'string' && task_id && typeof run_id === 'string' && run_id) {
            runs.set(task_id, run_id)
        }
    }
    return runs
}

export const WorkflowPhaseSchema = z.object({ index: z.number().int().nonnegative(), title: z.string() })
export type WorkflowPhase = z.infer<typeof WorkflowPhaseSchema>

export const WorkflowAgentSchema = z.object({
    index: z.number().int().nonnegative(),
    label: z.string(),
    phaseIndex: z.number().int().nonnegative().optional(),
    agentId: z.string().min(1).optional(),
    status: z.enum(['queued', 'running', 'completed', 'failed', 'stopped', 'unknown']),
})
export type WorkflowAgent = z.infer<typeof WorkflowAgentSchema>

export const WorkflowTaskSchema = z.object({
    name: z.string().optional(),
    /** SDK task_* / background_tasks_changed 的 run_id，不是 Workflow 工具返回的脚本重放 ID。 */
    runId: z.string().min(1).optional(),
    progress: z.object({ phases: z.array(WorkflowPhaseSchema), agents: z.array(WorkflowAgentSchema) }).optional(),
})
export type WorkflowTask = z.infer<typeof WorkflowTaskSchema>

export const StopBackgroundTaskRequestSchema = z.object({
    taskId: z.string().min(1),
    workflow: z.object({ runId: z.string().min(1), agentId: z.string().min(1).optional() }).optional(),
})
export type StopBackgroundTaskRequest = z.infer<typeof StopBackgroundTaskRequestSchema>

/** 后台任务项 */
export const BackgroundTaskItemSchema = z.object({
    taskId: z.string(),
    toolUseId: z.string().nullable().optional(),
    /** 'unknown'：task_updated 补建条目无法确证工具类型（patch 不携带 tool_use_id/subagent_type），诚实降级而非冒充 Bash */
    toolName: z.enum(['Bash', 'Agent', 'Monitor', 'Workflow', 'unknown']),
    description: z.string(),
    subagentType: z.string().optional(),
    workflow: WorkflowTaskSchema.optional(),
    /** 'paused'：task_updated patch 可携带 paused（SDKTaskUpdatedMessage.patch.status 联合），枚举无 pending 时 paused 是最近的诚实表达 */
    status: z.enum(['running', 'completed', 'failed', 'stopped', 'paused']),
    /** 是否为后台任务（进入 backgroundTasks 的都是后台任务，恒 true）。SDK 对所有 Bash/Agent 任务都 emit task_started，此标志由 daemon 判定后写入，供 Web 端统一区分前后台渲染。
     *  default(true)：存量 DB 记录（isBackground 字段加入前持久化的 runtime_state）经 RuntimeStateSchema.safeParse 时缺此字段，默认 true 与「进入 backgroundTasks 即后台」的语义一致，避免整条数组被 strip */
    isBackground: z.boolean().default(true),
    /** 先在前台运行、随后转入后台（手动转后台或超时自动转后台）。只有 daemon 亲历「已确认的前台条目被
     *  后台条目替换」才写入；从头就在后台的任务（默认后台的子代理、显式 run_in_background）没有此字段。
     *  Web 原工具行据此显示「后台运行中」 */
    fromForeground: z.boolean().optional(),
    metrics: z.object({
        tokens: z.number(),
        toolUses: z.number(),
        durationMs: z.number(),
    }).optional(),
    summary: z.string().optional(),
    startedAt: z.number(),
    completedAt: z.number().optional(),
})

export type BackgroundTaskItem = z.infer<typeof BackgroundTaskItemSchema>

const BackgroundTasksSchema = z.array(BackgroundTaskItemSchema)

/** 可清理的 runtimeState 字段白名单（清理 API 契约的单源）：
 *  daemon 路由 z.enum / store 可清理集合 / web 清理按钮类型均由此派生，新增字段只改这里 */
export const CLEARABLE_RUNTIME_STATE_FIELDS = [
    'todos',
    'tasks',
    'backgroundTasks',
    'foregroundTasks',
    'teamState',
    'goalStatus',
    'cacheStatus',
] as const

export type ClearableRuntimeStateField = (typeof CLEARABLE_RUNTIME_STATE_FIELDS)[number]

/** daemon 从 CLI 消息投影的前台任务。仅 taskId / toolName 同时存在才表示原生任务已确认；
 *  旧 Agent 条目仅用于展示等待审批或正在执行的工具调用，不代表该调用可转后台。 */
export const ForegroundTaskItemSchema = z.object({
    toolUseId: z.string(),
    taskId: z.string().min(1).optional(),
    toolName: z.enum(['Bash', 'Agent']).optional(),
    description: z.string().nullable().optional(),
    subagentType: z.string().nullable().optional(),
    startedAt: z.number(),
})

export type ForegroundTaskItem = z.infer<typeof ForegroundTaskItemSchema>

const ForegroundTasksSchema = z.array(ForegroundTaskItemSchema)

/**
 * 从 background_tasks_changed 的 tasks 数组提取存活后台任务 id 集合（CLI 与 daemon 共用规则）：
 * task_id 为非空字符串才收录；ambient === true 的家务任务（checkpoint/live-update watcher 等）
 * 跳过——「全部停止」/ 后台面板只面向用户可见的工作（spec D1/D2）。
 * 非数组输入返回空集合（调用方按 REPLACE 语义整体替换即清空）。
 */
export function extractLiveBackgroundTaskIds(tasks: unknown): Set<string> {
    const ids = new Set<string>()
    if (!Array.isArray(tasks)) return ids
    for (const item of tasks) {
        if (typeof item !== 'object' || item === null) continue
        const t = item as { task_id?: unknown; ambient?: unknown }
        if (t.ambient === true) continue
        if (typeof t.task_id === 'string' && t.task_id.length > 0) ids.add(t.task_id)
    }
    return ids
}

const TeamMemberSchema = z.object({
    name: z.string(),
    agentId: z.string().optional(),
    agentType: z.string().optional(),
    status: z.enum(['active', 'idle', 'shutdown', 'running', 'completed']).optional(),
    prompt: z.string().optional(),
    startedAt: z.number().optional(),
    lastProgressAt: z.number().optional(),
    taskIds: z.array(z.string()).optional(),
    /** 派发该 teammate 的 Agent tool_use id 列表，供 tool_result 到达时配对标记完成 */
    toolUseIds: z.array(z.string()).optional(),
})

export type TeamMember = z.infer<typeof TeamMemberSchema>

const TeamTaskSchema = z.object({
    id: z.string(),
    title: z.string().optional(),
    subject: z.string().optional(),
    description: z.string().optional(),
    status: z.enum(['pending', 'in_progress', 'completed', 'blocked', 'deleted']).optional(),
    owner: z.string().optional(),
    createdAt: z.number().optional(),
})

export type TeamTask = z.infer<typeof TeamTaskSchema>

const TeamMessageSchema = z.object({
    from: z.string(),
    to: z.string(),
    summary: z.string(),
    type: z.enum(['message', 'broadcast', 'shutdown_request', 'shutdown_response']),
    timestamp: z.number()
})

export type TeamMessage = z.infer<typeof TeamMessageSchema>

const TeamStateSchema = z.object({
    teamName: z.string(),
    description: z.string().optional(),
    members: z.array(TeamMemberSchema).optional(),
    tasks: z.array(TeamTaskSchema).optional(),
    messages: z.array(TeamMessageSchema).optional(),
    updatedAt: z.number().optional()
})

export type TeamState = z.infer<typeof TeamStateSchema>

/** 类目细分中的类目 key（语义化，CC 显示名带后缀变体，key 化避免 web 端字符串匹配；顺序 = CC 实现序） */
export const CONTEXT_USAGE_CATEGORY_KEYS = [
    'systemPrompt',
    'systemTools',
    'mcpTools',
    'memoryFiles',
    'skills',
    'messages',
] as const

const ContextUsageCategoryKeySchema = z.enum(CONTEXT_USAGE_CATEGORY_KEYS)

export type ContextUsageCategoryKey = z.infer<typeof ContextUsageCategoryKeySchema>

/**
 * 上下文类目细分（SDK getContextUsage({detail:'summary'}) 口径：总量锚定最近 response usage，
 * 类目数字为本地估算）。可选字段——缺省 = 该轮无细分（旧 CLI / local 模式 / 采集失败）。
 */
const ContextUsageBreakdownSchema = z.object({
    /** 按 CC 顺序排列的类目占用（不含 free / autocompact buffer，二者单独成字段） */
    categories: z.array(z.object({
        key: ContextUsageCategoryKeySchema,
        tokens: z.number(),
    })),
    /** 剩余空间（autocompact buffer 之外的净剩余） */
    freeTokens: z.number(),
    /** 自动压缩预留 buffer（auto-compact 关闭时缺省）；实际可用 = maxTokens − totalTokens − autocompactBufferTokens */
    autocompactBufferTokens: z.number().optional(),
    /** MCP 逐 server 占用（serverName 聚合） */
    mcpTools: z.array(z.object({ name: z.string(), tokens: z.number() })),
    /** Skills 逐项占用（带 plugin 时 name 形如 "plugin:skill"） */
    skills: z.array(z.object({ name: z.string(), tokens: z.number() })),
    /** CLAUDE.md 等 memory 文件逐个占用 */
    memoryFiles: z.array(z.object({ path: z.string(), tokens: z.number() })),
})

export type ContextUsageBreakdown = z.infer<typeof ContextUsageBreakdownSchema>

/**
 * 上下文窗口用量快照
 *
 * 由 SDK 消息流 + `Query.getContextUsage({detail:'summary'})` 共同派生。summary 口径是
 * 「最近一次 response 的 usage + 本地估算」，**不触发** count_tokens / Haiku 兜底请求
 * （`detail` 省略时的 full 模式才会）。分工：
 * - totalTokens：turn 进行中用主线最后一条 assistant 的 input + cache_creation + cache_read
 *   + output（message_start 三项输入 + message_delta 累计 output = 瞬时窗口占用）；
 *   turn 边界（query 就绪 / result / compact_boundary）由 summary 或 post_tokens 锚定
 * - maxTokens：窗口大小，**唯一**权威来源是 summary.rawMaxTokens（经 CC 解析链）；拿不到时
 *   不产读数，环显示不可用（不再按模型名猜测）。压缩触发点是独立事实，见 autoCompactAtTokens
 * - percentage：totalTokens / maxTokens × 100
 * - costUsd：result.total_cost_usd（会话累计成本，launcher 记忆）
 * 上报时机：每条主线 assistant 消息实时上报（turn 内上涨）；result 兜底一次；compact_boundary
 * 用 post_tokens 反映压缩后占用。注意 result.usage 是 turn 内累计，不是瞬时水位，不作 totalTokens。
 *
 * 分类细分经可选 breakdown 字段携带（getContextUsage summary 本地估算口径，
 * 缺省 = 该轮无细分——旧 CLI / local 模式 / 采集失败）。
 * 「距窗口上限剩余」= maxTokens − totalTokens，无需阈值。
 */
export const ContextUsageSchema = z.object({
    totalTokens: z.number(),
    maxTokens: z.number(),
    /** 已用占 maxTokens 的百分比（0–100） */
    percentage: z.number(),
    /** 会话累计成本（USD），取自 result.total_cost_usd */
    costUsd: z.number(),
    /**
     * 瞬时水位四项细分（assistant 路径填充，web Popover 展示 + 缓存命中率计算）。
     * 可选：compact 路径的 post_tokens 只有总量，细分不可知 → 缺省
     */
    inputTokens: z.number().optional(),
    outputTokens: z.number().optional(),
    cacheReadTokens: z.number().optional(),
    cacheCreationTokens: z.number().optional(),
    /** 类目细分（见 ContextUsageBreakdownSchema），缺省 = 该轮无细分 */
    breakdown: ContextUsageBreakdownSchema.optional(),
    /** 模型最大窗口（modelUsage 主模型 contextWindow，未受 autocompact 收缩）。
     *  仅信息展示（Popover「模型上限」行），不参与百分比计算；缺省 = 未知（隐藏该行） */
    modelContextTokens: z.number().optional(),
    /**
     * 自动压缩触发点（tokens，取自 summary.autoCompactThreshold）。
     * 环上刻度标注「再涨多少会触发压缩」；只在启用且阈值为显式配置时提供——自动推导的
     * 阈值随模型/窗口浮动，缺省 = 不画刻度
     */
    autoCompactAtTokens: z.number().optional(),
})

export type ContextUsage = z.infer<typeof ContextUsageSchema>

/**
 * Claude Code `/goal` 的状态。数据源为 transcript 的 attachment.goal_status。
 * 除 met/condition 外字段全可选（evaluator 每 turn 落盘时可能只带部分）。
 */
export const GoalStatusSchema = z.object({
    met: z.boolean(),
    condition: z.string(),
    reason: z.string().optional(),
    iterations: z.number().optional(),
    durationMs: z.number().optional(),
    tokens: z.number().optional(),
})

export type GoalStatus = z.infer<typeof GoalStatusSchema>

/**
 * transcript goal_status 载荷的解析单源（strict）：daemon 投影与 web 聊天流标注共用，
 * 防止字段口径双写漂移。未知字段（sentinel / type 等）被 zod strip——sentinel 不进
 * runtimeState 依赖此语义。解析失败返回 null（坏行静默跳过语义）。
 */
export function parseGoalStatusAttachment(value: unknown): GoalStatus | null {
    const result = GoalStatusSchema.safeParse(value)
    return result.success ? result.data : null
}

/**
 * 会话自醒来源（SDK 0.3.312 UserPromptSubmit hook input `source` 字段）：CC 内建定时任务
 * （ScheduleWakeup）/ 循环（/loop）到期后自动发起的回合。人工输入与跨会话消息不带该字段。
 */
export const WakeupSourceSchema = z.enum(['loop_wakeup', 'schedule_wakeup'])

export type WakeupSource = z.infer<typeof WakeupSourceSchema>

/**
 * 最近一次自醒记录：web 消息流系统行展示「为什么这个回合开始了」。
 * 只保留最近一次（覆盖写），历史归因靠消息流里的系统行。
 */
export const LastWakeupSchema = z.object({
    source: WakeupSourceSchema,
    /** 唤醒时刻（epoch ms，hook 回调时间） */
    at: z.number(),
})

export type LastWakeup = z.infer<typeof LastWakeupSchema>

/**
 * 会话恢复时的 prompt cache 状态（SDK 0.3.268 SessionStart hook input，仅 resume/fork 且
 * prompt_cache_likely_expired=true 时上报）。首 turn result 到达后 CLI 清空——过期提示只在
 * 「恢复后首轮前」有意义，常驻会误导。
 */
export const CacheStatusSchema = z.object({
    /** 距上次响应超过 prompt-cache TTL，首轮请求将重缓存 */
    expired: z.boolean(),
    /** 重缓存规模：恢复 transcript 的最后响应 input + cache_read + cache_creation + output tokens */
    contextTokens: z.number().optional(),
    /** 恢复的 transcript 距上次 assistant 响应的秒数（过期归因依据） */
    secondsSinceLastResponse: z.number().optional(),
    /** 按会话模型 cache-write 价估算的重缓存成本（美元） */
    estimatedCacheWriteUsd: z.number().optional(),
    /** 观测时间（epoch ms） */
    observedAt: z.number(),
})

export type CacheStatus = z.infer<typeof CacheStatusSchema>

/**
 * 运行时状态：存储会话的扩展状态（todos、teamState、model 等）
 * 未来新增功能可在此对象中添加字段，无需修改数据库 schema
 */
export const RuntimeStateSchema = z.object({
    todos: TodosSchema.optional(),
    tasks: TasksSchema.optional(),
    backgroundTasks: BackgroundTasksSchema.optional(),
    /** 前台执行中任务清单：daemon 从消息投影维护（foreground-tasks spec D1/D4），工具出结果或
     *  轮次 result 到达时移除，空清单删字段。与 backgroundTasks 无交集（后台任务另有上报通道） */
    foregroundTasks: ForegroundTasksSchema.optional(),
    teamState: TeamStateSchema.optional(),
    model: z.string().nullable().optional(),
    effort: z.enum(EFFORT_SESSION_LEVELS).optional(),
    /** 快速模式开关（用户意图 / 已应用值）：会话内切换即时生效，不落盘 */
    fastMode: z.boolean().optional(),
    /** 快速模式的 SDK 权威执行态（off / cooldown / on）：随每轮 result 与切换后的
     *  reinitialize 上报，反映「SDK 实际能不能用快速模式」，与上面用户意图的 fastMode 分开。
     *  读取方优先本字段，缺失才回落 metadata.sdkMetadata.fastModeState（启动快照） */
    fastModeState: FastModeStateSchema.optional(),
    /** 快速模式此刻不可用的原因（同上来源）。用于区分「用户没开」与「开着但 SDK 不给用」 */
    fastModeDisabledReason: FastModeDisabledReasonSchema.optional(),
    /** 当前权限模式（CLI keep-alive 上报落库，daemon 重启后 resume 回放；与 model/effort/outputStyle 持久化对齐）。
     * catch：CLI 新版本引入未知权限模式时单字段降级为 undefined（回落 default），不拖垮整条
     * runtimeState 解析——safeParse 全有全无会让 model/effort/outputStyle 等恢复字段一并丢失 */
    permissionMode: z.enum(PERMISSION_MODES).optional().catch(undefined),
    /** 当前 output style（CLI keep-alive 上报落库，进程重启后 resume 回放；default 视为未设置可省略） */
    outputStyle: z.string().optional(),
    contextUsage: ContextUsageSchema.optional(),
    /** 当前/最近一次 goalStatus；null 表示无 goal 或已清空 */
    goalStatus: GoalStatusSchema.nullable().optional(),
    /** 当前轮次起点（epoch ms，CLI running 翻转 false→true 时上报）。StatusBar 计时的权威
     *  来源——消息窗口化后 web 内存窗口可能已不含本轮 user 消息，仅靠消息推导会失真
     *  （docs/pending.md #55 方案 1）。轮次结束后保留旧值（running=false 时 UI 不消费） */
    runStartedAt: z.number().optional(),
    /** 会话恢复（resume/fork）时的 prompt cache 状态；首 turn result 到达后 CLI 清空（删除字段） */
    cacheStatus: CacheStatusSchema.optional(),
    /** 最近一次 CC 内建定时任务/循环自醒（覆盖写）；人工与跨会话消息不更新该字段 */
    lastWakeup: LastWakeupSchema.optional(),
})

export type RuntimeState = z.infer<typeof RuntimeStateSchema>

export const AttachmentMetadataSchema = z.object({
    id: z.string(),
    filename: z.string(),
    mimeType: z.string(),
    size: z.number(),
    path: z.string(),
    previewUrl: z.string().optional()
})

export type AttachmentMetadata = z.infer<typeof AttachmentMetadataSchema>

/** SDK uuid 尚未就绪时的 snapshot fallback id */
export const SNAPSHOT_PENDING_ID = 'snapshot-pending'

export const DecryptedMessageSchema = z.object({
    id: z.string(),
    seq: z.number().nullable(),
    localId: z.string().nullable(),
    /**
     * 上游 native 事实（rewind 锚点）。nativeId = transcript 消息 uuid（用户消息 = CLI push
     * 时生成的 uuid；SDK 下发消息 = 与 localId 同值）。nativeSessionId = 所属上游 session
     * uuid（新会话首批用户消息 push 时未知，待 attach 补写）。null/缺省 = 未绑定（不可 rewind）。
     */
    metadata: z.object({
        nativeId: z.string().optional(),
        nativeSessionId: z.string().optional(),
        nativeAckAt: z.number().optional()
    }).nullable().optional(),
    /**
     * 生命周期状态：null（非排队轨道，agent/CLI/system 输出）/ 'queued'（webapp 提交、等 CLI 消费）/
     * 'pushed'（CLI 已 push 给 Claude Code）/ 'acked'（CC isReplay 回显确认）/
     * 'processing'（CC 开始处理，P2 写入）/ 'done'|'cancelled'|'discarded'（CC 终态，P2 写入）/
     * 'refused'（跨会话 peer 消息被接收侧策略拒收，command_lifecycle:refused，U-8）/
     * 'withdrawn'（撤回，#53 本批实施）。
     * 「是否排队」的唯一读取依据（lifecycle==='queued'），不再靠时间戳缺失反推。
     */
    lifecycle: z.enum(['queued', 'pushed', 'acked', 'processing', 'done', 'cancelled', 'discarded', 'refused', 'withdrawn']).nullable().optional(),
    /** 最近一次 lifecycle 转换的时刻；非排队消息恒为 null。排序请用 positionAt，不要 COALESCE 本字段 */
    lifecycleAt: z.number().nullable().optional(),
    /** 排序锚点（= 落库 created_at；排队消息被消费时跳到消费时刻，保留「运行中消费的消息排在 turn 之后」UX） */
    positionAt: z.number().optional(),
    content: z.unknown(),
    createdAt: z.number(),
    /** 标识流式快照消息（未落库，daemon 直接透传给 Web） */
    snapshot: z.boolean().optional(),
    /** snapshot 流当前帧序号（delta 协议票 02）：web 据此衔接后续增量帧（baseRev 校验） */
    snapshotRev: z.number().int().nonnegative().optional(),
})

export type DecryptedMessage = z.infer<typeof DecryptedMessageSchema>

// ============================================================================
// Snapshot Delta 协议（.scratch/snapshot-delta spec）
// CLI→daemon（session-message）与 daemon→web（message-snapshot-delta）共用的增量载荷。
// 链路无 diff：CLI 从流式 buffer 产出 op，daemon/web 只 apply；单连接内 TCP 有序，
// 唯一风险是断线，恢复靠事件驱动重基线（流首帧全量 / 重连重发全量），无周期 checkpoint。
// ============================================================================

/** snapshot 消息内的内容块（与 CLI StreamSnapshotSender 的 buildBlocks 输出一致） */
export const SnapshotBlockSchema = z.discriminatedUnion('type', [
    z.object({ type: z.literal('text'), text: z.string() }),
    z.object({
        type: z.literal('thinking'),
        thinking: z.string(),
        /** 思考耗时（content_block_start→stop），done 翻转时携带 */
        durationMs: z.number().optional(),
        /** content_block_stop 后置 true（思考完成标记） */
        done: z.boolean().optional(),
    }),
    z.object({
        type: z.literal('tool_use'),
        id: z.string(),
        name: z.string(),
        /** 流式期为节流的部分解析预览（buildStreamingToolInputPreview）；content_block_stop 后为完整 input */
        input: z.unknown(),
        /** true = input 是流式预览（未完整）；complete（ready 翻转）后不携带。老 web 忽略 */
        inputStreaming: z.boolean().optional(),
    }),
])

export type SnapshotBlock = z.infer<typeof SnapshotBlockSchema>

/**
 * 块级增量 op——三种形态覆盖 snapshot 的全部演化路径（与 CLI buffer 状态变迁一一对应）：
 * - append：text/thinking 后缀追加（流量大头）
 * - new-block：新块起始（含 tool_use input={} 占位）
 * - replace-block：一次性全块替换（tool_use ready 翻转 / thinking done 标记）
 * index 为块在消息 content 数组中的位置（发送方与 apply 方按同一插入序对齐）。
 */
export const SnapshotBlockDeltaSchema = z.discriminatedUnion('op', [
    z.object({ op: z.literal('append'), index: z.number().int().nonnegative(), text: z.string() }),
    z.object({ op: z.literal('new-block'), index: z.number().int().nonnegative(), block: SnapshotBlockSchema }),
    z.object({ op: z.literal('replace-block'), index: z.number().int().nonnegative(), block: SnapshotBlockSchema }),
])

export type SnapshotBlockDelta = z.infer<typeof SnapshotBlockDeltaSchema>

/**
 * snapshot 增量帧（delta-only）：baseRev 必须与接收方已持有的 rev 严格衔接，
 * 不连续即丢弃等全量基线。rev 由产出方（CLI）按流（每条消息）分配、单调递增。
 * 全量帧不走本 schema——CLI→daemon 以 message + frame:{rev, baseRev:null} 标记携带，
 * daemon→web 以 message-snapshot 事件携带（见 buildSnapshotMessage）。
 */
export const SnapshotDeltaFrameSchema = z.object({
    localId: z.string(),
    rev: z.number().int().nonnegative(),
    baseRev: z.number().int().nonnegative(),
    deltas: z.array(SnapshotBlockDeltaSchema),
})

export type SnapshotDeltaFrame = z.infer<typeof SnapshotDeltaFrameSchema>

/**
 * 会话保留状态（session-retention spec）：
 * - online：会话子进程附着，含空闲与执行中
 * - dormant：无进程，可随时唤醒
 * - archived：休眠 + 从主列表隐藏 + 禁收发
 *
 * 「正在执行回合」是瞬时事实（running），不并入此状态。
 */
export const SessionStatusSchema = z.enum(['online', 'dormant', 'archived'])
export type SessionStatus = z.infer<typeof SessionStatusSchema>

export const SessionSchema = z.object({
    id: z.string(),
    namespace: z.string(),
    seq: z.number(),
    createdAt: z.number(),
    updatedAt: z.number(),
    active: z.boolean(),
    activeAt: z.number(),
    /** 持久保留状态；active 仍独立表示「进程是否附着」的连接事实 */
    status: SessionStatusSchema.optional(),
    /** 归档时刻（epoch ms）；非归档为 null */
    archivedAt: z.number().nullable().optional(),
    metadata: MetadataSchema.nullable(),
    metadataVersion: z.number(),
    agentState: AgentStateSchema.nullable(),
    agentStateVersion: z.number(),
    running: z.boolean(),
    runningAt: z.number(),
    runtimeState: RuntimeStateSchema.optional(),
    permissionMode: PermissionModeSchema.optional(),
    /** @deprecated 会话驱动模式。local 已退场（tui-fork 票 07）：新会话恒为 remote，
     *  历史 local 行仍原样序列化供只读展示，不再产生新值 */
    mode: z.enum(['local', 'remote']).optional(),
    tag: z.string().nullable().optional(),   // daemon session 的标签，用于 getOrCreateSession 时复用
    /** 归属工作区（null = 游离，进「最近」） */
    workspaceId: z.string().nullable().optional(),
    /** 会话置顶（true = 进「置顶」分组，同时从「工作区」「最近」过滤掉） */
    pinned: z.boolean().optional(),
    /** 会话终结原因（票 1.1）：null/缺省 = 进程仍在或老数据未回填；pause = 休眠可唤醒 */
    endReason: SessionEndReasonSchema.nullable().optional(),
    pauseTrigger: SessionPauseTriggerSchema.nullable().optional(),
    /** 终结时刻（epoch ms） */
    endedAt: z.number().nullable().optional(),
})

export type Session = z.infer<typeof SessionSchema>

/** 提前启动只面向休眠和待激活分叉；不接管掉线但仍在线的会话。 */
export function canPrewarmSession(session: Pick<Session, 'active' | 'status' | 'endReason' | 'metadata'>): boolean {
    if (session.active !== false || (session.status !== undefined && session.status !== 'dormant')) return false
    return session.metadata?.forkFrom != null || isResumableEndReason(session.endReason ?? null)
}

const SessionEventBaseSchema = z.object({
    namespace: z.string().optional()
})

const SessionChangedSchema = SessionEventBaseSchema.extend({
    sessionId: z.string()
})

/**
 * daemon 状态变化（单机，原 machine-updated 的替身）：host 静态身份 + executor 运行时。
 * payload 与 GET /api/daemon/status 的 200 响应体同形（web 据此直 patch 单对象缓存）。
 */
const DaemonStatusChangedSchema = SessionEventBaseSchema.extend({
    data: z.object({
        status: z.literal('ok'),
        host: z.object({
            hostname: z.string(),
            platform: z.string(),
            displayName: z.string().optional(),
            homeDir: z.string().optional(),
        }),
        executor: ExecutorStateSchema.nullable().optional(),
    }),
})

/** workspace 事件（daemon 的 EventPublisher.resolveNamespace 不认 workspaceId，无缓存回查，namespace 必填） */
const WorkspaceChangedSchema = SessionEventBaseSchema.extend({
    workspaceId: z.string(),
    namespace: z.string()
})

/**
 * open_in_mobi 的载荷：对"打开什么"再判别（codex open_in_codex 同构）。
 * 后续扩展 target（browser / review 等）在此增量添加成员。
 */
export const OpenInMobiTargetSchema = z.discriminatedUnion('type', [
    z.object({
        type: z.literal('file'),
        /** 文件绝对路径（agent 本地视角 = CLI 所在机器，与 read-file 边界一致） */
        path: z.string().min(1).describe('Absolute path of the file to open (on the machine where this CLI runs)'),
        /** 可选定位行（编辑器跳转；read-file API 已支持行级 range） */
        line: z.number().int().positive().optional().describe('Optional line number to scroll to'),
    }),
    z.object({
        type: z.literal('terminal'),
        // 打开发起会话的终端 tab；会话归属由事件信封 sessionId 承载，payload 不重复携带
    }),
])

/**
 * UI 命令动作判别联合（agent → daemon → Web 的 A 类呈现指令）。
 * 统一信封形状 { action, payload }：payload 按 action 自定义，无统一 target 概念不强加
 * （会话无关动作如 set_theme 同型扩展）。
 */
export const UiCommandActionSchema = z.discriminatedUnion('action', [
    z.object({
        action: z.literal('open_in_mobi'),
        payload: OpenInMobiTargetSchema,
    }),
])

export type UiCommandAction = z.infer<typeof UiCommandActionSchema>

export const SyncEventSchema = z.discriminatedUnion('type', [
    SessionChangedSchema.extend({ type: z.literal('temporary-secret-requests-changed') }),
    SessionChangedSchema.extend({
        type: z.literal('session-added'),
        data: z.unknown().optional()
    }),
    SessionChangedSchema.extend({
        type: z.literal('session-updated'),
        data: z.unknown().optional(),
        /**
         * 变更域声明：Web 据此决定要不要连带刷新「工作区维度视图」
         * （workspaces / recentSessions / pinnedSessions / workspaceSessions）。
         *
         * 只有真正改变**分组成员关系**的广播才标 `membership`——归属变更、置顶切换、
         * 删除工作区后的逐会话解绑。配置切换（model/effort/fastMode）、心跳、指标上报、
         * 消息落库等一律不标。
         *
         * 为什么要显式声明：#A 之前 Web 靠「载荷里有没有 id」反推语义，daemon 侧一旦
         * 顺手发了完整 session 对象（配置切换就这么干过一次），就会退化成一次操作
         * 重拉全部工作区视图。语义写进协议，新增广播点不必再靠记性避坑。
         */
        affects: z.literal('membership').optional()
    }),
    SessionEventBaseSchema.extend({
        type: z.literal('session-removed'),
        sessionId: z.string()
    }),
    SessionChangedSchema.extend({
        type: z.literal('message-received'),
        message: DecryptedMessageSchema,
        /** 补写回填标记（daemon attach 路径）：标识这是 DB metadata 补写后的旧行重播而非新消息，
         *  web 端据此只 merge 已在窗口的行、不 append——否则 resume 后历史行（!bash 合成对/
         *  compact 事件行）被误当新消息以旧 positionAt 插入出 ghost 气泡 */
        backfill: z.boolean().optional()
    }),
    SessionChangedSchema.extend({
        type: z.literal('rewind-truncated'),
        /** 软删除起点：seq >= deleteFromSeq 的消息行已标记删除 */
        deleteFromSeq: z.number()
    }),
    SessionChangedSchema.extend({
        type: z.literal('rewind-completed'),
        /** 文件是否已恢复（false 时 error 携带原因） */
        filesRestored: z.boolean(),
        error: z.string().optional(),
        /** 被安全护栏跳过的文件数（symlink/hardlink/非常规文件，spec E2）；>0 时 web 提示 */
        skippedLinks: z.number().optional()
    }),
    // 撤回刚发消息（#53 / 批次 A）：daemon 已软删除该行及其后全部行，blocks 为 content
    // 信封内层 UserContentBlock[]（web deserializeSegments 还原 composer，失败兜底 originalText）
    SessionChangedSchema.extend({
        type: z.literal('message-withdrawn'),
        /** 被撤回消息的 localId（web 乐观移除锚点） */
        localId: z.string(),
        /** 撤回时的完整内容（信封内层 blocks），供 composer 回填 */
        blocks: z.array(z.unknown()),
        originalText: z.string().nullable()
    }),
    DaemonStatusChangedSchema.extend({
        type: z.literal('daemon-status'),
    }),
    SessionEventBaseSchema.extend({
        type: z.literal('toast'),
        data: z.object({
            /** 通知种类:对话完成 / 需要授权 */
            kind: z.enum(['ready', 'permission']),
            title: z.string(),
            body: z.string(),
            sessionId: z.string(),
            url: z.string(),
            /** 完成提醒的会话名；旧发送方可省略，正文仍可用于系统通知。 */
            sessionName: z.string().optional(),
            /**
             * 触发本次通知的审批请求 id（kind=permission 时给）。
             * 前端据此在通知里就地渲染可操作的审批卡片——请求本体仍以 session.agentState.requests
             * 为唯一事实源，通知只带「指向哪一条」的指针，不复制审批数据。
             */
            requestId: z.string().optional()
        })
    }),
    SessionChangedSchema.extend({
        type: z.literal('message-snapshot'),
        message: DecryptedMessageSchema
    }),
    // snapshot 增量帧（delta 协议票 02）：daemon→web 段按订阅进度转发；web 收到后按序拼接，
    // baseRev 与本地持有 rev 不衔接即丢弃等全量基线（message-snapshot 全量或 full message 终态）
    SessionChangedSchema.extend({
        type: z.literal('message-snapshot-delta'),
        localId: z.string(),
        rev: z.number().int().nonnegative(),
        baseRev: z.number().int().nonnegative(),
        deltas: z.array(SnapshotBlockDeltaSchema),
    }),
    SessionEventBaseSchema.extend({
        type: z.literal('heartbeat'),
        data: z.object({
            timestamp: z.number()
        }).optional()
    }),
    SessionEventBaseSchema.extend({
        type: z.literal('connection-changed'),
        data: z.object({
            status: z.string(),
            subscriptionId: z.string().optional()
        }).optional(),
        connected: z.boolean().optional(),
        reconnected: z.boolean().optional()
    }),
    SessionChangedSchema.extend({
        type: z.literal('messages-submitted'),
        localIds: z.array(z.string()),
        submittedAt: z.number(),
    }),
    // 后台刷新 sdkMetadata 完成且内容有变 → 通知 web refetch（SWR 配套，见 daemon metadata 端点）
    SessionEventBaseSchema.extend({
        type: z.literal('sdk-metadata-refreshed'),
        sessionId: z.string()
    }),
    WorkspaceChangedSchema.extend({ type: z.literal('workspace-added') }),
    WorkspaceChangedSchema.extend({ type: z.literal('workspace-updated') }),
    WorkspaceChangedSchema.extend({ type: z.literal('workspace-removed') }),
    // agent 触达 mobi 界面的 A 类 UI 命令（瞬态事件：不落库、不进快照、刷新不恢复，见 .scratch/agent-apps/spec.md D9）。
    // sessionId 是可选路由元数据：daemon 从 socket sid 解析后盖章（会话无关动作如 set_theme 缺省 → namespace 全播），
    // CLI 不填——投递路由属 daemon 职责，payload 只描述"做什么"
    SessionEventBaseSchema.extend({
        type: z.literal('ui-command'),
        sessionId: z.string().optional(),
        action: UiCommandActionSchema,
    }),
])

export type SyncEvent = z.infer<typeof SyncEventSchema>
