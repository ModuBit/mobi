# Web 编码规范

适用于 `web/` 包（React 19 + Ant Design X + TanStack）。

## 目录结构

> 2026-10-12 src 分层治理（票 01–04）定形。依赖只许向下
> `app → pages → features → ui → domain → core`，depcruise 强制
> （[`.dependency-cruiser.js`](../../.dependency-cruiser.js) / [`.dependency-cruiser.web.js`](../../.dependency-cruiser.web.js)）。

```
src/
├── app/                     ← 组装层：App / main / router / routeChunks / MainLayoutHost / dev*（唯一可引一切）
├── pages/                   ← 路由页面壳 + 会话组装域
│   ├── LoginPage / NewSessionPage / SessionDetailPage / SessionsLayout / SettingsPage
│   └── session/             ← 会话组装链（ChatPane / InspectorPane / SessionDetail /
│                              WorkspaceSplitter / ChatContainer / ChatComposer / ComposerInfoPanel）
├── features/                ← 业务域（域间零互引；多域共享知识下沉 domain/ui）
│   ├── chat/                ← 对话（含 tool-card 子域与 blocks/ 渲染器）
│   ├── composer/ files/ layout/ login/ review/ settings/ sketchpad/ terminal/
├── ui/                      ← 通用组件层（不得向上引 features/pages）
│   ├── base/                ← 基础件（零业务语义；按性质分 8 组，组内平铺）
│   │   └── interactive/ layout/ display/ markdown/ motion/ brand/ theme/ sandbox/
│   ├── shared/              ← 多域共享的业务呈现件（平铺）
│   └── openui/ pixel-avatar/ shadcn/     ← 组件体系目录（内部结构自洽）
├── domain/                  ← 纯逻辑（零 React / 零 JSX / 零 i18n runtime / 零 antd）
│   ├── chat/ command/ session/ tool/ sketch/ …
├── core/                    ← 基础设施（零 UI 组件、零业务知识）
│   ├── data/（api / stores / realtime / hooks）  config/（i18n / theme）
│   ├── lib/ utils/ notifications/ providers/
├── styles/                  ← 全局样式
└── index.css                ← Tailwind/antd 分层入口
```

### 分层规则（依赖矩阵）

| 层 | 允许依赖 | 禁止 |
|---|---|---|
| `app` | 一切 | — |
| `pages` | features / ui / domain / core | 直接引另一个 page |
| `features` | ui / domain / core / 同域内部 | **features 域间互引**、引 pages/app |
| `ui` | domain / core | 引任何 features / pages |
| `domain` | shared / core 纯类型与纯函数 | react / react-i18next / antd / @tanstack / JSX（**type-only 同罪**） |
| `core` | shared / 第三方库 | 引 app / pages / features / ui（向上泄漏） |

**被多个域共享的知识**：按序下沉——纯逻辑 → `domain/`；通用呈现 → `ui/`；仅「父编排子」的伪耦合 → 改 props / 注入。禁止 features 横向借用他域实现。

### 依赖方向门禁（depcruise）

| 规则名 | 层级 | 说明 |
|---|---|---|
| `web-core-no-upward` | root | core 不得引 features/ui/pages/app |
| `web-ui-no-upward` | root | ui 不得引 features/pages/app |
| `web-features-no-upward` | root | features 不得引 pages/app（组装权归 pages 以上层） |
| `web-domain-no-react` | root | domain 零 React 系（含 type-only）；bun 布局做子串匹配 |
| `web-feature-isolated-*` | web | readdir 动态生成 per-feature，域间互引 error |
| `no-circular` | 两者 | 循环依赖 error 硬卡（web 曾 22 条存量，票 03 清零） |

**豁免纪律**：规则临时豁免（`pathNot`）必须带票号注释（如「票 03 裁决中」），清零后删除——禁止裸豁免长期驻留（现行豁免清单为空）。

### ui/ 内部组织（2026-10-12 ui 治理）

`ui/` 内二分，判据是**是否承载 Mobi 的业务实体语义**——问「换个产品它还成立吗」：

| 分区 | 职责 | 组织方式 |
|---|---|---|
| `base/` | 零业务语义的基础件——换个 React 项目依然成立 | 按性质分 8 组：`interactive/`（交互原语）`layout/`（布局容器）`display/`（文件/类型/图标展示）`markdown/`（markdown 渲染管线含各插件）`motion/`（动效与文本效果）`brand/`（品牌资产）`theme/`（主题桥）`sandbox/`（沙箱宿主）。**组内平铺** |
| `shared/` | **多域共享**、但带业务语义的呈现件（`ContextRing` / `StatusBar` / `GoalBadge` / `ToolRowItems` / `ArtifactDirectiveComponents` …）——这是 ui 的合法职责，退回任何单个 feature 都会重新制造域间引用 | 平铺 |
| `openui/` `pixel-avatar/` `shadcn/` | 组件体系目录（`shadcn/` 见「组件选型」章） | 各自体系惯例（如 `pixel-avatar/sprites/`） |

层级封顶：`ui/<分区>/<组>/<文件>`，组内不再建子目录。

⚠️ **别拿「是否 import `@/domain` / `@mobi/shared`」当判据**——`base/markdown/Markdown.tsx` 依赖 `@/domain/chat/directives`（通用文本管线，无业务实体语义）、`base/sandbox/sandboxAppHost.ts` 依赖 `@mobi/shared` 的协议常量，两者都仍是基础件。绑定业务看的是**概念**（工作区 / 会话运行态 / 引用卡片 / 目标徽章…），不是 import 来源；结论按概念判，判完再回头看依赖是否也符合预期。

### 边界案例（票 03 裁决）

