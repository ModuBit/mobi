# Agent 消息渲染

本文档描述 Web 端 Agent 工具（`Task` / `Agent`）消息的内联渲染和 Drawer 详情渲染架构。Agent 工具的 sidechain 子对话是渲染复杂度最高的部分。

## 渲染架构总览

Agent 消息有两条渲染路径：**聊天内联**（主视图中折叠展示）和 **Drawer 详情**（点击后展开 sidechain 对话）。

```mermaid
flowchart LR
    subgraph 数据层
        SSE["SSE 实时"]
        API["API 历史"]
        HOOK["useAgentSidechain"]
    end

    subgraph 内联渲染
        TCR["ToolCallRenderer<br/>(ToolCallBlock.tsx)"]
        PREVIEW["ToolCallPreviewContent"]
        THINK["<Think> 折叠"]
    end

    subgraph Drawer渲染
        TDD["ToolDetailDrawer"]
        ADC["AgentDrawerContent"]
        BL["Bubble.List"]
    end

    SSE --> TCR
    API --> HOOK
    TCR --> THINK --> PREVIEW
    TCR -->|"点击"| TDD --> ADC --> BL
    HOOK --> ADC
```

## 数据流

### Sidechain 消息生命周期

```
SDK subagent 消息
  → CLI sdkToLogConverter (isSidechain=true)
  → daemon SQLite 存储
  → SSE / API 推送到 Web
  → normalizeAgent.ts (标记 isSidechain)
  → reducer.ts (traceMessages 将 sidechain 消息归为父 tool-call 的 children)
  → ToolCallBlock.children: ChatBlock[]
```

Reducer 阶段 `traceMessages()` 通过 `parent_tool_use_id` 将 sidechain 消息归组到父 `ToolCallBlock` 的 `children` 数组中，形成树形结构。

普通工具的 `tool_progress` 心跳不是子代理消息：`parent_tool_use_id` 指向被观测的工具调用。Web 只更新当前时间线中同 ID 的运行中工具，不额外创建卡片；耗时依据心跳校准，不同于原描述的运行文案用于现有折叠组和会话尾部提示，不改原卡片标题或 Agent 阶段摘要。`hook-` 心跳即便引用真实工具 ID，也不投影到该工具。

### Drawer 双数据路径

`useAgentSidechain` hook 封装了两条数据路径：

| 路径 | 触发条件 | 数据来源 |
|------|----------|----------|
| **SSE 实时** | `block.children.length > 0` | 直接使用 reducer 归约后的 children |
| **API 历史** | `block.children` 为空 | 调用 `/api/sessions/:id/sidechain-messages` 接口，本地 normalize + reduce |

API 历史路径中，`isSidechain` 标记被清除（`isSidechain: false`），使 sidechain 消息在 Drawer 内渲染为根消息。

| 文件 | 职责 |
|------|------|
| `features/chat/tool-card/useAgentSidechain.ts` | 双路径数据获取 hook |
| `core/data/hooks/queries/useSidechainMessages.ts` | TanStack Query 封装 |
| `core/data/api/client.ts` → `messages.sidechain()` | API 客户端方法 |

## 内联渲染（聊天视图）

### ToolCallRenderer

**文件**：`features/chat/blocks/toolCallBlock.tsx`

所有 tool-call block 的统一渲染入口，使用 Ant Design X 的 `<Think>` 组件实现折叠/展开。前台 Agent 的原工具结果耗时优先；后台 Agent 的最终耗时和 Shell 的执行耗时按原调用 ID 补到同行指标，不覆盖整轮耗时。Shell 成组时展开原组即可看到每条命令的耗时。

临时敏感信息专用聊天 `!` 的 Bash 展开与详情共用 `BashView`，stdout、stderr 和宿主诊断各自显示，不合为一段结果文本。普通 Bash 与旧历史仍按原样显示。

原工具行也用同一个状态文字位置区分「Auto 未完成审查」和「Auto 已拒绝」。只消费领域层按工具调用 ID 核对后的结论，渲染器不读原生载荷；展开和详情继续显示原始工具回执，不另加提示卡。

确认在前台运行的 Bash / Agent 可在原工具行或输入框上方「运行中任务」的对应条目点图标转后台。两处按同一工具调用 ID 共用请求锁，状态来自 daemon 投影，不根据请求回执提前改卡。转成功后，工具行的小闪电只对后台条目带 `fromForeground` 且仍在运行的任务显示，任务结束即消失；从头就在后台的任务（默认后台的子代理、显式后台命令）不显示这枚闪电。面板用后台条目替换前台条目，不重复计数。工具成组时动作在单条工具行，不放组头；Skill 不参与。

```
┌─ Think (可折叠) ──────────────────────────────┐
│ [状态图标] [工具图标]  工具标题    description   │
├─ 展开区 ──────────────────────────────────────┤
│ ToolCallPreviewContent                         │
│   Agent 运行中 → Markdown 渲染 prompt           │
│   Agent 完成   → ResultToolView 渲染结果        │
│                                                │
│ PermissionFooter (权限待审批时)                  │
└────────────────────────────────────────────────┘
```

**Agent 工具特化逻辑**：

| 状态 | 内联预览内容 |
|------|-------------|
| `running` / `pending` | `getAgentPrompt(tool.input)` → Markdown 渲染 prompt，带 `OverflowContainer` 截断 |
| `completed` | `ResultToolView` 渲染结果 |
| 其他 | `getToolViewComponent` 或 `getToolResultViewComponent` |

