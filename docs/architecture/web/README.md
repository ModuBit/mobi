# Web 模块

Web 是 Mobi 的浏览器前端，提供 Claude Code 会话的远程交互界面。

## 新人指引

### 前置知识

阅读本文档前，建议了解以下概念：

- **React 19**：UI 框架，Web 端基于函数组件 + Hooks 构建
- **TanStack Router**：类型安全的文件路由，URL 驱动的页面状态
- **TanStack Query**：服务端状态管理，负责数据获取、缓存和自动刷新
- **Zustand**：轻量客户端状态管理，仅用于非服务端状态（认证、UI 偏好）
- **Ant Design 5.x**：UI 组件库，提供 Button、Select、Modal 等基础组件
- **Ant Design X**：AI 对话组件库，提供 Bubble（消息气泡）组件
- **SSE (Server-Sent Events)**：服务器单向推送，Web 端通过 SSE 接收实时事件

### 建议阅读顺序

1. **本文件** — 建立整体架构认知
2. `src/router.tsx` — 路由结构，理解页面组织
3. `src/core/data/api/` — API 层，理解与 daemon 的 HTTP 通信
4. `src/core/providers/SSEProvider.tsx` — SSE 实时事件处理
5. `src/core/notifications/` — toast 通知三分支决策（收到 toast 后前端本地判定展示方式）
6. `src/domain/chat/` — 消息解析管线，理解 reducer → normalize → 分组流程
7. `src/features/chat/` — 聊天视图，理解消息渲染管线
8. `src/features/chat/tool-card/` — 工具卡片，理解工具结果展示
9. `src/core/data/hooks/` — 数据查询层，理解缓存策略

### 术语表


| 术语                | 含义                                                                                                                                                                                                                                |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **SSEProvider**   | 全局 SSE 连接管理器（单例），接收实时事件并更新 React Query 缓存                                                                                                                                                                                         |
| **SSEClient**     | SSE 传输层，封装 `@microsoft/fetch-event-source`，负责连接/重连/认证                                                                                                                                                                             |
| **ChatContainer** | 聊天容器组件，消费 `useMessages` 数据并渲染消息列表；cancelled/discarded 的用户气泡 footer 加灰色终态小标注                                                                                                                                                       |
| **ToolCard**      | 工具调用展示组件，根据工具名称选择对应的视图（Edit、Diff、Write 等）                                                                                                                                                                                         |
| **ChatComposer**  | 消息输入组件，支持文本输入、斜杠命令自动补全、文件附件。运行中允许发送（消息进入排队悬浮条）。发送时按分段状态（text/files/images/quotes）序列化为 `UserContentBlock[]` 数组直传。切换 session 时待发送的分段通过 `composerDrafts`（sessionStorage，含 images/quotes 桶）持久化；排队编辑/rewind 回填经 `applySegments` 还原完整分段 |
| **Chat Reducer**  | 消息归约器（`domain/chat/reducer.ts`），将原始消息事件归约为 ChatBlock 列表                                                                                                                                                                           |
| **QueryKeys**     | 集中定义的 React Query 缓存 key，确保缓存操作的一致性                                                                                                                                                                                               |


### 移动会话输入栏

输入框开始编辑，或文字、附件、引用进入草稿时，简版才展开。栏内工具（包括 portal 中的菜单、系统文件选取器）只维持已有形态，不是展开入口；完整工具条留到面板退场，避免触发锚点提前消失。附件通过校验后立即显示上传状态，不等待上传完成。

`useSenderFocus` 管理移动布局的编辑状态；`RetainEditingFocusContext` 让普通指针操作把焦点留在编辑器，键盘导航照常接焦。系统选取器仅在打开前已测到该编辑器的软键盘时，才在返回后保留至下一帧视口结算；期间不把同次选择造成的键盘归零认成主动收起。新交互或切会话会撤销归还资格。确认软键盘主动收起后退出编辑，有草稿则保留完整版。

会话输入栏用同一作用域登记打开的工具：编辑器收到 Esc 时先关最上层；发送闸放行后关闭已开的工具，再清空草稿。触屏发送后退出编辑，细指针发送后保留编辑焦点，窄桌面也一样；拦截发送不关闭工具或清理草稿。新建会话页不接入该作用域。

### 临时敏感信息

设置页和会话申请共用独立敏感文本表单，与聊天输入及草稿分离。输入框在提交前明确提示 CRLF 和 CR 会转换为 LF。提交走[同源专用接口](../daemon/web/api/temporary-secrets.md)，原文只留在当前表单与请求中，不放入 Query 缓存或浏览器持久化。当前会话在输入区显示申请，其他会话在浮动通知中显示；两处通过同一 chat 适配组件注入办理和刷新行为，共享卡只管交互、草稿与呈现。

设置清单沿用轮询，申请清单仍在 SSE 变更和订阅确认时刷新。两份清单都按登录代次隔离，变更时先取消旧读取，再重拉权威清单。明确办结的申请 ID 可立即移除；值的同名引用可以重用，保存回执只证明那次写入成功，不用来向清单补写旧条目。

## 整体架构

代码按 `app / pages / features / ui / domain / core` 六层组织，依赖只许向下（src 分层治理，2026-10-12）：

```
src/
├── app/           ← 组装层（App / main / router，唯一可引一切）
├── pages/         ← 路由页面壳 + 会话组装域（pages/session/）
├── features/      ← 业务域（chat / composer / files / layout / login / review /
│                     settings / sketchpad / terminal——域间零互引）
├── ui/            ← 通用组件（零业务知识；base/ 基础件 + shared/ 多域共享业务件 +
│                     openui/ pixel-avatar/ shadcn/ 体系目录）
├── domain/        ← 纯逻辑（零 React）
└── core/          ← 基础设施（数据、配置、工具函数、Provider）
```

```mermaid
graph TB
    subgraph 入口
        Main["app/main.tsx<br/>应用入口"]
        Theme["core/config/theme/<br/>主题配置"]
        Router["app/router.tsx<br/>路由定义"]
    end

    subgraph core/providers
        SSEP["SSEProvider<br/>SSE 连接管理"]
        TP["ThemeProvider<br/>主题切换"]
        QCP["QueryClientProvider<br/>数据缓存"]
    end

    subgraph core/data
        API["api/client.ts<br/>MobiApi"]
        Types["api/types.ts<br/>类型定义"]
        SSEC["realtime/sseClient.ts<br/>SSE 传输"]
        Stores["stores/<br/>Zustand（7 个）"]
        Hooks["hooks/queries/ + mutations/<br/>TanStack Query"]
    end

    subgraph domain
        Chat["chat/<br/>消息归约、分组、标准化"]
        Command["command/<br/>斜杠命令、@引用解析"]
        Session["session/<br/>类型、偏好"]
        Tool["tool/<br/>输入解析、类型"]
    end

    subgraph 呈现层
        Pages["pages/<br/>页面壳 + 会话组装"]
        Features["features/<br/>业务域"]
        UI["ui/<br/>通用组件"]
    end

    Main --> Theme
    Main --> Router
    Main --> TP --> QCP --> SSEP

    SSEP --> SSEC
    SSEP -->|"事件 → 缓存更新"| Hooks

    Hooks --> API
    API --> Types
    Features --> Hooks
    Features --> Domain["domain/"]
    Pages --> Features
    Features --> Stores
```

休眠会话或待激活的分叉仅在首次实际编辑正文时提示 daemon 提前启动。`useDraftPrewarm` 在发请求前同步记录本轮已尝试，后续编辑不访问会话缓存、不重复请求；打开页面、聚焦、自动回填草稿均不触发。请求不含草稿。本轮尝试记录在当前页面登录期内，不随会话详情缓存回收而消失；失败不会因继续编辑或切回同一轮而重试，登出或刷新会清空记录。会话上线后再次休眠可重新触发。

