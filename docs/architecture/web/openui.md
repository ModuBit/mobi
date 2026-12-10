# OpenUI 渲染层（Intelligent UI Native 层）

fenced `openui` / `openui-lang` 代码块渲染为可交互 UI（官方 @openuidev/react-ui 组件库 + react-lang 解释器），并向上接通两条回灌回路：操作发消息（档②）、操作状态随 agent turn 原地更新（档③）。渲染器挂载的 mobi 库在官方组件之上加 59 个本地 `@函数`（`@GroupBy`/`@Payment`/`@Format` 等，shared 单源）与 13 个自定义组件（`Chart` 图表、`Map` 高德地图、`Svg` 图元族、`HtmlView` 沙箱页）——模型写一行调用，求值/绘制在用户浏览器完成，零网络零 token。与 Sandbox App（`mode=app` 的 .html 文件 iframe，`ui/SandboxHtmlFrame.tsx`）是平行两层，按场景分工——本文只覆盖 Native 层。

## 渲染入口与懒加载链路

```
TextBlock ──annotateOpenuiFences()──▶ Markdown
                                        │ code 组件按 lang 分流
                          lang ∈ {openui, openui-lang}
                                        ▼
                            OpenUIBlock（薄壳，进主 bundle）
                                        │ React.lazy
                                        ▼
                       openui/renderer.tsx（懒 chunk，300K+）
```

- **annotateOpenuiFences**（`fenceIndex.ts`）：content 进 XMarkdown 前的纯函数变换，给每个完整 openui fence 的 info string 追加文档序 token（` mobi-fence-<n>`）。TextBlock 消费同一函数；DefaultCode 经 `parseFenceIndexToken(lang)` 反解序号，档③锚点据此从 block 级下钻到 fence 级（`${blockId}:${n}`）。稳定性依赖两条既有不变量：消息 content 落库后不可变、流式 append-only（未闭合 fence 不编号）。
- **GFM 围栏扫描**：非 openui 外层围栏整体透传（其内部出现的 openui 样行只是示例文本，不注解不编号）；闭栏反引号数须 ≥ 开栏（内容里的短反引号行不是闭栏）。
- **围栏容器**：交互围栏用块容器而不是 `<pre>`，避免嵌套正文的行内代码被上游 `pre code` 样式误判为块代码。普通代码仍走 `<pre>`；围栏序号、流式状态和动作锚点不变。
- **嵌套 Markdown**：`MarkDownRenderer` 与聊天共用 `MarkdownSurface`（XMarkdown 和样式），但走独立的 `MarkdownDocument` 策略。原始 HTML 按文本显示，普通链接和图片照常；不启用宿主动作、Mermaid 或嵌套 OpenUI 围栏，也不会改变插件被动预览的资源限制。
- **代码着色**：`CodeBlock` 和 Markdown 围栏共用 `AutoDetectCodeBlock`。PrismLight 同步注册常用语法，其余已知显式语言及别名按需加载；加载中、失败或未知语言显示原文。未知显式语言不交给自动检测，不把全量 Prism 加回首包。
- **dev 坑**：`OpenUIBlock` 模块顶层预置 `Symbol.for('openui.devtools.autoMount')`——react-lang 在 development 下会向 body 注入第三方调试挂件，必须在懒 chunk 加载前置位阻断。

## 三条交互回路

| 回路 | 触发 | 链路 |
|------|------|------|
| 档② 回灌 | 用户点击 Button / 表单提交 | onAction → `buildOpenUIMessage`（i18n 表头）→ `useUiSendMessage` → 与手打消息同一 intake（乐观气泡/排队/rewind 同链路） |
| 档③ 原地更新 | 档② 发起后 agent turn 收尾 | 锚点随消息 meta 落库 → `deriveOpenUITerminalStates` 扫描 → actionStore 推进 → renderer 经 initialState 注入按钮文案翻转 |
| 无 provider 降级 | 会话页外渲染（Drawer 预览等） | `useUiSendMessage` 返回 null，交互块照常渲染，发送静默 no-op；`useOpenUIAnchor` 为 null 时档③退化为档② |