- **工具卡并入 chat 域**：`tool-card` 是对话流的呈现子域，与 chat 十余条边纠缠、是循环主体——独立成域属假边界（「域过小或边界画错 → 并域」）。
- **组装链上提 pages**：`ChatContainer` / `ChatComposer` / `ComposerInfoPanel` / session 页面壳扮演「编排其他域的组件」角色，归 `pages/session/`——features 只放「可被组装的业务域」，组装权归 pages。
- **渲染注册表去循环**：装配器不静态 import 渲染器——共享类型抽 `types.ts`，纯函数下沉 `domain/`，组件引用走 React Context 注入（值在组装层环外组装，挂载点是 `app/MainLayoutHost`——放懒加载 chunk 里，避免 Markdown/高亮/工具卡整栈进主入口 bundle）。

## 组件选型

**默认 antd。** antd v6 组件稳定、有团队支撑，是一切未迁移场景（含新代码）的默认选择。antd 对 mobi 的角色是「原语库 + 主题 token 运行时」，这个角色不变。

### 归属登记表（唯一事实源：`packages/web/registry.json`）

只有迁移完成的组件才登记，之后该组件的使用统一按表；**不在表中的组件一律 antd**，不因「感觉 shadcn 更好」口头越表。机器事实源是 [`packages/web/registry.json`](../../packages/web/registry.json)（一致性由 `tests/conventions/componentRegistry.test.ts` 守卫：登记↔目录双向一致 + 组件名唯一），下表为其投影，登记时两处同步更新：

| 组件 | 归属 | 与上游 | 迁移于 | 说明 |
|---|---|---|---|---|
| alert | arc（uiarc） | tracked | 2026-12-12 | **用途例外：仅作全局通知，目前用于 SSE 断连**。直接使用即浮动；和其它页级提示共用落点时用 `AlertViewport`，不用页面内的占位容器。设置、表单、弹窗等局部提示仍归 antd Alert。CSS 原样快照加独立覆盖块，支持本地化关闭与双档主题。 |
| toast-stack | arc（uiarc） | adopted | 2026-12-12 | 应用根的短操作反馈，视口自行浮动；React 用 `usePageFeedback`，非 React 在操作发起时调用 `capturePageFeedback`，登录表单用 `captureLoginFeedback`。默认 3 秒，显式时长用毫秒；只有可读首条计时。保留按 ID 更新与单动作。ESLint 禁止 antd `message` / `notification`，覆盖直接导入、深层 App 入口与 `App.useApp()`；系统通知不受限。 |
| switch | arc（uiarc） | tracked | 2026-11-11 | Radix Switch 底座 + motion 拇指弹簧（按压伸展）；antd `Switch` 全站清零，**eslint `no-restricted-imports` 禁新增**。消费点：SettingRow `variant="switch"` 右槽、ProviderCard 启用开关（loading 形态以 `disabled`+`aria-busy` 替代）、ElicitationFormCard boolean 字段（`BooleanSwitch` 桥 antd Form 注入契约）。触觉委托按 `role=switch` 排除，反馈由 onChange 按新状态决定 |
| checkbox | arc（uiarc） | tracked | 2026-11-11 | Radix Checkbox 底座 + motion 对勾/横杠 morph（同一 path 变形）；antd `Checkbox` 全站清零，**eslint `no-restricted-imports` 禁新增**。消费点：OptionRow multi 模式 mark（纯视觉 aria-hidden，点击穿透行 div；完成态选中色局部覆盖 `--control-on`/`--control-glyph`） |
| radio-group | arc（uiarc） | tracked | 2026-11-11 | 已消费：WorktreeMergeModal 合并策略单选（legend 作字段标题 + 两条带描述选项）。antd `Radio` 已全站清零且 **eslint `no-restricted-imports` 禁新增**；单行布尔单选用自管 `ui/base/interactive/radio/Radio`（指示器复用 radio-cards 导出的 `RadioIndicator`） |
| radio-cards | arc（uiarc） | tracked | 2026-11-11 | 卡片式单选（ring 卡间弹簧滑移）；已消费：导出的 `RadioIndicator` 承接 OptionRow single 模式 mark（AskUserQuestion 单选行；preview/Other 保留行级结构故不整组替换）与自管单 Radio；整组消费 AssignWorkspaceModal 归入工作区桌面态（layout=list：folder 图标 + 名称 + 主路径描述） |
| skeleton | arc（uiarc） | tracked | 2026-11-15 | 脉冲占位骨架（avatar+文本行，1–6 行阶梯错拍；children 形态交叉淡入+高度弹簧暂未消费）；antd `Skeleton` 全站清零。消费点：SkillsSection 列表加载（按行 avatar+lines 对齐 ManageRow 内衬）、AgentDrawerContent sidechain 加载（user 行右对齐容器）、FileTreeView 目录首载；css 别名（`--space-1`/`--ease-in-out`）补齐进 cssVars 单源 |
| dialog | arc（uiarc） | tracked | 2026-11-17 | 居中模态（标题/说明文字切换动效 + 内置关闭钮）；antd `Modal` 的桌面档替代，**antd `Modal` 已全站清零且 eslint `no-restricted-imports` 禁新增**。端别自适应统一入口 `ui/base/interactive/adaptiveDialog` 的 `AdaptiveDialog`（PC = 本组件，移动端 = BottomSheet；body/footer 两档同源，调用方不写端别分支）。命令式确认（原 `App.useApp().modal.confirm`）改为「hook 返回 `confirmNode` + 调用方渲染」的受控形态（先例 `features/layout/useForceUpdate`、`useSessionDelete`）；删除中/提交中锁关闭走 `onOpenChange` 不翻转 open（移动端即「否决即回位」） |
| resizable-panels | arc（uiarc） | tracked | 2026-12-04 | 水平可拖拽分栏（1:1 跟手、越界橡皮筋阻力区、收起线实时预览收起/回展与快速甩动、键盘调节）。消费点：桌面端 `MainLayout` 侧边栏与主内容区分栏（固定像素目标宽度持久化、去掉恢复小标签、贴左裁剪过渡）；文件视图的编辑器 ↔ 文件树、审查视图的变更文件清单 ↔ 文件树（都经 `ui/base/layout/CollapsibleSplitLayout` 封装：右栏可收起、`restoreTab=false`，副栏是定宽面板、目标宽度由分栏组自记；外部展开态与分栏组当前状态经 `usePanelsCollapseSync` 双向同步——拖拽越线 / 键盘收起回写消费方状态，消费方改状态才下发命令）；会话页的聊天 ↔ 检查器（两栏都可收起、与树分栏不同形——`pages/session/WorkspaceSplitter` 直接组装分栏组：`subtle` 分隔线、`restoreTab=false`，`workspaceStore` 的 expanded / chatHidden 映射成收起数组，同样经 `usePanelsCollapseSync` 双向同步；检查器是定宽面板，目标宽度按会话记在 `workspaceStore`、只在用户显式调宽落定时写；移动端走 `MobileSlideSplit` 全屏滑动切换）。本地扩展收口于通用能力（命令式 `collapse`/`restore`——`restore` 没有目标宽 / 钉宽 / 记忆宽时回落默认份额折算宽，挂载即收起的面板首次展开落在默认布局位置而不是被压在最小宽度，`collapse` 遇对侧也已收起时换边占满、对侧只被裁剪淡入不逐帧重排，挂载即收起面板的初始份额按比例让给展开面板；实时收起/预览回调、`restoreTab`、`dividerVisibility`、`handleHitArea`、面板级 `hidden`、`anchor`（首栏默认 `start`，被挤压时内容贴左裁剪）/锁宽、`onReset(available)`（入参为分栏组当前可用宽）、面板 `pinWidth` 目标宽度——静止时由 CSS 恒定目标像素宽、窗口缩放由其余面板吸收、放不下让位拉宽恢复；`"auto"` 由分栏组自记：首次展开落定的像素宽即目标宽度，之后只有用户显式调宽才改，单栏占满时不钉）与独立 CSS 覆盖块（移除 `container-type: inline-size` 以免偏移 `fixed` 浮层；抓手命中区读 `--handle-hit-before` / `--handle-hit-after`，由分栏组经 `handleHitArea` 写在自己的根节点上——默认维持上游对称 6px，偏置只属于本组、嵌套分栏各用各的值；`dividerVisibility` 两档本地形态——`interactive` 分隔线恒透明、`subtle` 常驻 1px 细线且交互态线本体不变色，可拖拽指示都收在握把两端的渐隐短线上，长度 `--grip-tail` 默认 48px） |