## 目录结构

```
packages/web/src/
├── main.tsx                    应用入口（~50 行），组装 Provider 链
├── App.tsx                     根组件，认证守卫 + SSEProvider 包裹
├── router.tsx                  TanStack Router 路由定义
├── dev.ts                      开发模式标记
├── index.css                   全局样式入口
│
├── core/                       基础设施
│   ├── data/                   数据层
│   │   ├── api/                HTTP API
│   │   │   ├── client.ts       createMobiApi() — 所有 REST 端点
│   │   │   └── types.ts        统一类型定义（Web 前端唯一类型源）
│   │   ├── stores/             共享状态（节选）
│   │   │   ├── authStore.ts    内存认证状态（启动时以 httpOnly cookie 为准）
│   │   │   ├── authGeneration.ts  登录代次信号（退出时使旧异步反馈失效）
│   │   │   ├── uiStore.ts      UI 状态（主题、语言、侧边栏、视图模式）
│   │   │   ├── chatBlocksByIdStore.ts   会话级 ChatBlock 缓存
│   │   │   ├── backgroundTasksStore.ts  后台任务状态
│   │   │   ├── runningAgentsStore.ts    运行中 Agent 状态
│   │   │   ├── teamAgentsStore.ts       Team Agent 状态
│   │   │   ├── notificationBadgeStore.ts 通知角标未读状态
│   │   │   └── workspaceStore.ts  Inspector 面板状态（tabs + tab 视图状态）
│   │   ├── realtime/           实时通信
│   │   │   └── sseClient.ts    SSE 传输层（fetch-event-source 封装）
│   │   ├── cache/              缓存操作工具
│   │   │   ├── messageCache.ts 消息缓存修补（patch/去重/排序；同 id 广播单调合并 lifecycle——终态实时生效）
│   │   │   └── sessionCache.ts 会话缓存修补
│   │   ├── sessionResume.ts     会话恢复 module（请求、权威 ID、查询缓存收敛）
│   │   └── hooks/              React Hooks
│   │       ├── queries/        TanStack Query 查询（20 个）
│   │       │   ├── useSessions.ts        会话列表
│   │       │   ├── useSession.ts         单个会话
│   │       │   ├── useMessages.ts        消息（无限滚动分页）
│   │       │   ├── useWorkspaces.ts        工作区列表
│   │       │   ├── useWorkspaceSessions.ts 工作区内会话（分页 + 前端 slice 揭示）
│   │       │   ├── useRecentSessions.ts  「最近」区会话（未归属工作区）
│   │       │   ├── usePagedSessionList.ts 会话分页列表通用逻辑（useSessions 补齐 + 可见 slice）
│   │       │   ├── useFileTree.ts        文件树
│   │       │   ├── useGitStatus.ts       Git 状态
│   │       │   ├── useGitDiff.ts         Git Diff
│   │       │   ├── useCommands.ts        斜杠命令列表
│   │       │   ├── useSidechainMessages.ts Agent 子对话消息
│   │       │   ├── useSDKMetadata.ts     SDK 元数据
│   │       │   └── useWebToolsStatus.ts Web 工具配置状态（三态推导：搜索/抓取是否就绪）
│   │       ├── mutations/      TanStack Query 变更（7 个）
│   │       │   ├── useSendMessage.ts     发送消息（运行中发送→排队）
│   │       │   ├── useCancelQueuedMessage.ts 取消排队消息（乐观删除 + 两阶段）
│   │       │   ├── useSessionActions.ts  会话操作（归档/中止/切换/恢复/重命名/归入工作区）
│   │       │   ├── useWorkspaceMutations.ts 工作区 CRUD（创建/改名/改 folders/删除）
│   │       │   └── useSpawnSession.ts    启动新会话（可带 workspaceId）
│   │       ├── useMediaQuery.ts          响应式断点
│   │       └── useNotificationSetup.ts   通知权限 + Web Push 订阅
│   ├── notifications/          通知决策（纯函数）
│   │   ├── toastDecision.ts    decideToastAction() — toast 三分支决策（忽略/页面 Toast+角标/系统通知）
│   │   └── parseActiveSessionId.ts 从 URL 解析当前活跃 sessionId
│   ├── config/                 应用配置
│   │   ├── i18n/               国际化
│   │   │   ├── index.ts        i18next 配置
│   │   │   ├── translate.ts    翻译函数契约；仅在有插值参数时传 options
│   │   │   └── locales/        en.json, zh.json
│   │   └── theme/              主题系统
│   │       ├── tokens.ts       浅色/深色主题 token（Shadcn 风格）
│   │       ├── components.ts   浅色/深色组件样式覆盖
│   │       └── ThemeProvider.tsx 主题切换 Provider
│   ├── providers/              React Context Providers
│   │   └── SSEProvider.tsx     SSE 全局连接管理（单例）
│   ├── lib/                    业务辅助逻辑
│   │   ├── queryKeys.ts       React Query key 集中定义
│   │   ├── messages.ts         消息合并/去重/排序（缓存操作工具，isQueuedInMobi/isDiscardedInMobi；mergeMessages 含 lifecycle 单调防护——rank 比较，陈旧 echo/旧响应不回退已推进状态）
│   │   ├── markMessagesSubmitted.ts 排队消息消费标记（lifecycle queued→pushed，first-write-wins）
│   │   ├── fileAttachments.ts  文件附件类型和辅助函数
│   │   ├── composerDrafts.ts  per-session 草稿持久化（sessionStorage + LRU，含附件子集）
│   │   ├── toolInputUtils.ts   工具输入解析
│   │   ├── recent-skills.ts    最近技能 localStorage 持久化
│   │   ├── ansiUtils.ts        ANSI 转义序列处理
│   │   ├── commandUsage.ts     命令使用统计
│   │   ├── metricsFormat.ts    性能指标格式化
│   │   └── styledUtils.ts      样式工具函数
│   ├── utils/                  纯工具函数
│   │   ├── sessionUtils.ts     会话显示名称格式化
│   │   ├── path.ts             路径显示处理（含 relativePath / encodePathSegments，供 HTML 预览拼 serve-file URL）
│   │   ├── timeFormat.ts       相对时间格式化
│   │   ├── applySuggestion.ts  自动补全建议应用
│   │   ├── findActiveWord.ts   光标位置单词查找
│   │   └── codeLanguageDetect.ts 代码语言检测
│   └── pwa/                    PWA 支持
│       ├── registerSW.ts       Service Worker 注册
│       ├── swReady.ts          SW ready 超时保护（awaitServiceWorkerReady）
│       ├── swCache.ts          按需资源运行时缓存判定（纯函数，可单测）
│       └── sw.ts               自定义 Service Worker（push / notificationclick / 缓存路由）
│
├── domain/                     领域逻辑（纯数据，不依赖 React）
│   ├── chat/                   聊天领域
│   │   ├── index.ts            Barrel export
│   │   ├── types.ts            ChatBlock、AgentEvent 等核心类型
│   │   ├── reducer.ts          消息归约器（原始事件 → ChatBlock 列表）
│   │   ├── reducerTools.ts     工具调用隐藏/转换规则
│   │   ├── reducerEvents.ts    系统事件归约
│   │   ├── reducerCliOutput.ts CLI 输出归约
│   │   ├── reducerTimeline.ts  时间线归约
│   │   ├── normalize.ts        消息标准化入口
│   │   ├── normalizeAgent.ts   Agent 消息标准化
│   │   ├── normalizeUser.ts    用户消息标准化（委托 shared normalizeUserContent，四形态归一为 blocks）
│   │   ├── userContent.ts      用户 blocks 过渡辅助（getUserPlainText/collectUserText/groupUserBlocks）
│   │   ├── userContentSummary.ts 预览文本单源（排队条与 rewind 行内摘要，i18n 占位标签）
│   │   ├── composerSegments.ts composer 分段状态 ⇄ UserContentBlock[] 序列化/反序列化
│   │   ├── reconcile.ts        消息对账（去重/排序/合并）
│   │   ├── groupToolCalls.ts   工具调用折叠分组算法
│   │   ├── quoteDirectives.ts  回应批注按发送来源与编号查找，兼容不带来源的历史标记
│   │   ├── quoteSelection.ts   选区判定器（引用资格纯函数：锚点属性契约 + 拒绝原因决策）
│   │   ├── presentation.ts     展示层格式化（时间戳、时长等）
│   │   ├── extractRunningAgents.ts 提取运行中 Agent
│   │   ├── cliParser.ts        CLI 输出文本解析
│   │   ├── modelConfig.ts      上下文预算配置
│   │   ├── eventFormatter.tsx  事件格式化（含 JSX）
│   │   └── tracer.ts           追踪/调试工具
│   ├── command/                命令领域
│   │   ├── mentionParser.ts    @ 引用解析
│   │   └── slashCommandHelper.ts 斜杠命令辅助
│   ├── session/                会话领域
│   │   ├── types.ts            会话类型定义
│   │   └── preferences.ts      用户偏好
│   └── tool/                   工具领域
│       ├── types.ts            工具类型定义
│       ├── askUserQuestion.ts  AskUserQuestion 输入解析
│       └── requestUserInput.ts RequestUserInput 输入解析
│
├── features/                   业务域（域间零互引；多域共享知识下沉 domain/ui）
│   ├── chat/                   对话（含 tool-card/ 子域与 blocks/ 渲染器）
│   │   ├── buildBubbleItems.tsx    Bubble 渲染项装配（渲染器注入式，票 03）
│   │   ├── ChatWelcome.tsx         空态欢迎页
│   │   ├── CompactProgressBubble.tsx 紧凑进度气泡
│   │   ├── CliOutputDetailDrawer.tsx CLI 输出详情抽屉
│   │   ├── blocks/             各类型渲染器
│   │   │   ├── index.tsx       renderChatBlock 调度器
│   │   │   ├── types.ts        ChatBlockContext 类型（票 03 抽离破环）
│   │   │   ├── renderContext.tsx BubbleRenderProvider 注入上下文（票 03）
│   │   │   ├── TextBlock.tsx / CliOutputBlock.tsx / ReasoningBlock.tsx
│   │   │   ├── AgentEventBlock.tsx / CompactSummaryBlock.tsx
│   │   │   └── ToolCallBlock.tsx / ToolCallGroupBlock.tsx
│   │   ├── userBlocks/         用户气泡 blocks 渲染
│   │   │   ├── UserBlocksView.tsx    block 分发视图（text/image/document/quote）
│   │   │   └── UserBubbleHeader.tsx  气泡 header 附件层
│   │   ├── artifact/           指令产物内联视图（Sandbox App 层）
│   │   └── tool-card/          工具结果展示（对话流呈现子域，票 03 并入 chat）
│   │       ├── index.tsx / knownTools.tsx
│   │       ├── PermissionFooter.tsx / AskUserQuestionFooter.tsx / RequestUserInputFooter.tsx
│   │       ├── ToolDetailDrawer.tsx / AgentDrawerContent.tsx / useAgentSidechain.ts
│   │       └── views/          工具专用视图
│   │           ├── _all.tsx / _results.tsx / types.ts（票 03 类型抽离）
│   │           ├── BashView / DiffView / EditView / MultiEditView / WriteView
│   │           └── ReadDetailView / GlobView / SendMessageView / TeamCreateView …
│   ├── composer/               消息输入（ChatComposer/ComposerInfoPanel 已上提 pages/session/）
│   │   ├── MentionDropdown.tsx / SlashCommandDropdown.tsx / AutoComplete.tsx
│   │   ├── ForegroundTaskCard.tsx / TasksPanel.tsx / BackgroundTaskCard.tsx / TeamAgentCard.tsx
│   │   ├── WorkflowTaskCard.tsx / WorkflowTaskRow.tsx — 一次运行一条，展开阶段和子代理，整停与单停独立
│   │   ├── TaskPanel.tsx / TodoPanel.tsx / ElicitationFormCard.tsx / QueuedMessagesBar.tsx
│   │   └── QuoteChipBar.tsx    引用胶囊（QuoteListCard 视觉词汇见 ui/）
│   ├── files/                  文件浏览与预览
│   │   ├── FileTreeView.tsx / FileContentView.tsx / fileKind.ts / useFileRenderState.ts
│   │   ├── HtmlPreviewView.tsx / ImageContentView.tsx / PdfContentView.tsx / MediaContentView.tsx
│   │   └── EditorRegistry.ts / SaveConflictDialog.tsx
│   ├── review/                 Git 审查（DiffViewer / GitReviewView / DiffTreePanel + pierre 渲染）
│   ├── layout/                 布局
│   │   ├── MainLayout.tsx / MobileMenu.tsx / PageHeader.tsx / navConfig.ts
│   │   ├── SidebarWorkspaces.tsx / MobileWorkspaceList.tsx / AssignWorkspaceModal.tsx
│   │   └── UpdatePrompt.tsx / NotificationPermissionGate.tsx / ReadyNotificationHeader.tsx
│   ├── login/                  登录页角色带
│   │   ├── CharacterBand.tsx / EyeBall.tsx
│   │   └── useCharacterAnimation.ts / useMouseLook.ts
│   ├── terminal/               终端视图
│   │   ├── TerminalView.tsx    终端视图（useCachedInstance 保活）
│   │   └── cachedTerminal.ts   终端实例工厂（xterm + socket 常驻缓存）
│   ├── sketchpad/              画板（SketchCanvas / SketchDrawerHandler / sketch marks）
│   └── settings/               设置组件（SettingRow 行式形态，2026-11-09 重构：PC 全屏接管壳
│       │                       自带分组侧栏 / mobile 入口分组卡 + 子页返回，壳在 pages/SettingsPage.tsx）
│       ├── NotificationSettings.tsx / blocks/（行式原语 SettingRow + SettingGroupCard 无缝分组卡 /
│       │                       GuideSection / PwaCard / DebugSection / settingsDestination）
│       ├── sections/           设置分区（registry.ts 单一真相 + 各 Section 均为即改即存行式；路由布局见 pages/SettingsPage.tsx）
│       └── webtools/           Web 工具子页（RouteCard / ProviderCard / CredentialEditor）
│
├── ui/                         通用组件（零业务知识，2026-10-12 ui 治理定形）
│   ├── base/                   基础件（零业务语义，按性质分 8 组，组内平铺）
│   │   ├── interactive/        IconButton / AppTooltip / HoverSelect / TwoStepConfirmButton / EdgeSwipeBack
│   │   │                       滚动与手势：scrollableInPath（可滚性唯一判据，吃 composedPath 穿透 shadow）
│   │   │                       / bodyScrollLock（自建滚动锁，钉 body 不拦触摸）/ resolveDetentRelease（多档落档）
│   │   ├── layout/             ContentDrawer / OverflowContainer / ErrorBoundary / mobileSheetClass
│   │   │                       AutoHeightHost（shadow 内容自适高）/ overlayLayer（移动浮层层号分配器）
│   │   │                       sheetSurface（移动浮层共享壳：面 / 头部基线 / 抓手 / 图标钮——BottomSheet
│   │   │                       与画板共用，定位与动画编排仍归各自）
│   │   │                       CollapsibleSplitLayout（右栏可收起的双栏分栏，uiarc resizable-panels 封装）
│   │   │                       / usePanelsCollapseSync（外部展开态 ↔ 分栏组收起态双向桥接）
│   │   │                       / MobileSlideSplit（移动端两栏全屏滑动切换；展开接 history 哨兵，手势返回先收起右栏）
│   │   ├── display/            FileChip / FileTypeBadge / FilePathText / AppImage / sourceIcon / toolIcons
│   │   ├── markdown/           Markdown / AutoDetectCodeBlock + 各插件（footnote/latex/mention/slashCommand/directive）
│   │   ├── motion/             ShinyText / ScrambleText / CrossfadeText / PixelLoader / presets
│   │   ├── brand/              Logo / MobiLogo / MobiWordmark / Favicon / brandPaths
│   │   ├── theme/              pierreTheme / useThemeLocaleToggle
│   │   └── sandbox/            SandboxHtmlFrame / sandboxAppHost
│   ├── shared/                 多域共享的业务呈现件（平铺）
│   │                           ContextRing / ContextBreakdown / StatusBar / GoalRow / ToolRowItems /
│   │                           QuoteListCard / ArtifactDirectiveComponents + ArtifactInlineViews / CopyButton /
│   │                           CommentField / SketchEditBadge / present / WorkspaceFormModal / ActionLink …
│   └── openui/  pixel-avatar/  shadcn/   ← 组件体系目录（pixel-avatar 含 sprites/ hooks/）
│
├── pages/                      路由页面壳 + 会话组装域
│   ├── LoginPage.tsx / NewSessionPage.tsx / SessionDetailPage.tsx
│   ├── SessionsLayout.tsx / SettingsPage.tsx
│   └── session/                会话组装链（组装权归 pages 层，票 03 上提）
│       ├── SessionDetail.tsx / ChatPane.tsx / InspectorPane.tsx / WorkspaceSplitter.tsx
│       │                           WorkspaceSplitter：桌面 = 聊天 ↔ 检查器双可收起分栏组（uiarc resizable-panels）
│       ├── ChatContainer.tsx / ChatComposer.tsx / ComposerInfoPanel.tsx
│       ├── SessionPageHeader.tsx / SessionContextPopover.tsx / LiveSystemNoticeBar.tsx / TerminalTabLabel.tsx
│       └── inspectorActions.tsx / InspectorEmptyState.tsx / SessionCreating.tsx
│
└── styles/                     全局样式
    ├── antd.css                Ant Design 覆盖
    ├── base.css                基础样式
    ├── fonts.css               字体
    ├── highlight.css           代码高亮
    ├── markdown.css            Markdown 渲染样式
    ├── modes.css               模式样式
    ├── scrollbar.css           滚动条样式
    └── variables.css           CSS 变量
```

