---
name: quote-verify
description: 引用特性 E2E 验证——划选 popover / 评论浮层（含关闭后焦点归还输入框）/ composer QuoteChipBar / 气泡引用组 / 点击定位 / 出向标注 / 降级矩阵的 recipe 与合成事件坑
metadata:
  type: recipe
  last_verified: 2026-12-09
---

# 引用特性验证

## 链路 recipe（PC，全部可 CDP 自主完成）

1. **划选**：`evaluate_script` 内 Range 选区（`data-quote-block` 锚内找 Text 节点起止）+ 对 `.chat-scroll-container` dispatch `mouseup({bubbles:true})` → `[data-quote-layer="popover"]` 出现「添加到对话」。注意 popover 挂载是异步的——**同一次 evaluate 里造选区后立刻查 DOM 会查空**，分开两次调用（或 Promise+setTimeout）再断言
2. **添加到对话**：popover 内找文本 `添加到对话` 的叶子 span → 评论浮层 `[data-quote-layer="comment"]` 出现。
   - **2026-11-11 修正**：合成三连对 popover 按钮**不生效**（React 未收到）。
   - **2026-11-17 复测**：MCP `click` 传 snapshot uid 也点不开（popover 直接消失，chip 未出现）；可靠解法是 `evaluate_script` 里对叶子节点依次 dispatch `pointerdown/mousedown/pointerup/mouseup/click`（PointerEvent + MouseEvent 各带 bubbles/clientX/clientY），一次成功
   - 评论层里**保存按钮只在评论非空时渲染**（`[data-testid="quote-comment-save"]`，为空时只有 `quote-comment-close`）；评论用 native setter + input 事件填 `[data-testid="quote-comment-input"]` 后点 save
3. **composer chip（2026-11-17 起回到 QuoteChipBar 列表卡形态；票 05 的内联 chip 已回退）**：输入卡 header 行 `[data-testid="quote-chip"]`（文案 `N 条引用`）+ 一键清空 `[data-testid="quote-clear-all"]`（×）。点胶囊 → `[data-testid="quote-list"]` 展开：编号条目 `quote-item-N`、excerpt 全文、评论行 `quote-comment-N`、编辑 `quote-edit-comment-N`、删除 `quote-remove-N`；点 excerpt 定位源消息（带 offsets 走 `CSS.highlights`，无 offsets 兜底 `.quote-locate-flash`，2400ms 窗口）。**列表卡面板宽度由 QuoteChipBar 传 `panelStyle.width = min(452px, 100vw-48px)`**——不传时 mobile 档（`@media width:100%`）会缩成内容宽（390 视口实测 235px，显小）。旧 `quote-list-popover` CSS 锁已随 antd Popover 退役删除
   - 去重：同 messageId+excerpt 重复「添加到对话」不增条（chip 恒 1）；发送后引用清空（composer chip 消失）
   - 草稿：quotes 桶持久化（不再依赖 editorState），reload 后 chip/评论原样恢复
4. **发送后**：气泡内引用**收起为 chip**（2026-09-23 起，图片/附件/引用统一挪到 bubble header）：`[data-testid="user-quote-chip"]` → click 开 `[data-testid="user-quote-list"]` → 点 `user-quote-item-N` 定位源消息；落库断言 `sqlite3 ~/.mobi-e2e/mobi.db`：user 消息 `$.role='user'`，`content[0].type='quote'` 含 messageId/role/excerpt/comment
5. **模型收到引用的硬证据**：下一条 assistant 消息的 `thinking` 会复述引用与评论内容（XML prompt 被 SDK 正常解析；落库的是结构化 blocks，XML 原文不落库）
6. **点击定位**：引用条目 `.click()` → 源消息 `[data-quote-message-id]` 锚 → 带 offsets 时走片段高亮（`CSS.highlights` 注册 `quote-fragment-flash`，**2400ms 后摘除，断言与截图都要在窗口内**；2026-09-28 前为 1200ms 整段闪烁）；无 offsets / 解析失败兜底整段 `.quote-locate-flash`；源消息在视口顶时 scrollTop 保持 0 是正常的

