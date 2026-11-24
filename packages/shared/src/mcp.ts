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
 * MCP 管理页协议（mcp-mgmt 票 01 读面 + 票 04 写面）：GET /api/mcp/servers 的行与
 * 响应形状、写面（add / remove / edit）请求与响应形状的单源。
 *
 * 领域术语见 .scratch/mcp-mgmt/spec.md 术语表——scope 三档（user / project+local /
 * system）与批准态（.mcp.json 准入）是两个概念；启停态（disabledMcpServers）不在此
 * 协议内，归后续批次。
 */
import { z } from 'zod'
import { MOBI_APPS_SERVER_NAME, MOBI_CORE_SERVER_NAME } from './socket'

/** 行的 scope：user / project / local 为 CC 三层配置来源；system = mobi 注入的动态层 */
export const MCP_SERVER_SCOPES = ['user', 'project', 'local', 'system'] as const
export type McpServerScope = (typeof MCP_SERVER_SCOPES)[number]

/** 传输类型：CC 四形态 + sdk（mobi 进程内注入的 createSdkMcpServer，无独立传输） */
export const MCP_TRANSPORTS = ['stdio', 'http', 'sse', 'ws', 'sdk'] as const
export type McpTransport = (typeof MCP_TRANSPORTS)[number]

/** 批准态（.mcp.json server 的准入状态）；null = 不适用（非 project scope 行） */
export const MCP_APPROVAL_STATES = ['approved', 'rejected', 'pending'] as const
export type McpApprovalState = (typeof MCP_APPROVAL_STATES)[number]

/**
 * scope 哨兵（wire 协议单源）：workspaceId 参数取此值表示全局（user 级）视角。
 * 同构先例：SKILL_SCOPE_GLOBAL / ARCHIVED_WORKSPACE_NONE。
 */
export const MCP_SCOPE_GLOBAL = 'global'

/**
 * 系统名单（mobi 注入的 dynamic 层，静态只读）：标注「系统」不参与扫描，
 * daemon 在每个清单响应尾部恒量追加。名字引用 socket.ts 的单源常量
 * （session 侧 buildSessionMcpServers 实际注入的同一对名字），防止两边漂移。
 */
export const MOBI_SYSTEM_MCP_SERVERS: ReadonlyArray<{ name: string; description: string }> = [
    { name: MOBI_CORE_SERVER_NAME, description: 'Mobi 注入的会话核心工具（改标题 / 网页搜索抓取 / OpenUI 组件目录）' },
    { name: MOBI_APPS_SERVER_NAME, description: 'Mobi 应用工具（跨会话列表 / 创建 / 发消息 / 跳转打开）' },
]

/** 管理页列表行（GET /api/mcp/servers） */
export const McpServerInfoSchema = z.object({
    /** server 名（CC 配置键原样） */
    name: z.string(),
    /** 生效定义所在 scope（同名按 local > project > user 取胜者；系统行恒 system） */
    scope: z.enum(MCP_SERVER_SCOPES),
    /** 传输类型（config 推断；系统行恒 sdk） */
    transport: z.enum(MCP_TRANSPORTS),
    /** 普通 MCP 生效配置原样（不展开变量）；系统与插件行不下发配置原文。 */
    config: z.record(z.string(), z.unknown()),
    /**
     * 批准态（仅 project scope 行有值；user/local 生效行无需批准，system 行不适用）。
     * 归并语义（2026-11-19 CLI 沙箱实锤）：任一层 disabledMcpjsonServers 提及即 rejected
     * （跨层禁用压启用双向成立）；否则任一层 enabledMcpjsonServers 提及即 approved；
     * 均未提及 = pending
     */
    approval: z.enum(MCP_APPROVAL_STATES).nullable(),
    /** 除生效层外还有哪些 scope 也定义了此名（同名冲突徽标，优先级序 local > project > user） */
    conflictScopes: z.array(z.enum(MCP_SERVER_SCOPES)),
    /** 一句话职责（现仅系统行携带；扫描行 undefined 不下发该键） */
    description: z.string().optional(),
    /** 插件来源独立于安装归属；name 仍为 Claude Code 运行时全名。 */
    plugin: z.object({
        id: z.string(),
        instanceId: z.string(),
        definitionKey: z.string(),
        displayName: z.string(),
        serverName: z.string(),
        /** null 表示无法确认启用意图，不等同于停用。 */
        enabled: z.boolean().nullable(),
    }).optional(),
})