发送只可能由用户手势触发（react-lang 的 onAction 仅在交互回调里被调起），流式期间 renderer 一律不发送。

### 档③状态管道（数据流）

```mermaid
graph LR
    click["用户点击 Mobi 按钮"] -->|"校验通过、触发动作前写 statementId"| reg["点击 registry<br/>(mobiLibrary, globalThis 槽位)"]
    click -->|"onAction 同帧 take"| ra["renderer handleAction"]
    ra -->|"回查绑定表 actions"| sv["状态变量 stateVar"]
    ra -->|"setPhase 乐观 running"| store["actionStore<br/>(anchor#var → phase)"]
    ra -->|"sendMessage + meta"| daemon["daemon messageService<br/>buildUiAnchorMeta 落库<br/>(openuiAnchor/openuiStateVar/openuiFormState)"]
    daemon --> msgs["消息窗口"]
    msgs -->|"签名门控重扫"| derive["deriveOpenUITerminalStates<br/>孤儿 result 剥离 + 按序配对"]
    derive -->|"applyDerived 只推进不回退"| store
    store -->|"per-key 切片订阅"| init["initialState { $var: phase, ...快照回注 }"]
    init --> ui["react-lang 按钮文案翻转<br/>idle → 执行中… → 已完成 ✓"]
```

**刷新恢复**：锚点与快照随消息 meta 落库，重扫同一窗口数据即可重建全部状态——actionStore 是内存单例，ChatContainer 卸载时清空，下次挂载由首扫恢复。

## 模块索引

