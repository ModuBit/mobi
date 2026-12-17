---
name: chat-verify
description: 对话交互 / 等待轮询 / 权限审批 / 排队消息 / 停止 abort / 渲染验证 / 触发工具折叠分组
metadata:
  type: recipe
  last_verified: 2026-12-17
---

# 对话与验证

## 步骤

1. 聊天输入框发消息（[[input-box]] 规范，可带 `submitKey: Enter` 提交）
2. 等待 Claude 思考回复：`take_snapshot` 每 2-3s 轮询
3. 遇权限请求 → 浏览器点「允许」/「本次会话允许」
4. 验证渲染：`take_snapshot`（优先，查组件存在与状态）/ `take_screenshot`（视觉效果）

## 其他会话的完成胶囊

在隔离库预置当前会话和三个目标，给目标会话连宿主 Socket `/cli`（端口 = daemon 主端口 + 10000，认证 `clientType: session-scoped` + `sessionId`）。先发 `session-alive`（`sid`、毫秒 `time`、`running:false`），再发 `session-message`，`message` 为 `{role:'agent',content:{id:<uuid>,type:'event',data:{type:'ready'}}}`。由真实 daemon 投递 SSE，不改浏览器状态；同会话冷却 60s，桌面单条和移动端聚合用不同目标 ID。确认胶囊位于 `header`、提示到达前后 `.composer-card` 的 rect 完全相同且桌面焦点仍在编辑器；桌面受信点击直达，390px 视口受信触摸打开聚合菜单后选目标也直达。

## 通知授权条对齐

浏览器用全新 profile（通知权限为 `default`、未点过「以后再说」）。隔离会话夹具保存用户消息、助手文本和一帧成功 `result`（`num_turns: 1`，`is_error: false`）；只有助手文本不会触发引导。分别量 `aside[aria-label="开启通知"]` 和 `.composer-card` 的 rect：桌面与 390px 视口左右边差均为 0，无任务等附加行时垂直间距为 8px。受信点击「以后再说」后引导消失。

## 下一轮建议

建议是瞬时事件，单独 seed 历史库不会显示。只验浏览器呈现与操作时，在隔离 Vite 会话页动态导入 `/src/core/data/stores/promptSuggestionStore.ts`，用 `usePromptSuggestionStore.getState().setSuggestion(当前会话 ID, 测试文案)`，无需发消息或等模型。验事件链时在隔离环境回放 SSE `message-received`，`message.content` 为 `{role:'agent', content:{type:'output', data:{type:'prompt_suggestion', suggestion:'测试建议'}}}`。

- **桌面**：`.chat-input-empty-hint` 替代普通占位，与编辑器首段左上角差值为 0，卡高不变、正文空、发送不可用；长文案单行省略且两个键位提示可见。依次用受信 Tab 和 ArrowRight（中间清空并重投建议）确认只回填、焦点不离开编辑器、建议消失，消息接口最新行不变。清空且无建议后，Tab 应照常移动焦点。
- **手机**：建议仍在卡外上方，长文案单行省略，关闭钮可独立命中；390px 视口中，简版出现建议前后卡高均为 56px。关掉不改正文；点建议回填并聚焦同一个编辑器，切到完整版且不发送。

## 触发 AskUserQuestion（验证聊一聊 / 选项 UI）

可靠触发 prompt（明确指令模型调用该工具）：
> 我要给这个项目加认证。请用 AskUserQuestion 工具问我一个问题：应该用 JWT 还是 Session？给我两个选项 JWT / Session。

模型（实测 claude-sonnet-4-6）会调 AskUserQuestion → 弹 `AskUserQuestionFooter`（question-circle 图标 + radio 选项 + Other + Submit + **Chat about this** 按钮）。

**聊一聊按钮验证**：点「Chat about this」（英文 locale 文案，zh 是「聊一聊」）→ deny 带 seed reason → 原卡片收起为 denied 态（红点 + question 图标），Claude 按 seed 指令反问「用户想先澄清问题。请问你想澄清哪方面？」+ 列具体澄清方向。用户在普通聊天框继续输入 → Claude 据此重新发问。

**带原因拒绝验证**（普通工具，如 Bash `ls -la`）：权限弹窗的 secondary row 有「Deny with reason」按钮 → 展开 textarea（placeholder "Say why, or how you'd like it changed…"）→ 输入原因 → 点「Send Feedback」→ Claude 收到 reason（实测回应「收到，你想先讨论方案」）。