### 通知浮层的位置

`Alert`、`AlertViewport`、`ToastStack`（含 `FeedbackViewport`）与 `ApprovalNotificationHost` 共用可选的 `placement`：`top-left`、`top-center`、`top-right`、`bottom-left`、`bottom-center`、`bottom-right`。不传则沿用原有锚点和避让关系。显式落点独立于默认页头队列；底部短 Toast 向上展开并避让键盘。共用 `AlertViewport` 时，未指定位置的 Alert 随组显示，单条显式位置则独立浮动。不论落点，通知都不进入页面布局。

### 已自管组件（脱离 registry，归 `ui/base/` 体系）

组件深度本地化后（localMods 多到 `--overwrite` 等于重写、产品语义已进组件），**转全量自管**：目录迁 `src/ui/base/interactive/<语义名>/`、主文件改名对齐导出名、从 registry.json 除名（localMods 账本定格于迁出 commit），此后按 base 体系纪律维护、不再有上游升级动作。eslint 的后端包禁区随之覆盖 `src/ui/base/**`。

| 组件 | 来源 | 自管于 | 说明 |
|---|---|---|---|
| bottom-sheet | arc（uiarc） | 2026-10-15 | 移动端底部弹出面板的唯一实现（`BottomSheet`）。Radix Dialog 底座 + motion；关闭「先通知后动画」且可否决、手势返回哨兵自接、像素档位 detents、z 按层号注入。消费方约束见 [packages/web/CLAUDE.md「移动端底部 sheet 规范」](../../packages/web/CLAUDE.md)。**例外**：无需交互关闭的纯提示框仍用原生 antd `Drawer` + `MOBILE_SHEET_DRAWER_CLASS` |
| copy-button | arc（uiarc） | 2026-10-15 | 首个迁移组件；零 headless 后端（motion+lucide 自足）；消费入口 `ui/shared/CopyButton`（iconOnly 适配壳，只做 i18n 与调用点收口） |
| dropdown-menu | arc（uiarc） | 2026-10-15 | 全站菜单的唯一实现（antd `Dropdown` 不再是菜单选项）；Radix 后端；items 是递归树（子菜单 / 自绘面板 content / `caption` 说明行）。**消费方约束**（组件侧不兜底）：触发器必须常驻布局、且不能落在 `role="tab"` 的 label 内；锚点形态的菜单渲染在调用方的 React 子树里——面板虽 portal 到 body，事件仍沿 React 树冒泡，调用方挂在祖先上的指针处理器要先判事件是否落在自己的 DOM 内（先例：页签条视口的拖拽滚动）。**没有触发器的呼出形态**（右键 / 长按 / 键盘）走 `anchor` 入参代替 `trigger`：开合必须受控，`label` 是菜单的无障碍名称，`pressAndHold` 给触屏长按形态（压暗其余内容、只留锚点元素、行高放宽），离场动画走完经 `onClosed` 通知后方可卸载；锚点元素塌掉即收起；焦点在菜单里时的按键经 `onPanelKeyDown` 接管。先例：`TabStripTab` 的 `menu`（检查器页签菜单） |
| morph-select | arc（uiarc） | 2026-10-15 | composer 参数区的「工具栏 pill 选择器」（权限模式/模型/output style/agent；面板内联生长，与 portal 系 select/combobox 分工：**参数条 pill 场景归它，通用表单选择归下表 select/combobox**）。零 Radix 后端（motion+lucide 自足）；trigger 弹簧长成列表、typeahead、>8 项 searchable auto。消费入口 `features/composer/CompactHoverSelect` 壳；`showChevron` 默认开启，设为 `false` 会移除开合箭头和它的占位，不改变开合交互。**消费方约束**：面板内联生长（非 portal），任何祖先的 `overflow: hidden` 都会裁掉展开面板 |
| select | arc（uiarc） | 2026-10-15 | 通用单选（Radix Select 底座；value 方向感滚动动画）。本地化：label 可选 / i18n 占位 / `allowClear`（清除钮，清空发 `""` 哨兵）/ option `title` 悬停提示 / 泛型字面量回调 / `ariaLabel` / 受控清空判定。首批消费：MemorySection 档位与注入模式、RouteCard 路由、ElicitationFormCard enum 字段 |
| combobox | arc（uiarc） | 2026-10-15 | 可搜索单选（input+listbox 自足，零 headless 后端；AutoHeight 弹簧跟高）。本地化：label 可选 / i18n / aria-label 透传（`aria-label` 走 inputProps）/ `freeText`（路径文本本身是值，列表只作补全）/ `variant="borderless"` / `footer`（弹层底部固定入口）。消费点：MemorySection「添加规则」workspace picker（`value` 恒 `""` 的恒占位用法）、WorkspaceFormModal 工作区文件夹路径（freeText 补全）、EnvironmentBar 新建会话工作区（borderless + footer「新建工作区」）。**边界**：自由文本输入不归它以外的新组件（仍是 antd AutoComplete 的场景） |
| multi-select | arc（uiarc） | 2026-10-15 | chip 多选（motion 自足；chip 弹簧开合 + 溢出 +N 计数）。消费点：MemorySection「排除工作区」（`mode="tags"`，支持自由输入任意值）。**边界**：纯自由输入标签场景用 `mode="tags"`，有固定选项集才传 `options` |
| button 族 | arc（uiarc） | 2026-10-16 | 全站按钮的唯一实现（`Button`/`ActionButton`/`SplitButton`/`ButtonGroup`/`FloatingButtonGroup`/`ConfirmMorph` 落 `ui/base/interactive/<名>/`；icon-only 归既有 `IconButton`）。antd `Button` 全站清零，**eslint `no-restricted-imports` 禁新增**（唯一豁免 `composer/SubmitButton`，迁移映射见 `.scratch/button-migration/spec.md`）。消费状态：`Button`/`IconButton`/`ConfirmMorph` 已在用；`ActionButton`/`SplitButton`/`ButtonGroup`/`FloatingButtonGroup` 已装待消费（底座预铺，首个业务场景到达时启用，勿重复造轮子）。morph 基建（`useMorphWidth`/glyph diff/进出场常量）单源在 `interactive/morphShared.tsx` |
| popover | arc（uiarc） | 2026-10-18 | 全站锚定浮层的唯一实现（`ui/base/interactive/popover/Popover`）：在 uiarc 快照上补 hover / hover+click / manual 三种触发（上游只有 click），收口 hover intent、焦点策略（仅键盘打开聚焦）、面板几何（min/max 宽与内衬走 CSS 变量）与 `--mobi-z-overlay` 层级；面板不渲染尖角，调用方不配置箭头；antd `Popover` 全站清零，**eslint `no-restricted-imports` 禁新增**（映射与逐站清单见 `.scratch/popover-migration/spec.md`）。hover 打开不抢焦点、指针移入面板不关闭 |
| tooltip | arc（uiarc） | 2026-10-18 | 纯文字提示的唯一实现（`ui/base/interactive/tooltip/Tooltip`）：反色气泡 + 内容交叉淡入；打开态完全受控（Radix Trigger 只负责锚定/aria，hover 打开请求忽略），触发策略统一由 `AppTooltip` 承担（mouse hover + touch 长按 500ms、long-press 吞 click、`display:contents` 零布局与 rect 桥）；气泡连同 Radix 定位包裹层不参与命中测试（`pointer-events: none`，不遮挡相邻控件抢走按下）。antd `Tooltip` 全站清零，**eslint `no-restricted-imports` 禁新增** |