## 评论浮层关闭后的焦点归还（2026-12-09）

真机 bug「选中文本 → 添加到对话后输入不了（键盘在）」的根因：评论浮层 autoFocus 借走焦点，关闭时任由它卸载 → 焦点落 body，Android 键盘不跟收。修复 = 显式关闭（✓ / × / Esc / 滚动）**先交还输入区再卸载**（`useQuoteCommentDraft`）；点外关闭刻意不动焦点。回归判据（CDP，桌面与 390 touch 仿真各走一遍）：

- **状态探针**：`document.activeElement === document.querySelector('.ProseMirror')` 且 `window.getSelection().anchorNode` 在编辑器内、`.ProseMirror.editor.view.focused === true`，随后 `type_text` 一个字符核对落点
- **五条路径**：× 关闭 / ✓ 保存（受信 click snapshot uid）/ Esc（`press_key`）/ 滚动（`window` 派发 `touchmove` 后对 `.chat-scroll-container` 派发 `scroll`）→ 焦点回输入区；点外（受信 click 气泡）→ 焦点落在浏览器决定的元素、**不得**是输入区；浮层开着时受信 click 输入区 → 浏览器自己聚焦
- **光标原位**：草稿中间留光标（`ArrowLeft` 两次）→ 加引用 → 保存 → 再打一个字符，应插在原位
- **坑**：保存回调里的 `removeAllRanges()` 必须排在归还焦点**之前**——反过来会把刚恢复的选区抹掉（焦点在输入区但 `rangeCount === 0`，桌面打字落到开头）
- **坑**：`emulate` 切视口整页重载，页面上的探针函数全丢，切完要重装；探针/截图落盘只收工作区内路径（`/tmp` 被拒），截图直接看返回图
- **未验**：Android 真机键盘（焦点移交后是否不收、能否直接打字）——桌面 CDP 模拟不了输入法，须用户真机复验

## 片段高亮（2026-09-28 全链路验证）

1. **注册断言**：点击引用条目后查 `CSS.highlights`（Map-like，`forEach((v,k))` 遍历）含 `quote-fragment-flash`，高亮 Range 文本应等于落库 excerpt——**Chrome 155 起 `Highlight.ranges` 已移除**（Set-like：`size`/`forEach`/`values`），`[...v.ranges]` 会抛 `v.ranges is not iterable` 且中断探针链路（2026-10-26 实踩）；遍历用 `v.forEach(r => ...)`
2. **视觉断言**：片段 Range 有矩形（`range.getBoundingClientRect()`）且 ::highlight 底色渲染——**截图必须在高亮窗口（2400ms）内**；错过窗口会误判「高亮不可见」（实踩：连拍三次以为 color-mix 不支持，实际是摘除后才截）
3. **`::highlight` 支持 `color-mix()`**（Chrome 153 实测渲染正常），dark 主题下用 `color-mix(colorWarning 35%, transparent)` 可见；antd `colorWarningBg` dark 档 rgb(58,28,8) 黑底不可辨，别用
4. **CSS.highlights 不是 Map 实例**（Chrome 153 `instanceof Map` = false）——特性检测按 duck typing（`typeof registry.set === 'function'`），jsdom 无此 API
5. **vite HMR 不传播 core/lib 纯 TS 模块**：改 quoteLocate.ts 后页面可能继续跑旧模块（excerpt 校验/matches 修复缺失）——必须整页 reload 再验
6. **调试注入的 test 规则/highlight 用完即删**：残留的 test 注册会污染后续断言（实踩：残留 highlight 让人误判定时摘除失效）

## 边界拒绝（同为 happy path 一部分）

- 跨 `[data-quote-block]` 锚选区 → popover 不弹
- 引用组禁区：`getComputedStyle(group).userSelect === 'none'`，Range 造选区得空文本，popover 不弹

## 移动端视口验证（2026-09-23）