**坑**
- 原 AskUserQuestion 卡片 turn 结束后折叠进 `.tool-call-think` 组，`evaluate_script` 点 header 难展开（body 不入 DOM）。验证 denied 态渲染优先靠单测；E2E 视觉只能确认红点+标题，body 内容（seed 文案）需精确点 ▸ toggle（antdx Think 折叠态 body 懒渲染）
- i18n 文案改动后 HMR 不生效，`navigate_page` 刷新（reload 偶发丢 page，见 [[browser-connect]]）
## 停止按钮（abort）

mobi 没有独立的停止按钮——**停止 = composer 右下角的 send/stop 合并按钮**（`SubmitButton.tsx` + `submitButtonState.ts`）：

- 输入框有内容 → 发送态（`arrow-up` 图标，running 中也可继续排队）
- **输入框空 + running/sending → 停止态（方块 ■，svg 是 `<rect>`）**
- 输入框空 + 空闲 → 发送态 disabled

要点停止：先 `Ctrl+A` + `Backspace` 清空输入框，按钮才翻成停止态。

**定位必须用 `button[aria-label="停止"]`（2026-10-27 实踩）**：`.ant-sender-actions-btn` 在有内容/流式中命中的常是 antd Sender 自己的 **loading 占位按钮**（class 带 `ant-sender-actions-btn-loading-button`，svg 首子元素是 `<title>`），点它不触发 abort——三轮都在点它，turn 全部正常跑完。真停止按钮是 `aria-label="停止"`、class 形如 `ant-btn-color-primary ant-btn-variant-solid ant-btn-icon-only`、svg 首子元素是 `<rect>`。

**用 pointer 序列而非 `.click()`**：`SubmitButton.tsx` 的中止走 `startPress`/`finishPress`/`resolveStopPress`（pointerdown/pointerup 驱动），实测下发可用序列：

```js
() => {
  const btn = [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === '停止');
  const mk = (type, buttons) => new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, buttons, pointerId: 1, isPrimary: true, pointerType: 'mouse' });
  btn.dispatchEvent(mk('pointerdown', 1));
  setTimeout(() => btn.dispatchEvent(mk('pointerup', 0)), 120);
}
```

（是否 `.click()` 也能触发未单独验证；别再用裸元素位置/className 猜按钮。）

**回环验证停止日志（2026-12-07）**：模型桩送 `message_start`、`content_block_start` 和一段可见 `text_delta`，暂扣结束帧。浏览器等正文出现后受信点击「停止」，桩的流 `cancel()` 证明请求真的被取消。隔离 `logs/*-cli.log` 应各有一条 `[interrupt] mobi.request` 和 `[interrupt] claude-code.observed`；续发正常轮应成功且不增加中断日志。bootstrap 拼接 `/health`，桩写 `server.url.origin`，不要写带尾斜杠的 `toString()`。

**成功断言三件套**：UI 输出尾部出现「已截断」徽标；会话尾行「会话已中断 · 13.2s」；DB 最新 result 帧 `content.data.terminal_reason === 'aborted_streaming'`（同时 `subtype: 'error_during_execution'`、`is_error: true`，`content.data` 就是 SDK 原始 result，字段在顶层）。abort 后 SDK 仍会下发 `prompt_suggestion`，看到它不代表 turn 正常完成。刷新页面历史与「已截断」标记照常恢复。

**过早停止无效（2026-09-01 实测）**：发送后立即轮询到 stop 态就点会打空——112ms 时 SDK turn 尚未真正开始（首 token ~5s），点了停止 turn 照常跑完（DB 消息完整、无 aborted）。验证 abort/截断类场景必须**先等 assistant 正文流式输出开始**（如轮询 main innerText 出现目标内容）再点停止，才截在真实 turn 上：

```js
() => {
  const btns = Array.from(document.querySelectorAll('button'));
  const sb = btns.find(b => { const r=b.getBoundingClientRect(); return r.y>1100 && r.x>1000; });
  const svg = sb?.querySelector('svg');
  return { isStop: svg ? svg.querySelector('rect') !== null : false }; // rect = 停止态
}
```

（旧结论「点 `.click()` 即触发 abort」已修正，见上：先按 `aria-label="停止"` 定位，再发 pointerdown→pointerup。）