export type McpServerInfo = z.infer<typeof McpServerInfoSchema>

export const McpServerListResponseSchema = z.object({
    servers: z.array(McpServerInfoSchema),
    /** 已跳过的不可读配置文件；缺省的配置文件不计入。 */
    unreadableFiles: z.array(z.string()).optional(),
    /** 有声明无法从本地 JSON 清单读取的已安装插件。 */
    incompletePlugins: z.array(z.string()).optional(),
})

export type McpServerListResponse = z.infer<typeof McpServerListResponseSchema>

// ── 写面协议（mcp-mgmt 票 04：daemon 包装 claude mcp CLI 的 add / add-json / remove） ──

/**
 * 写面 scope：user（全局，`--scope user`）/ local（workspace 本地，cwd 语义）。
 * project 档不在写面——`.mcp.json` 是 repo 文件，mobi 不直写（spec 决策 1）。
 */
export const MCP_WRITE_SCOPES = ['user', 'local'] as const
export type McpWriteScope = (typeof MCP_WRITE_SCOPES)[number]

/**
 * 表单路径配置（新增/编辑的 mode=form 分支）：三形态各字段必填约束在 schema 层钉死
 * （stdio 必须有 command；http/sse 必须有 url，type 即 transport 判别值——对齐 CLI 实测）。
 * `${VAR}` 引用原样透传，不在 schema 层展开（对齐 CLI 防泄露语义）。
 */
export const McpServerFormConfigSchema = z.discriminatedUnion('transport', [
    z.object({
        transport: z.literal('stdio'),
        command: z.string().min(1),
        args: z.array(z.string()).optional(),
        env: z.record(z.string(), z.string()).optional(),
    }),
    z.object({
        transport: z.literal('http'),
        url: z.string().min(1),
        headers: z.record(z.string(), z.string()).optional(),
    }),
    z.object({
        transport: z.literal('sse'),
        url: z.string().min(1),
        headers: z.record(z.string(), z.string()).optional(),
    }),
])

export type McpServerFormConfig = z.infer<typeof McpServerFormConfigSchema>

/** 写面请求公共段（scope + local 落盘所需的 workspaceId） */
const McpServerWriteBaseSchema = z.object({
    scope: z.enum(MCP_WRITE_SCOPES),
    /** local scope 必带：daemon 解析成 workspace 主目录作为 CLI 执行 cwd；user scope 忽略 */
    workspaceId: z.string().optional(),
})

/**
 * server 名合法性单源（与 CLI 实测对齐）：仅 `[A-Za-z0-9_-]`。
 * zod schema 只钉 min(1)——精确错误文案（含保留名提示）由 daemon 侧 validateMcpServerName
 * 给出，web 表单（票 05）内联校验复用同一函数，两端文案一致。
 */
const MCP_SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]+$/

/**
 * 保留名黑名单（2026-11-19 CLI 2.1.289 实测：add 直接拒绝，stderr
 * `Cannot add MCP server "<name>": this name is reserved.`——CC 自带 server 占位名）。
 */
export const MCP_RESERVED_SERVER_NAMES: readonly string[] = [
    'workspace',
    'computer-use',
    'claude-in-chrome',
    'Claude Preview',
    'Claude Browser',
]

/**
 * server 名合法性分类单源（charset + 保留名）：'ok' 合法；其余两档由各域映射自己的
 * 呈现文案——daemon 400 走 CLI 同文（validateMcpServerName），web 表单走 i18n key。
 * 分类归此一处，文案各域自持（双语义混装一张错误表 = 接口含混）。
 */
export type McpServerNameClass = 'ok' | 'bad-charset' | 'reserved'

export function classifyMcpServerName(name: string): McpServerNameClass {
    if (!MCP_SERVER_NAME_PATTERN.test(name)) return 'bad-charset'
    if (MCP_RESERVED_SERVER_NAMES.includes(name)) return 'reserved'
    return 'ok'
}

/**
 * 写面名称校验（daemon 400 文案，create / edit re-add 同用）：返回 null = 合法；
 * 非空字符串 = 面向用户的错误文案（与 CLI stderr 文本同源）。web 表单呈现不用此函数
 * （用 classifyMcpServerName 映射 i18n key）——文案一致性由 locale parity 锁定。
 */
