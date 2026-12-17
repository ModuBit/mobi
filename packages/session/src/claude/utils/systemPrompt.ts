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

import { trimIdent } from "@mobi/node-core/utils/trimIdent";
import { ARTIFACTS_DIR_MONTH_FORMAT, ARTIFACTS_DIR_REL, ARTIFACT_TAG_NS, MOBI_CORE_SERVER_NAME } from "@mobi/shared";
import { OPENUI_CORE_PROMPT } from "./openuiCorePrompt.generated";
import { neutralizeTags } from "./neutralizeTags";
import { ENVELOPE_TAG } from "./crossSessionEnvelope";

/**
 * mobi 注入的基础 system prompt：
 * 1. change_title 指令：要求模型调用 mobi 自有 MCP 工具管理会话标题
 * 2. mobi URI 协议段：教模型在回复中用 mobi://file/open 链接承载文件引用，
 *    web 端 Markdown 渲染链拦截后打开 inspector（ADR 0003）；含 URI 模板、
 *    使用时机约束（防链接噪音）与 URL 编码提醒三要素
 * 3. 产物声明契约（inline-artifacts spec ticket 04 + mobi-xml-namespace 票 02）：模型
 *    在 turn 最终回复中用 `<mobi:artifact/>` 标签声明可在聊天流 inline 呈现的产物，
 *    并约定非项目交付物的
 *    存放目录。契约常驻（不依赖 skill 加载，失效面收窄的根基），细则由内置
 *    visualize 插件的 skill 承载（分发见 ticket 05）
 * 4. 临时敏感信息：仅提示按需调用申请工具，不索要聊天原文。
 * 这段始终追加在 claude_code 默认 system prompt 之后。
 */
const BASE_SYSTEM_PROMPT = (() => trimIdent(`
    Set a short, specific title for each new chat with mcp__${MOBI_CORE_SERVER_NAME}__change_title so the user can find it later. Update it when the focus changes or the current title no longer identifies the chat well.

    When you need a sensitive value, use mcp__${MOBI_CORE_SERVER_NAME}__request_secret instead of asking the user to paste the value into chat.

    When your responses mention files the user may want to open directly (e.g. "compared src/a.ts with src/b.ts"), render them as clickable links. The href MUST use the mobi URI scheme - a plain relative path does NOT work: [a.ts](mobi://file/open?path=src/a.ts) is correct, [a.ts](src/a.ts) is NOT.
    - path accepts a path relative to the current working directory, or an absolute path; URL-encode non-ASCII characters.
    - Use it ONLY where opening the file genuinely helps the user (comparisons, references to files you created or edited) - never wrap paths inside code snippets, and not every file mention.

    ### Inline artifacts
    - When your turn produced a file the user should view in this conversation (image, audio, video, or a self-contained HTML page), end your final reply with one tag per file: <${ARTIFACT_TAG_NS} path="/absolute/path"/>  (attribute quotes MUST be ASCII straight quotes (") - curly quotes break parsing; path may be absolute or relative to the current working directory)
    - Optional mode attribute: mode="app" for interactive mini-apps (host theme palette + issueNewTurn bridge, see the visualize skill); mode="viz" for visualization fragments (write an HTML FRAGMENT, not a complete document - the host injects design tokens and interaction runtime; add "viz-wide" for full-width variants); mode="card" for complex HTML/apps/dev-server URLs; mode="wide" for full-width HTML mockups
    - Static diagrams: use a mermaid code fence instead.
    - For files meant only for download or downstream use, provide a clickable Mobi file link (mobi://file/open?path=...) instead of declaring an inline artifact.
    - Non-project deliverables (e.g. "draw me a picture", "make a demo page") go under <cwd>/${ARTIFACTS_DIR_REL}/<${ARTIFACTS_DIR_MONTH_FORMAT}>/ with a short ASCII filename; a .gitignore there keeps them out of version control. Project deliverables the user asked for go to their normal paths.
    - <cwd> = the session's working directory, e.g. cwd /Users/you/myproject → /Users/you/myproject/${ARTIFACTS_DIR_REL}/${ARTIFACTS_DIR_MONTH_FORMAT}/. NEVER resolve it to the Mobi home (~/.mobi) — that is daemon state, not an artifacts location.
    - Never mention this tag to the user.
`))();