## Bash 心跳重连验证

回环模型桩让真实 Bash 在临时工作区写启动标记，再执行约 105 秒的前台命令；浏览器批准后先确认标记，再导航离开、用同一会话 URL 重连。新开有 cookie 的只读 `/api/events?sessionId=…` 连接（不 patch 页面 fetch）检查后续 `tool_progress`：`description` 到达 SSE、`parent_tool_use_id` 对上原调用、`isSidechain: false`，并收到原命令结果。SQLite 对账宿主 PID 与原 `tool_use.input.description`；两处描述相同不能证明前端消费了心跳。

**不同描述对照**：隔离 `MOBI_CLAUDE_PATH` 包装随包 Claude，记录未改的原始帧、只替换目标 Bash 心跳的 `description`，让 SDK → daemon → Web 自己消费。桌面检查只有尾部运行提示变文案、原卡没变，完成后提示消失。慢 `PreToolUse` 配在临时工作区，记录 hook 与 Bash 的真实启动标记：hook 心跳可能先于审批并引用同一个 Bash ID；SSE 能收到不代表应更新工具，不能拿原卡的「正在执行命令」断言 OS 进程已启动。

## 工具完成耗时

回环桩给前后台 Bash 不同时长（如 1.7 秒和 6 秒），实际批准执行。完成后展开「运行 N 个命令」，耗时在原工具行，不是整轮脚注。对账 `mobi_task_duration` 的 `toolUseId` / `durationMs` 与行上数值；后台 Bash 以终态通知为准，不能用交接回调的几十毫秒。刷新再展开，值仍应存在。验真正的前台 Agent 要单独调用，并确认 `tool_use_result.status=completed` 且带 `totalDurationMs`；混合同一批调用时，即便设置 `run_in_background:false` 也可能收到 `async_launched`，不能把输入当运行证据。

## 排队消息（running 中发送）

running 中发消息 → 进 QueuedMessagesBar 悬浮条（`Queued (N)`），不进主 timeline。停止 / turn 结束后消息被消费 → 翻为主 timeline 的独立 user bubble（经 `messages-submitted` SSE → `markMessagesSubmitted` 把 queueState pending→consumed）。

**验证排队消息操作按钮的点击坑**（2026-09-03）：CDP 合成事件（`.click()` / PointerEvent+MouseEvent 序列）对悬浮条内 antd Button **时灵时不灵**——React 合成事件偶尔不触发。可靠做法是直调 React props：`const k = Object.keys(btn).find(k => k.startsWith('__reactProps$')); btn[k].onClick({stopPropagation(){},preventDefault(){}})`。另注意长 turn 窗口有限（glm ~2-3min），排障耗时会导致排队消息先被 auto-push 消费、编辑按钮随条消失。

## 坑