| 文件 | 职责 |
|------|------|
| `OpenUIBlock.tsx`（`ui/`） | 渲染入口薄壳：React.lazy + Suspense；dev 调试挂件屏蔽 |
| `openui/renderer.tsx` | 懒 chunk 渲染器：Renderer 装配（mobiLibrary/主题/initialState）、handleAction（身份回查 → running 去重 → 发送 + 失败回滚）、错误降级呈现（非法语句被 parser 丢弃，块不移除） |
| `openui/actionContext.tsx` | UI 回灌注入 seam（UiSendProvider / OpenUIAnchorProvider）；零重依赖，进主 bundle |
| `openui/actionMessage.ts` | ActionEvent → 用户消息文本组装（纯函数，缺省中文表头，labels 由 renderer 传 i18n） |
| `openui/actionState.ts` | 档③终态扫描纯函数：锚点/result 配对、孤儿剥离、failed 判定；phase 值域词汇 |
| `openui/actionStore.ts` | zustand 模块级单例：`anchor#var → phase` + 表单快照；setPhase 乐观口 / applyDerived（终态单调守卫）/ clearAll |
| `openui/useOpenUIActionLifecycle.ts` | ChatContainer 喂数据的接线收口：签名门控重扫（length\|末条 id\|running），卸载清空 |
| `openui/bindingParser.ts` | fence 源码 → 操作绑定表（AST 主 seam，parser schema 取 mobiLibrary 与渲染同源）；产出 setTargets/stateVars/actions/forms |
| `openui/snapshotInjection.ts` | 表单快照 → initialState 键映射（两代形状：0.x `$` 平铺走 bindingDefaults、1.0 formName 嵌套走 store.set）；多快照逐条解析后合并 |
| `openui/fenceIndex.ts` | fence 身份 token 注解/反解（GFM 围栏扫描） |
| `openui/mobiLibrary.tsx` | 派生上游库；Button 复用 Mobi Button，长文案可换行，保留表单校验、流式禁用与动作身份；挂载字段、弹层、内容适配、@函数与自定义组件 |
| `openui/contentAdapters.tsx` | 保留签名，仅替换 `Tabs` → TabStrip、`CodeBlock` → AutoDetectCodeBlock、`MarkDownRenderer` → MarkdownDocument、`Image` → AppImage。流增长自动跟页签直到用户选择，端点循环和滚动按钮只在调用方启用；页签和面板共用安全的 DOM ID 编码；单图保留 3:2、填充裁切、坏图占位与无预览行为 |
| `openui/formFields.tsx` | 原生字段共用的 FormControl 适配、react-lang 状态绑定和校验注册；未迁移字段仍交给上游。默认单选/复选在封口后补入未初始化的本地字段，校验和提交复用有效值，不覆写已有快照或 `$` 绑定 |
| `openui/textFields.tsx` | Input、TextArea 复用 Mobi 文字字段外壳，保留改值清错和失焦校验；Input 传 `autocomplete="off"` |
| `openui/selectionFields.tsx` | Select 复用 Mobi 下拉，RadioGroup 复用带描述的 RadioCards 列表；保留签名、选项值和快照回注，下拉浮层按打开顺序领号 |
| `openui/multiChoiceFields.tsx` | SwitchGroup 和 CheckBoxGroup 复用 Mobi Switch／Checkbox，按项名读写布尔对象，复选说明可点击；Chips 用 Mobi Button 平铺点选，长文案单行省略，单选写字符串、多选写数组，显式清空不重新套默认值。标签、提示与错误关联到组，不改变 DSL 签名 |
| `openui/modal.tsx` | Modal 使用 AdaptiveDialog（桌面 Dialog／移动 BottomSheet），保留原开合绑定；两端共用浮层层号分配器。围栏记录实际触发器，关闭后归还焦点，不改变滚动位置 |
| `openui/chartComponent.tsx` | Chart 组件实现（bar/line/area/pie/donut/scatter）：行式数据 → 内联 SVG，分类色取 `--mobi-chart-N`（tokens.ts 双档单源） |
| `openui/mapComponent.tsx` | Map 组件实现（高德三档）：JS API key → 交互地图（loader + 覆盖物）、仅 Web 服务 key → `<img>` 走 daemon `/api/map/static` 代理、都没配 → URI 链接降级；配置读模块级缓存 `mapSettingsCache` |
| `core/data/mapSettingsCache.ts` | 地图设置模块级缓存（30s + in-flight 去重）：openui 渲染器裸渲染不保证有 QueryClient |
| `openui/svgComponents.tsx` | Svg 容器 + 9 个图元（Circle/Ellipse/Rect/Line/Path/Polyline/Polygon/G/SvgText）：属性白名单校验 + 颜色 token 投影 |
| `openui/htmlViewComponent.tsx` | HtmlView：`srcDoc` 沙箱 iframe（opaque origin、无表单/弹层），CSP 按 mobi 基线收紧（connect-src 'none'） |
| `openui/theme.ts` | Mobi 色彩与排版 → react-ui Theme 双档投影；正文使用 `--font-chat`，原生操作控件使用 `--font-body` |
| `styles/openui.css` | 隔离 Markdown 围栏的代码字体与空白规则；对齐 Card 的底面、边界、内衬与标题层级；不影响沙箱应用 |

## 组件检阅台

开发环境登录后访问 `/__openui-gallery`（生产构建不注册此路由）。样例走会话的 `TextBlock → Markdown → OpenUIBlock`，对照侧挂载真实 Mobi 组件。页内动作不发送聊天消息：无状态变量的动作在生成本地回执后立即允许再点；命名动作可模拟完成和失败，切样例或丢弃未结算回执时该动作可重试。`openuiGalleryActions.test.tsx` 覆盖连续动作和切样例重试；`openuiGallery.test.ts` 检查样例无解析错误、已注册组件至少被一个样例从根节点引用，不出画面的旧版 `Slice` 单列例外。

