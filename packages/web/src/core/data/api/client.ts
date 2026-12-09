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

import type { McpLoginPastebackRequest, McpOAuthFlowStatus, PluginCompatibilityResponse, PluginSkillDetailResponse } from '@mobi/shared'
import { useMemo } from 'react'
import axios, { type AxiosInstance, type AxiosError } from 'axios'
import type { Session, DecryptedMessage, MessagesResponse, DaemonStatus, ListDirectoryResponse, ListFilesResponse, PluginInventoryResponse, Workspace, WorkspaceFolder, WorkspaceSessionsResponse, ArchivedSessionsPage, ArchivedBatchResponse, ArchivedBatchItemResult } from './types'
import type { RedactedMemorySettings, MemorySettingsSubmission, MemoryEndpointCheckResult, RedactedTelemetrySettings, TelemetrySettingsSubmission, MapSettingsSubmission, MapSettingsView, PermissionAnnotations, PermissionAnswers, PermissionMode, PermissionUpdate, RedactedWebToolsConfig, WebToolsConfigSubmission, WebToolProviderId, StopKind, UserMessageContent, ClearableRuntimeStateField, DiffTarget, ReviewActionResult, ReviewCommitsResult, ReviewContentsResult, ReviewFilesResult, ReviewOverview, ReviewPatchResult, UiMessageOrigin, WorktreeListResponse, MergeBackResult, MergeBackRequest, DiscardResult, DeleteSessionResponse, SkillListResponse, SkillInfo, BundledSkillsResponse, SkillDetailResponse, SkillAvailableResponse, SkillRegistrySearchResponse, SkillUpdateCheckResponse, McpServerListResponse, McpStatusResponse, McpServerCreateRequest, McpServerEditRequest, McpServerRemoveRequest, McpServerWriteResponse, McpAuthenticateResponse, McpLoginStartResponse } from '@mobi/shared'
import type { ReadFileMetaResponse } from '@mobi/shared/fileMeta'
import { encodeArchivedWorkspaceId, type StopBackgroundTaskRequest } from '@mobi/shared'

// 全局 401 处理回调（由外部设置）
let onUnauthorized: (() => void) | null = null
let isHandling401 = false // 防止重复调用

/**
 * 设置 401 未授权回调
 * 当 API 请求返回 401 时，会调用此回调
 * @returns 清理函数，调用后移除回调
 */
export function setUnauthorizedHandler(handler: () => void): () => void {
    onUnauthorized = () => {
        // 防止重复调用（短时间内多个 401 响应）
        if (isHandling401) return
        isHandling401 = true

        try {
            handler()
        } finally {
            // 延迟重置，防止短时间内重复触发
            setTimeout(() => {
                isHandling401 = false
            }, 1000)
        }
    }

    // 返回清理函数
    return () => {
        onUnauthorized = null
    }
}

// 创建 API 客户端（使用当前页面的 origin）
// cookie 链路：withCredentials 让浏览器自动随同源请求携带 httpOnly cookie，
// 不再手写 Authorization header（CORS credentials 配套见 daemon server.ts）

/**
 * 网络层失败的判据：请求根本没到服务端（无 response）。此时 axios 的 message 是
 * 英文原文 "Network Error"，直译上屏即通知卡片里的红框英文——UI 层应换本地化提示，
 * 判定收口在此处，勿在消费方各写一遍 isAxiosError && !response。
 */
export function isNetworkError(error: unknown): boolean {
    return axios.isAxiosError(error) && !error.response
}

/** 请求失败的成因（判据见 {@link classifyRequestFailure}） */
export type RequestFailure = 'not-found' | 'unreachable' | 'rejected'

/**
 * 请求失败的三分归因，供错误态按成因选文案——同一句「加载失败」对用户意味着完全不同的下一步：
 * - not-found：服务端明确说资源不存在（404 / 410），重试无意义；
 * - unreachable：请求没到服务端，或服务端自己出了故障（无 response / 5xx）。资源多半还在，
 *   连通恢复即自愈——不得说成「已被删除」（断网时进会话页即此例）；
 * - rejected：服务端拒绝了这次请求（其余 4xx），或无从归因的非 axios 异常。
 * 判据收口在此处（与 {@link isNetworkError} 同理），勿在消费方各写一遍状态码分支。
 */
export function classifyRequestFailure(error: unknown): RequestFailure {
    if (!axios.isAxiosError(error)) return 'rejected'
    const status = error.response?.status
    if (status === 404 || status === 410) return 'not-found'
    return status === undefined || status >= 500 ? 'unreachable' : 'rejected'
}

/**
 * 从请求异常中提取服务端下发的业务错误文案。
 * axios 对非 2xx 抛 AxiosError，其 message 只有笼统的「Request failed with status code N」；
 * daemon 的错误响应 body 恒为 { success:false, error }，把真实原因（如读边界的
 * 「Access denied: ... protected directory」）提取出来供 UI 直接展示。
 */