### 单组件迁移流程

某个组件确有迁移价值时（antd 做不好 / registry 有领域贴合组件 / 动效诉求），按序走一遍：

1. **确认动机**——无动机不迁；antd 存量不设清零目标
2. **后端策略**：官方组件默认 Base UI（`components.json` 已锁 `style: "base-new-york"`）；第三方 registry 组件自带后端（多为 Radix）照常引入、登记入表即可——双后端并存属预期，同类组件仅一份实现兜住行为差异。registry 组件**不预装**——组件源码只在首个真实消费场景出现时才 add
3. **落位**：registry 组件统一落 `src/ui/shadcn/<语义名>/`——`shadcn/` 是组件体系名（非来源名），官方 shadcn、uiarc、beautifului copy-paste **同在 `shadcn/` 下，路径不体现来源**，来源只记 `registry.json` 的 `source` 字段（对齐 shadcn 官方模型：注册表命名空间只决定下载源，落盘统一进 `components.json` 的 `aliases.ui` 目录）
4. **共存纪律**（底座票 03 实证）：
   - 弹层组件消费 `var(--mobi-z-overlay)`（antd 弹层 z 从 1000 起，生态默认 z-50 必被埋）
   - 禁止放进 emotion styled 带后代选择器的容器（unlayered 规则压过 Tailwind utilities layer）
   - 已迁移的弹层组件与 antd Modal/Drawer **禁止叠开**（body 滚动锁冲突）
   - uiarc 组件若引入，不可全局 import 其 `foundation.css`（暗档判据特异性会盖过主题注入），token 由 `core/config/theme/cssVars.ts` 单源供给