## 路由结构

```mermaid
graph TD
    Root["rootRoute<br/>App（认证守卫 + SSEProvider）"]
    Login["/login<br/>LoginPage"]
    Main["mainLayout<br/>MainLayout（三栏布局）"]

    Root --> Login
    Root --> Main

    Main --> Index["/ → redirect /sessions"]
    Main --> SessionsLayout["/sessions<br/>SessionsLayout（侧边栏 + 内容）"]
    Main --> NewSession["/sessions/new<br/>NewSessionPage"]
    Main --> Settings["/settings<br/>SettingsPage（PC 左侧分区导航 / mobile 子页返回）"]

    SessionsLayout --> SessionList["/sessions/<br/>SessionsPage（会话列表）"]
    SessionsLayout --> SessionDetail["/sessions/$sessionId<br/>SessionDetailPage"]

    Settings --> SettingsIndex["/settings/<br/>SettingsIndex（入口列表，mobile 首屏）"]
    Settings --> Notifications["/settings/notifications<br/>NotificationsSection"]
    Settings --> WebTools["/settings/web-tools<br/>WebToolsSection"]
    Settings --> Debug["/settings/debug<br/>DebugSectionRoute"]
```


| 路径                        | 页面                             | 说明                                                      |
| ------------------------- | ------------------------------ | ------------------------------------------------------- |
| `/login`                  | LoginPage                      | 登录页（无 MainLayout）                                       |
| `/sessions`               | SessionsPage                   | 会话列表，左侧工作区分组 + 「最近」侧边栏，右侧列表                             |
| `/sessions/$sessionId`    | SessionDetailPage              | 会话详情，支持聊天/文件/终端三个视图                                     |
| `/sessions/new`           | NewSessionPage                 | 新建会话向导                                                  |
| `/settings`               | SettingsPage（SettingsPage.tsx） | 设置 layout 路由：PC ≥992px 左侧 200px 分区导航，mobile 入口列表 + 子页返回 |
| `/settings/`              | SettingsIndex                  | 设置入口列表（mobile 首屏，含状态徽标）                                 |
| `/settings/notifications` | NotificationsSection           | 通知分区（包 NotificationSettings）                            |
| `/settings/web-tools`     | WebToolsSection                | Web 工具分区（路由卡 + provider 卡 + 凭据编辑器）                      |
| `/settings/debug`         | DebugSectionRoute              | 调试分区（未解锁渲染空分区）                                          |
| `/settings/plugins`       | PluginsSection / PluginDetail  | 按系统、个人与工作区查插件安装；详情按 Skill 与 MCP 分组                      |
| `/settings/skills`        | SkillsSection                  | 独立技能管理及只读插件技能                                           |
| `/settings/mcp`           | McpSection                     | 普通 MCP 管理、只读插件 MCP 与逐行拨测结果                              |