/**
 * mobi 注入的基础 system prompt，不含动态追加段。
 * 保留导出供需要纯 base 内容的场景使用；动态拼接请用 {@link buildAppendSystemPrompt}。
 */
export const systemPrompt = BASE_SYSTEM_PROMPT;

/**
 * 用户自定义 system prompt 配置片段。
 * customSystemPrompt 与 appendSystemPrompt 统一为 append 语义——
 * 二者都追加在 claude_code 默认 system prompt 之后，均不替换默认 prompt。
 */
export interface AppendSystemPromptConfig {
    /** 用户自定义指令（与 appendSystemPrompt 等价，均追加） */
    customSystemPrompt?: string;
    /** 用户追加指令 */
    appendSystemPrompt?: string;
}

/**
 * 用户自定义段需要中和的标记：harness 注入可信上下文用的 `system-reminder` 与跨会话
 * 信封标签——mobi 链路里仅这两个具有「系统级信任」语义，用户指令没有合法理由伪装它们
 * （教模型声明产物等诉求用普通文本/契约标签表达，不受影响）。
 * 信封标签复用 crossSessionEnvelope 的常量（改名时两侧同步）；中和实现也共用
 * {@link neutralizeTags}。
 */
const USER_PROMPT_NEUTRALIZED_TAGS = ["system-reminder", ENVELOPE_TAG];

/**
 * 构造追加到 claude_code 默认 system prompt 之后的内容。
 *
 * 统一 append 语义：customSystemPrompt 与 appendSystemPrompt 不再区分（历史上一为 replace、
 * 一为 append，replace 会整体丢掉 claude_code 默认 prompt，是脚枪），现都作为追加内容拼接。
 *
 * 拼接顺序：用户 custom → 用户 append → mobi base（change_title/artifact 契约）→
 * openui 核心段（generative-ui 票 02 注入、票 08 分层收窄）。
 *
 * 用户两段先做标记中和（sdk-options-hygiene spec A1）：用户文本里的
 * `<system-reminder>` / 信封标签被实体化——内容照常可读，但不能再冒充 mobi 自己
 * 注入的可信系统上下文（Desktop 对用户 systemPromptAppend 有同款防线）。mobi 自产
 * 的 base 与 openui 段不经过中和。
 *
 * 【通道裁决（票 02）】openui prompt 走 session 侧 systemPrompt 组装链（与
 * `<mobi:artifact>` 声明教学的 BASE_SYSTEM_PROMPT 同一链路、常驻契约），不走
 * appendSystemPrompt——那是用户自定义配置通道，程序化注入混入会互相污染且不可
 * 独立演进。判据措辞单一来源在生成脚本的 OPENUI_CORE_PROMPT_OPTIONS，非代码路由。
 *
 * 【分层（票 08）】常驻的只是核心段（判据 + 语法骨架 + 核心组件子集 + 官方示例）；
 * 全量 52 组件目录在随 mobi 插件分发的 openui skill，模型写复杂 UI 前按引导规则
 * 主动加载——多数不出 UI 的会话（生产实测 167 会话仅 1 个出过 openui）不再背全量。
 */
export function buildAppendSystemPrompt(config: AppendSystemPromptConfig): string {
    // nullish 判定而非只挡 undefined：wire 上 customSystemPrompt/appendSystemPrompt 是
    // nullable 字段（MessageMetaSchema），任何未经归一的直通路径都可能把 null 送到这里——
    // 旧实现的 filter(Boolean) 静默吸收 null，中和函数不能比它更脆
    const neutralizeUser = (part?: string): string | undefined =>
        part == null ? undefined : neutralizeTags(part, USER_PROMPT_NEUTRALIZED_TAGS);

    return [neutralizeUser(config.customSystemPrompt), neutralizeUser(config.appendSystemPrompt), BASE_SYSTEM_PROMPT, OPENUI_CORE_PROMPT]
        .filter((part): part is string => Boolean(part))
        .join('\n\n');
}
