---
last_verified: 2026-11-25
---

# Skills 管理页验证（skill-mgmt 票 08 + 详情 sheet 迭代）

设置页 /settings/skills 全链路：列表/开关/详情 sheet/删除/安装/更新/内置名单。

顶部支持搜索技能、调用名或插件；无对话式「新建」入口。「安装」位于页题行右侧（`[data-testid="skills-install"]`）。

## 插件 Skill 只读正文与停用过滤

- 用隔离的 `HOME`、`CLAUDE_CONFIG_DIR`、Mobi 数据目录和空闲端口启动官方 `scripts/e2e-bootstrap.sh`，不要动实际插件配置。用 `installed_plugins.json` v2 登记个人市场安装，隔离缓存写 `.claude-plugin/plugin.json` 和带独立标题的 `skills/guide/SKILL.md`。`enabledPlugins` 覆盖 `true`、`false`、**缺键**、非法值 `null`（真实未知），为后三类放合成 MCP 定义。当前夹具脚本位于 `.scratch/plugin-capabilities/e2e-progress/plugin-skill-preview.mjs`。
- 验收从报障样本开始：先只读核对完整安装 ID 和实际配置形态，再在隔离环境用原生 `claude plugin list --json` 对照，不把 Mobi 自己的 `unknown` 当预期。原生 2.1.289 / 2.1.328 上，缺键市场安装的 `enabled` 是 `false`，不是未知；两张管理列表必须隐藏。API 继续保留插件定义，用来证明不是没装样本。`null` 的坏值对照保留并标「无法确认是否启用」，正常启用不受影响。
- 验工作区去重：夹具对同一个缓存目录登记 project/local/user 三条安装，只在目标工作区的 `.claude/settings.local.json` 启用。插件、技能、MCP 三页各显示一行，插件详情说明两种安装范围，个人插件仍为「未启用」。再造一个同名但版本和缓存目录不同的 project/local 对照，三页各保留两行。已登录页面只读 `GET /api/plugins?workspaceId=…` 获取两个原实例 ID；用未默认展示的 project ID 打开旧 Skill 链接，点「由 … 提供」进插件详情，再跳 MCP，断言一直是原 ID 且仍只有一行。隔离的未连接样本只验链接和状态不冒充成功；连接结果不串由测试分别注入不同工具名验证。
- 点 Skill 行任意位置（标题、描述、调用名或空白）后 URL 不变、显示对应正文、抽屉无编辑/启用/卸载控件；点「由 … 提供」才导航到对应插件，且不弹正文。插件详情保留停用子项，Skill 行同样整行可点、就地开正文；MCP 行没有整行动作（只留去 MCP 页的链接），不参与悬停。
- 在应用菜单切到浅色/深色，截图确认实际主题；CDP `colorScheme` 不能覆盖应用显式选择。手机用 `390x844x2,mobile,touch`，用真实点击开正文，并用 `elementFromPoint` 确认点在行内、面板遮罩阻止点到背后的行。通知提示遮挡页面时用「关闭」，不要给隔离环境授予通知权限。

## 列表行交互一致性探针（2026-11-24 修「插件技能行无小手 / 无悬停底色 / 只有点标题才开正文」）

- **规则**：管理页行的整行动作只走 `ManageRow` 的 `onActivate`——小手、`data-glide-row` 悬停登记、`role="button"`、`tabIndex`、Enter / Space 由它一并给齐，行内 `a / button / input` 的点击不算点行。调用方不要再自己拼这几个属性，也不要把点击只挂在标题上。悬停底色由列表容器的 `HoverGlideLayer` 画：容器要 `position: relative`（技能页 / MCP 页的 `ListArea`、插件详情技能卡的 `CardArea`），行只登记。
- **对照基准**：同一页签里放一个普通技能行作标尺（夹具在工作区目录放 `.claude/skills/row-alpha/SKILL.md`），插件行逐项与它相等才算过。
- **DOM 断言**：a11y 快照里插件行与普通行同为 `button "名字 …"`（来源链接是行内 `link`）；`[data-skill-name]` 的 `role` / `tabindex="0"` / `data-glide-row` / `getComputedStyle(row).cursor === 'pointer'` 两类行一致；标题 `span` 无下划线。
- **悬停（真鼠标）**：CDP `hover` 到行 → 滑移层 `data-on`，层 rect 与行 rect 的上下边相等、左右各外扩 1px（卡片边框，普通行同样）；底色暗档 `rgb(47, 47, 53)`、亮档 `rgb(233, 233, 238)`，半径 10px。`elementFromPoint(行左 + 300, 行底 − 6)` 的 `closest('[data-glide-row]')` 就是该行。进入可合成 `pointerover`，离开必须真鼠标（见 [list-glide-verify.md](list-glide-verify.md)）。
- **触发**：`click` 工具点行（落在行中心空白）→ 出现 `[role="dialog"]`、URL 不变；`row.focus()` 后 `press_key Enter` 同样弹出，焦点环 `:focus-visible` 2px；真点「由 … 提供」→ 路由到 `/settings/plugins` 且没有 dialog。插件详情页的技能行重复悬停 + 点击两项。
- **回归面**：MCP 页行仍 `aria-expanded` 随点击翻转、悬停层照常；移动端 390 宽 `documentElement.scrollWidth === clientWidth`，点行弹底部面板，面板上方命中遮罩。
- **已知不算问题**：滑移层按整数 `offsetTop / offsetHeight` 取位，行高带小数时层底边比行短不到 1 CSS px，普通行与插件行表现相同（`GlidingHighlight` 既有特性）。
- 夹具：`.scratch/plugin-capabilities/e2e-progress/row-afford-e2e.mjs`（隔离 HOME / CLAUDE_CONFIG_DIR / 数据目录，端口 2246 / 5189 / 12246，经官方 `e2e-bootstrap.sh` 启动后预置「交互测试工作区」）。