设置搜索在 PC 侧栏和移动入口共用静态索引，同时匹配分区和具体设置项。具体结果用 URL hash 指向震动开关、指定服务商的 API Key 编辑区或当前 MCP 页头操作；控件就绪后仅在没有后续操作时滚动、聚焦，不触发写入或强制检查。继续输入、重聚焦、键盘操作、点击或滚动会取消尚未完成的定位；再次选择同一结果可以重新定位，不增历史记录。移动端返回设置列表保留本次搜索词，离开设置后清空。

三页共用 [插件清单与连接状态 API](../daemon/web/api/mcp.md)。插件 Skill 行在技能管理页和插件详情中与普通技能行是同一种交互：整行可点、可用键盘触发，就地打开同一个只读正文面板；「由 … 提供」仍定位到插件详情。正文按 `workspaceId`、`instanceId` 和 `definitionKey` 按需读取，不装配应用动作或交互围栏，不自动加载外部资源。

只有打开市场插件详情才额外查询版本不兼容诊断，按视角和安装实例隔离。Claude Code 明确因版本拒绝加载该实例时，详情顶部显示检查版本和所需范围，原启用意图保持不变。没有可确认的诊断则不显示提示；不宣称插件兼容或会话已加载。

同一工作区中，daemon 用 `displayGroupId` 确认是同一份插件内容时，三页只显示一行，插件详情保留各安装范围的说明。不同版本或定义仍分开，列表提示版本和范围。旧链接打开的是指定的原安装实例；MCP 行只读该实例的状态和工具，不借用同组其他实例的结果。

技能和 MCP 管理页在搜索与深链定位前过滤当前视角明确停用的插件子项；无法确认启用状态的仍展示并标注。插件详情保留未启用插件的子项及 Skill 正文，但不提供停用 MCP 的「查看连接状态和工具」跳转。非停用 MCP 的跳转用视角、安装实例和定义键精确定位，不按短名称匹配。

MCP 页打开、切视角和回到前台时查询连接状态，由 daemon 判断是否复用缓存。检查时逐行更新；同配置的旧状态标「上次结果」，新结果覆盖对应行，终态停止轮询且不沿用历史。对已连接的服务，详情将 `skippedTools` 与可用工具分开，显示跳过数量、名称和本地化原因；这不是连接失败，没有诊断时不显示该段。

## 数据流

### 实时事件流（SSE）