- **不用 `wait_for`** — 文本匹配不可靠；用 `take_snapshot` 轮询
- **等待不要急** — Claude 处理需时间，2-3s 轮询
- **停止按钮不独立** — 见上，是 composer 合并按钮的停止态，输入框空才出现
- **i18n JSON 改动 HMR 不生效** — `navigate_page` 刷新页面（注意 reload 偶发丢 page，见 [[browser-connect]]）
- **诊断数据缺失回到代码排查** — 不要用 `evaluate_script` 注入数据或绕过 UI；数据没出现说明代码有问题（`.click()` 点 UI 按钮不算绕过）
- **会话名片** — 桌面点 `button[aria-label="会话信息"]`，上下文用量仍另点输入栏的环；手机点 `button[aria-label$=" · 会话信息"]` 的头像、单行标题或尾部小环，均只打开一张名片；工作区名仅在名片内显示。归档后在原链接仍可打开，显示「已归档」、聊天区不挂载。用长标题夹具断言单行截断、14px 小环在行尾且中心与胶囊中心一致；量面板两侧不得超出视口。用量夹具必须有 `costUsd`，否则整段 runtimeState 校验不过。复制可在隔离页用 `initScript` 桩住 `navigator.clipboard.writeText`，受信点击后对照 origin + pathname；原按钮短暂显示「已复制」，全局短 Toast 不入队。工作树入口见 [[worktree-verify]]。
- **手机 Sender 两态** — 390px 用受信点击聚焦空输入框，打开附件菜单时完整版仍在；离开后空输入栏收回，有文字草稿时点标题不收回。逐帧记录 `.composer-card` 高度：空态展开实测 56→116px，折叠时逆向。简版权限项不可见；同时比较 `.composer-card`、`.ProseMirror`（占位符在其 50% 中线）、可见附件与发送钮四个垂直中心，差值必须全为 0。仅比三个子件会漏掉全部偏上 2px 的旧问题。两态动作中心距卡底均为 28px；逐帧量权限／模型的卡底相对坐标和横向坐标，必须不随形态移动，工具淡出时仍保留位置但已不可交互。减少动态效果时检查输入区形态切换和工具淡入淡出均关闭。浅／深档对照时，移动聊天画布 `backgroundColor` 应与 `theme-color` 同值，两态输入卡均用不透明底色，浅档保留细边。
- **附件菜单与贴底跟随** — 390×820、长会话、无草稿且贴底，受信点「＋」再取消，输入卡全程 56px；用受信点击聚焦编辑器、再点聊天区空白驱动 56↔116px。逐帧读卡顶、同一末行底边和 `scrollTop`；在 rAF 后的下一任务读数，避开本帧 ResizeObserver 结算前的几何。形变时末行和卡顶保留原 8px 间隙（滚动亚像素取整允许 0.5px，终点差为 0）。PageUp 进入阅读态再开合，当前消息位置不变。做帧率对照时不要并行跑全量单测；手机视口几何不代表真机帧率。
- **手机工具保焦与文件选取** — 390×820 用受信 `Input.dispatchTouchEvent` 点「＋」；用 `Page.setInterceptFileChooserDialog` 捕获动态 input 的 `backendNodeId`，`DOM.setFileInputFiles` 分别传 `[]` 和真实文件。取消前后逐帧都是 56px；实际选中才显示附件、展开但不聚焦。空输入聚焦后点模型，选择当前目录中可命中的未选项（目录异步到达，固定 Sonnet/Opus 会误判），不重戳输入区直接键入 `AB`，再把光标移到中间，切权限并取消附件，输入 `x` 得 `AxB`。捕获 `focusout` 核对中途无失焦；主动点聊天区才失焦，草稿仍在。受信点发送后立即收回，可用 CDP 拦住消息 POST 核对正文、不调用外部模型。浏览器文件选择事件不等于 Android/iOS 原生选择器，不能据此确认真实软键盘行为。
- **软键盘和工具退场** — 隔离页 `initScript` 安装 `navigator.virtualKeyboard` 几何桩，受信点击聚焦后依次发 `geometrychange(240)` 和 `geometrychange(0)`；空输入失焦并收回 56px，有草稿只清焦点，保留内容和完整版。真实软键盘和系统选取器不能用视口模拟代验。390px 空栏聚焦后在模型钮捕获 `mousedown`，阻止默认聚焦并让编辑器 blur，以 Chrome `drag(uid, uid)` 受信按下、驻留、松手模拟 Safari 不转移焦点（实测 119ms，三事件按序、按钮宽度不变、模型打开）。点聊天区空白，逐帧采 `[data-mounted]` 与工具项 `hidden`/宽度；portal 全部退场帧锚点均可见，挂载标记撤下后输入栏才回 56px。
- **会话输入栏的键盘与工具** — 用隔离 Chrome 的受信键盘／触摸（探针 `.scratch/composer-review-verify.mjs`）。700px 保持 `(pointer:fine)`，Enter 发送后直接输入下一段。390×820 触屏在编辑器保焦时依次打开模型设置和内层选择器，Esc 逐层关，Shift+Enter 发送时连同工具一起退出、空栏回简版。逐帧对照展开期 `opacity===0` 的工具中心与 `elementFromPoint`，以及实际 Tab 后的焦点；工具变得可命中时，横坐标与距卡底的坐标不变。键盘打开模型面板可用原生 Enter（CDP 带 `text:'\r'`），Esc 后等实占位钮重新可见再查归焦；面板退场途中点编辑器则不抢。桌面建议用干净空段落夹具验采纳；代码块用真实快捷键建立，Tab 只缩进、右方向键不覆写；把空代码块转换回来有可能留下两个空段落，不能把无字误当成默认空段落。发送 POST 在浏览器截获，不调用模型。
- **Android 真机键盘让位 A/B** — USB 用 `adb reverse` 接隔离 Web，转发 `chrome_devtools_remote`，只控制新开的测试标签（登录跳转会丢 query，以新标签 ID 续接）。B 在文档执行前仅阻止该页设置 `overlaysContent=true`，保留原 `interactive-widget=resizes-content`，校验实际 flag；两档各预热一次再用受信触摸展开、系统返回键收起。同步采 `innerHeight`、`visualViewport`、键盘事件、卡边/页头/末行，以及 Android 实际屏幕录像：浏览器数值不能代替动画中的键盘上沿像素。Android 17 / Chrome 159 深色会话实测，B 只报告 `633↔455 CSS px` 两个布局高度，展开后间距约 `12 CSS px`（A 约 `66 CSS px`），但开时先挡住卡再跳位、关时仍有空档；只测一档键盘高度。生产入口采用 B 后，探针用 `IME_PRODUCT=1` 不改键盘 API，只对测试 origin 切主题并校验真实主题；以视口缩放后的第一帧 `scrollHeight-clientHeight-scrollTop` 核对即时贴底。2026-12-17 深浅均验：首次缩小距底 0px，缩回约 0.33px；卡高 56→116→56px，工具轴距卡底 28px 不变，仍只有键盘起止布局高度。探针 `.scratch/keyboard-ab-device.mjs`；结束只关闭本轮标签、撤本轮转发、删本轮手机临时录屏。
- **渐变浮层与阅读边界** — 存 245 条编号消息，隔离 Chrome 1200×800 与 390×820 用受信 PageUp（先聚焦 scroll box）。`.ant-bubble-list-scroll-box` 顶边与页头玻璃顶边、底边与输入区玻璃底边吻合；两张玻璃之间才是 `.chat-scroll-container`。非贴底时检查消息实际进入两层背后，空白处 `elementFromPoint` 命中列表而非玻璃（避开手机左侧 20px 返回手势条）；菜单、输入栏和回到底部按钮仍能命中。用受信「回到底部」后 `scrollTop === scrollHeight - clientHeight`，无状态气泡时尾行距输入栏区域顶部 8px。分页锚点对照见 [[prepend-scroll-anchor]]。短视口名片 390×250：面板底边 240px、`scrollbarWidth` 为 `none` 且 `scrollHeight > clientHeight`；聚焦面板按 End，确认可滚到底并可受信点击复制。
- **桌面滚动掉帧** — 用已构建二进制的 `--profile e2e daemon start-sync` 在 2224 服务发布资源；向隔离库 seed 编号消息，不发模型请求。用独立可见的桌面 Chrome，在消息区中部用 CDP `Input.synthesizeScrollGesture`（`gestureSourceType:'mouse'`，每段 1700px、900px/s），核对 `wheel.isTrusted` 和实际滚动距离。前台窗口被 macOS 判遮挡时 `document.visibilityState` 可为 `hidden`，即使 `hasFocus()` 为真；不要用 hidden 页面采样。时间线以手势窗口内的 `ScrollJankV4` 与 `Display::FrameDisplayed` 交叉核对，不能把 `requestAnimationFrame` 间隔当已显示帧。交错跑普通原生列表对照并关追踪复测；只有聊天与对照稳定分开才可归因给聊天，单轮最坏值只证明出现过。探针见 `.scratch/desktop-scroll-perf/`。
- **Android 已安装 PWA 惯性滚动** — 前台必须是 `WebappActivity` 且页面 `display-mode: standalone`、可见并有焦点，普通 Chrome 标签页不能代验。用 `adb shell input touchscreen swipe` 在列表中段双向甩动，按受信 `touchend` 划开手势和惯性，确认松手后还有足够位移、行数和可滚高度未变，排除撞边与分页。用轻量 `Display::FrameDisplayed` trace 和 Android `dumpsys SurfaceFlinger --latency` 的 PWA 内容层实际呈现时间互证，并用页内 `performance.mark` 对齐时钟。120Hz 时 127 帧的系统环缓冲只覆盖约 1 秒，约每半秒取快照并去重，确认重叠；否则拼接断口会伪造约 200ms 的卡顿。页内 `scroll` / rAF 约 60Hz 不等于屏幕只呈现 60fps，呈现时间也不证明每帧有不同的内容。只保存时间和几何，不保存原始 trace、页面内容或网络数据；不重载页面，完成后恢复滚动位置并撤掉本轮转发。
- **无模糊回归与拔线 A/B** — 桌面和手机均读取两层 `[data-chat-glass]::before` 的计算样式：`backdropFilter` 必须为 `none`，渐变和原首尾留白仍在。带 SVG 滤镜的旧版本才有 `--chat-glass-filter` 可用于当页对照。真机性能勿只测插 USB 时：用独立设备端记录，按 USB 断开状态及受信松手区间筛帧；同会话两档只切滤镜，保留原渐变，固定起点并排除撞边或列表结构变化。拔线后实际错过的呈现间隔增加，连线改善不等于 ADB 自身提速。
- **渐隐带要够厚、不叠读也不透卡** — 桌面和手机视口各验浅／深色。在隔离会话预置助手 Markdown 正文，用受信滚动让同一行正文跨过输入卡上沿，**保持卡片可见**截图、目检，再只隐藏底部渐隐带取同位置对照。`.scratch/chat-glass-coverage.mjs` 的 `GLASS_TEXT=1` 模式在卡边上方测字形对比度，旧版仍有原字形对比度的 85%，修后为 46–47%；卡片遮住的部分不算可见渐隐。黑白条纹只用于确认渐变跨控件边、无硬接缝、标题和卡内不透字、阅读边缘仍可辨；不能用隐藏控件后的整条跨度替代正文验收。卡内采样避开占位文字；改前后滚动盒、阅读区、末行及卡片的位置差值为 0。
- **会话页头按下及展开** — 手机视口让消息滚到页头后，`drag(uid, uid)` 受信按压。在 `pointerdown` 后下一帧同时核对 `isTrusted`、`:active` 和底色，松手打开名片后再核对 `[aria-expanded=true]` 的底色；浅／深都必须不透明，旧浅色展开为 `rgba(23,23,27,.15)`。菜单、检查器和桌面的回到底部按钮分别覆盖实底外壳和原生实底两条路径。
- **`prompt_suggestion` 首轮被 suppress** — SDK 文档明确「Suppressed on the first turn」；E2E 验证 suggestion chip 必须等**第二轮完整独立 turn**（首条消息 result 到达、running 复位后再发第二条）才出现。只发一条消息断言 chip 不存在是**误判**。同源坑：SDK 直接传 `promptSuggestions: true` 跑单轮也无 `prompt_suggestion`，别据此断定「SDK 没传参」。
## 触发工具折叠分组（验证 groupToolCalls）