5. **登记入表**：在 `packages/web/registry.json` 加 entry（name/source/upstream/migratedIn，本地修改记入 localMods），同步更新本章投影表——一致性测试要求目录里的组件必须已登记，登记与实现同提交
6. **css 上游原样快照**（2026-11-16 ConfirmMorph 二次返工教训）：组件 css **一律上游原样落盘**（保留上游注释），本地化以独立覆盖块 + 头注 localMods 注明——**禁止整份手改编重写**：手改编丢规则无机制可发现，上游注释照抄还会掩盖丢失（先例：trigger 留白/圆角/字重/icon 槽整批丢失）。落位后跑一次选择器级 diff（curl 上游 registry json vs 本地 css）作门禁，逐条裁决「真回归 vs 有意偏离」，有意偏离写进头注
7. **真机（Android Chrome）验收**：迁移完成的收尾条件，不是后续优化（registry 组件 desktop-first，mobi 是移动 PWA 重度场景）。**引入类交付的验收必须含「与官方渲染对照」一步**（官网截图或上游 demo 对照）——自己的渲染不能当自己的尺子，self-review 对「从未见过的正确样子」没有判别力

### 单一来源（禁止重复实现）

同一语义组件（Button / Dialog / Select…）**只允许一份实现**：归属登记表每组件一行、一个来源；组件目录用语义名（`button/`），禁止来源后缀命名（`button-uiarc` / `button-b`）。替换迁移 = 先删旧实现、再登记新来源，**不允许并存过渡期**——同目录下同名组件物理上不可能并存，该纪律由「`src/ui/shadcn/<组件名>` 唯一」天然保证；`componentRegistry.test.ts` 另守「组件名全局唯一」。

### 禁区（不随迁移改变）

- **antx + x-markdown + 流式渲染管线**：永久不迁移（Streamdown 换栈回滚是先例）
- **shadcn registry 后端包**（`@radix-ui/*`、`@base-ui-components/*` 等）：只允许被 registry 组件源码（`src/ui/shadcn/`）与自管组件源码（`src/ui/base/`）消费——eslint `no-restricted-imports` 已强制（`eslint.config.js`）

### 升级与本地修改纪律

shadcn 模型下组件源码进项目即归我们维护。本地修改（含版权头、z 变量、行为修复）必须登记；`shadcn add --overwrite` 升级会冲掉本地修改，升级前 diff 登记清单、升级后逐项恢复（参照 x-markdown patch 纪律）。**本节只适用于 `upstream: tracked` 的组件**——已认领（`adopted`）的不再跑 `--overwrite`，见下节。

### 与上游的关系（`upstream`：tracked / adopted）

归属登记表记的是**来源**（谁写的），不是**我们跟不跟它**。后者由 entry 的 `upstream` 字段记，取值二选一：

- **`tracked`（跟上游）**：上游仍在演进、我们打算继续吸收它的版本。改动逐条记入 `localMods`，升级走 `shadcn add --overwrite` → 按清单恢复。
- **`adopted`（已认领）**：以该组件为**起点**，此后是我们自己的组件。不再跑 `--overwrite`（跑了等于重写），上游新版只作人工阅读的灵感，a11y / 边界 / bug 全归我们；`localMods` 的历史条目保留为「与上游的差异记录」，不再承担升级恢复职责。

**判定用这三档**（自上而下，命中即定；每新增一条 localMod 时重问一遍）：

| 改动性质 | 结论 |
|---|---|
| 接线（版权头、import 路径、token 映射、上游 bug 的本地修复） | 留 `tracked` |
| 补上游缺的**通用**能力（上游可能接收，如插槽、受控开合） | 可留 `tracked`，但每条问一句「上游会不会收」 |
| **产品语义**（mobi 的会话 / 工作区 / 终端概念进了组件）或 localMods 多到 `--overwrite` 实际等于重写 | 翻 `adopted`；后续继续深度演化则**转自管**（见「已自管组件」节：迁 `ui/base/interactive/`、除名 registry） |

最实用的判据是一句话：**「下次 `add --overwrite` 你还敢跑吗？」** 不敢跑，说明事实上已经脱钩、只是没人承认——那就把状态改成如实描述，别继续付无人受益的恢复劳动。

**认领不搬家、也不改禁区**：组件仍落 `src/ui/shadcn/<语义名>/`（该目录是 registry 组件的落位根，`adopted` 表示不再跟上游，不是换了体系）；eslint 的「`@radix-ui/*` 等后端包只许 `src/ui/shadcn/` 消费」禁区也不动——那条守的是「后端包不许散到业务层」，与跟不跟上游无关。认领只改一处：`registry.json` 的 `upstream` 字段（并同步本章投影表）。

### 自建组件（无上游）

需求落在上游没有的层（如「可关闭的多实例页签条」这类带产品语义的导航外壳）时，不要为了「用 registry」而拆空一个上游组件——那是付了 vendored 的成本、又拿不到上游的价值。**自建**：落 `src/ui/base/<组别>/`（自有件，非 registry 组件，不登记、不跑 `add --overwrite`），按普通组件维护（TDD、可自由重构）。

## 组件

### 单一职责

**一个文件只做一件事。** 不允许在容器组件中内联定义多个子组件或工具函数。

反例（禁止）：
```typescript
// ❌ ChatContainer.tsx 内联了 6 个子组件 + 6 个工具函数
function ChatContainer() {
    // ...
}
function CliOutputBlock() { ... }
function ToolCallRenderer() { ... }
function parseCliOutputText() { ... }
function formatMessageTime() { ... }
```