```mermaid
sequenceDiagram
    participant daemon as daemon SSEManager
    participant SSEClient as SSEClient
    participant Provider as SSEProvider
    participant QC as React Query Cache
    participant Store as messageWindowStore
    participant UI as UI 组件

    daemon->>SSEClient: SSE 事件流
    SSEClient->>Provider: SyncEvent
    Provider->>Provider: handleSyncEvent()

    alt session-updated（心跳/状态变化）
        Provider->>QC: patchSessionCache()（setQueryData）
        QC->>UI: 自动 re-render
    else message-received（新消息）
        Provider->>Store: ingestIncomingMessages()（messageWindowStore 入窗）
        Store->>UI: useSyncExternalStore 自动 re-render
    else messages-submitted（排队消息已推送给 Claude Code）
        Provider->>Provider: markMessagesSubmitted()（lifecycle 翻为 pushed，缓存就地修补）
        QC->>UI: 自动 re-render
    else message-withdrawn（撤回刚发消息，批次 A）
        Provider->>Provider: messageWindowStore 乐观移除该 localId 及其后全部行<br/>+ composer 回填（deserializeSegments(blocks)，失败兜底 originalText）
        QC->>UI: 自动 re-render
    else session-added / session-removed
        Provider->>QC: invalidateQueries(sessions) / workspaceViews 批失效
        QC->>UI: 刷新列表
    else workspace-added / workspace-updated / workspace-removed
        Provider->>QC: invalidateQueries(workspaces) / workspaceViews 批失效
        QC->>UI: 刷新工作区与列表
    end
```

**关键设计决策**：

- `session-updated` 使用 `setQueryData` 直接修补缓存，避免心跳触发 API 请求
- `message-received` 直接写入 `messageWindowStore`（SSE 增量入窗，`useMessages` 经 `useSyncExternalStore` 自动重选），不走 React Query；断连期间错过的行由下文「断连缺口补拉」补齐
- `messages-submitted` 使用 `markMessagesSubmitted` 就地修补缓存（把命中 localId 的消息 `lifecycle` 翻为 `'pushed'`、`lifecycleAt`/`positionAt` 跳到 submittedAt），避免 refetch 抖动
- `message-withdrawn`（撤回，#53）走乐观移除 + 回填，与 daemon `softDeleteMessagesFrom` 无上界对齐；会话未打开时只落 store 移除、跳过回填（composer 不在场，不覆盖用户输入）
- 失效操作通过批处理（16ms 防抖）合并，避免高频事件导致多次 API 请求；列表失效分 `sessions` / `workspaceViews`（workspaces / workspaceSessions / recentSessions 三个 key）等 scope 批量执行
- `workspace-removed` 后名下会话已被 daemon 解绑进「最近」，与 `session-*` 共用 `workspaceViews` 批失效
- **sessions 单一数据源**：`useWorkspaceSessions` / `useRecentSessions` 的 queryFn 把分页会话 upsert 进全局 sessions 缓存（`mergeSessions`），列表只持 sessionIds——列表数据永远是全局缓存的视图而非独立副本

#### 断连缺口补拉（消息窗口）

daemon 的 broadcast 不重放断连期间的事件：`message-received` 错过一次就是窗口里的一段空洞，表现为「工具卡片只剩裸 `Tool` 行」（`tool_use` 行缺失，迟到的 `tool_result` 建了占位块）、「回到旧设备后中段消息缺失、刷新才恢复」。缺口欠账、补齐与失败重试编排都收在 `messageWindowStore`，`SSEProvider` 只上报连接事件：


| 时机                                                             | 动作                                                                                                         |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `connection-changed { connected: false }`；`SSEProvider` 卸载（登出） | `noteConnectionGap()`：连接纪元 +1、订阅标记作废，给每个**已建立的窗口**记一笔欠账（`pendingGap`）。欠账归窗口而不归「当前路由的会话」——窗口离开会话页不清，缺口是连接级的 |
| `connection-changed { data: { subscriptionId } }`              | `noteSubscribed()` + `syncRenderedMessageGaps()`：只补**在场**（有 `useMessages` 订阅者）且欠补的窗口                       |
| 回前台，且订阅仍有效                                                     | `syncRenderedMessageGaps()`：后台补拉失败 / 重试用尽的窗口再补一轮                                                           |
| 进入一个欠补的会话页                                                     | `useMessages` 挂载时触发同一轮次（不重新首拉）                                                                             |
| 拉取落定时窗口仍欠账、而订阅已确认                                              | `syncIfStillOwing()`：不等下一次连接事件，立即补一轮（见下「拉取可能跨过订阅确认」）                                                       |


- **窗口的服务端背书（`serverBacked`）决定「窗口里的行能不能信」**：`hasFetchedLatest` 只表示首拉已落定（失败也置位，用于防重入与页面占位），`serverBacked` 才表示窗口内容被一次成功拉取证实过，两者分工不同。`all=true` 订阅给**每个活跃会话**都建窗口——会话页从未打开，SSE 也已经往窗口里攒了行；这些行只在同一段已确认的订阅之内连续，其间断过连就有洞，而断连不给未建立的窗口记欠账。因此：
  - **首次成功拉取以服务端为准**：页底之前的落库行整体让位（不 merge、不向前翻页，只发 1 个请求），等同刷新后的首屏，更早历史回落为上滚按需加载；页底之后的实时行与未落库行（乐观消息 / 流式快照）保留。否则攒行会悬在最新页上方，上滚游标指向窗口最老一行，中间那段永远补不回来——「进入会话页，列表中段缺一段」，页面开得越久、断连越多洞越多
  - **无背书窗口的拉取失败不再什么都没发生**：失败 = 什么都没证实，补记一笔欠账（`anchorAt: null`，无前沿可衔接，补拉即按刷新语义重取最新页），交给补拉轮次按退避重试；有背书的窗口失败才沿用「窗口内容未变、此前的连续性结论仍成立」的旧规则