## 素材准备（expendable）

- 开关/删除素材：`~/.claude/skills/e2e-alpha/SKILL.md`（toggle 用，验完开回 on）、`~/.claude/skills/e2e-del/SKILL.md`（删除用，真删）、`~/.claude/skills/e2e-meta/SKILL.md`（详情 sheet 用，frontmatter 带 when_to_use/argument-hint/model/effort/context: fork 等富字段）。frontmatter 只需 name+description。
- e2e 环境 CLAUDE_CONFIG_DIR 走真实 HOME（daemon 进程 env 决定，bootstrap 不传）——开关会真写 `~/.claude/settings.json`、删除真删磁盘目录，素材必须 expendable。

## 开关验证（绕开 settings.json 读权限）

`~/.claude/settings.json` 被敏感文件保护 Read/cp 均拒——**不要试图读文件**，用 API 断言写入闭环：

```js
await fetch('/api/skills', { credentials: 'include' })
// 断言 ownState / effectiveState / effectiveFromLayer === 'user'
```

UI 侧：`[data-skill-name="x"] [role="switch"]` 点击后断言 aria-checked + 「已停用」徽标。开关是自管 shadcn Switch（button[role=switch]）非 antd。

**Sheet 内开关同步必须验**（2026-11-14 实踩两连 bug）：点行打开详情 sheet → 点 sheet 头部开关 → 断言「sheet 开关 aria-checked 与 API effectiveState 同步翻转」。曾坏两处：① useSkillVisibility 只失效列表键不含 skillsDetail → sheet 缓存旧值；② sheet 头部用行数据快照 prop 不随列表刷新。判据：`match: (ui === 'true') === (api === 'on')`，正反两个方向各点一次。

## 详情 sheet

点击行打开 BottomSheet（行右槽只留开关+徽标，更新/删除已搬进 sheet 操作区——`[data-skill-delete]/[data-skill-update]` 行级选择器已失效）。断言：

- 头部：名 + 描述 + 开关；`when_to_use` 等元数据行「有才显示」（e2e-meta 富字段 vs e2e-alpha 裸字段对照）
- 正文：SKILL.md 全量 Markdown（sheet 本体滚动，无限高内滚）
- 卸载：ConfirmMorph **就地确认两击**（armed → 删除钮），**不是 modal.confirm**；6s confirmTimeout，工具调用往返超时会让 armed 回 idle——一气呵成单脚本内两击。生产无 data-testid，按文本定位（卸载 → 「将直接删除…」armed prompt → data-autofocus 删除钮）
- 三层断言：DOM 行消失 + 该工作区 API 列表不含 + Claude Code 条目消失。
- **跨 agent 卸载隔离**：只在隔离工作区造样本；让 `.claude/skills/<name>` 和 `.cursor/skills/<name>` 同时链接到 `.agents/skills/<name>`，并在项目的 `skills-lock.json` 登记。选该工作区后两次点「卸载」；断言只移除了 Claude Code 链接（用 `lstat` 或 `test -L`，不能只靠 `exists`），Cursor 链接仍能读同一个 `SKILL.md`，lock 的 SHA-256 前后相同。

## 安装/更新（真实 npx skills）