export function extractApiError(error: unknown): string {
    if (axios.isAxiosError(error)) {
        const data = error.response?.data as { error?: string } | undefined
        if (data?.error) return data.error
    }
    if (error instanceof Error) return error.message
    // duck-typed 错误对象（非 Error 实例但带 message，如测试构造/非 axios 封装）
    const message = (error as { message?: unknown } | null)?.message
    if (typeof message === 'string' && message) return message
    // 其余抛出值直接文本化，保底空串回退
    return String(error ?? '') || 'Request failed'
}

/**
 * 把请求异常转成带真实文案的 Error（cause 保留原异常），供 queryFn rethrow——
 * react-query 的 error.message 即为 UI 可直接展示的服务端原因。
 */
export function toApiError(error: unknown): Error {
    return Object.assign(new Error(extractApiError(error)), { cause: error })
}

/**
 * 业务错误码（daemon 可选下发 `{ error, code }`）：供 UI 按码选文案。
 * 与 {@link extractApiError} 分开是因为两者用途不同——文案给人看、码给分支用；
 * 只有确实带码的失败才返回，普通失败返回 null。
 */
export function extractApiErrorCode(error: unknown): string | null {
    if (!axios.isAxiosError(error)) return null
    const data = error.response?.data as { code?: unknown } | undefined
    return typeof data?.code === 'string' ? data.code : null
}

export function createApiClient(): AxiosInstance {
    const client = axios.create({
        baseURL: window.location.origin,
        withCredentials: true,
        headers: {
            'Content-Type': 'application/json'
        }
    })

    // 响应拦截器：处理 401 未授权
    client.interceptors.response.use(
        (response) => response,
        (error: AxiosError) => {
            if (error.response?.status === 401 && onUnauthorized) {
                onUnauthorized()
            }
            return Promise.reject(error)
        }
    )

    return client
}