- **锚在服务端的订阅确认，不在 `onopen`**：daemon 在 `manager.subscribe` 之后才写出带 `subscriptionId` 的 `connection-changed`（`routes/events.ts`）；`onopen` 只代表响应头到达，订阅登记之前发出的拉取，其快照与登记时刻之间落库的行两头都够不着。因此只有「发起于订阅确认之后、且期间未再断连」的拉取成功才销账；订阅确认之前建立的窗口（冷启动直进会话页）视同欠账，确认后补一次。
- **拉取可能跨过订阅确认**：补拉的触发点一律按订阅确认结算，但拉取可能先于确认发出、却在确认之后才返回——确认事件到达那一刻窗口还不欠账，那一轮补拉空转，欠账记在确认之后就再没有连接事件来触发（订阅一直有效时首拉失败同理）。所以每次拉取落定后检查一次：仍欠账且订阅已确认 → `syncIfStillOwing` 立即补一轮；补拉自身的失败不从这里续排（走退避重试，否则失败即重排、退避形同虚设）。
- **衔接锚点取 `positionAt`，在断连那一刻定格**：重连后实时行会先于补拉入窗，届时窗口尾部已越过缺口，不能现取。`positionAt` 是服务端分页的真实顺序；排队消息被消费时 `position_at` 跳到消费时刻而 `seq` 不变，按 `seq` 判衔接会被这类跳变行骗过。
- **补齐规则**（`fetchLatestMessages` 与 `syncMessageGap` 共用 `loadLatest`）：从最新页沿时间线向前翻，直到页底**严格**落到断连前沿之前（或历史穷尽）。游标取页底行，不取服务端按「页内最小 seq」给的 `nextBeforeSeq`（跳变行会把本页大半重拉一遍）；首页额外钉入的未提交排队行不在分页范围内，不参与页底判定。翻满 `GAP_FILL_MAX_PAGES`（5 页）仍没翻到前沿 → 放弃衔接，窗口以拉到的最新几页为界，更早内容回落为上滚按需加载（等同刷新后的首屏）。
- **超时加在「屏幕上已有内容」的拉取上**（`PAGE_FETCH_TIMEOUT_MS`，缺口补拉与上滚翻页每页各自 30s）：axios 默认不超时，手机唤醒瞬间的黑洞请求会一直占着在途位（补拉）或分页锁（上滚，加载态常驻）；首拉被误超时则会让慢网络下的会话页落成空列表，故首拉不设。
- **上滚游标（`oldestSeq`）取时间线上最老一行的 `seq`**，不取窗口内最小 `seq`：跳变行的 `seq` 小、位置在窗口尾部，以它为游标服务端返回的是已加载过的最新一段，上滚永远翻不出更早的行。游标行之前已无行时以空页为准收掉 `hasMore`。
- **对账（`reconcileLatestMessages`）以响应替换窗口，但留下比响应新的行**：等待响应期间入窗、或被实时事件换新的行（rewind 之后的新回复、流式快照）不随替换丢失；请求前就在窗口里且没变过的行仍以响应为准（服务端已删的照样移除）。补记欠账的前沿取「响应顶部」，不被这些实时行推高。
- **在途请求的复用与让位**：补拉只复用「发起于订阅确认之后、同一连接纪元」的在途请求，否则登记新 generation 让位，旧请求返回时自会判废。
- **失败不销账**：失败 / 超时 / 被取代都保留欠账。一轮下来仍有窗口欠补 → 按 `GAP_RESYNC_RETRY_DELAYS_MS`（1s / 3s / 10s）退避重试；用尽之后分两种：窗口里**已有服务端内容**的维持「用尽即止」（屏幕上有东西，等下次重连 / 回前台 / 重进会话页再补），窗口里**还没有服务端内容**的（首拉一直失败，页面是失败态）转入 `GAP_RESYNC_KEEPALIVE_MS`（30s）慢速续试——否则只是消息接口恢复得慢而连接没断时，页面会一直空到下次触发。慢速续试与退避重试同一套约束：只补在场窗口、到点在后台不补、断连即作废；30s 一发不构成请求风暴。
- **失败时页面不能看着像新对话**（`latestLoadFailed`）：首页拉取失败、而窗口里还没有服务端证实过的内容时置位。此刻 `hasFetchedLatest` 也已置位，单看它会落回「空会话」欢迎语，或「只有几条实时消息」，两者都在误导——其实是历史没加载出来。`ChatContainer` 据此渲染整屏失败态 + 重试（窗口为空时取代欢迎语），或列表顶部的失败提示条（已有实时行时，列表照常可用）；下一次成功拉取即撤下。`useMessages.retryLatest` 是手动重试入口（已有在途拉取时复用它，不重复发）。
- **进会话页时整页都加载不出来**走另一条路：会话详情查询失败时 `SessionDetail` 渲染错误卡，按成因分三类（`core/data/api/client.ts` 的 `classifyRequestFailure`）。服务端明确说不存在（404 / 410）才是「会话不存在或已被删除」+ 返回首页；断网 / 5xx（`unreachable`）是「无法连接到服务器」+ 重试——会话还在，连通恢复后自动重新加载（react-query 的联网 / 回前台重取，SSE 重连对账也会失效本查询）；其余 4xx 展示服务端给的原因。
- **未变行不换新对象**：合并时内容未变的行复用既有行对象（`core/lib/messages.ts` 的 `reuseUnchangedMessages`），例行重连、冷启动确认后的对账不会让整列表因新引用白重渲染一遍。

### 通知与权限引导

- `SSEProvider` 分派前后台通知：前台审批进入审批信箱，卡片有 `requestId` 时只认 `session.agentState.requests` 中的原请求；原请求消失便收起。普通完成提醒进 `readyNotificationStore`，按会话去重，由 `ReadyNotificationHeader` 提供页头下的浮动胶囊。手机打开导航菜单时，同一枚胶囊浮在菜单标题行的留白处，不挤占标题或菜单项空间，也不留被遮罩盖住的可点击副本；移动菜单在锚定弹层之下使用固定层号，不参与通用浮层的动态排序。单条点按直达，多条展开选择；胶囊收起不清会话未读角标。系统通知和降级路径仍由 SSE 层处理。
- 登录和主界面共用 `FeedbackViewport` 的 UIArc Toast Stack；短反馈从顶部向下展开，按 ID 更新，可带一个动作。仅收拢后的可读首条消耗展示时间；被叠住、在队列中或可视空间不足时暂停，恢复可读再继续；只对仍在队列中的首条测量可读空间；最后一条离队后停止测量，让已退出交互的卡片播完淡出。空栈保留播报容器。React 调用方用 `usePageFeedback`，非 React 操作在开始时用 `capturePageFeedback` 捕获发布器，登录表单独用 `captureLoginFeedback`。退出登录同步清空队列并使旧代次发布器失效。该队列不接收会话完成、断连、待审批或系统通知。
- 后台 SSE 提醒和设置页「发送测试通知」共用 `showSystemNotification`，Service Worker 就绪沿用统一的 10 秒等待上限。后台 SSE 等待超时或显示失败才回落到页面，晚于超时就绪不会补发第二份系统通知。daemon Web Push、系统通知载荷和点击协议不变。
- 删除会话成功后，桌面和手机共用 `notifySessionDeleted` 呈现结果：保留工作树与保留原对话记录可以同时提示，均未保留时才显示普通成功。关闭、跳转与缓存清理由各入口负责。
- `NotificationViewport` 在组件层统一把通知固定挂到 `body`，不进入调用方的布局或裁切容器，透明区域不拦指针。`Alert` 单独使用也会自行浮动；`PageFeedbackPlacement` 通过 `AlertViewport` 让断连 Alert 和完成胶囊共用一个浮层，以可见聊天页头的底边定位，无聊天页头则回落应用壳。切换锚点只移动浮层。重复断连只保留一份，关闭只隐藏本次，重连静默撤下；补拉与重试不变。
- `ApprovalNotificationHost` 与短 Toast 都使用 `NotificationViewport`，保留原 React 上下文，不重建主题或 Query 根。审批卡桌面靠右、手机居中，可按可用高度滚动，不受普通 Toast 的倒计时和队列淘汰影响。审批卡和短 Toast 在缺省位置依次避让前面的浮层，不影响页面尺寸。显式 `placement` 选择独立的视口落点，不参与这条默认堆叠。
- 点击前台通知跳转时，若移动菜单仍在场，等其离场后再执行；切到桌面而直接卸载菜单时，当场结算已登记的导航，不等离场回调。
- `ChatContainer` 发现已成功完成的非空回合后，`NotificationPermissionGate` 才可在输入区上方提示。浏览器权限仍为 `default` 且未跳过时才显示，用户点按后才发起授权；关闭浏览器提示不等于主动跳过，仍可重试。引导不查询 daemon 的订阅状态；通知设置页仍读取订阅状态。

### 阅读与审查状态

- 切换会话时保存可见消息锚点、视口相对偏移以及已加载的最旧历史游标。锚点被数据窗口裁掉时，返回后沿分页游标补回连续历史再定位；锚点消失或补拉无进展、超过 32 页或等待 5 秒时，退回最新消息。
- 审查用封口归档身份隔离文件清单、patch、全文和展开状态。「上一轮」经总览解析；变更卡携带 `archiveId` 时直接请求该归档，由文件接口确认是否过期，不使用总览缓存猜测。封口卡片到达后使本会话总览失效；断线恢复也会对账。

### 消息渲染管线

消息渲染分为两层：**领域层归约**（domain）和 **UI 层渲染**（components）。