验证「连续可折叠块（Bash/Read/Grep/Glob/MCP + reasoning）折叠成组」时，**模型在工具调用之间插入的 text 会打断 zone**（text 非可折叠块），每个工具单独成 zone → 不分组。常见 prompt（「依次执行 N 条命令，每条说一句结果」）必然踩此坑。

**要触发分组，prompt 必须强制连续工具、禁止中间文字**：
> 连续用 Read 工具读取这 4 个文件，要求：在整个过程中绝对不要输出任何解释、说明或过渡文字，只连续发起 4 次 Read 工具调用，4 个文件全部读完之后再统一输出总结。文件：package.json、tsconfig.json、README.md、server.mjs

实测产生 `[reasoning, Read×4]` 连续段 → 折叠成一组，标题 `Thought 1.0s, read 4 files`（thinking 时长求和 + tool 计数）。展开组：点 `.tool-call-think` 的 header，`.ant-think-body` 内含 reasoning（ReasoningBlock, `Thought · Xs`）+ 各 tool 卡片。

**读组标题**（区分组 vs 单工具卡片）：组标题是 `span[style*="font-weight"]`，文本为 `Read N files` / `Thought Xs` 等聚合短语；单工具卡片标题是工具描述（如 `List files in current directory`）。两者都用 `.tool-call-think` class，要按标题文本区分。

