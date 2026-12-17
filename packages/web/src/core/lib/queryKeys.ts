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
 * 工作区内会话查询的根前缀
 * 单独导出供批量失效所有 ['workspaceSessions', workspaceId] 查询使用（invalidateWorkspaceViews）
 */
import type { DiffTarget } from '@mobi/shared'
import { serializeTargetKey } from '@/core/lib/targetKey'

/** DiffTarget → 查询键片段（统一走 serializeTargetKey，与 viewState/菜单 key 同一 wire 契约） */
const targetKey = serializeTargetKey

const workspaceSessionsRoot = ['workspaceSessions'] as const

/** skill 查询族根前缀（单独导出供跨视角批量失效，同 workspaceSessionsRoot 手势） */
const skillsRoot = ['skills'] as const

/** mcp 查询族根前缀（写面票 04/05 落盘后批量失效，同 skillsRoot 手势） */
const mcpRoot = ['mcp'] as const

/**
 * React Query 查询键定义
 * 用于缓存键的一致性管理
 */
export const queryKeys = {
    /** 所有会话列表 */
    sessions: ['sessions'] as const,
    /** 仅缓存同一登录期内的引用名和到期时间。 */
    temporarySecrets: (authGeneration: number | null) => ['temporary-secrets', authGeneration] as const,
    /** 本机 mobi worktree 列表（含孤儿；列表/处置动作共用失效前缀） */
    worktrees: ['worktrees'] as const,
    /** 单个会话 */
    session: (sessionId: string) => ['session', sessionId] as const,
    /** Sidechain 消息 */
    sidechainMessages: (sessionId: string, parentToolUseId: string) => ['sidechain-messages', sessionId, parentToolUseId] as const,
    /** 工作区列表（可作前缀失效所有工作区查询） */
    workspaces: ['workspaces'] as const,
    /** 工作区内会话根前缀（批量失效所有工作区的会话分组查询） */
    workspaceSessionsRoot,
    /** 工作区内会话（ID 分页；前缀失效走 workspaceSessionsRoot） */
    workspaceSessions: (workspaceId: string) => [...workspaceSessionsRoot, workspaceId] as const,
    /** 未归入工作区的「最近」会话 */
    recentSessions: ['recentSessions'] as const,
    /** 置顶会话（跨工作区/游离，「置顶」区数据源） */
    pinnedSessions: ['pinnedSessions'] as const,
    /** 归档会话（归档页数据源；归档/取消归档动作共用失效前缀） */
    archivedSessions: ['archivedSessions'] as const,
    /** 归档会话按项目过滤的分页键（前缀 ['archivedSessions'] 失效时全部过滤变体一并收敛） */
    archivedSessionsWorkspace: (workspaceFilter: string | null) => ['archivedSessions', workspaceFilter] as const,
    /** 机器列表 */
    machines: ['machines'] as const,
    /** daemon 状态（单机：GET /api/daemon/status，取代机器列表作为宿主身份/就绪源） */
    daemonStatus: ['daemon-status'] as const,
    /** 申请投影按登录代际隔离，切换账号不读旧名单。 */
    temporarySecretRequests: (authGeneration: number | null) => ['temporary-secret-requests', authGeneration] as const,
    /** 机器 SDK 元数据（machine 通道过渡；203 后宿主元数据走 hostMetadata） */
    /** 宿主 SDK 元数据（单机：cwd 单维度，原 machineMetadata 去 machineId） */
    hostMetadata: (cwd: string) => ['hostMetadata', cwd] as const,
    /** 会话文件搜索 */
    sessionFiles: (sessionId: string, query: string) => ['session-files', sessionId, query] as const,
    /** 会话目录 */
    sessionDirectory: (sessionId: string, path: string) => ['session-directory', sessionId, path] as const,
    /** 某 session 下所有目录（用作 invalidate 前缀：打开文件树时刷新根 + 已展开子目录） */
    sessionDirectories: (sessionId: string) => ['session-directory', sessionId] as const,
    /** 会话文件（含 etag 维度：meta refetch 拿到新 etag → queryKey 变 → content 自动 refetch） */
    sessionFile: (sessionId: string, path: string, etag?: string) => ['session-file', sessionId, path, etag] as const,
    /** 会话文件元数据（mime/size/etag） */
    sessionFileMeta: (sessionId: string, path: string) => ['session-file-meta', sessionId, path] as const,
    // ── 审查 v2（DiffTarget 统一模型）：target 进键用 JSON 稳定序列化；
    //  version = 总览的 targetGeneration（CLI 数据版本，防「总览展示与点击之间数据变化」陈旧）──
    gitReviewOverview: (sessionId: string) => ['git-review-v2-overview', sessionId] as const,
    gitReviewFiles: (sessionId: string, target: DiffTarget, version: number | string = '') => ['git-review-v2-files', sessionId, targetKey(target), String(version)] as const,
    gitReviewPatch: (sessionId: string, target: DiffTarget, path: string, version: number | string = '') => ['git-review-v2-patch', sessionId, targetKey(target), path, String(version)] as const,
    gitReviewContents: (sessionId: string, target: DiffTarget, path: string, version: number | string = '') => ['git-review-v2-contents', sessionId, targetKey(target), path, String(version)] as const,
    gitReviewCommits: (sessionId: string) => ['git-review-v2-commits', sessionId] as const,
    /** 记忆设置（daemon settings.daemon.json memory 段脱敏回显） */
    memorySettings: ['memory-settings'] as const,
    /** 会话遥测设置（daemon settings.daemon.json telemetry 段脱敏回显） */
    telemetrySettings: ['telemetry-settings'] as const,
    mapSettings: ['map-settings'] as const,
    /** SDK 元数据（commands, models, agents 等） */
    sdkMetadata: (sessionId: string) => ['sdkMetadata', sessionId] as const,
    /** Web 工具脱敏配置（子页与入口徽标共用同一缓存：状态由 select 派生，保存后失效即两处同步） */
    webToolsConfig: ['web-tools-config'] as const,
    /** skill 查询族根前缀（批量失效所有视角的 skills/skillsBundled 查询） */
    skillsRoot,
    /** skill 管理列表（skill-mgmt 票 02；global | workspaceId 两视角；前缀失效走 skillsRoot） */
    skills: (workspaceId: string) => [...skillsRoot, workspaceId] as const,
    /** skill 详情（行数据 + 正文 + 扩展元数据；按 name+scope 键控，启停后随 skills(name) 失效） */
    skillsDetail: (name: string, workspaceId: string) => [...skillsRoot, 'detail', workspaceId, name] as const,
    /** 项目占用（有技能的 workspaceId 集合；装/删/建改变占用态——挂 skillsRoot 前缀内被连带失效） */
    skillsOccupancy: [...skillsRoot, 'occupancy'] as const,
    /** CC 内置名单（独立顶层键：与 skill 变更无因果关系，不被 skillsRoot 前缀失效连带重拉） */
    skillsBundled: ['skills-bundled'] as const,
    /** 当前视角的插件安装清单，三页共用。 */
    plugins: (workspaceId: string) => ['plugins', workspaceId] as const,
    pluginCompatibility: (workspaceId: string, instanceId: string) => ['plugin-compatibility', workspaceId, instanceId] as const,
    pluginSkillDetail: (workspaceId: string, instanceId?: string, definitionKey?: string) =>
        ['plugin-skill-detail', workspaceId, instanceId, definitionKey] as const,
    /** mcp 查询族根前缀（批量失效所有视角的清单/拨测查询；写面票 04/05 接入时复用） */
    mcpRoot,
    /** mcp 配置清单（mcp-mgmt 票 01；global | workspaceId 视角；前缀失效走 mcpRoot） */
    mcpServers: (workspaceId: string) => [...mcpRoot, 'servers', workspaceId] as const,
    /** 清单键匹配谓词（形状知识不外借——失效策略按下标拆元组会在形状演进时静默失效） */
    isMcpServersKey: (key: readonly unknown[], viewId: string) =>
        key.length === 3 && key[0] === 'mcp' && key[1] === 'servers' && key[2] === viewId,
    /** mcp 拨测状态（票 02；冷启动行态 pending，前端轮询至 resolved） */
    mcpStatus: (workspaceId: string, inventoryRevision?: number) =>
        [...mcpRoot, 'status', workspaceId, ...(inventoryRevision === undefined ? [] : [inventoryRevision])] as const,
}
