---
name: upgrade-deps
description: 全面升级项目依赖到最新版本。当用户提到"升级依赖"、"升级包"、"update dependencies"、"upgrade packages"、"全面升级"、"依赖更新"时使用此 skill。也适用于用户想检查哪些包过时、批量更新 package.json 的场景。即使用户只说"升级一下包"这种模糊表述，也应触发此 skill。
---

# 依赖全面升级

在 monorepo 中系统性地将所有 package.json 的依赖升级到 npm 上的最新版本，同时确保兼容性。

## 为什么需要这个 skill

手动逐个检查和升级依赖容易遗漏，且难以评估风险。这个 skill 建立了一套可重复的流程：查询 → 分类 → 分步升级 → 验证，确保每次升级都有据可查、风险可控。

## 流程

### 第一步：收集所有依赖

读取所有 package.json，收集去重后的依赖清单（跳过 `workspace:*`）：

```bash
# 包含的位置
- package.json（根）
- packages/*/package.json（子包）
```

对每个包记录：包名、当前版本约束、所在位置（哪个 package.json 的 dependencies/devDependencies）。

> ⚠️ package.json 之外的 vendored 资产（hindsight plugin）不在此扫描范围，由第九步单独覆盖。

### 第二步：从 npm 查询最新版本

**必须从 npm 实时查询，禁止依赖训练数据或本地猜测。** 使用 `npm view <pkg> version` 获取每个包的最新版本。可以分批并发查询以提高效率。

### 第三步：对比分类

将所有包按升级风险分为三档：

| 风险等级 | 判断标准 | 示例 |
|---|---|---|
| 🟢 低风险 (patch) | 主版本号和次版本号不变，仅修订号变化 | 1.2.3 → 1.2.5 |
| 🟡 中等风险 (minor) | 主版本号不变，次版本号变化 | 1.2.x → 1.3.0 |
| 🔴 高风险 (major/0.x) | 主版本号变化，或 0.x.y 的次版本号变化 | 0.2.x → 0.3.x, 1.x → 2.x |

注意：对于 `0.x.y` 版本，semver 约定中次版本号变化视为 breaking change。

> ⚠️ **`@anthropic-ai/*` 包例外**：它们是 mobi 协议层核心，**无论升几级（哪怕 patch）都必须额外执行第八步的 changelog 检查与回归**——SDK 的运行时行为变化（流式拆分、hooks、工具协议）版本号反映不了。

向用户展示分类结果表格，包含：包名、当前版本、最新版本、风险等级、所在位置。同时列出已是最新无需更新的包。

### 第四步：分步升级

**建议分两步走，征求用户确认后执行：**

1. **第一步**：升级所有 🟢 低风险 + 🟡 中等风险 的包
2. **第二步**：单独处理 🔴 高风险的包（查阅 changelog、分析 breaking changes）

#### 升级操作

- 使用 Edit 工具直接修改各 package.json 中的版本号
- 保留 `^` 前缀（如 `^1.2.3` → `^1.3.0`）
- 对于固定版本（无 `^` 前缀），查询最新版后保持固定风格
- 对于特殊约束（如 `>=25`），规范化为标准 semver 约束（如 `^25.9.0`）

#### 安装验证

```bash
bun install    # 更新 lockfile
bun run typecheck  # 类型检查
bun run test       # 全量单测
bun run lint       # ESLint 检查
```

### 第五步：处理高风险升级的兼容性问题

对于 🔴 高风险包，需要额外检查：

1. **对比 peerDependencies**：新版本是否新增或提升了 peer 依赖？
2. **对比 exports**：导出接口是否有变化？
3. **处理类型变更**：如果升级导致类型不兼容，需要同步修改项目代码
4. **新增依赖**：如果新版本将内嵌依赖提升为 peerDependency，需要在 package.json 中显式添加

#### 升级 `@openuidev/*` 后重生成 openui prompt/catalog

`@openuidev/*`（shared 的 `lang-core`，web/session 的 `react-headless` / `react-lang` / `react-ui`）升级后，必须重跑 codegen 同步两份生成文件：

```bash
bun run packages/session/scripts/generate-openui-prompt.ts
```

产出 `packages/session/src/claude/utils/openuiCorePrompt.generated.ts`（system prompt 核心段，常驻）+ `openuiCatalog.generated.ts`（组件目录，`openui_components` 工具按需检索用）。不重跑的话，依赖升了但注入给会话的 openui-lang 规范/组件签名还是旧版口径，两端口径漂移。生成文件头标注「勿手改」，验证以 `bun run typecheck` + prompt/catalog diff 审查为准。