- **`resize_page` 有窗口最小宽限制（390 请求 → innerWidth 500）**，测移动端溢出必须用 `emulate` 的 viewport（`390x844x3,mobile,touch`）；innerWidth 会读到 414 左右属正常
- **emulate 切视口会整页重渲染丢 composer 引用状态**——先切视口再走划选→添加流程
- 列表卡宽度断言（2026-11-17 实测）：Popover 面板 = `min(452, 100vw-48)`（390 视口 =342px），`quote-list` 内容宽 = 面板 − 26px 内衬（=316px），右缘 `right ≤ innerWidth`
- 产物验证注意：emotion 是**运行时注入**，样式在 JS chunk（SessionDetailPage-*.js）不在 CSS 文件——grep 产物 CSS 验证样式会假阴性

## 坑

- **锚点结构探针**（2026-09-25）：单段 agent 消息的 `data-quote-block` 就落在消息容器自身（与 `data-quote-message-id`/`data-quote-role` 同元素），`agentEl.querySelector('[data-quote-block]')` 会查空——取 block 用 `closest('[data-quote-block]')` 或直接对锚内 `p` 的 text node 造 Range
- **AppTooltip 底座（Radix + pointerenter）CDP hover 测不出**（2026-10-26 推翻旧条目「tooltip 必须 CDP hover」——那只对 antd rc-trigger 成立）：AppTooltip 监听 React `onPointerEnter`，CDP `hover` 只派发 mouse 系事件、瞬移跨界不产生 React enter 模拟所需的 pointerover/out 对（原生 mouseenter 能到、tooltip 不开）。**可靠 recipe**：先 hover 远处元素再 hover 目标造跨界（验证事件通路），tooltip 断言用合成 `PointerEvent`——对任意外部元素 dispatch `pointerout`、对目标 dispatch `pointerover`（bubbles）+ `pointerenter`（不冒泡），~1.2s 后查 `[role=tooltip]`（Radix DOM，**不是** `.ant-tooltip`）。pointerType 必须 'mouse'
- **>500 字符 tooLong 拒绝**：普通问答回复单块仅 ~300 字符，跨块又被拒——UI 内难自然构造，留单测覆盖即可
- quote E2E 用的模型下拉显示 glm-5.2 但 turn 实际 claude-sonnet-4-6（模型下拉与 turn 无关，别被迷惑）
- **远程验收环境必踩：裸 `crypto.randomUUID` 在 http+IP 访问（非安全上下文）不存在**——新建 uid 时抛错、流程静默中断，localhost 测不出；新代码一律走 `core/lib/uuid.ts` 的 `uuid()`（getRandomValues 兜底），见引用特性首条添加中断事故（2026-09-22）
- 评论键位（2026-09-22 定稿）：Enter 换行、Ctrl/Cmd+Enter 提交、Esc/点外关闭——「Enter 提交」让多行无法输入，用户验收否决过
- **running 时 popover 不闪**（2026-09-23 修）：流式 stick-to-bottom 程序滚动不再关引用浮层，关闭只认 wheel/touchmove 手势后 250ms 内的 scroll——CDP 自测时别用程序 scrollTo 复现「滚动关浮层」，要先 dispatch wheel 事件

## 回应批注（XML 命名空间换形后，2026-10-26 mobi-xml-namespace 票 04）

协议进出同形：进向 `<mobi:quote index source role>…</mobi:quote>`（评论用 `<user-comment>`），出向自闭合 `<mobi:quote index="N" source="S"/>`。`source` 是发送引用的用户消息 `localId`，不是被引用消息 ID；只给 agent 引用带来源。继续读取无 `source` 的 `<mobi:quote/>` 和旧 `:mobi-quote{}`；不读取无命名空间的 `<quote/>`。**bootstrap 重启后新会话才带新协议代码**（会话 CLI 启动即固化代码）。

链路：划选 agent 回复 → 添加到对话 → 评论保存（CommentField 的 `.anticon-check` 按钮，Enter 只换行）→ 发探针 → 回复中断言：