// 创建 Mobi API 对象
export function createMobiApi() {
    const client = createApiClient()

    return {
        // Auth
        auth: {
            exchangeToken: (accessToken: string) =>
                client.post<{ token: string; user: { id: number; firstName: string } }>('/api/auth', { accessToken }),
            // 登出：清 httpOnly cookie（cookie 链路下必须服务端清，仅清内存 state 会在刷新后因 cookie 仍有效而自动恢复登录）
            logout: () => client.post('/api/auth/logout'),
        },

        // Worktree 生命周期（host 直调族：worktree 生命周期长于会话，孤儿无会话可寻址）
        worktrees: {
            list: () => client.get<WorktreeListResponse>('/api/worktrees'),
            mergeBack: (request: MergeBackRequest) => client.post<MergeBackResult>('/api/worktrees/merge-back', request),
            discard: (worktreePath: string) => client.post<DiscardResult>('/api/worktrees/discard', { worktreePath }),
        },

        // Sessions
        sessions: {
            list: () => client.get<{ sessions: Session[] }>('/api/sessions'),
            // spawn 新会话（单机：POST /api/sessions/spawn，原 /api/machines/:id/spawn 去 machineId 重组）。
            // 选项对象化：位置参数已到 9 个，新增字段漏位/错位无法被类型捕获
            spawn: (body: {
                directory: string
                agent?: string
                model?: string
                permissionMode?: PermissionMode
                sessionType?: string
                worktreeName?: string
                effort?: string
                fastMode?: boolean
                outputStyle?: string
                workspaceId?: string
            }) => client.post('/api/sessions/spawn', body),
            get: (sessionId: string) => client.get<{ session: Session }>(`/api/sessions/${sessionId}`),
            create: (path: string) => client.post<Session>('/api/sessions', { path }),
            // 删除响应可能携带「worktree 已保留」事实（脏 worktree 不静默销毁）
            delete: (sessionId: string) => client.delete<DeleteSessionResponse>(`/api/sessions/${sessionId}`),
            setPermissionMode: (sessionId: string, mode: string) =>
                client.post(`/api/sessions/${sessionId}/permission-mode`, { mode }),
            setModelMode: (sessionId: string, mode: string) =>
                client.post(`/api/sessions/${sessionId}/model`, { model: mode }),
            setEffort: (sessionId: string, effort: string) =>
                client.post(`/api/sessions/${sessionId}/effort`, { effort }),
            setFastMode: (sessionId: string, fastMode: boolean) =>
                client.post(`/api/sessions/${sessionId}/fast-mode`, { fastMode }),
            switchOutputStyle: (sessionId: string, style: string) =>
                client.post(`/api/sessions/${sessionId}/output-style`, { style }),
            // 会话操作
            // 手动休眠（dormancy）：gate 阻塞时 409 携带逐项 blocker
            dormant: (sessionId: string) => client.post(`/api/sessions/${sessionId}/dormant`),
            // 中断会话：stopKind 三档停止（缺省 'turn' 只停本轮，daemon 侧同款缺省语义）
            abort: (sessionId: string, stopKind?: StopKind) =>
                client.post(`/api/sessions/${sessionId}/abort`, { stopKind }),
            resume: (sessionId: string) => client.post<{ sessionId: string }>(`/api/sessions/${sessionId}/resume`),
            backgroundTask: (sessionId: string, toolUseId: string) =>
                client.post<{ backgrounded: boolean }>(`/api/sessions/${sessionId}/background-task`, { toolUseId }, { timeout: 15_000 }),
            // Workflow 的响应只确认派发；实际停止由 runtimeState 报告。
            stopTask: (sessionId: string, taskId: string, workflow?: StopBackgroundTaskRequest['workflow']) =>
                client.post(`/api/sessions/${sessionId}/stop-task`, workflow ? { taskId, workflow } : { taskId }),
            // rewind 预检：校验 transcript 锚点存在性 + 文件快照可恢复性（结果驱动确认弹窗三形态）；
            // reason 为 CLI 拒绝原因（链首 /clear 引导等，经 rewindRejectReasonKey 映射文案）；
            // droppedTurns 为丢弃区间轮数（可观测性透出，多轮区间在 CLI 侧省略守卫照常回退；
            // 分析不可得（超页 / 窗口内 transcript 变化）时缺省——UI 不得当 0 轮解读）
            rewindDryRun: (sessionId: string, nativeId: string) =>
                client.post<RewindDryRunResult>(
                    `/api/sessions/${sessionId}/rewind/dry-run`,
                    { nativeId },
                ),
            // rewind 执行：闸门通过即受理（202），结果经 SSE 两段回报（rewind-truncated → rewind-completed）
            rewind: (sessionId: string, nativeId: string, restoreFiles: boolean) =>
                client.post(`/api/sessions/${sessionId}/rewind`, { nativeId, restoreFiles }),
            // fork 会话创建：建待激活会话行 + 复制锚点 turn（fork-session spec §5.1，daemon 侧纯动作不要求 CLI 在线）；
            // 成功返回新会话 id 供跳转；失败 { error, code } 供归因文案（code 经 forkRejectReasonKey 映射）
            fork: (sessionId: string, anchorNativeId: string) =>
                client.post<{ sessionId: string }>(`/api/sessions/${sessionId}/fork`, { anchorNativeId }),
            // 清理 runtimeState 指定字段（白名单单源：shared ClearableRuntimeStateField）
            clearRuntimeStateFields: (sessionId: string, clearFields: ClearableRuntimeStateField[]) =>
                client.patch(`/api/sessions/${sessionId}/runtime-state`, { clearFields }),
            rename: (sessionId: string, name: string) => client.patch(`/api/sessions/${sessionId}`, { name }),
            // 置顶 / 取消置顶（置顶进「置顶」分组，从「工作区」「最近」过滤掉；取消反向）
            setPinned: (sessionId: string, pinned: boolean) =>
                client.patch(`/api/sessions/${sessionId}`, { pinned }),
            // 置顶会话分页（跨工作区/游离，「置顶」区数据源）
            pinnedSessions: (cursor?: number, limit?: number) =>
                client.get<WorkspaceSessionsResponse>('/api/sessions/pinned', {
                    params: {
                        ...(cursor !== undefined && { cursor }),
                        limit: limit ?? 20,
                    },
                }),
            // 归档会话分页（归档页数据源，归档时间倒序游标；触底加载）。
            // workspaceId 过滤下推（null = 未归入工作区，经 __none__ 哨兵）——过滤视图以全集分页
            archivedSessions: (opts?: { workspaceId?: string | null; cursor?: number; limit?: number }) =>
                client.get<ArchivedSessionsPage>('/api/sessions/archived', {
                    params: {
                        ...(opts?.workspaceId !== undefined && { workspaceId: encodeArchivedWorkspaceId(opts.workspaceId) }),
                        ...(opts?.cursor !== undefined && { cursor: opts.cursor }),
                        limit: opts?.limit ?? 50,
                    },
                }),
            // 归档范围批量删除（页级「全部删除」/ 组级删除全部）：范围按过滤条件声明
            // （workspaceId=null 表示未归入工作区，经 __none__ 哨兵传输），返回逐条结果
            deleteArchivedSessions: (workspaceId?: string | null) =>
                client.delete<ArchivedBatchResponse>('/api/sessions/archived', {
                    params: workspaceId === undefined ? {} : { workspaceId: encodeArchivedWorkspaceId(workspaceId) },
                }),
            // 归档范围批量取消归档（组级动作），同范围语义
            unarchiveArchivedSessions: (workspaceId?: string | null) =>
                client.post<{ results: ArchivedBatchItemResult[]; unarchived: number }>(
                    '/api/sessions/archived/unarchive',
                    null,
                    { params: workspaceId === undefined ? {} : { workspaceId: encodeArchivedWorkspaceId(workspaceId) } },
                ),
            // 归档 / 取消归档（票 04：归档 409 带 blockers——active 会话须先休眠）
            archive: (sessionId: string) => client.post(`/api/sessions/${sessionId}/archive`),
            unarchive: (sessionId: string) => client.post(`/api/sessions/${sessionId}/unarchive`),
            // 上传文件（二进制流式 + 进度 + 取消，替换 FormData→multipart）
            upload: (
                sessionId: string,
                file: File,
                opts?: { signal?: AbortSignal; onProgress?: (percent: number) => void },
            ) => client.post(`/api/sessions/${sessionId}/upload`, file, {
                headers: {
                    'Content-Type': 'application/octet-stream',
                    'X-Mobi-Filename': encodeURIComponent(file.name),
                },
                onUploadProgress: opts?.onProgress
                    ? (e) => opts.onProgress!(e.total ? Math.round((e.loaded / e.total) * 100) : 0)
                    : undefined,
                signal: opts?.signal,
            }),
            deleteUpload: (sessionId: string, path: string) =>
                client.post(`/api/sessions/${sessionId}/upload/delete`, { path }),
            // 同 path 原子替换已上传文件（画板重编辑等「编辑已有上传」场景）：
            // 全量 octet-stream，path 走 header，文件名/引用保持不变
            replaceUpload: (
                sessionId: string,
                path: string,
                file: Blob,
                opts?: { signal?: AbortSignal; onProgress?: (percent: number) => void },
            ) => client.post(`/api/sessions/${sessionId}/upload/replace`, file, {
                headers: {
                    'Content-Type': 'application/octet-stream',
                    'X-Mobi-Path': encodeURIComponent(path),
                },
                onUploadProgress: opts?.onProgress
                    ? (e) => opts.onProgress!(e.total ? Math.round((e.loaded / e.total) * 100) : 0)
                    : undefined,
                signal: opts?.signal,
            }),
            // SDK 元数据（commands, models, agents, account 等）
            metadata: (sessionId: string) => client.get(`/api/sessions/${sessionId}/metadata`),
            // 文件搜索和目录列表（@ 引用）
            searchFiles: (
                sessionId: string,
                query: string,
                type?: 'file' | 'directory',
                opts?: { signal?: AbortSignal },
            ) =>
                client.get<ListFilesResponse>(`/api/sessions/${sessionId}/search-files`, { params: { query, type }, signal: opts?.signal }),
            listDirectory: (sessionId: string, path: string, prefix?: string, opts?: { signal?: AbortSignal }) =>
                client.get<ListFilesResponse>(`/api/sessions/${sessionId}/list-directory`, { params: { path, prefix }, signal: opts?.signal }),
            // ── 审查 v2 六方法（DiffTarget 统一模型；machine 通道，会话休眠可查）──
            gitReviewOverview: (sessionId: string, opts?: { signal?: AbortSignal }) =>
                client.get<ReviewOverview | { success: false; error: string }>(`/api/sessions/${sessionId}/git-review/overview`, { signal: opts?.signal }),
            gitReviewFiles: (sessionId: string, target: DiffTarget) =>
                client.post<ReviewFilesResult | { success: false; error: string }>(`/api/sessions/${sessionId}/git-review/files`, target),
            gitReviewDiff: (sessionId: string, target: DiffTarget, path: string) =>
                client.post<ReviewPatchResult | { success: false; error: string }>(`/api/sessions/${sessionId}/git-review/diff`, { target, path }),
            gitReviewContents: (sessionId: string, target: DiffTarget, path: string) =>
                client.post<ReviewContentsResult | { success: false; error: string }>(`/api/sessions/${sessionId}/git-review/contents`, { target, path }),
            gitReviewCommits: (sessionId: string, cursor?: string) =>
                client.post<ReviewCommitsResult | { success: false; error: string }>(`/api/sessions/${sessionId}/git-review/commits`, { cursor }),
            gitReviewInit: (sessionId: string) =>
                client.post<ReviewActionResult | { success: false; error: string }>(`/api/sessions/${sessionId}/git-review/init`),
        },

        // Messages
        messages: {
            list: (sessionId: string, params?: { beforeSeq?: number; limit?: number }, opts?: { signal?: AbortSignal }) =>
                client.get<MessagesResponse>(`/api/sessions/${sessionId}/messages`, { params, signal: opts?.signal }),
            // content 三形态（string / 单 block / block 数组），daemon 端统一走 UserMessageContentSchema；
            // sentFrom = UI 回灌来源（shared UiMessageOrigin 单一来源，票 03/06），缺省由
            // daemon 归 'webapp'——开放字符串会让客户端可伪造 'cli'，破坏跨会话判定借道；
            // sourceBlock = 档③锚点（agent text block id，随消息落库 meta，票 04 原地更新回写定位）
            send: (sessionId: string, content: UserMessageContent, localId?: string, opts?: { sentFrom?: UiMessageOrigin; sourceBlock?: string; formState?: Record<string, unknown>; stateVar?: string }) =>
                client.post(`/api/sessions/${sessionId}/messages`, {
                    content,
                    ...(localId !== undefined ? { localId } : {}),
                    // undefined 字段 JSON 序列化时被丢弃，等价于「未传」
                    ...(opts ?? {}),
                }),
            sidechain: (sessionId: string, parentToolUseId: string, opts?: { signal?: AbortSignal }) =>
                client.get<{ messages: DecryptedMessage[] }>(`/api/sessions/${sessionId}/sidechain-messages`, {
                    params: { parentToolUseId },
                    signal: opts?.signal,
                }),
            // 取消排队消息（仍处于 lifecycle='queued' 的 user 消息）；已 push 则返回 'submitted'
            cancel: (sessionId: string, messageId: string) =>
                client.delete<{ status: 'cancelled' | 'submitted' }>(`/api/sessions/${sessionId}/messages/${messageId}`),
            // steer：把仍排队的消息提前提交给 Claude Code SDK input stream
            steer: (sessionId: string, messageId: string) =>
                client.post<{ status: 'steered' | 'submitted' }>(`/api/sessions/${sessionId}/messages/${messageId}/steer`),
        },

        // Files (via RPC)
        files: {
            list: (sessionId: string, path: string) =>
                client.get(`/api/sessions/${sessionId}/list-directory`, { params: { path } }),
            // read-file 为标准 HTTP 流式端点：返回原始二进制（非 base64 JSON），
            // headers 带 Content-Type/ETag/Content-Length/Accept-Ranges/Content-Disposition。
            // 用 arraybuffer 接收后包成 Blob，按 mime 在前端三分发（文本/图片/二进制）。
            // 304 协商命中时 axios 默认会 throw，这里放行让上层保持旧缓存。
            read: async (
                sessionId: string,
                path: string,
            ): Promise<{ blob: Blob; mime: string; etag?: string } | null> => {
                const res = await client.get(`/api/sessions/${sessionId}/read-file`, {
                    params: { path },
                    responseType: 'arraybuffer',
                    validateStatus: (s) => (s >= 200 && s < 300) || s === 304,
                })
                if (res.status === 304) return null
                const mime = (res.headers['content-type'] as string) ?? 'application/octet-stream'
                const etag = res.headers['etag'] as string | undefined
                const blob = new Blob([res.data as ArrayBuffer], { type: mime })
                return { blob, mime, etag }
            },
            // file-meta：轻量元数据（mime/size/etag/writable），不拉文件体，
            // 供「代码高亮 P1」等场景按 mime 决定渲染策略、按 etag 做条件请求；
            // writable = 是否在写边界（严格 cwd 子树）内，false 时 inspector 直接只读态
            meta: (sessionId: string, path: string) =>
                client.get<ReadFileMetaResponse>(
                    `/api/sessions/${sessionId}/file-meta`,
                    { params: { path } },
                ),
            // save-file：inspector 编辑保存（octet-stream；path/baseEtag 走 header）。
            // conflict → 409，CLI 业务错误（rpcError）经 daemon 包成 500；
            // 二者都放行（validateStatus），让 useSaveFile 按 data.success 分流，
            // mutationFn 永不抛错（符合其 error:never 类型签名），仅断网等网络异常才 reject。
            save: (
                sessionId: string,
                path: string,
                content: Uint8Array,
                baseEtag: string,
            ) => client.post(`/api/sessions/${sessionId}/save-file`, content, {
                headers: {
                    'Content-Type': 'application/octet-stream',
                    'X-Mobi-Path': encodeURIComponent(path),
                    'X-Mobi-Base-Etag': baseEtag,
                },
                validateStatus: (s) => (s >= 200 && s < 300) || s === 409 || s === 500,
            }),
        },

        // Permissions
        permissions: {
            // 批准请求体（T1 单源收口：mode/decision/updatedPermissions/answers 均用具名类型，
            // 不再内联声明半新半旧）
            approve: (
                sessionId: string,
                requestId: string,
                body?: {
                    mode?: PermissionMode
                    updatedPermissions?: PermissionUpdate[]
                    decision?: string
                    answers?: PermissionAnswers
                    /** AskUserQuestion skipped 标注（ask_user_question_unanswered_v1），按题面文本 key；类型单源 shared PermissionAnnotations */
                    annotations?: PermissionAnnotations
                },
            ) =>
                client.post(`/api/sessions/${sessionId}/permissions/${requestId}/approve`, body),
            deny: (sessionId: string, requestId: string, body?: { decision?: string; reason?: string }) =>
                client.post(`/api/sessions/${sessionId}/permissions/${requestId}/deny`, body),
        },

        // Events (SSE)
        events: {
            // cookie 链路：SSE 客户端 withCredentials 自动带 cookie，无需 query token
            subscribeUrl: (namespace: string) =>
                `${window.location.origin}/api/events?namespace=${namespace}`,
        },

        // Visibility
        visibility: {
            report: (subscriptionId: string, visibility: 'visible' | 'hidden') =>
                client.post('/api/visibility', { subscriptionId, visibility }),
        },
        snapshotDelta: {
            /** 打开会话/重连后主动补发流式中的全量基线（delta 协议：衔接此后的增量帧） */
            resync: (subscriptionId: string, sessionId: string) =>
                client.post<{ ok: boolean; synced: number }>('/api/snapshot-resync', { subscriptionId, sessionId }),
        },

        // Push notifications
        push: {
            getVapidKey: () => client.get<{ publicKey: string }>('/api/push/vapid-public-key'),
            subscribe: (subscription: PushSubscriptionJSON) =>
                client.post('/api/push/subscribe', subscription),
            getSubscriptionStatus: () => client.get<{ subscribed: boolean }>('/api/push/subscription'),
        },

        // Workspaces（工作区实体化，会话按工作区 / 「最近」组织）
        workspaces: {
            // 工作区列表
            list: () =>
                client.get<{ workspaces: Workspace[] }>('/api/workspaces', {
                }),
            get: (workspaceId: string) =>
                client.get<{ workspace: Workspace }>(`/api/workspaces/${workspaceId}`),
            create: (input: { name: string; folders: WorkspaceFolder[] }) =>
                client.post<{ workspace: Workspace }>('/api/workspaces', input),
            update: (workspaceId: string, patch: { name?: string; folders?: WorkspaceFolder[] }) =>
                client.patch<{ workspace: Workspace }>(`/api/workspaces/${workspaceId}`, patch),
            remove: (workspaceId: string) =>
                client.delete<{ success: boolean }>(`/api/workspaces/${workspaceId}`),
            // 工作区内会话分页（返回完整 Session）
            sessions: (workspaceId: string, cursor?: number, limit?: number) =>
                client.get<WorkspaceSessionsResponse>(`/api/workspaces/${workspaceId}/sessions`, {
                    params: {
                        ...(cursor !== undefined && { cursor }),
                        limit: limit ?? 20,
                    },
                }),
            // 未归入任何工作区的「最近」会话分页
            unboundSessions: (cursor?: number, limit?: number) =>
                client.get<WorkspaceSessionsResponse>('/api/workspaces/sessions/unbound', {
                    params: {
                        ...(cursor !== undefined && { cursor }),
                        limit: limit ?? 20,
                    },
                }),
            // 会话归入工作区 / 移出工作区（workspaceId=null 移出）。
            // PATCH /api/sessions/:id 为合并端点（name/workspaceId 共用），此处只发 workspaceId
            assignSession: (sessionId: string, workspaceId: string | null) =>
                client.patch(`/api/sessions/${sessionId}`, { workspaceId }),
        },

        // Skills（skill 管理页，skill-mgmt 票 02/03；CC 内置名单归票 06 独立端点）
        skills: {
            // skill 列表（global=个人+synced+插件携带；workspaceId=该项目目录下 project skill）
            list: (workspaceId: string) =>
                client.get<SkillListResponse>('/api/skills', {
                    params: { workspaceId },
                }),
            // 启停：写归属层 skillOverrides；响应带回刷新后的行（遮蔽态即时可见）
            setVisibility: (name: string, enabled: boolean, workspaceId: string) =>
                client.patch<{ skill: SkillInfo }>(`/api/skills/${encodeURIComponent(name)}/visibility`, {
                    enabled,
                    workspaceId,
                }),
            // 删除：tracked 分派 skills CLI（失败 502 透传 CLI 输出），untracked 直删目录
            remove: (name: string, workspaceId: string) =>
                client.delete<{ ok: boolean }>(`/api/skills/${encodeURIComponent(name)}`, {
                    params: { workspaceId },
                }),
            // 两步式安装第一步：repo 内可选清单 × 已装判定（复选框数据源；失败 502 透传）
            available: (source: string, workspaceId: string) =>
                client.get<SkillAvailableResponse>('/api/skills/available', {
                    params: { source, workspaceId },
                }),
            // 生态搜索（= skills CLI 的 find）：关键词直搜 skills.sh 注册表，免知 repo
            find: (query: string) =>
                client.get<SkillRegistrySearchResponse>('/api/skills/find', {
                    params: { q: query },
                }),
            // 两步式安装第二步：skills = 勾选清单（缺省全装）；部分成功 200 带 failed 数组
            install: (source: string, scope: string, skills?: string[]) =>
                client.post<{ ok: boolean; installed: string[]; failed: Array<{ skill: string; error: string }> }>('/api/skills/install', { source, scope, skills }),
            // 更新（tracked 限定）：包装 skills update
            update: (name: string, workspaceId: string) =>
                client.post<{ ok: boolean }>(`/api/skills/${encodeURIComponent(name)}/update`, { workspaceId }),
            // 检测更新（三态）：上游 tree sha vs lock hash；unknown = 探测失败（UI 落「无法检测」）
            checkUpdate: (name: string, workspaceId: string) =>
                client.post<SkillUpdateCheckResponse>(`/api/skills/${encodeURIComponent(name)}/check-update`, { workspaceId }),
            // 详情：行数据 + SKILL.md 正文 + frontmatter 扩展元数据（点击行按需请求）
            detail: (name: string, workspaceId: string) =>
                client.get<SkillDetailResponse>('/api/skills/detail', {
                    params: { name, workspaceId },
                }),
            // 有技能的 workspaceId 集合（tabs 空项目隐藏的数据源；与列表同口径同名遮蔽判定）
            occupancy: () => client.get<{ workspaceIds: string[] }>('/api/skills/occupancy'),
            // CC 内置名单（daemon 自采 + 版本化缓存；首访可能秒级采集等待）
            bundled: () => client.get<BundledSkillsResponse>('/api/skills/bundled'),
        },

        // 插件安装与定义：同一视角由 Skills、MCP、Plugins 共用，不触发拨测。
        plugins: {
            list: (workspaceId: string, signal?: AbortSignal) =>
                client.get<PluginInventoryResponse>('/api/plugins', { params: { workspaceId }, signal }),
            compatibility: (instanceId: string, workspaceId?: string, signal?: AbortSignal) =>
                client.get<PluginCompatibilityResponse>('/api/plugins/compatibility', {
                    params: workspaceId === undefined ? { instanceId } : { instanceId, workspaceId },
                    signal,
                }),
            skillDetail: (workspaceId: string, instanceId: string, definitionKey: string, signal?: AbortSignal) =>
                client.get<PluginSkillDetailResponse>('/api/plugins/skill-detail', { params: { workspaceId, instanceId, definitionKey }, signal }),
        },

        // MCP 管理页（mcp-mgmt 票 01 读面 / 票 02 拨测状态 / 票 04 写面接线）
        mcp: {
            // 配置清单（global=个人视角 + 系统名单尾部恒量追加；workspaceId=该项目
            // project + local + user 合并，同名按 local > project > user 取生效定义）
            servers: (workspaceId: string) =>
                client.get<McpServerListResponse>('/api/mcp/servers', {
                    params: { workspaceId },
                }),
            // 检查连接（daemon 裁决缓存；Web 仅在 pending 期轮询）。
            // refresh=1 可绕过终态保鲜期，但不会重启同配置的进行中轮次。
            status: (workspaceId: string, opts?: { refresh?: boolean }) =>
                client.get<McpStatusResponse>('/api/mcp/status', {
                    params: { workspaceId, ...(opts?.refresh && { refresh: '1' }) },
                }),
            // 写面（票 04/05）：成功带写后重扫清单、失败只带 error（2026-11-23 失败瘦身：
            // 失败清单此前无消费方——web 侧失败时失效 mcpRoot 缓存重拉，见 useMcp.onWriteFailure）；
            // 校验拦截 400 / CLI 失败 502，业务错误文案在 response.data.error
            create: (request: McpServerCreateRequest) =>
                client.post<McpServerWriteResponse>('/api/mcp/servers', request),
            remove: (name: string, request: McpServerRemoveRequest) =>
                client.post<McpServerWriteResponse>(`/api/mcp/servers/${encodeURIComponent(name)}/remove`, request),
            edit: (name: string, request: McpServerEditRequest) =>
                client.post<McpServerWriteResponse>(`/api/mcp/servers/${encodeURIComponent(name)}/edit`, request),
            authenticate: (name: string, workspaceId?: string, signal?: AbortSignal) =>
                client.post<McpAuthenticateResponse>(`/api/mcp/servers/${encodeURIComponent(name)}/authenticate`, { workspaceId }, { signal, timeout: 35_000 }),
            oauthFlowStatus: (flowId: string, signal?: AbortSignal) =>
                client.get<McpOAuthFlowStatus>(`/api/mcp/oauth/flows/${encodeURIComponent(flowId)}`, { signal }),
            cancelOAuthFlow: (flowId: string) =>
                client.delete<{ ok: true }>(`/api/mcp/oauth/flows/${encodeURIComponent(flowId)}`, { timeout: 5_000 }),
            clearAuth: (name: string) =>
                client.post<{ ok: true }>(`/api/mcp/servers/${encodeURIComponent(name)}/clear-auth`, {}),
            loginStart: (name: string, workspaceId?: string, signal?: AbortSignal) =>
                client.post<McpLoginStartResponse>(`/api/mcp/servers/${encodeURIComponent(name)}/login`, { workspaceId }, { signal, timeout: 35_000 }),
            loginPasteback: (name: string, request: McpLoginPastebackRequest, signal?: AbortSignal) =>
                client.post<{ ok: true }>(`/api/mcp/servers/${encodeURIComponent(name)}/login/pasteback`, request, { signal, timeout: 65_000 }),
        },

        // Host / daemon（单机：daemon 即宿主；机器列表这一层随 machine 概念移除退场）
        daemon: {
            status: () => client.get<DaemonStatus>('/api/daemon/status'),
        },

        // 宿主文件域（单机：/api/files/*，原 /api/machines/:id/* 去 machineId 重组；
        // 与上方 session 通道 files 组区分）
        hostFiles: {
            pathsExist: (paths: string[]) =>
                client.post<{ exists: Record<string, boolean> }>('/api/files/paths-exists', { paths }),
            listDirectory: (path: string, opts?: { signal?: AbortSignal }) =>
                client.get<ListDirectoryResponse>('/api/files/list-directory', { params: { path }, signal: opts?.signal }),
            searchFiles: (cwd: string, query: string, opts?: { signal?: AbortSignal }) =>
                client.get<ListFilesResponse>('/api/files/search-files', { params: { cwd, query }, signal: opts?.signal }),
            // 目录列表（@ 引用展开子目录）
            listSessionDirectory: (cwd: string, path: string, prefix?: string, opts?: { signal?: AbortSignal }) =>
                client.get<ListFilesResponse>('/api/files/list-session-directory', { params: { cwd, path, prefix }, signal: opts?.signal }),
            // 文件上传（二进制流式 + 进度 + 取消，cwd 走 header，替换 FormData→multipart）
            upload: (
                cwd: string,
                file: File,
                opts?: { signal?: AbortSignal; onProgress?: (percent: number) => void },
            ) => client.post('/api/files/upload', file, {
                headers: {
                    'Content-Type': 'application/octet-stream',
                    'X-Mobi-Filename': encodeURIComponent(file.name),
                    'X-Mobi-Cwd': encodeURIComponent(cwd),
                },
                onUploadProgress: opts?.onProgress
                    ? (e) => opts.onProgress!(e.total ? Math.round((e.loaded / e.total) * 100) : 0)
                    : undefined,
                signal: opts?.signal,
            }),
            // 文件上传删除
            deleteUpload: (cwd: string, path: string) =>
                client.post('/api/files/upload/delete', { cwd, path }),
            // 同 path 原子替换已上传文件（对称 session 通道）
            replaceUpload: (
                cwd: string,
                path: string,
                file: Blob,
                opts?: { signal?: AbortSignal; onProgress?: (percent: number) => void },
            ) => client.post('/api/files/upload/replace', file, {
                headers: {
                    'Content-Type': 'application/octet-stream',
                    'X-Mobi-Cwd': encodeURIComponent(cwd),
                    'X-Mobi-Path': encodeURIComponent(path),
                },
                onUploadProgress: opts?.onProgress
                    ? (e) => opts.onProgress!(e.total ? Math.round((e.loaded / e.total) * 100) : 0)
                    : undefined,
                signal: opts?.signal,
            }),
        },

        // SDK 元数据域（/api/sdk/*；会话内 SWR 缓存语义在 sessions.metadata）
        sdk: {
            // 新建会话页选目录后、会话行尚未存在时的元数据通道（slash 命令等）
            hostMetadata: (cwd: string, opts?: { signal?: AbortSignal }) =>
                client.get('/api/sdk/host-metadata', { params: { cwd }, signal: opts?.signal }),
        },

        // 长期记忆设置（daemon 本地 settings.daemon.json；apiToken 脱敏回显只回 set 标记）
        memory: {
            get: () => client.get<{ settings: RedactedMemorySettings } | { error: string }>('/api/memory'),
            // apiToken 在场性协议：不在场 = 保持旧值；空串 = 清除；非空 = 覆盖
            set: (submission: MemorySettingsSubmission) =>
                client.post<{ settings: RedactedMemorySettings } | { error: string }>('/api/memory', submission),
            // 健康检查（草稿 endpoint/token，token 缺省 daemon 用已存值兜底）
            check: (input: { endpoint: string; apiToken?: string }) =>
                client.post<MemoryEndpointCheckResult | { error: string }>('/api/memory/check', input),
        },

        // 会话遥测设置（OpenTelemetry；daemon 本地 settings.daemon.json；headers 脱敏回显只回 set 标记）
        telemetry: {
            get: () => client.get<{ settings: RedactedTelemetrySettings } | { error: string }>('/api/telemetry'),
            // headers 在场性协议：不在场 = 保持旧值；空对象 = 清除；非空 = 覆盖
            set: (submission: TelemetrySettingsSubmission) =>
                client.post<{ settings: RedactedTelemetrySettings } | { error: string }>('/api/telemetry', submission),
        },

        // 地图设置（daemon 本地 settings.daemon.json；JS key/安全密钥回显，服务端 key 只回 set 标记）
        map: {
            get: () => client.get<{ settings: MapSettingsView } | { error: string }>('/api/map'),
            set: (submission: MapSettingsSubmission) =>
                client.post<{ settings: MapSettingsView } | { error: string }>('/api/map', submission),
        },

        // Web 工具配置（daemon 纯透传 executor RPC；凭据脱敏回显，executor 未就绪 502 reject）
        webTools: {
            get: () =>
                client.get<{ config: RedactedWebToolsConfig } | { error: string }>('/api/web-tools'),
            // set：提交方向在场性类型（凭据键不在场=保持、null=清除、空串=旧客户端保持）
            set: (config: WebToolsConfigSubmission) =>
                client.post<{ success: true } | { success: false; error: string }>(
                    '/api/web-tools',
                    { config },
                ),
            // 验证连接：一次轻量真实搜索；草稿凭据优先于已存值，不落盘
            verify: (providerId: WebToolProviderId, credentials?: Record<string, string>) =>
                client.post<{ success: true; latencyMs: number } | { success: false; error: string }>(
                    '/api/web-tools/verify',
                    { providerId, credentials },
                ),
        },

    }
}

export type MobiApi = ReturnType<typeof createMobiApi>

/** rewind dry-run 响应体（POST /api/sessions/:id/rewind/dry-run）。UI 侧消费方统一从
 *  本文件取此类型（RewindConfirmView 只再导出）——响应形状单一事实源，防双源漂移 */
export type RewindDryRunResult = {
    canRewind: boolean
    canRestoreFiles: boolean
    reason?: string
    droppedTurns?: number
}

/**
 * React Hook: 获取缓存的 Mobi API 实例
 * cookie 链路下不再依赖 token，实例全局单例即可
 */
export function useMobiApi(): MobiApi {
    return useMemo(() => createMobiApi(), [])
}