```mermaid
flowchart LR
    API["REST API<br/>DecryptedMessage[]"]
    Reducer["domain/chat/<br/>reducer + reconcile"]
    Blocks["ChatBlock[]"]
    Group["groupToolCalls()<br/>折叠分组"]
    Bubble["buildBubbleItems()<br/>Bubble 渲染项"]

    API -->|"useMessages"| Reducer --> Blocks --> Group --> Bubble
```

**领域层**（`domain/chat/`）负责纯数据转换：

1. `reducer.ts` — 将原始消息事件归约为 ChatBlock 列表
2. `reducerTools.ts` — 隐藏/转换特定工具调用（如 change\_title → title-changed 事件）
3. `reconcile.ts` — 消息去重、排序、合并
4. `normalize.ts` / `normalizeAgent.ts` / `normalizeUser.ts` — 消息标准化
5. `groupToolCalls.ts` — 连续可折叠工具调用分组
6. `systemNotice.ts` — 统一解释原生通知：输出聊天提示的通用文案与样式、临时页头原文或隐藏；渲染不认识原生标签

**UI 层**（`features/chat/`）负责渲染：

1. `ChatContainer.tsx` — 编排容器，消费 useMessages 数据
2. `buildBubbleItems.tsx` — 将 GroupedBlock\[\] 转为 Bubble 渲染项
3. `blocks/` — 各类型 ChatBlock 的渲染器

消息类型映射：


| ChatBlock 类型      | 渲染方式                                                |
| ----------------- | --------------------------------------------------- |
| `text`            | Markdown 文本气泡                                       |
| `reasoning`       | 可折叠思考过程                                             |
| `tool-call`       | ToolCard 组件（根据工具名选择视图）                              |
| `tool-call-group` | 折叠的工具调用组（Think 组件，默认收起）                             |
| `cli-output`      | CLI 输出块                                             |
| `summary`         | 会话摘要                                                |
| `event`           | 系统事件（API 错误、耗时统计、无法加载旧记录时的继续提示）                     |
| `system-notice`   | 普通提示用无底色、无边框的说明行；执行被阻断时与 `ErrorEventCard` 共用中性细描边卡片 |


Claude Code 配置损坏时，`ErrorEventCard` 显示一张包含文件路径与备份线索的卡片，不生成轮次概要或自动修复。普通恢复找不到旧记录时，聊天时间线显示继续提示，刷新后仍可见；只切换原生对话，不替换 Mobi 会话或清历史。

原生 `SendMessage` 是工具卡的专属状态：`reducerTimeline.ts` 按工具调用 ID 核对原生工具结果，再按 `msg_id` 归并持久附注。卡片默认标记「已进入对方收件箱」，后续按通知更新；迟到的「等待对方放行」不覆盖终态。孤立附注不渲染，不影响 Mobi 自有发送工具。