验收从默认页开始：桌面并排、移动端上下，浅色和深色分别比较正文的字体/字号/行高/字重、卡片的底色/描边/内衬/圆角、主次按钮的尺寸和焦点。「表单与选择」对照单行、多行、下拉与单选；「开关与多选」对照开关组、复选框和标签，验证空选报错、键盘跳过禁用项和回执中的数组／布尔对象。日期、滑杆和选项卡片仍用上游实现。「切换、展开与弹层」对照桌面 Dialog 和移动 BottomSheet，等待退场后验证焦点还给原触发器，并走查面板内下拉选项不被遮挡。「页签、正文、代码与图片」对照四个共用基础件：核对窄宽下滚动可达、方向键循环和焦点保留，比较正文与行内代码排版、代码块复制、单图裁切与无预览。再从「完整消息」走一遍空表单校验、提交、回执和重试。检阅台用于对比，不替代真实会话中的历史渲染和状态恢复验收。

## 关键决策

| 决策 | 原因 |
|------|------|
| 操作身份由渲染层提供（Mobi Button 适配 + statementId registry） | react-lang 的 ActionEvent 不携带操作身份；表单校验通过后，按钮在触发动作前写入 statementId，onAction 同帧取走。registry 走 `Symbol.for` globalThis 槽位——vite re-optimize 会产生同模块双实例，模块级变量各持一份必断 |
| 终点判据走 shared 单源（`isTurnResultUnwrapped`，data.type === 'result'） | 字段启发式（stop_reason/usage 在场）会因 `typeof null === 'object'` 把 usage:null 误判为终态证据 |
| 孤儿 result 剥离算术：`孤儿数 = result数 − 已消费锚点数` | turn 进行中点击 → 锚点消费翻转不触发重扫 → 重扫时旧 turn 的收尾 result 已滞留窗口、会被队首闸门错配。顺序 turn 保证孤儿必在合法 result 之前，纯算术剥离让扫描时刻/刷新窗口同口径，无需历史消费时刻 |
| applyDerived 终态单调守卫（done/failed 不被打回 running） | rewind 删掉 result 行后派生会给出 running，覆写让一次性按钮复活且终态证据已不在窗口；重跑走 setPhase 乐观口不经此。守卫条目整条跳过（phase 与快照同进退） |
| 跨包 meta 单源（`buildUiAnchorMeta`）+ `$var` 形状单源（`STATE_VAR_RE`） | daemon 落库与 web 乐观气泡必须逐字段一致（echo 合并不回填 meta，缺字段导致扫描按无身份配对）；两端正则漂移会造成「daemon 收下、回注拒绝」的静默失败 |
| 快照回注两代形状单通道判定（0.x `$` 平铺 / 1.0 formName 嵌套） | 1.0 起 getFormPayload(formName) 返回 `{ formName: { field: { value } } }` 嵌套、initialState 对无 `$` 键走 store.set——回注判定按值形状分通道（$ 键=绑定默认值、字段全对象包裹的嵌套键=store.set），归属校验 $ 键问 forms 值、嵌套键问 forms 键。值 ∈ phase 值域的机制键仍剔除——否则回注以 idle 覆盖派生 done，一次性操作复开 |
| stateVars 只认绑定表，无正则降级 | bindingParser 与 react-lang 同 parser（`createParser(openuiLibrary.toJSONSchema())`）——源码 react-lang 渲染不了时这里也为空，不存在「绑定表空但 UI 正常」的中间态 |
| per-key 切片订阅（useShallow） | 整 phases Map 订阅下任意块写入换新引用，屏幕上全部 openui 块重渲染且 react-lang 随 initialState 重建 store；切片后只有本 fence 变化重渲染。事件内读最新值走 getState |
| 流式期间跳过 AST 解析（EMPTY_BINDINGS 门控） | code 每 delta 变化，解析结果无处消费——点击被 streaming 闸门挡、快照回注只在封口后生效 |
| `updateSessionMetadata` 永不顶起 updated_at | 档③ meta 回写若顶起 updated_at 会把会话顶到列表首位 |
| @函数目录经 shared 单源 + `library.extend()` 挂载 | web 与 session prompt 生成器互不可依赖，shared 是唯一共同依赖；函数是模型可调用的生成端协议（59 个、纯 JS+Zod、浏览器求值）。必须 extend 派生：createLibrary 的 toJSONSchema/prompt 闭包捕获创建时的 records，`{...openuiLibrary, functions}` 浅拷贝改不到闭包，运行时仍报 Unknown function（2026-10-19 票 02 E2E 实锤） |
| 自定义组件签名进 shared、实现留 web | 同一理由：session 生成 prompt 需要签名、web 渲染需要 React 实现，而两包互不可依赖。shared 只放 name/props/description，生成端用空桩注册（票 03） |
| 图表分类色单源（tokens.ts CHART_*）→ 两条投影 | 自绘 Chart/Svg 走 CSS 变量 `--mobi-chart-N`（双档随主题翻），react-ui 内置图表走 `defaultChartPalette`（JS 数组）；两套图表同屏必须同一配色语言，改色只改一处 |
| HtmlView 的 CSP 比上游收紧 | 上游允许连 CDN 出站与 https 图片，mobi 安全底线是 `connect-src 'none'`（ADR 0007）；脚本/样式仍可引 https CDN（canvas 库需要），与 PREVIEW_CSP 同口径。iframe 只给 `allow-scripts`（opaque origin），比 Sandbox App 更严 |
| Svg 用位置参数顺序教学 + 示例 | E2E 实锤：只列签名时模型按直觉写 `Svg(width,height,shapes)` / `SvgText(x,y,text)`，整条语句被 schema 丢弃；核心段给「shapes 在前、text 在前」的一句话示例，并限制 viewBox ~240 宽保证手机可读 |
| Map 三档由 daemon 设置推导、组件签名不变 | 高德两种 key 类型不可互换：JS API key + `securityJsCode` 才能开交互地图（且受域名白名单约束），Web 服务 key 只能拉静态图。模型侧只写 `Map(center, zoom, markers, paths)`，渲染档位按配置自动降级——没有 key 也不报错，退成 URI 链接 |
| 静态图走 daemon 代理而非浏览器直连 | Web 服务 key 永不下发：前端 `<img src="/api/map/static?...">` 同源请求，daemon 拼高德参数、带 key 拉图并缓存（60 条/5 分钟 + in-flight 去重）。同时规避 CORS 与沙箱 CSP 的 `img-src` 限制 |
| 交互地图不经沙箱 | HtmlView / `mode=app` 的 CSP 是 `connect-src 'none'`（ADR 0007），瓦片请求发不出去；交互地图只能在 Native 层（Renderer 直出 DOM）实现。`securityJsCode` 明文下发仅适用于个人本地部署，公开部署须换官方服务端代理 |
| 海外视野换第三方栅格瓦片 | 高德底图海外只覆盖到约 8 级（9 级以上瓦片为空、画布全白）：交互地图对海外坐标用 `AMap.TileLayer({ tileUrl })` 加载 Esri World Street Map（亮/暗两套），只挂该图层不叠高德空底图；静态图走的是高德 Web 服务代理、无法换瓦片，因此把 zoom 钳到 8。判定按经纬度是否落在中国框内（73–135E / 18–54N） |