### 第六步：最终确认

- 运行 `bun outdated` 确认无遗漏
- 展示最终升级汇总：更新数量、各验证项结果
- 提交代码

### 第七步：维护 patchedDependencies（移除 / 迁移 / 重做）

项目可能用 `bun patch` 给第三方包打补丁（见 `patches/` 目录 + `package.json` 的 `patchedDependencies`）。这些补丁通常是上游 bug 的临时修复。上游发新版时，补丁有三种去向：上游修了→**移除**；上游没修但有新版→**迁移**到新版本重做补丁；上游动了相邻代码导致 context 失败→同样要**重做**补丁（可能改动位置已变）。目的：不长期自维护陈旧补丁、不错过上游其他修复。

**每次升级依赖时必须检查**（即使本次没升 patched 包）：

1. 读取 `package.json` 的 `patchedDependencies`（key 格式 `<pkg>@<version>`，如 `@socket.io/bun-engine@0.1.1`）+ 列出 `patches/` 目录
2. 对每个 patched 包，`npm view <pkg> version` 查最新版本
3. **最新版 == patch 绑定版本**（无新版）：补丁继续生效，无需处理，跳过
4. **最新版 > patch 绑定版本**（有新版）：必须评估补丁去向，分三种情况
   - 先查 changelog / release notes / commit：补丁针对的 bug 是否已在上游修复
   - **(a) bug 已修复**：移除补丁（删 `patches/<pkg>.patch` + 删 `package.json` 的 `patchedDependencies` 条目）+ 升级该包到最新 + 跑 typecheck/test/E2E 验证原 bug 场景不再复现
   - **(b) bug 未修复**：补丁仍需要，但**必须重新生成补丁**应用到新版本（`bun patch <pkg>@<新版本>` → 重做改动 → `bun patch --commit`）+ 删旧 patch 文件
   - **(c) bug 未修复，且 `bun install` 因补丁应用失败而报错**：上游动了被 patch 那段代码（重构/相邻行变更），补丁 diff context 对不上。这是 (b) 的信号——同样要重新生成补丁，但需先理解上游新代码结构再决定等价改动落在哪一行（可能改动位置已变）。**绝不能为了"让补丁应用成功"而硬调 context 行号掩盖改动语义变化**
5. 向用户汇报每个补丁的状态：(a) 已移除 / (b) 已迁移到新版本 / 仍不可移除（上游未修，补丁重做）

**关键安全点**：`bun patch`（与 patch-package）应用时**校验 diff context**。上游若改了被 patch 的那段代码，补丁会**应用失败报错**（而非静默打错位置），所以补丁陈旧最坏导致 `bun install` 失败，**不会**因补丁逻辑错位而线上出 bug——失败显式，逼你重做。反过来，若 `bun install` 静默成功了（补丁仍绑定旧版本、你没升该包），说明补丁没被挑战，但**不代表上游没改那段代码**——仍需主动查 changelog 确认 bug 状态。

**示例**（本项目）：`patches/@socket.io%2Fbun-engine@0.1.1.patch` 修复 bun-engine 发送二进制附件 bug（`Buffer.isBuffer`→`ArrayBuffer.isView`）。每次升级时若发现 `@socket.io/bun-engine` 有 0.1.2+，查其是否已修该 bug → 修复则移除补丁并升级。

#### 机器本地覆盖型 patch（不走 `patches/`）

有的 patch 不由 `patchedDependencies` 管理，而是直接覆盖 bun store 里的包产物（机器本地，`bun install` 会还原）。这类 patch 同样必须在升级该包时检查：新版已含等价能力则撤 patch（删代码 flag + 正常升级），未含则按 reference 里的命令重做覆盖。

**当前无机器本地覆盖型 patch。** `@ant-design/x-markdown` 自 2.10.0 已撤仓库级补丁，但仍须核对块级 memo、对象配置与 Marked 兼容性，见 [流式渲染升级检查](references/x-markdown-patch.md)。

### 第八步：anthropic/claude 包 changelog 检查、回归与机会挖掘

**触发条件**：本次升级涉及任何 `@anthropic-ai/*` 包（cli 当前依赖 `@anthropic-ai/claude-agent-sdk`、`@anthropic-ai/sandbox-runtime`、`@anthropic-ai/sdk`，**均 0.x，semver 上 minor 即 breaking**）。这类包是 mobi 的协议层核心，第三步的风险分级不足以反映真实风险——**版本号无论几级，只要动了 anthropic 包就必须做这一步**。