Auto 审查结果也只补充原工具行，按工具调用 ID [核对持久化证据](../message-lifecycle.md#auto-审查结果的工具行投影)；不创建审批卡或轮次提示。

### Agent 消息渲染

Agent 工具（`Task` / `Agent`）是渲染复杂度最高的部分，有内联渲染和 Drawer 详情两条路径，sidechain 子对话通过双数据路径获取。

详细架构见 [→ Agent 消息渲染](agent-rendering.md)

### 流式逐字渲染

流式回复的"打字机"逐字效果横跨 CLI → daemon → Web 三层，有多个 dev-only 隐蔽坑（StrictMode 下 raf 被 cleanup 取消、snapshot/full 的 localId 不一致导致重 mount 等）。

详细架构、关键决策与调试方法见 [→ 流式逐字渲染](streaming.md)

### OpenUI 渲染层

fenced `openui` 代码块渲染为可交互 UI（Intelligent UI Native 层），含两条回灌回路：操作发消息（档②）、操作状态随 agent turn 原地更新（档③）。

详细架构见 [→ OpenUI 渲染层](openui.md)

### 工具调用折叠

消息渲染管线中，工具调用经过两层过滤后再展示：

#### 隐藏层（reducer 阶段）

`domain/chat/reducerTools.ts` 的 `isHiddenTool()` 在消息归约时直接跳过以下工具，不生成 `tool-call` block：

- `ToolSearch`、`EnterPlanMode` / `exit_plan_mode`
- `TaskCreate` / `TaskUpdate` / `TaskList` / `TaskGet` / `TaskOutput` / `TaskStop`
- `mcp__mobi-core__change_title`；历史名 `mcp__mobi__change_title` / `mobi__change_title` 一并保留（老会话消息已按旧全名落库）

其中 `change_title` 转为 `title-changed` 事件，`EnterPlanMode` 转为 `plan-mode-entered` 事件，其余静默忽略。

#### 折叠层（渲染阶段）

`domain/chat/groupToolCalls.ts` 的 `groupCollapsibleToolCalls()` 对连续的可折叠工具调用进行合并收起：

**可折叠工具**：`Bash`、`shell_command`、`Read`、`Glob`、`Grep`，以及所有 `mcp__` 前缀的 MCP 工具

MCP 工具按 server 分组计数，标题格式为 `"Called {server} N times"`（server 名称中 `_` 替换为 `:`），如 `"Called plugin:chrome-devtools-mcp:chrome-devtools 4 times"`。

**核心概念 — Zone**：连续相邻的可折叠工具调用（不论状态）。Zone 边界由非可折叠工具或非 tool-call block 打断，边界稳定，不随工具状态变化而分裂或合并。

**分组规则**：


| 状态                              | 处理                       |
| ------------------------------- | ------------------------ |
| `completed`（≥ 2 条）              | 合并为 `ToolCallGroup`，默认收起 |
| `completed`（&lt; 2 条）           | 单独展示                     |
| `running` / `pending` / `error` | 在折叠组之后单独展示               |


**渲染顺序**：`[Fold(completed)] + [non-completed 逐个展示]`，各自保持原始相对顺序。

**折叠组标题**：按类别统计 completed 工具，生成自然语言摘要（如 "Run 3 shell commands, read 2 files"），由 `formatGroupTitle()` 格式化。

**数据流**：

```
ChatBlock[]
  → groupCollapsibleToolCalls()    // 纯函数，O(n) 扫描
  → GroupedBlock[]                 // ChatBlock | ToolCallGroup
  → buildBubbleItems()             // 遍历 GroupedBlock[]
  → BubbleItemBase[]
```


| 文件                                            | 职责                     |
| --------------------------------------------- | ---------------------- |
| `domain/chat/groupToolCalls.ts`               | Zone 检测 + 分组算法 + 标题格式化 |
| `domain/chat/reducerTools.ts`                 | `isHiddenTool()` 隐藏判断  |
| `features/chat/blocks/toolCallGroupBlock.tsx` | 折叠组渲染（Think 组件，默认收起）   |
| `features/chat/buildBubbleItems.tsx`          | 调用分组函数，分发到渲染器          |


### API 交互

```mermaid
flowchart LR
    subgraph Hooks层
        Q["hooks/queries/<br/>数据查询"]
        M["hooks/mutations/<br/>数据变更"]
    end

    subgraph API层
        Client["api/client.ts<br/>createMobiApi()"]
    end

    subgraph daemon
        REST["daemon WebServer<br/>HTTP REST"]
    end

    Q --> Client --> REST
    M --> Client --> REST
```

API client 是一个工厂函数 `createMobiApi()`，返回类型化的 API 方法对象。\
所有请求自动附加 JWT token，401 响应触发登出跳转。

会话恢复通过 `core/data/sessionResume.ts` 的聚焦 interface 进入：module 负责调用恢复端点、返回 daemon 确认的权威会话 ID，并统一失效来源/结果会话详情、全局会话列表和工作区视图。`useSessionActions`、动作链接以及桌面/移动侧边栏只保留各自的路由、反馈和动作重放。

## 状态管理策略

Web 端区分三种状态，使用不同的管理方案：


| 状态类型          | 管理方式                   | 示例                    |
| ------------- | ---------------------- | --------------------- |
| **服务端状态**     | TanStack Query         | 会话列表、消息、机器列表          |
| **客户端 UI 状态** | Zustand store          | 主题、语言、侧边栏开关、视图模式      |
| **认证状态**      | Zustand + localStorage | JWT token             |
| **URL 状态**    | TanStack Router        | 当前会话 ID（`$sessionId`） |


**注意**：服务端状态不存入 Zustand，统一由 TanStack Query 管理。SSE 事件直接更新 Query 缓存，UI 自动响应。

### Zustand Store 列表


| Store                       | 职责                                                                                       |
| --------------------------- | ---------------------------------------------------------------------------------------- |
| `useAuthStore`              | JWT token（localStorage 持久化）                                                              |
| `useUiStore`                | UI 状态（主题、语言、侧边栏、视图模式）                                                                    |
| `useChatBlocksByIdStore`    | 会话级 ChatBlock 缓存（按 sessionId 索引）                                                         |
| `useBackgroundTasksStore`   | 后台任务状态                                                                                   |
| `useRunningAgentsStore`     | 运行中 Agent 状态                                                                             |
| `useTeamAgentsStore`        | Team Agent 状态                                                                            |
| `useNotificationBadgeStore` | 通知角标未读状态                                                                                 |
| `useWorkspaceStore`         | Inspector 面板状态（按 sessionId 隔离：tabs、activeTabId、布局，及 tab 的视图状态 `viewState` 如 PDF 缩放/滚动比例） |


## 布局体系

```
┌─────────────────────────────────────────────────┐
│ MainLayout                                       │
│ ┌────┬────────────┬──────────────────────────┐  │
│ │    │            │                          │  │
│ │Rail│ Content    │    Content Area          │  │
│ │Nav │ Sidebar    │    (页面内容)             │  │
│ │    │ (会话列表) │                          │  │
│ │ 📋 │            │    ChatContainer          │  │
│ │ ⚙️ │            │    FileView               │  │
│ │    │            │    TerminalView           │  │
│ └────┴────────────┴──────────────────────────┘  │
└─────────────────────────────────────────────────┘
```

- **RailNav**：固定宽度图标导航栏，支持桌面/移动自适应
- **ContentSidebar**：可折叠的内容侧边栏，展示工作区分组会话列表 + 「最近」区（SidebarWorkspaces）
- **Content Area**：主内容区域，根据视图模式切换聊天/文件/终端

移动端时 RailNav 替换为汉堡菜单（MobileMenu），ContentSidebar 变为全屏覆盖。

聊天页与归档状态页共用会话页头。手机聊天页的菜单、标题、检查器是三个独立胶囊，按下或展开时仍保留不透明底色；标题单行截断，用量小环按需放在行尾，标题按钮的可访问描述包含用量百分比。手机聊天画布与系统栏共用配色，浅色输入卡保留细描边。点击标题胶囊任一处打开无尖角会话名片，查看工作区、会话状态、配置、工作环境、工作树、分叉和用量明细；面板按锚点所在侧的可用高度限高，隐藏滚动条但保留滚动。Git 分支只在名片显示；归档入口可查看名片，但不挂聊天区或压缩动作。桌面仍点头像看名片，输入栏里的独立用量环可用键盘打开。

桌面和手机会话页的渐隐带跨过页头、输入栏与阅读区的交界：页头在标题下沿附近收为画布实底，底部在输入卡上半部收为实底。页头过渡带总深 36px（向控件区内 14px），输入栏过渡带常态总深 66px（向控件区内 38px、向阅读区侧 28px）。底部使用独立的渐隐曲线，让正文在被输入卡遮住前就明显减淡。两端只使用底色渐变，不对滚动内容做背景模糊；输入卡自身仍使用不透明底色。消息滚动盒可以绘制到两层后方；页头和输入栏仍参与布局，各自的实际高度同步为列表首尾内衬和 `scroll-padding`。因此首尾停靠、分页阈值、补页和阅读锚点仍以原来的页头与输入栏之间为准。状态气泡、历史失败重试及回到底部按钮锚在原阅读区；两端装饰层不拦截交互。贴底时，只有消息实际增高才走平滑追赶；输入栏等改变阅读区边界时，末行随边界同帧贴底。上翻历史时仍保留阅读锚点。

手机名片和桌面用量入口共用会话页的 `useCompactAction`。快捷压缩从提交起禁止重复操作，包括 HTTP 已受理但执行状态尚未回报的窗口；按本次发送的 `localId` 核对命令终态或撤回，或核对本次发送之后的手动压缩完成事件。请求失败且尚无服务端回显时允许重试。不改变压缩资格和服务端协议。

移动布局的会话输入栏共用一个编辑器和草稿：开始编辑或有未发送的文字／附件／引用时展开；操作工具只维持已有形态。简版只留附件、编辑框和发送／停止动作，编辑框按动作行实测边缘让位，占位文字和两端动作都对齐输入卡中线。两态使用同一条底部动作轨，权限、模型和输出风格保留位置、只淡入淡出；简版和刚展开但仍完全透明的工具都不可点击或聚焦。会话页输入栏的权限模式、模型设置和输出风格通过 `showChevron={false}` 隐藏外层开合箭头；新建会话页和模型面板内的选择器沿用默认显示。

Android Chrome 的键盘避让由浏览器按 `interactive-widget=resizes-content` 缩放布局，页面不主动开启覆盖模式、不按历史键盘高度预抬。跟随状态下，窗口缩放时按新的滚动盒尺寸即时贴底；原生视口如果只提供起止高度，页面不插值模拟键盘轨迹。宽度变化保留已有实测布局缩量及其所属编辑器，后续同宽恢复高度才确认收键盘；布局预测归零不算收起。历史分页补偿后，没有新增滚动位移的迟到 scroll 不重拍快照，图片等内容增高仍由布局观察补偿。

手机的下一轮建议单独放在输入卡上方，不改变简版胶囊高度；点选回填到同一个编辑器，关闭不改草稿。桌面下一轮建议替换默认空段落的占位文案，不占额外高度；按 Tab 或右方向键只回填草稿，不发送。空代码块等带结构的文档不展示或采纳建议，斜杠和文件候选按键仍优先。

## 关键文件速查


| 需求          | 文件                                                                                                  |
| ----------- | --------------------------------------------------------------------------------------------------- |
| 添加新页面       | `src/app/router.tsx` + `pages/` + `src/features/layout/navConfig.ts`                                |
| 添加新 API 端点  | `core/data/api/client.ts` + `core/data/api/types.ts`                                                |
| 添加新数据查询     | `core/data/hooks/queries/` + `core/lib/queryKeys.ts`                                                |
| 添加新工具卡片视图   | `src/features/chat/tool-card/views/` + `src/features/chat/tool-card/knownTools.tsx`                 |
| 修改消息归约      | `domain/chat/reducer.ts` + `domain/chat/reducerTools.ts`                                            |
| 修改消息渲染      | `features/chat/ChatContainer.tsx` + `features/chat/blocks/`                                         |
| 修改 SSE 事件处理 | `core/providers/SSEProvider.tsx`                                                                    |
| 修改主题        | `core/config/theme/tokens.ts` + `core/config/theme/components.ts`                                   |
| 添加新 UI 组件   | 基础件 → `src/ui/base/<组>/`；多域共享业务件 → `src/ui/shared/`；registry 组件 → `src/ui/shadcn/`（见 web.md「组件选型」章） |
| 添加领域逻辑      | `domain/` 对应子目录（chat/command/session/tool）                                                          |