## prompt 分层复核（1.0 升级收口；分层形态已被下方「prompt 形态 v2」取代，本段保留作演进记录）

- **官方组件表 diff**：0.17.0 与 0.18.1 的 react-ui 组件集合逐名一致（各 82 个），1.0 升级没有新增组件需要重新分层——核心白名单无需因版本调整。
- **核心白名单（33 个）不变**：按既有判据复核——布局/文本/表单件（小签名、高频）常驻；CardBlock 系（每件 ~1.1K chars）与 Charts/Calendar/Carousel/Modal/Tabs/Accordion/DatePicker/Slider/EditableTable/EntityList 等重签名、低频件留在 skill 全量目录。简单场景自洽，复杂件的失败模式 = 多一次 skill 加载。
- **体积与策略**：核心段 31,992 chars（预算门 32K，票 02 定），余量 8；skill 54,919 chars（82 官方 + 13 自定义 + 59 函数签名）。再扩核心段必须先收窄现有判据/示例，不静默抬高预算门（`tests/claude/utils/systemPrompt.test.ts` 锁 ≤32_000）。
- **新增能力面进触发词**：`SKILL_DESCRIPTION` 明确列出 `SVG drawings (Svg shapes)`、`sandboxed HtmlView pages`、`geographic maps (Map with AMap)` 与 `rich composed pages (travel itineraries, guides, multi-section reports)`，复杂件加载路径可被匹配到。
- **富混排页面先加载 skill**：行程/指南/dashboard/报告类请求必须走 `mobi:openui`（插件命名空间）→ 整块 openui-lang 编排；E2E 实测旧流程只出一个小卡 + 无效 Table、其余退回 Markdown。skill 内带可照抄的「标题 + 编号 Map + 逐项 Card + 提示卡」示例。
- **skill frontmatter 必须在文件首行**：生成脚本把版权注释放在 frontmatter 之前会导致 CC 完全不解析该 skill（`Skill(mobi:openui)` 返回 `Unknown skill`，2026-10-19 E2E 实锤）。`SKILL_FILE_HEADER` 因此排在前言之后，同步测试用 `startsWith('---\nname: openui\n')` 锁定。
- **三层能力面落位**：函数目录（59）常驻核心段；官方组件按白名单二分；自定义组件签名在 skill 全量，媒介判据（何时用 Chart/Svg/HtmlView/Map）常驻核心段。
- **教学修正（1.0 E2E 实锤，2026-10-19）**：① Form 第二参数必须是 `Buttons([...])` 包裹——直传单个 Button 被 schema 丢弃，整块无提交按钮；② 派生值（按钮/文案三元）必须写普通语句 `submitBtn = ...`，不能写 `$submitBtn = ...`——`$` 初始化在 lang-core 里存原始 AST、不求值，渲染为空（0.x/1.0 同行为）；③ Polyline/Polygon 首参是 `"x1,y1 x2,y2"` points 字符串，位置坐标写法被 schema 丢弃。