export function validateMcpServerName(name: string): string | null {
    const cls = classifyMcpServerName(name)
    if (cls === 'bad-charset') {
        return `Invalid name ${name}. Names can only contain letters, numbers, hyphens, and underscores.`
    }
    if (cls === 'reserved') {
        return `Cannot add MCP server "${name}": this name is reserved.`
    }
    return null
}

/**
 * 新增请求（POST /api/mcp/servers）。mode=form 走 `claude mcp add`（stdio/http/sse 表单）；
 * mode=json 走 `claude mcp add-json`（ws / oauth 对象 / 预注册凭据等复杂配置），json 即
 * server 配置对象原样（形状校验由 CLI 的 zod 继承，daemon 不复制第二份）。
 */
export const McpServerCreateRequestSchema = z.discriminatedUnion('mode', [
    McpServerWriteBaseSchema.extend({
        mode: z.literal('form'),
        name: z.string().min(1),
        form: McpServerFormConfigSchema,
    }),
    McpServerWriteBaseSchema.extend({
        mode: z.literal('json'),
        name: z.string().min(1),
        json: z.record(z.string(), z.unknown()),
    }),
])

export type McpServerCreateRequest = z.infer<typeof McpServerCreateRequestSchema>

/**
 * 编辑请求（POST /api/mcp/servers/<name>/edit）：与新增同形但名字取 URL 路径段。
 * 编辑 = remove + re-add（CC 官方语义，会清除该 server 已保存的 OAuth 授权）。
 */
const McpServerEditBaseSchema = McpServerWriteBaseSchema.extend({
    /** 打开编辑时读到的旧定义；新版客户端传入，拒绝覆盖已被修改的定义。 */
    expectedConfig: z.record(z.string(), z.unknown()).optional(),
})

export const McpServerEditRequestSchema = z.discriminatedUnion('mode', [
    McpServerEditBaseSchema.extend({ mode: z.literal('form'), form: McpServerFormConfigSchema }),
    McpServerEditBaseSchema.extend({ mode: z.literal('json'), json: z.record(z.string(), z.unknown()) }),
])

export type McpServerEditRequest = z.infer<typeof McpServerEditRequestSchema>

/** 删除请求（POST /api/mcp/servers/<name>/remove）：只需 scope 定位从哪层移除 */
export const McpServerRemoveRequestSchema = McpServerWriteBaseSchema

export type McpServerRemoveRequest = z.infer<typeof McpServerRemoveRequestSchema>

/**
 * 写面目标投影（web 写入口 scope/视角策略单源）：目标行（或 'new' = 新建）→ 这次写
 * 操作落哪个 scope、携带哪个 workspaceId、写后缓存直写哪个视角。镜像 daemon 侧
 * locateWriteTarget 的定位规则（user scope = 全局无 cwd；local = 所在 workspace）。
 * 现行 web 写入口只在个人 tab（恒 user）——项目 tab local 写入口归后续票，届时只改
 * 本函数（各入口的字面量已全部收口于此）。
 */
export function mcpWriteTarget(
    server: Pick<McpServerInfo, 'scope'> | 'new',
    viewId: string,
): { scope: McpWriteScope; workspaceId?: string; cacheViewId: string } {
    if (server !== 'new' && server.scope === 'local') {
        return { scope: 'local', workspaceId: viewId, cacheViewId: viewId }
    }
    return { scope: 'user', cacheViewId: MCP_SCOPE_GLOBAL }
}

/** 编辑失败后的定义状态；描述配置而非 OAuth 凭据。missing 才能提供「新增旧定义」入口。 */
export const McpEditRecoverySchema = z.enum(['restored', 'missing', 'conflict', 'unknown'])
export type McpEditRecovery = z.infer<typeof McpEditRecoverySchema>

/** 写面成功带清单；失败带错误和可选的编辑恢复状态。 */
export const McpServerWriteResponseSchema = z.object({
    /** 写后重扫清单（仅成功响应携带） */
    servers: z.array(McpServerInfoSchema).optional(),
    /** 仅失败时出现 */
    error: z.string().optional(),
    editRecovery: McpEditRecoverySchema.optional(),
})

export type McpServerWriteResponse = z.infer<typeof McpServerWriteResponseSchema>
