---
name: browser-connect
description: Chrome DevTools MCP 连接 / 复用 / 僵尸进程清理 / 手动 headless 验收浏览器纪律 / 点击穿透取证
metadata:
  type: recipe
  last_verified: 2026-12-03
---

# 浏览器连接

Chrome DevTools MCP 首次调用自动启动 Chrome，后续复用。

## 步骤（按序尝试）

1. `new_page` 打开目标 URL — 多数直接成功
2. 报 "browser already running"（上个会话 Chrome 还在）→ `list_pages` 能连上就复用：`close_page` 关多余页，或 `navigate_page` 导航到目标 URL
3. `list_pages` 也连不上（MCP 报 profile 被占且无法复用）→ 按 PID 清理旧自动化 Chrome 后重试 `new_page`：
   ```bash
   pgrep -fl 'user-data-dir=.*chrome-devtools-mcp/chrome-profile'   # 确认是自动化实例（--enable-automation 特征）
   kill <主 Chrome PID>                                             # 按 PID 杀，禁全局 pkill（防误杀生产）
   ```

## 坑

- **`navigate_page reload` 偶发丢 page** — 改用 `new_page` 重新打开 URL，或 `list_pages` 确认后 `select_page`
- **Codex 内置浏览器隐藏时可能吞掉键盘输入** — 使用 CUA 操作登录框或编辑器前，先通过浏览器的 `visibility` capability 将窗口设为可见。隐藏状态下点击仍可能成功，但输入不会落入控件；设为可见后再执行点击、全选和输入。
- **MCP `click` 的落点诊断（点击穿透类 bug 取证）** — click 命中哪个元素有歧义时（如叠层图标吞点击），先在 `evaluate_script` 里挂 document 级捕获监听记录 `pointerdown/mousedown/click` 的 target，再 `click`，读回记录即可实锤真实命中链。`elementsFromPoint` 只给静态叠层序，事件监听才证明运行时命中。合成事件（`dispatchEvent`）不触发 `:hover`/CSS 状态，验 hover 交互用 `hover` 工具先行。React 受控 input 设值用 `Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call()` + `input` 事件（直接赋值不触发 React onChange）。
- **jsdom 里 antd Image 预览/motion 离场 DOM 永不卸载**：断言「预览是否开着」别查容器存在性，用 motion 状态类（关闭即挂 `ant-image-preview-fade-leave`；rc 的 aria-hidden 信号在 v6 包装层上不存在）。真机 back 验证走 `navigate_page type=back`（真 popstate 消费真 entry，比合成事件实）
- **React onClick 后 DOM 断言要等动画** — AnimatePresence/motion 的 exit 动画期间旧节点仍在 DOM，「点删后数量没变」可能是查早了；断言前 `setTimeout` ≥400ms 或等 a11y 快照稳定。**jsdom 同理且更糟**：离场动画永不完成，AnimatePresence 冻结移除瞬间的节点，且冻结节点带 `aria-hidden` 守卫会把背景内容对 byRole 隐藏——jsdom 测试断言解锁/关闭态时，对「正在退场的弹层内部元素」断言不可靠，改断言重开后的新渲染或绕过 byRole 的 DOM 直查（2026-12-03 useSessionDelete 测试实踩）。
- **MCP 服务进程陈旧（npx 缓存升级后）**（2026-12-03 实锤）：长会话的 chrome-devtools MCP 进程起了数小时后，`npx` 缓存目录被升级到新版本，老进程对工具调用**惰性加载新文件**报 `The requested module './constants.js' does not provide an export named '…'`，且每次调用回放同一错误；直接跑 `npx chrome-devtools-mcp --version` 却一切正常（磁盘自洽），极易误判为缓存损坏去修包。**判别**：`ps -eo pid,ppid,lstart,command | grep chrome-devtools-mcp` 看进程启动时间 vs 缓存目录版本（`~/.npm/_npx/*/node_modules/chrome-devtools-mcp/package.json`）。**修法**：按精确 PID kill 掉 `npm exec chrome-devtools-mcp` 及其子进程（两层都杀，禁全局 pkill），下一次工具调用 Claude Code 会自动重拉新进程即恢复。
- **jsdom 里 lock 类断言的替代信号** — 验「loading 锁释放」不要断言退场中弹层的按钮 disabled（见上条冻结问题）；断言「重开交互后新渲染的控件状态」或 hook 层派生信号（navigate 是否发生等）。

## 手动起 headless 验收浏览器（独立 profile / 调试端口）的纪律

动效采样、reduced-motion 两档、production 构建验收需要独立实例时，会话手动 `&`/`nohup` 起
`--headless=new --user-data-dir=/tmp/<名字> about:blank`。**坑（2026-10-31 实锤，两起事故）**：
后台化脱离启动 shell，会话结束即孤儿（PPID 1），里面留着的 mobi E2E 页面（SSE 重连 +
流式定时器）能烧 15% CPU + 800MB 渲染器撑几周，Activity Monitor 才看得见。

- **收尾必清扫**：跑 `bash .claude/skills/run-tests/scripts/sweep-verify-browsers.sh`
  （判据：命令行含 `--headless` + `--user-data-dir=/tmp/`，逐 PID 验证是 Google Chrome 再杀）；
  e2e-cleanup.sh 的 3.6 步已挂，cleanup 即自动收
- **杀进程用 `/bin/kill`**：沙箱内 bash 内建 kill 会假成功（exit 0 但信号未送达，实测）
- **验死活用 `ps -p <pid> -o stat=`**：ps 管道计数会被 Bash 包装进程自己的命令文本污染