## prompt 形态 v2：名录常驻 + 签名按需检索（2026-10-19 裁决落定）

三档 A/B 实验（现状 35 组件全签名 vs 热集+名录 vs 纯名录）+ 四项瘦身（A 官方 notes 去重 / B mobi 规则 concise / C 函数分组名录 / D 描述截 80）后，核心段落定 **c 档（默认）**：**零常驻组件签名 + 95 组件名录（`Name — 一句话`）+ 59 函数分组名录（六类各一行）+ `openui_components` MCP 工具按需检索**。体积 31,993 → **20,307 chars**（-36%，预算门 22K）。E2E 6 探针 × 3 档 + 瘦身回归实测：渲染率、冷组件正确性（RadarChart/Map/DatePicker/LineChart 全写对）、耗时与全签名档打平，浏览器抽样零「无效语句」告警。

- **设计对齐 CC deferred tools**：能力面用「名字+一句话」常驻（模型看得见才能自由组合），细节（签名/schema）经工具按需拉取——模仿 CC 工具不全进 system prompt 的模式。system prompt 体积红线：绝不提议全量常驻。
- **`openui_components` 工具（mobi-core 进程内 MCP）**：query 用逗号分隔组件或函数名，大小写不敏感，函数名可带 `@`。逐词先查完整名，无精确命中才查子串；结果去重，精确项排在模糊项前，最多返回 12 条签名。未命中返回全部名录提示（改名重试比报错便宜）。数据源 `openuiCatalog.generated.ts`（95 组件 + 59 函数）与 prompt 同一 library 单源，生成脚本一并产出。
- **官方 componentGroups.notes 是「组合教学」的官方承载位**：组合模式 notes（Modal 放 Form / Tabs 共享 $binding / Table 列式）保留常驻；单组件深教（EditableTable 两条）下沉 skill。将来扩展「怎么组合」就长在 groups.notes 与 skill。
- **skill 拆分为索引 + references（渐进披露，2026-10-19 同日落地）**：`Skill(mobi:openui)` 只注入 SKILL.md 索引（~6.4K：触发说明 + 全部规则 + references 清单），全量签名/示例/app 细则移入 `references/{signatures,examples,app-details}.md` 按需 Read。加载成本从「一律 54.9K」降到「6.4K + 按需 1 个 reference（2-37K）」。名录不进 skill（system prompt 已常驻，避免双源）；示例是模型写组合页前最有价值的输入；signatures.md 内部按官方八组排版（浏览场景），点名查签名优先走工具。扩展模式：新组件 → 名录一行（prompt）+ signatures 加签名；新组合教学 → 新增 `references/patterns-*.md` + SKILL.md 索引加一行。E2E 实证（模型时段不稳前完成的链路）：加载索引后模型立即用 `openui_components` 精确点名 Map/Steps/ContextCardBlock 等——未瞎写签名。
- **mobi 规则按输出位置选文本**：`SHARED_RULES` 的 `{ text, concise?, skillText? }` 中，c 档取 `concise ?? text`，技能正文取 `skillText ?? text`。例如，常驻提示引导加载 `mobi:openui`，已加载的技能正文直接指向 `references/examples.md`；mini-app 细则同样在技能内直接指向 `references/app-details.md`，不再要求重新加载技能。
- **函数名录分组**：`Lists (build/transform arrays): @Append, @Prepend, ...` 六类各一行，类别一句话承担语义；将来函数膨胀按类加行即可，签名检索已就绪。