**为什么单独成步**：历史教训——SDK 0.3.204→0.3.211 升级时，`includePartialMessages` 的流式拆分语义变了（同一条 Anthropic message 的多个 content block 共享 uuid 被拆成多条 SDK 消息分别 emit），导致 mobi 的 thinking 流式可见但刷新后丢失、DB 不存。typecheck 和单测都没拦住——是运行时流式行为变化，只有 changelog + 定向回归能发现（详见 memory `project_sdk-partial-assembler`）。

#### 1. 拉两个 changelog，定位本次跨越的版本范围

| changelog | 反映什么 | 地址 |
|---|---|---|
| Claude Agent SDK | TS SDK 的 API、query options、hooks、partial、导出接口——**直接影响 cli 代码** | `https://raw.githubusercontent.com/anthropics/claude-agent-sdk-typescript/refs/heads/main/CHANGELOG.md` |
| Claude Code | SDK 内嵌 claude 二进制的行为——工具协议、plan 模式、工具调度、提示词、MCP——**影响 mobi 运行时行为预期** | `https://github.com/anthropics/claude-code/releases`（⚠️ 2026-09-10 实测：该仓库 main 分支 CHANGELOG.md **已停更**，顶部停在 2.1.240，release notes 改发 GitHub Releases 页——拉 Releases 页面，不是 raw CHANGELOG.md） |

**抓取规则（2026-09-10 教训后强制）**：

1. **必须用 WebFetch 工具**，禁止 webReader 等第三方抓取通道——其缓存曾把 changelog 返回成严重滞后的快照（顶部停在 0.2.119，实际最新 0.3.267）
2. **URL 必须逐字符照抄上表**（`refs/heads` 全路径），**禁止改写、缩短或"语义等价"重写**——`/main/` 与 `/refs/heads/main/` 在 GitHub 上是同一资源，但字符串不同会命中抓取链路里不同的缓存键，改写曾撞上滞后缓存（0.3.250 ≠ 0.3.267）
3. **拿到内容先交叉验证再采信**：changelog 顶部版本必须与 `npm view <pkg> version` 的 latest 一致（SDK changelog 顶部 == npm latest；Claude Code changelog 的版本号 <= SDK 包 `claudeCodeVersion` 字段）。不一致即命中陈旧缓存，原样 URL 重试；重试仍不一致则停下来向用户报告，禁止拿陈旧内容做影响评估

验证通过后，按**本次升级跨越的版本范围**筛条目。SDK changelog 按 SDK 版本号；Claude Code changelog 按 claude 二进制版本号（从 SDK 包 `package.json` 的 `claudeCodeVersion` 字段取，如 SDK 0.3.267 ↔ CC 2.1.267）。WebFetch 不通就 download 到磁盘看，仍然遵守上述三条规则。

#### 2. 对照 mobi 的 SDK 使用面，逐条评估影响

changelog 里涉及下表方向的变化必须重点评估（代码定位 → 读代码 → 对照 changelog → 必要时查官方文档）：

| SDK 使用面 | mobi 代码位置 | changelog 关注点 |
|---|---|---|
| `includePartialMessages` + assistant partial 装配 | `packages/session/src/claude/claudeRemote.ts`（query options）、`packages/session/src/claude/utils/assistantPartialAssembler.ts` | partial 拆分语义、`message.id` 共享、block 累积 / flush 边界 |
| claude 二进制 resolve（dev + 编译态） | `packages/node-core/src/claudeSdk/claudeExecutable.ts` | `pathToClaudeCodeExecutable`、平台子包结构、manifest、`extractFromBunfs` |
| 工具协议注入与调度 | SDK 注入（plan 模式 / Write / Bash …） | 工具行为、入参/返回 schema、plan 模式流程 |
| SDK hooks 回调 | `packages/session/src/claude/utils/sessionHookForwarder.ts`、`startHookServer.ts` | hooks 回调签名、可用事件、输入数据结构 |
| 权限审批 | `packages/session/src/claude/utils/permissionHandler.ts` | `canUseTool` / 权限回调契约 |
| session resume | `packages/session/src/claude/session.ts` | resume 语义、消息重放格式 |
| MCP / system prompt | `utils/mcpConfig.ts`、`utils/systemPrompt.ts` | MCP 配置契约、prompt 注入点 |
| 环境变量 / 配置 | env-vars（见配置文档） | 新增 / 废弃 / 默认值变化的 env |