点击展开区内容 → 打开 `ToolDetailDrawer`。

`Edit` / `MultiEdit` / `Write` 的工具行、展开区和详情区共用同一份单次调用差异；文件路径优先取结构化回执中的实际目标。已完成但无可信差异时，不展示差异或增删行数，也不再按工具入参推算；待审批时的输入预览和失败回执保留。整轮「查看变更」独立读取封口归档，不从这些工具卡聚合。

### 标题生成

`knownTools.tsx` 中 Agent 工具的标题规则：

| 工具 | 标题 | 副标题 |
|------|------|--------|
| `Task` | `Agent: {name}`（有 name + team_name）或 `getAgentTitle()` | 截断 prompt（120 字） |
| `Agent` | `getAgentTitle()` → `subagent_type · description` | 截断 prompt（120 字） |

## Drawer 详情渲染

### ToolDetailDrawer

**文件**：`features/chat/tool-card/ToolDetailDrawer.tsx`

通用工具详情 Drawer 容器。通过 `isAgentTool(tool.name)` 判断，Agent 工具路由到 `AgentDrawerContent`，使用 wide 模式。

```mermaid
flowchart TD
    CLICK["用户点击工具卡片"]
    TDD["ToolDetailDrawer"]
    IS_AGENT{"isAgentTool()?"}

    CLICK --> TDD --> IS_AGENT
    IS_AGENT -->|"是"| ADC["AgentDrawerContent<br/>(wide drawer)"]
    IS_AGENT -->|"否"| SPECIAL{"hasSpecialView?"}
    SPECIAL -->|"是"| FULL["FullView / CompactView"]
    SPECIAL -->|"否"| GENERIC["input pre + ResultView"]
```

### AgentDrawerContent

**文件**：`features/chat/tool-card/AgentDrawerContent.tsx`

Drawer 内的 sidechain 对话渲染，使用 `Bubble.List` 组件。

```
┌─ AgentDrawerContent ─────────────────────────┐
│ ┌─ Bubble.List ────────────────────────────┐ │
│ │ [sidechain 消息 1] (assistant)            │ │
│ │ [sidechain 消息 2] (user)                 │ │
│ │ [sidechain 消息 3] (assistant)            │ │
│ │ ...                                       │ │
│ │ [AgentLoadingBubble] (运行中)             │ │
│ │ ─── result ───                            │ │
│ │ [Markdown 结果]                           │ │
│ └──────────────────────────────────────────┘ │
│                       [↓ 滚动到底部按钮]      │
└──────────────────────────────────────────────┘
```

**渲染流程**：

1. `useAgentSidechain` 获取 sidechain blocks
2. `buildChatBubbleItems` 转换为 `BubbleItemBase[]`（`disableDrawer: true` 防止嵌套 Drawer）
3. 运行中追加 `AgentLoadingBubble`（状态图形、按实际状态切换的文案与已用时间；计时不参与实时播报）
4. 完成后追加 result 分隔线 + Markdown 结果

**Bubble role 配置**：Drawer 场景使用自定义 `DRAWER_BUBBLE_ROLES`，通过 `<Global>` 注入 CSS 覆盖 Bubble 内边距。

## ToolCard（卡片式渲染）

**文件**：`features/chat/tool-card/index.tsx`

旧版的卡片式渲染，使用 `<Card>` + `<Modal>` 组合。当前与 `ToolCallRenderer` 并行存在，用于特定场景。

**Agent 工具特化逻辑**：

- 运行中显示 prompt Markdown
- 完成后显示 ResultToolView
- `renderTaskSummary` 渲染最近 3 个子工具调用的状态摘要
- 点击打开 `<Modal>`（640px 宽），展示 prompt + result

## 关键组件索引

| 组件 | 文件 | 职责 |
|------|------|------|
| `ToolCallRenderer` | `features/chat/blocks/toolCallBlock.tsx` | 聊天内联渲染入口，Think 折叠 |
| `ToolCallPreviewContent` | `features/chat/blocks/toolCallBlock.tsx` | 内联预览内容（Agent prompt / 结果） |
| `ToolCard` | `features/chat/tool-card/index.tsx` | 卡片式渲染（Card + Modal），含 Task 摘要 |
| `ToolDetailDrawer` | `features/chat/tool-card/ToolDetailDrawer.tsx` | Drawer 容器，路由到 Agent / 普通视图 |
| `AgentDrawerContent` | `features/chat/tool-card/AgentDrawerContent.tsx` | Drawer 内 sidechain Bubble.List |
| `AgentLoadingBubble` | `ui/shared/AgentLoadingBubble.tsx` | 运行状态与计时；主会话可传本轮已观察到的执行动作，待审批时不显示动作；提供活动时间时，无工具执行且等待回复满 120 秒才显示等待提示 |
| `useAgentSidechain` | `features/chat/tool-card/useAgentSidechain.ts` | Agent sidechain 数据获取（双路径） |
| `knownTools` | `features/chat/tool-card/knownTools.tsx` | 工具注册（`isAgentTool` / `getAgentTitle` / subtitle） |
| `getAgentPrompt` | `features/chat/tool-card/index.tsx` | 提取 Agent 工具的 prompt 文本 |
| `buildChatBubbleItems` | `features/chat/buildBubbleItems.tsx` | ChatBlock[] → BubbleItemBase[] 转换 |