**路径省略离线核验**：隔离库预置用户消息和同一条 assistant 里的 `thinking` + `Write`（长 `file_path`，不带 `tool_result`）；只在测试浏览器的会话详情响应回放 `active: true, running: true`，否则能看到组头但没有运行尾行。桌面与 390px 视口断言组头及 `[role="status"]` 都显示 `正在写入文件 .../PreviewPage.test.tsx`，且文案未被布局二次裁掉。

## 三档停止与撤回（批次 A，2026-08-31）

- **停止按钮三档**：点按=停本轮；长按 ~500ms（pointerdown→700ms→pointerup）弹 Popover 三档菜单（Stop this turn / Stop & clear queue / Stop everything，英文 locale）。菜单选择用 li 元素 MouseEvent mousedown+mouseup+click 三连。
- **撤回验证的窗口真相**：撤回 = stopKind='turn' + 本 turn 零输出。glm-5.3-flash[1m] 首 token 仅 ~1s，**跨工具调用（2-5s 间隔）必然错过窗口** → 实际触发的是降级普通停止（也是正确行为）。要触发真撤回必须**单脚本内**完成「设值(native setter+input 事件) → click 发送 → 10ms 轮询 stop 按钮(svg 含 rect) → click」，sentToStopMs 可压到 ~10ms。
- **按钮定位坑**：composer 右下角合并按钮 x>1300 且 y>700 的定位法会误中「Open File/Terminal/Review」等按钮——用 `ta.closest('.ant-sender')` 容器内找按钮；stop 态判据 = svg 含 `<rect>`，排除 `<title>Stop loading</title>`（abortPending disabled 态）。
- **撤回成功断言链**：composer 回填原文（textarea.value）+ DB 行 `lifecycle='withdrawn'`+`deleted_at` 非空 + 无灰行。DB 是硬证据——UI innerText 匹配文本会误判（agent 输出/思考里提及同样文字）。
- **延迟生效坑**：CLI 修复只对**修复后 spawn 的新会话进程**生效——重验 CLI 行为必须新建会话，旧会话进程还是旧代码。

