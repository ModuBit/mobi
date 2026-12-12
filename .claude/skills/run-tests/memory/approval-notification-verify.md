---
name: approval-notification-verify
description: 跨会话审批与 AskUserQuestion 卡片验证 —— 两类请求、真触屏菜单离场、无模型宿主夹具
metadata:
  type: recipe
  last_verified: 2026-12-12
---

# 审批通知卡片验证

验证「前台在别的会话时，审批 / AskUserQuestion 以可操作卡片弹在通知里」：
**A 会话发起审批，B 会话页面接收通知**。浏览器操作与卡片交互都在 B 页面完成。

## 双端真实 UI 路径

1. 隔离浏览器 context 启两个同源 tab（PC 1440×900，Mobile 390×844 touch）。用 UI 创建工作区，目录用主目录下的临时空目录。A 在工作区按「请求批准」创建会话；B 停在新对话页或另一会话，两个页均保持 `visibilityState=visible`，用页面关闭钮收走「开启通知」引导。
2. A 通过 composer 发送「只用 Write 在当前目录创建一个测试文件」。Mobile composer 的 Enter 是换行；直接点「发送」。默认模式的只读操作未必会要求批准，不用它作探针。AskUserQuestion 用明确的题目和选项提示词。
3. B 等「需要你确认」。通知里的「仅允许本次」直接处理，不应导航；在会话内点同一按钮也应完成写入。下一次普通 Write 仍应要求批准。
4. 验通知跳转时换一个请求：Mobile 先打开「菜单」，以受信点击按通知「打开会话」。在目标页立即用 `elementFromPoint` 检查「仅允许本次」「拒绝」「带原因拒绝」「更多授权选项」按钮中心都命中，别先按 Esc。PC 同样点击，应直接进入对应会话。
5. 需要查时序时，在受信点击前挂捕获监听，点击开始逐帧采样：记录菜单 dialog 的顶边及 `location.pathname`。断言所有菜单还在的帧路由未变，首次新路由时菜单已摘除；不用固定延时给产品行为兜底。
6. 展开「更多授权选项」应仍有 pending request，收回后依旧可单次处理。只有点「自动接受文件编辑」才解除当前请求并切换模式；在 composer 的权限选项里检查「接受编辑」已选。验证后可以通过 UI 切回「请求批准」。

## 手机菜单里的完成胶囊

1. 保持前台，在 390×844 触摸视口打开「菜单」。使用隔离库新建两个目标会话，宿主 Socket `/cli` 先发 `session-alive`，再各发 `session-message`（`role: 'agent'`、内容 `type: 'event', data: { type: 'ready' }`）。换目标可避开同一会话的 60 秒冷却，不写浏览器 store。
2. 在菜单 dialog 标题行找「2 个会话已完成」。胶囊只留六秒；工具往返较慢时，先用受信 Tab 切到键盘模式，再由探针在胶囊出现时调用 `focus()`（确认 `:focus-visible`）。刚点开菜单就调用 `focus()` 不一定暂停。展开与选项仍用受信点按。胶囊和下拉选项均用 `elementFromPoint` 检查中心及左右边缘，不能命中菜单底下的列表。
3. 受信点按一个选项，菜单须先卸载才跳到该会话；用 rAF 记录 dialog 是否存在和路由，确认至少有菜单已不在、路由仍未跳的帧。未选会话的提醒可回到聊天页头，未读角标独立。

## AskUserQuestion 验证

首题选完切到最后一个题签才有「提交」（footer 只在末题渲染提交按钮）；提交后通知消失、`agentState.requests` 空且 URL 不变。在 A 的聊天记录检查选择已生效。

## 外部安装插件的原生确认（2026-12-09）

- 用隔离的本地 marketplace、回环模型桩和真实 CLI；在浏览器创建会话并完成一轮，**先固定视口**，进「设置 → 插件」再用另一终端的同版 CLI 向相同 `CLAUDE_CONFIG_DIR` 安装用户级样本。切断点会让已弹 toast 消失，但待办仍在；分别在所需视口触发，不靠切视口搬运 toast。
- CLI 2.1.337 对 `claude-desktop-3p` 不发这条确认。原样 E2E 是负对照；正对照只在临时可执行包装器里把真实聊天子进程的 `CLAUDE_CODE_ENTRYPOINT` 改为 `sdk-ts`，不可在产品环境覆盖防清扫标记。
- 设置页的 `AskUserQuestion` 选择 `Turn it on` 并点「提交」，返回原会话，不刷新网页、不发探路消息：输入样本命令前缀应出现在 `#mobi-slash-listbox`，用真实操作选中并发送；对账回环模型收到仅存在于 `SKILL.md` 的标记，校验原进程与会话 ID 不变。安装清单出现不算会话已加载。

## 坑

- 只验卡片外壳、几何和导航时可免模型：先在隔离库 seed 当前会话和不同的审批目标；宿主 Socket `/cli` 依次发 `session-alive` 和 `update-state`（带该行 `agentStateVersion`，为两个目标填独立 `requests`）。换视口如果浏览器重载，使用**新目标会话**重发，不用同一目标的在途审批冒充新事件。
- 卡片现在是主 React 树中的独立审批浮层，列表超高可滚。窄屏先开菜单，再用受信点击卡片的「打开会话」；页面须进入正确的目标，菜单已摘除，`elementFromPoint` 命中菜单与发送按钮。普通短反馈不进审批信箱。
- **按钮文本带图标**：`hasText: /^允许$/` 匹配不到（可访问名含 ✓）。用
  `locator('... button').evaluateAll(bs => bs.findIndex(b => b.textContent.trim() === '允许'))` 再 `nth(i).click()`
- **Chrome DevTools MCP 可能被别的会话占用**（`browser already running for chrome-profile`）：
  MCP 连不上时用 Playwright `chromium.launchPersistentContext(profile, { channel: 'chrome', headless: false, permissions: ['notifications'] })`
  兜底——用系统 Chrome、独立 profile，不碰别人的自动化实例。登录页中文：`input[type=password]` + 按钮「连接」
- **bootstrap 后台任务有 30min 上限**：超时被杀会触发 trap 清空数据目录（会话/工作区全丢），
  跑长流程要 `timeout: 3600000` 起
- 通知权限需 `permissions: ['notifications']`，否则先弹「开启通知」引导通知，干扰等待条件