1. `[data-testid="quote-annotation-N"]`「引用 N」上标按钮渲染（新 XML 与旧 directive 经 MobiDirective 收敛到同一 QuoteDirectiveMarker）；正文无标签原文残留。**几何验收判据（2026-11-08 定稿，非可选）**：tag 视觉盒（内层 span 的 rect）中心 vs 首行文本 glyph 中心差值 **必须 ≈0**（>0.5px 即未修）、tag 完整落在段落盒内（`tagFullyInsideP`）、段落行距不变（零行盒影响，lineGap=22）、**tag 内部 icon vs 文字中心差 ≈0**（`iconVsTextCenter`，icon 绝对定位锚 `top:2` 对齐基线排版的文字；top:0 偏高 1.8px）。组件现用 `verticalAlign: '-0.35em'` + `padding: 1px 8px 1px 18px`（icon@left:3/10px → 文字间隙 5px；竖距 2px 会使 tag 高 19.5px 顶边距只剩 0.9px 显臃肿故保持 1px；**内层禁改 inline-flex**——原子盒参与行盒，实测行距 22→27.2 且溢出段落盒）。改对齐/内距值时在同页面批量渲染变体量差值选型（about:blank 上无效——app 的 @font-face 不在，字体度量失真），勿凭 CSS 语义猜
2. tooltip 内容 = excerpt + 评论（合成 PointerEvent 验证法见坑一节；CDP hover 测不出 AppTooltip）
3. 点击按钮 → `CSS.highlights` 注册 `quote-fragment-flash`（Chrome 155 用 forEach 遍历，见片段高亮节）
4. **降级矩阵 seed recipe**（Store 造混合形态历史行真机断言）：越界 `index="9"` 显示静态编号，非法 `index="0"` 保留原文、同 index 重复只留首处、回显形态 `<mobi:quote index="1">…</mobi:quote>` 整体渲染为标注无内容残留。**混合形态行的 markers 基线（2026-10-26 legacy `<quote/>` 移除后，未真机重验）**：`:mobi-quote{}` DSL 与 `<mobi:quote/>` XML 同 index 各一次 + 重复一次时 markers 恰好 **2 个**（DSL 族首处 + XML 族首处各一；XML 族同 index 去重、DSL↔XML 互不跨族合并）；无命名空间 `<quote index="1"/>` **不再渲染标注**（被剥，只算正文）；正文字面量残留仅代码围栏内那处；**seed 会话 workspace_id 需手工 UPDATE 补绑**（getOrCreateSession 的 workspaceId 传 undefined 落 loose session，UI 列表不可见）**坑：user 行 seed 时 localId 必须传 null**——带 localId 的 user 行会被 isQueueableUserSubmission 判入 queued 轨道，UI 按排队消息从线程剔除 → 配对输入缺 user → 全部标注降级原文（2026-10-26 实踩：表现为 markers 全消失 + directive 原文回潮）。**纯 Store 造的 session 行没有 executor 执行体，发消息静默排队不回复**——真实模型链路必须走 UI 新对话
5. **同轮追发回放**：在隔离库放入「带引用的用户消息 → 思考或工具 → 无引用追发 → 旧格式回复」，从历史会话页冷进，断言旧格式标记仍可定位第一条引用。再造两条都有「引用 1」的消息，回复用不同 `source`，同一气泡应有两个可定位标记。找不到来源时查 `[data-quote-unavailable]`，仍有编号且受信 hover 不弹浮层；行内代码示例仍保留字面量。桌面和 390px 视口可用离线样本复核，无需调用模型。灰色等宽字不代表模型加了反引号，先对照落库原文。
6. **steer uuid 配对断言**：长任务（如「数到 40」）运行中划选发 steer → DB 断言 `messages.metadata` 列 user 行 nativeId 与 assistant 帧 `user_message_uuid` 交错各归其主（nativeId 在 metadata 列，不在 content.meta；steer 回复回戳指向自身消息，线性推导在该场景会错配——票 03 价值实锤）

探针 prompt 要求「直接回答不要用工具」，否则首轮会触发 Change Title 等工具流干扰选区。