正例（拆分）：
```typescript
// ✅ ChatContainer.tsx 只做编排
import { renderChatBlock } from './blocks'
import { hasBashTags } from '@/domain/chat'
import { formatMessageTime } from '@/core/utils/timeFormat'

function ChatContainer() { ... }

// ✅ blocks/CliOutputBlock.tsx
export const CliOutputBlock = memo(function CliOutputBlock() { ... })

// ✅ domain/chat/cliParser.ts
export function parseCliOutputText(text: string) { ... }
```

### 分层规则

组件中的逻辑按职责下沉到对应层级，**禁止在组件文件中保留应属于 domain 或 utils 的纯函数**：

| 职责 | 归属 | 示例 |
|------|------|------|
| 纯数据解析、格式化（无 React 依赖） | `domain/` | `parseCliOutputText`、`detectMentionAtCursor`、`buildMentionPath` |
| 通用工具函数 | `core/utils/` | `formatMessageTime`、`path.ts` |
| UI 渲染、React hooks | `features/` / `ui/` | `CliOutputBlock`、`ToolCallRenderer` |
| 数据获取、状态管理 | `core/data/` | `useMessages`、`useAuthStore` |

### 容器组件模式

容器组件（如 `ChatContainer`、`ChatComposer`）只负责三件事：
1. **数据获取** — 调用 hooks 获取数据
2. **编排调度** — 将数据转换为子组件可用的 props
3. **事件处理** — 转发用户操作

具体的渲染逻辑、解析逻辑、格式化逻辑一律下沉到对应层级。

### 交互组件拆分

容器组件中内联的交互子组件（下拉面板、弹窗、卡片等）必须抽为独立文件，与容器同目录：

```
features/composer/
├── ChatComposer.tsx          ← 编排层（状态管理 + 键盘导航 + 布局）
├── MentionDropdown.tsx       ← @ 文件引用下拉
├── SlashCommandDropdown.tsx  ← 斜杠命令下拉
└── ...
```

判断标准：如果一段 JSX 满足以下任一条件，就应拆出：
- 有自己的 Props 接口
- 包含独立的列表渲染逻辑（map + 样式 + 事件）
- 可能在其他地方复用

### 模块内 blocks 模式

当一个模块需要渲染多种类型的块/卡片时，使用 `blocks/` 子目录组织：

```
features/chat/
├── ChatContainer.tsx      ← 编排层
├── blocks/                ← 各类型渲染器
│   ├── index.tsx          ← renderChatBlock 调度器
│   ├── TextBlock.tsx
│   ├── CliOutputBlock.tsx
│   └── ...
└── ...其他子组件
```

新增类型时只需：在 `blocks/` 下加一个文件 → 在 `index.tsx` 的 switch 中加一行。

- **导出方式**：`export function` 或 `export default function` 均可

**文件命名**（规则只有一条）——**文件名要么是某个主导出物的名字（`PascalCase`），要么是 `camelCase`**：

| 文件名形态 | 含义 | 例 |
|---|---|---|
| `PascalCase`，且与某个 `export` 同名 | 组件 / class 文件（文件即那个导出物） | `ChatContainer.tsx`、`StatusBar.tsx`、`TerminalHost.ts` |
| `camelCase` | 模块文件（hook / 工具 / 常量表 / 类型 / 插件 / **多组件模块**） | `useStreamingContent.ts`、`toolIcons.tsx`、`quoteListCard.tsx` |

**目录名一律 `kebab-case`**（多词：`tool-card/`、`base/markdown/`）。约定名保持小写：`index.tsx` / `main.tsx` / `router.tsx`；`_` 前缀为聚合模块约定（`_all.tsx` / `_results.tsx`）。

**机器门禁**：eslint `mobi/filename-matches-export`（[`tools/eslint-rules/filename-matches-export.js`](../../tools/eslint-rules/filename-matches-export.js)）以 **error** 级挂在 web 包——它读 AST 的顶层**值**导出名（排除 `export type` / `interface`；SCREAMING_SNAKE 常量不参与），文件名为 camelCase 或命中同名导出即放行，否则报错。其他包（class 文件命名分歧）待统一后再接入。

**例外**：registry 上游组件保持上游命名（`copy-button.tsx`——本地改名会让 `add --overwrite` 升级全乱，见「组件选型」章）；生成文件照生成器命名（`fileTypeIcons.generated.ts`）。

> 组件与模块同目录并存（`Markdown.tsx` 挨着 `mermaidRender.ts`）是这条规则的自然结果，不是混乱——**大写=组件/类，小写=模块**，扫一眼即可分类。
- **组件定义**：函数组件 + Hooks，不使用 class 组件
- **Props 类型**：在同一个文件内定义 `interface ComponentNameProps`

```typescript
// 两种风格都可以
export function ChatContainer({ sessionId }: ChatContainerProps) { ... }
export default function TerminalView({ sessionId }: TerminalViewProps) { ... }
```

### 头部布局与锚位

浮层与全屏页面的头部**只有两种家族**，各自的锚位是固定的——统一靠「同一件事放同一个位置」，
用户不需要每次重新找按钮：

| 家族 | 左锚 | 右锚（由左到右） |
|---|---|---|
| **面板**：sheet / drawer / modal | 空（有标题时标题居中） | `extra` 动作 → `close` X（**最右**） |
| **全屏**：页面 / 编辑器（画板、工具详情全屏等） | 退出（文字按钮或返回箭头） | 工具动作 → 主推进 CTA（**最右**） |

三条硬规则：

- **`X` 是「面板关闭」的专属形状，永远在最右**。全屏家族的退出**不用 X**（那是面板语义，
  放左边会和「关闭整个页面」混淆），用文字（`取消`）或返回箭头，锚在左端。