> 查具体 API 细节：按 `docs/claude-agent-sdk/README.md` 索引找到对应官方文档（partial / hooks / sessions / streaming / permissions / env-vars 等）fetch 最新版对照，**不要凭训练数据猜 SDK 行为**。

#### 3. 风险定级与回归验证

对每条"可能影响"：

- **定位 mobi 受影响代码** → 读代码判断是否仍兼容
- **typecheck / test 拦不住的运行时行为**（partial 装配、流式、hooks、权限、resume）→ 必须用 `/run-tests` 的 E2E 走真实会话流程验证（见 `.claude/skills/run-tests/references/e2e.md`，先读其 `memory/MEMORY.md`）
- **历史坑优先重验**：partial 装配（thinking 刷新不丢 + DB 持久）、claude 二进制 resolve（dev + 编译模式）、hooks 回调数据完整——每次必过

#### 4. 机会挖掘：筛出对 mobi 有利的新功能

影响评估（第 2-3 小节）是**防御性**的——新版本会不会弄坏 mobi；机会挖掘是**进攻性**的——新版本能带给 mobi 什么。同一个 changelog 要过两遍筛子，缺后者会错失升级附带的免费产品机会。

**筛选范围**——changelog 里 host-facing 的新能力（mobi 作为 host 可消费的）：

- 新 query options（如 `perTaskStopAffordance`、`managedSettings.modelPricing`）
- 新 hooks 事件 / 回调输入数据（如 `PreModelSwitch`、SessionStart resume 新字段）
- 新消息 / 帧类型与字段（如 task 条目 `ambient` 标记、`user_message_uuid`、`modelUsage[*].costBasis`、result 新字段）
- 权限、subagent / background 任务、MCP、成本与 usage、resume / rewind 方向的新能力
- claude 二进制侧新用户可见行为——若 mobi 可以据此做 UI / 状态展示

**判断标准**——对照 mobi 产品定位（Claude Code 远程控制工具）与第 2 小节的功能面表，分三类：

- (a) **增强现有功能**：mobi 已有对应模块，新能力直接提升它（如任务面板用 `ambient` 过滤家务任务）
- (b) **填补已知短板**：对照 `docs/pending.md` 与历史坑，新能力恰好覆盖
- (c) **全新能力**：mobi 没有的功能，引入需产品决策——照常列出，标明"需决策"

**每条建议必须包含以下全部字段**（缺字段的建议不算产出）：

| 字段 | 说明 |
|---|---|
| 功能名 | changelog 里的能力名 |
| 出处 | SDK / claude 版本号 + 条目原文摘要 |
| 对 mobi 的价值 | 一句话：解决什么问题 / 增强什么 |
| 建议落地位置 | mobi 包 / 模块级（对照第 2 小节代码位置表） |
| 优先级 | 高 / 中 / 低（高 = 低成本高价值，或填补已知短板） |
| 状态 | 已用 / 部分接入 / 待验证 / 受限 / 需决策等，写明依据与边界 |

**纪律**：

- **先盘点，再排序**：沿 Agent SDK 和随包 Claude Code 两条发布线盘点用户指定范围；指定往前追溯时，不能只看本次实际跨过的版本。有明确 Mobi 产品价值的候选，即使受限、未验证、暂不推荐或需要产品决策，也要列出并说明原因。优先级只决定推荐顺序，不决定候选是否可见。
- **宁缺毋滥**：不拿普通修复或没有具体产品价值的条目凑数。没有候选才写「本次无可引入项」；有候选但暂不推荐时保留候选及理由，不替用户略去。
- **只挖掘不实现**：本步骤产出建议，不写代码、不改配置。
- **建议只维护一份**：完整清单统一写入 `docs/upstream-suggestions.md`，标注来源版本区间；不另开建议文件，不在其他报告重复维护清单。

#### 5. 汇报

汇报必须包含四个部分：

1. 本次跨越的 changelog 条目摘要
2. 逐条影响评估（影响/不影响 + 理由 + 对应 mobi 代码）
3. 已执行的回归项及结果
4. **📌 新功能引入建议**：链接 `docs/upstream-suggestions.md` 的本轮条目，简述优先验证项；不在汇报重复完整清单。用户只要求看 suggestions 时，直接给该文件链接。

任何不确定的运行时行为变化，E2E 验证通过后再提交。

**建议处置**：由用户决定采纳哪些候选；采纳后的立项跟进仍在 `docs/pending.md`，终态后回写台账状态。

### 第九步：vendored 第三方资产检查（hindsight plugin）