### 按需候选档（不改变默认）

`c` 档仍为默认，默认核心段和签名目录的生成产物逐字节不变。`d` 档只保留路由、按需查签名和围栏约定。`e` 档另外保留可照抄的布局与表单骨架、常用组件的真实签名和组合规则；低频签名、完整名录和长示例仍由工具或技能按需提供。

```bash
bun run packages/session/scripts/generate-openui-prompt.ts --profile=c --stdout
bun run packages/session/scripts/generate-openui-prompt.ts --profile=d --stdout
bun run packages/session/scripts/generate-openui-prompt.ts --profile=e --stdout
```

`--stdout` 只输出提示词，不写生成文件；`d`、`e` 档不允许直接覆盖默认产物。2026-12-09 本地实测 `c`、`e` 的 stdout 分别为 20,643、5,026 字节。**提示字节数不等于 token、延迟或总成本**：生成 UI 时，技能和工具调用也会产生开销。切换默认档前，需在同模型、同渠道的新会话中，对照普通问答、简单表单、复杂组合页和低频组件，核对可见渲染与告警、表单提交回执、额外调用数、首个有效输出时间和任务总用量。

## 测试 seam

纯函数直测（`tests/ui/openui/`）：actionState（配对/孤儿/queued 窗口）、actionStore（单调守卫/乐观口）、snapshotInjection（direct 单通道/合并）、bindingParser、fenceIndex（GFM 扫描/幂等）、actionMessage（组装）。集成面：`OpenUIAction.integration.test.tsx`（回路② 点击 → 发送）、`OpenUIInPlaceUpdate.integration.test.tsx`（档③ 原地更新）、`OpenUIDemoComponents.integration.test.tsx`（票 03：Chart/Svg/HtmlView 经同一条 Renderer 装配挂载）、`OpenUIMapComponent.integration.test.tsx`（Map 三档：none 降级链接 / static 代理 URL / interactive loader 与覆盖物；流式期间不初始化；海外静态 zoom 钳制与交互瓦片替换）。真机验收 recipe 见 `.claude/skills/run-tests/memory/generative-ui-verify.md`；特性 spec 在 `.scratch/generative-ui/spec.md`。