- **工具动作恒在主 CTA 左侧**：全屏切换 / 复制 / 收藏这类旁路动作，排在同侧推进动作的左边。
  一条工具条上至多一个 `primary`。
- **旁路动作不给 `primary`**：取消 / 关闭走 `text` 档或图标钮，`primary` 只留给推进
  （完成 / 保存 / 确认）——DESIGN「取消之于确认」不给 primary。

**共享实现**：面板家族用 `SheetHeader`（`layout="title"`，三栏居中）+ `SheetClose` +
`SheetIconButton`（`ui/base/layout/sheetSurface`）；全屏家族用 `SheetHeader`
（`layout="toolbar"`，左主出口 + 右操作）。图标钮的盒模型 / 描边档 / 尺寸档（桌面 32 / 触达 40）
全在壳里，**不要各页自己拼一版**——曾出现过同一个 X 在一个浮层是 `strokeWidth 2`、在另一个是
`1.75`，触达目标一个 24px 一个 40px。

### 浮层关闭通道

打开中的浮层，**关闭通道是同一条取消入口**：头部下拉 / `ESC` / 点遮罩 / 手势返回。有脏数据的
浮层（画板）由取消的**二次确认**兜底（净则直接关）；各通道只负责「通知取消」与「被否决后回位」，
不要在通道里各写一套判断。

两条踩过的坑，改浮层取消逻辑前必读：

- **本层消费掉的 `ESC` 必须 `stopPropagation()`**。rc 系弹层的全局 `ESC` 监听挂在 **`window`**
  （`@rc-component/portal/useEscKeyDown`，冒泡路径的最后一站），而浮层的 `ESC` 监听在 `document`
  ——不截住，处理器里**同步**弹出的确认框会挂载完就吃到**同一记**按键，弹出与关闭落在同一帧，
  真机表现是「按 `ESC` 什么都没发生」。确认框已经在上时反过来：不截，那一记交给它自己收
  （用 `isConfirmOpen()` 一类在屏判据让路）。
- **取消是幂等的**。取消请求有五个来源，其中**系统返回不经过任何在屏判据**（弹层不参与 history
  栈）：连按返回会在已有确认框之上再叠一层一模一样的框。在屏即已受理，重复请求直接返回。

## Hooks

### 查询（queries/）

每个查询一个文件，使用 `useQuery` + `queryKeys`：

```typescript
export function useSessions() {
    const { token } = useAuthStore()
    const api = useMobiApi(token)

    return useQuery({
        queryKey: queryKeys.sessions,
        queryFn: () => api.sessions.list(),
        enabled: !!token,
    })
}
```

### 变更（mutations/）

变更成功后通过 `queryClient.invalidateQueries` 刷新缓存：

```typescript
export function useSendMessage(sessionId: string) {
    const queryClient = useQueryClient()
    // ...
    return useMutation({
        mutationFn: (text: string) => api.messages.send(sessionId, text),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.messages(sessionId) })
        },
    })
}
```

### 缓存 Key

所有 queryKey 必须在 `src/core/lib/queryKeys.ts` 中集中定义，禁止硬编码：

```typescript
// ✅ 正确
queryKey: queryKeys.messages(sessionId)

// ❌ 错误
queryKey: ['messages', sessionId]
```

## 状态管理

| 状态类型 | 方案 | 示例 |
|----------|------|------|
| 服务端状态 | TanStack Query | 会话、消息、机器列表 |
| 客户端 UI 状态 | Zustand | 主题、语言、侧边栏 |
| 认证状态 | Zustand + localStorage | JWT token |
| URL 状态 | TanStack Router | 当前会话 ID |

**禁止**将服务端状态存入 Zustand。SSE 事件直接更新 Query 缓存。

### Zustand Store 模式

```typescript
export const useUiStore = create<UiState>()(
    persist(
        (set) => ({
            // 状态
            theme: 'dark' as Theme,
            // 操作
            setTheme: (theme) => set({ theme }),
        }),
        {
            name: 'mobi-ui',
            partialize: (state) => ({ theme: state.theme }), // 选择性持久化
        }
    )
)
```

## API 层

- **类型定义**：所有类型集中在 `src/core/data/api/types.ts`，不在组件中重复定义
- **API 客户端**：通过 `useMobiApi(token)` 获取实例，不在组件外创建
- **错误处理**：401 由全局 handler 自动处理，组件只需处理业务错误

## 样式方案

Web 端样式采用 **emotion styled + Tailwind v4 共存**，与 Ant Design v6 协同：

| 方案 | 用途 |
|------|------|
| emotion `styled` | 现有组件的主流样式 |
| Tailwind v4 utility | 新增组件可用（如登录页角色带 `features/login/`） |
| Ant Design v6 | 基础组件库（Button / Input / Form 等） |

### Tailwind 与 antd / emotion 共存

- Tailwind 经 `@tailwindcss/vite` 插件接入，入口 `src/index.css` 顶部 `@import 'tailwindcss'`
- **`@layer` 分层**确保优先级：`@layer theme, base, components, properties, antd, utilities;`
  - Tailwind preflight / base 最低，utilities 最高
  - antd v6 cssinjs 与 emotion styled 均为 unlayered，优先级天然高于 Tailwind layer → **现有组件不受 Tailwind 影响**
- 高频事件驱动的样式（如鼠标跟随）应提取**单一状态源 + `requestAnimationFrame` 节流**，避免每个子组件各自挂载监听器（参考 `features/login/useMouseLook.ts`）

### 主题色引用

新组件的颜色**一律取引用**，不写十六进制字面量：