`packages/cli/plugins/memory-hindsight/` 是对 npm 包 `@vectorize-io/hindsight-coding-agents` 的 **vendor 落位**——**不在任何 package.json 里**（`npm pack` 拉取拷贝），第一步的依赖扫描和 `bun outdated` 都发现不了它。每次升级依赖必须显式检查。

**权威流程载体是随代码走的 [packages/cli/plugins/memory-hindsight/VENDOR-NOTES.md](../../../packages/cli/plugins/memory-hindsight/VENDOR-NOTES.md)（重新 vendor 命令、裁剪清单、版本号），本步以它为准；下述要点是执行时不可漏的检查项：**

1. `npm view @vectorize-io/hindsight-coding-agents version` 对比 VENDOR-NOTES.md 记录的 vendored 版本
2. 无新版 → 跳过。有新版 → 按 VENDOR-NOTES「重新 vendor」提取裁剪清单内的 7 个 dist 文件；对照上游的日常和配置技能，适配 Mobi 托管入口与隔离语义，不复制上游独立安装指引。
3. **对照上游 `plugin.json` 的 `hooks` / `mcpServers` 段 diff 本地三件套**（`.claude-plugin/plugin.json` / `hooks/hooks.json` / `.mcp.json`）——它们是上游 dcode 形态清单的 CC 格式改写（`${PLUGIN_ROOT}`→`${CLAUDE_PLUGIN_ROOT}`、入口指向 `claude-*`）。上游若**新增 hook 事件、改 hook 入口、改 mcpServers 配置**，本地改写必须同步，否则新能力静默丢失
4. 更新 VENDOR-NOTES.md 版本号 + 日期；dist 文件有增减时同步 node-core `bundledPlugins.ts` 资产清单
5. **验证**（上游 hook 协议版本间有变动史，typecheck 拦不住）：
   - `bun run test:node-core`（bundledPlugins.test 锁 repo 文件与 TS 常量一致性）
   - memory 插件 PoC：跑 `/run-tests` 的 e2e-memory 脚本（挂载信号 → hook 触发 → retain 落库全链路，VENDOR-NOTES 的升级前置要求）
6. 汇报：vendored 版本变化（旧→新）、上游 plugin.json 是否有协议面变更、验证结果

## 版本约束规范

| 原约束 | 推荐写法 | 说明 |
|---|---|---|
| `>=25` | `^25.9.0` | `@types/node` 等应锁定到具体大版本 |
| `^1.2.3` | `^1.3.0` | 保持 `^` 前缀，仅更新版本号 |
| `1.2.3` (固定) | `1.2.3` | 保持固定风格，除非用户明确要求改为 `^` |

## 注意事项

- **先查事实再推理**：不要假设某个包的最新版本，必须从 npm 查询
- **workspace:* 跳过**：monorepo 内部依赖不需要升级
- **bun 运行时**：安装命令用 `bun install`，不是 npm
- **升级后必验证**：typecheck → test → lint 三步缺一不可
- **patchedDependencies 维护**：每次升级必须执行第七步，按上游新版情况处理补丁（移除/迁移/重做），不只是「移除」——上游没修但改了代码，补丁要跟着重做
- **anthropic/claude 包强制 changelog 检查**：升任何 `@anthropic-ai/*` 包必须执行第八步——拉 SDK + Claude Code 两个 changelog，对照 mobi SDK 使用面评估影响（防御）+ 挖掘可引入的新功能并产出建议表（进攻），typecheck 拦不住的运行时行为用 E2E 回归
- **changelog 抓取规范**：必须 WebFetch + URL 逐字符照抄第八步表格（禁止 webReader、禁止改写 URL）+ 拿到后与 npm latest 交叉验证（详见第八步第 1 小节）
- **vendored 资产检查**：每次升级必须执行第九步——hindsight plugin（`@vectorize-io/hindsight-coding-agents` 的 vendor 落位）不在任何 package.json 里，依赖扫描与 `bun outdated` 均不可见，只能显式查 npm 对比 VENDOR-NOTES 版本；有新版须按 VENDOR-NOTES 重新 vendor + diff 上游 plugin.json 协议面 + 跑 bundledPlugins 测试与 memory E2E
- **openui 生成文件同步**：升任何 `@openuidev/*` 包必须重跑 `bun run packages/session/scripts/generate-openui-prompt.ts` 重生成 prompt/catalog（详见第五步末尾小节）
- **提交规范**：commit message 使用 `chore:` 前缀，列出关键变更