- **先终端预检 CLI 非交互**：`env -u MOBI_HOME CLAUDE_CONFIG_DIR=/tmp/probe npx -y skills add vercel-labs/skills --agent claude-code -g --yes`（repo 单 skill 时无交互；`--yes` 必带）。
- UI（2026-11-17 起单输入重构，旧 `#skills-install-source` + `#skills-install-find` 双输入已废）：
  `[data-testid="skills-install"]` → 弹窗内唯一 `input[type="search"]` 填值（React 受控须 native setter + input 事件）。
  形态判定：纯关键词 → 点底部主钮/回车/字段内左侧放大镜（`button[aria-label=搜索]`）搜生态；
  `owner/repo` → 主钮变「获取清单」拉整仓清单；`owner/repo@skill` → 主钮「安装」直装（不拉清单）。
  打字过程零请求（断言 `mockFind/available/install` 都未被调用，请求走 XHR 拦截时可看 `/api/skills/find` 是否发出）。
- 搜索结果点选 → 只锁定该 skill（chip「名称 + owner/repo ×」），**不再拉整仓清单**；点主钮直装，source 带 `@skillId`。
- 拉清单期间：底部次钮变「取消获取」= 放弃等待（不关弹窗、seq 丢弃晚到结果）——拦 XHR 延迟 5–8s 即可验；点取消后断言「正在拉取仓库清单…」消失、弹窗仍在、延迟返回后选择段不出现。
- npx 冷启动 30–60s，轮询 toast「安装完成」+ 弹窗关闭。
- **只验选择段/复选框外观时别等真克隆**（2026-11-17）：在页面里拦 `XMLHttpRequest.prototype.open/send`，对 `/api/skills/available` 直接回 `{ skills: [{ name, skillId, source, description, installed, conflict }] }`（自定义 readyState/status/responseText + 调 onreadystatechange/onload/onloadend）；点「获取清单」1s 内出列表。装 `installed:true` 得 checked+disabled 样本，`false` 得可点样本；点一下可切 unchecked。
- tracked 断言：API `tracked: true` + `installSource`；磁盘 `~/.agents/skills/<name>`（中央仓）+ `~/.claude/skills/<name>`（实体目录非 symlink）。
- 更新：详情 sheet 操作区「更新」钮 → toast「已更新」→ 目录 mtime 刷新。
- 幂等重装已 tracked skill 是安全路径（不产生重复行）。

## Checkbox 外观双档断言（2026-11-17 修「勾不可见」）

- 选择段用的 `ui/shadcn/checkbox`：`.box` color=--control-glyph（暗档 #131316 / 亮档 #f0f0f4），`.fill` bg=--control-on（暗档 #f6f6f8 / 亮档 #3a3a41）
- **判据（双主题各验）**：`getComputedStyle(svg path).stroke` 必须等于 `--primary-foreground`、且与 `.fill` 背景形成反差；`.copy label` 14px colorText、`.copy span[description]` 12px text-muted（标题/描述层级）
- **坑：容器级后代选择器泄漏**——本页 `FormBody` 曾有 `span, label { color: colorText }`，钻进 Checkbox 内部把 `.visual` 的 color 覆盖成正文色 → 暗档白勾压白块全不可见（用户截图实锤），亮档勾与底同暗。修复 = 收窄到 `> span, > label`（只命中表单自己的字段标题）。**今后看到「嵌入组件的勾/图标颜色莫名等于正文色」先查外层 styled 的裸元素选择器**
- 回归探针：两档下 `path.stroke !== fill.bg` 且色差 ≥ 明显反差；unchecked 态 border 双档可见（亮 #adadb4 / 暗 #5d5d65）
- **单选件已迁 uiarc（2026-11-17）**：antd Radio 全站清零（eslint 禁新增），本页安装弹窗用的是自管 Combobox；antd.css 的 `--ant-radio-radio-color` 覆写已随迁移删除。单选件探针见 [radio-widget-verify.md](radio-widget-verify.md)


## 内置名单首采

首访全局 tab 触发 probe（~2.5s，底部 busy）。断言：
- `~/.mobi-e2e/bundled-skills.json` 落盘（键 `claudeVersion`）
- `ls ~/.claude/skills/ | grep mobi` 空（mobi-probe 用完即删）
- `pgrep -fl mobi-probe` 空
- 用户同名覆盖：内置行「被同名技能覆盖」徽标（如 code-review）

## 主题/移动端

- 主题：`localStorage['mobi-ui']` 的 `state.theme` 改写 + 整页 reload（见 design-walkthrough.md，不重复）。
- 移动视口 resize 390×844 实际渲染 500px；断言 `scrollWidth <= clientWidth`（无水平溢出）+ 行 rect 不超视口。

## 坑

- **curl 直调 daemon API 带 cookie token 无效**（401/Invalid）——统一在已登录页面内 `fetch(相对路径, { credentials: 'include' })`。
- locale 缺键在确认弹窗 OK 按钮暴露为原始键文本（如 `common.delete`）——弹窗按钮文案必查。
- 行级开关点击要用行内文本元素定位（`children.length === 0` 的叶子），不要点行容器——右槽开关区有 stopPropagation 但点容器可能误触开关。