- antd 主题 token 需要具体色值时，引 `core/config/theme/tokens.ts` 的常量（`NEUTRAL_LIGHT.ink` / `NEUTRAL_DARK.canvas` / `SEMANTIC_LIGHT.warning` 等）；
- CSS / emotion styled-components 里用 `var(--mobi-ink)` `var(--mobi-paper)` `var(--mobi-hover)` `var(--mobi-success)` 等变量（cssVars.ts 按档投影到 `:root` / `.dark`，角色名即变量名）；
- 「浅色主题里的固定深色块」（反色气泡等）用 `var(--mobi-stage-*)`（永远取净墨档，不随主题切换）。

配色规格在 DESIGN.md「Colors」章，数值单源在 tokens.ts，二者由 `tests/core/config/theme/palette-consistency.test.ts` 逐档锁死——**源码里出现等于档位值的字面量即测试失败**。

## 路径别名

使用 `@/` 映射到 `src/`：

```typescript
import { useAuthStore } from '@/core/data/stores/authStore'
import { queryKeys } from '@/core/lib/query-keys'
import { ChatContainer } from '@/pages/session/ChatContainer'   // 组装层引 features
import { ToolCallBlock } from '@/features/chat/tool-card/ToolCallBlock'
import { StatusBar } from '@/ui/shared/StatusBar'                  // 多域共享业务件
import { IconButton } from '@/ui/base/interactive/IconButton'      // 基础件
import { extractTextFromResult } from '@/domain/tool/resultText'   // 纯逻辑
```

## 测试

- 测试框架：Vitest
- 测试目录：`packages/web/tests/`（与源码分离）
- 测试运行：`bun run test`（根目录）

## 国际化

- 使用 i18next，翻译文件在 `src/core/config/i18n/locales/`（`en.json`、`zh.json`）
- UI 中使用 `t('key')` 而非硬编码文本
- **key 路径必须包含完整的命名空间前缀**：i18n 资源按页面/模块嵌套，key 必须从顶层开始。例如 `chat` 下的工具翻译 key 是 `chat.tool.xxx`，不是 `tool.xxx`

```typescript
// ✅ 正确 — 包含完整路径
t('chat.tool.submit')
t('chat.tool.other')
t('chat.tool.askUserQuestion.title')

// ❌ 错误 — 缺少命名空间前缀，会显示字面量
t('tool.submit')
t('tool.other')
```

新增组件中的 `t()` 调用应参照同目录已有组件（如 `PermissionFooter` 使用 `t('chat.tool.xxx')`）。

## 调试规范

遵循 [docs/conventions/debugging.md](../../docs/conventions/debugging.md) 的通用方法论。

### 布局位移归因标注

主要布局根元素标注 `data-perf-region`（如 `sidebar` / `chat` / `composer` / `drawer`），供 dev-only layout-shift 归因观测器（`src/core/lib/layoutShiftObserver.ts`，`window.__mobiPerf` 回读）消费。标注是渐进约定：未标注区域的位移源落 `unknown`，不报错。

## 移动端适配

### 视口高度

**禁止使用 `100vh`**，必须使用 `100dvh`（dynamic viewport height）。

移动端浏览器（尤其 Chrome Android）有底部工具栏/地址栏，`100vh` 包含了被工具栏遮挡的区域，导致页面底部内容不可见。`100dvh` 始终等于实际可见区域高度，且在虚拟键盘弹出时自动缩小。

```typescript
// ✅ 正确
height: '100dvh'
height: 'calc(100dvh - 64px)'

// ❌ 错误
height: '100vh'
height: 'calc(100vh - 64px)'
```

`dvh` 兼容性：Chrome 108+、Safari 15.4+、Firefox 101+，覆盖率 95%+，本项目不需要 fallback。

### 避免 Popover 内嵌输入框

移动端虚拟键盘弹出时，Popover 的绝对定位会导致布局错乱。需要用户输入的场景改用内联展示或 Drawer。

### fixed 贴底浮层必须消费键盘腾出变量

**新增任何 `position: fixed` 且贴视口底部的浮层，`bottom` 必须叠加 `var(--kb-inset, 0px)` 并挂 `transition: <属性> var(--kb-anim)`。**

移动端键盘走 overlay 模式（`index.html` 对 Android Chrome/PWA 设 `overlaysContent = true`）：键盘**浮在内容上、不收缩视口**，腾出空间靠 `useKeyboardViewport` 把键盘高度写进 `<html>` 的 `--kb-inset`（动画曲线单源 `--kb-anim`）。布局消费端只有显式接入的才有腾出——漏接的浮层会被键盘盖住（2026-11-10 实锤：设置页悬浮搜索忘了消费，键盘弹出即遮挡；此前 MainLayout/ChatComposer/LoginPage 已各自接入）。

```typescript
// ✅ 正确（SettingsIndex FloatingSearch）
bottom: 'calc(max(12px, calc(env(safe-area-inset-bottom, 0px) + 8px)) + var(--kb-inset, 0px))',
transition: 'bottom var(--kb-anim, 0ms)',

// ❌ 错误——键盘弹出即被盖住
bottom: 'max(12px, calc(env(safe-area-inset-bottom) + 8px))',
```

iOS / Firefox 无 VirtualKeyboard API，`--kb-inset` 恒缺省 0px，回落视口收缩路径，写上无害。机制全貌见 `features/chat/useKeyboardViewport.ts` 头部注释。

## 动画与过渡

### 尺寸变化必须有过渡动画

当 UI 元素的出现/消失会导致周围布局跳动时，必须添加过渡动画。推荐使用 CSS Grid 的 `grid-template-rows` 方案实现高度展开/收起（不需要知道具体高度值）：

```typescript
// ✅ 丝滑展开/收起
<div style={{
    display: 'grid',
    gridTemplateRows: visible ? '1fr' : '0fr',
    transition: 'grid-template-rows 0.2s ease',
}}>
    <div style={{ overflow: 'hidden' }}>
        {/* 内容 */}
    </div>
</div>
```

适用场景：条件渲染的表单行、可折叠面板、展开/收起的配置区域等。
