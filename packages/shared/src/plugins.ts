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
import { MCP_SERVER_SCOPES, MCP_TRANSPORTS } from './mcp'
import { SkillDetailResponseSchema } from './skills'

/** 只读设置视角，不是工作区 ID，也不是配置写入目标。 */
export const PLUGIN_SCOPE_SYSTEM = 'system'

export const PluginListResponseSchema = z.object({
    /** 部分来源不可读取或无法裁决；只报告标记，不传路径或文件内容。 */
    incomplete: z.literal(true).optional(),
    instances: z.array(z.object({
        instanceId: z.string(),
        /** 同视角下已确认读取同一份定义的安装；只用于合并展示，不用于详情或运行观测。 */
        displayGroupId: z.string().optional(),
        pluginId: z.string(),
        source: z.enum(['marketplace', 'skills-dir', 'bundled']),
        scope: z.enum(MCP_SERVER_SCOPES),
        displayName: z.string(),
        manifestName: z.string().nullable(),
        version: z.string().nullable(),
        enabledIntent: z.object({ state: z.enum(['enabled', 'disabled', 'unknown']) }),
        skills: z.array(z.object({
            definitionKey: z.string(),
            name: z.string(),
            description: z.string().optional(),
            invocationName: z.string().nullable(),
        })),
        mcpServers: z.array(z.object({
            definitionKey: z.string(),
            name: z.string(),
            runtimeName: z.string().nullable(),
            transport: z.enum(MCP_TRANSPORTS),
        })),
        gaps: z.array(z.object({
            area: z.enum(['root', 'manifest', 'skills', 'mcp']),
            reason: z.string(),
        })),
        /** 有条件挂载的系统插件只报告默认环境下的启用意图。 */
        activation: z.literal('memory-hindsight').optional(),
    })),
})
export type PluginListResponse = z.infer<typeof PluginListResponseSchema>
export type PluginListInstance = PluginListResponse['instances'][number]

/** 只报告已确认的不加载原因；null 表示没有可归因的诊断，不代表兼容。 */
export const PluginCompatibilityResponseSchema = z.object({
    incompatibility: z.object({ requiredRange: z.string(), currentVersion: z.string() }).nullable(),
})
export type PluginCompatibilityResponse = z.infer<typeof PluginCompatibilityResponseSchema>

/** 插件详情无独立 Skill 行数据或写能力，只有按需读取的正文和元数据。 */
export const PluginSkillDetailResponseSchema = SkillDetailResponseSchema.pick({ body: true, meta: true })
export type PluginSkillDetailResponse = z.infer<typeof PluginSkillDetailResponseSchema>