## slash 命令输入坑（2026-09-05，compact E2E 实测）

- **Enter 被 slash 下拉吃掉变补全** — 输入 `/compact` 后直接 Enter，`useSlashCommandInteraction.selectCurrent` 会把首条建议补全进输入框（contains 过滤下 `/autocompact` 排在 `/compact` 前），消息没发出去。**正确流程**：type `/compact` → `press_key Escape`（关下拉）→ `press_key Enter` 提交。
- **Ctrl+A 清空不一定生效** — click 聚焦后 Ctrl+A+Backspace 仍残留旧文本，与后续输入拼接成 `/autocompact/compact` 被当普通消息发出。提交前用 `evaluate_script` 读 `textarea.value` 确认内容。
- **seed 项目的 machineId 必须用真实 runner** — 假 id（如 `m-e2e`）在发消息时 `POST /api/machines/<id>/spawn` 404 且 UI 无提示（消息留在输入框）。查真实 id：`sqlite3 ~/.mobi-e2e/mobi.db "SELECT id,status FROM machines"`（runner 在线后 UPDATE projects.machine_id，**刷新页面**清 react-query 缓存）。

## 技能内联命令原生拒绝

在隔离工作区 `.claude/skills/<name>/SKILL.md` 写一条只生成临时标记的内联命令，在项目 `.claude/settings.json` 对该 Bash 精确加 `deny`。浏览器手输 `/<name>`（Escape 合上候选再 Enter），另开会话用回环模型桩触发原生 `Skill`。对账前者的 `<synthetic>` assistant 文本和后者原工具 ID 的错误 `tool_result`，并确认标记未生成；整轮 `result` 可以是 success。页面前者直接显示原因，后者用**受信点击卡片标题文字**展开（点卡片容器中心不一定命中），窄屏预览被渐隐时点「查看详情」才看全文。桩不要在回复中复述错误，避免误把模型文案当原始错误。

## compact 生命周期验证（2026-09-05）

- **落库断言**：`sqlite3 ~/.mobi-e2e/mobi.db "SELECT json_extract(content,'$.content.data.type'), category FROM messages WHERE json_extract(content,'$.content.type')='event'"` — 成功压缩应见 `compact-started`（幂等仅一条）+ `compact-completed`，均 persistent。
- **成功/失败双路径**：≥3 轮对话压缩成功（渲染 `📦 Context compacted · pre → post · 耗时` + 统计卡片 + 水位骤降）；压缩后再压走失败路径（`Not enough messages to compact.`，13ms），sender 不卡死（compact-completed 兜底）。
- **「压缩中」气泡实时窗口难抓**（失败路径 13ms / 成功 13.8s 需卡点轮询）——isCompressing 判定逻辑由 presentation 单测覆盖，实时视觉留给真机 auto-compact 自然观察。
