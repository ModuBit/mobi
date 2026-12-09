---
name: turn-diff-verify
description: turn-diff 特性 E2E recipe——卡片对表/审查 tab/归档断言全链路步骤与实证坑（hydration 后口径）
metadata:
  type: recipe
last_verified: 2026-11-26
---

# turn-diff 轮次变更卡 + 审查视图验证

## 前置

- **不需要构建二进制**：e2e 环境全程源码直跑（bootstrap `bun run packages/cli/src/index.ts` 起 hub/runner，
  runner spawn 会话 CLI 走 spawnMobiCli 开发模式同样指向 src/index.ts）
- **但进程启动即固化代码**：改 CLI 源码（含封口写侧 turnDiffReporter/turnFulltextStore）后必须
  cleanup + bootstrap 重启环境，再新建会话验证（[[env-bootstrap]] 会话 CLI 代码新鲜度）；
  改 web 源码 vite 热更即生效（保险起见 reload 页面）
- demo 工作区（`/Users/manerfan/workspace/demo`）是 git 仓库且有其他脏文件——
  审查「Unstaged」档会把它们全列出来（真实口径，非 bug）；turn 档只看归档

## 链路步骤

1. bootstrap + 登录（[[env-bootstrap]] [[login]]）→ 新建工作区/会话选 demo，权限模式确认 Auto（[[create-project]] [[create-session]]）
2. 发「用 Write 创建文件 X，内容 N 行」类确定性 prompt → 等 result（[[chat-verify]]）
3. 卡片断言：封口成功的卡片带 `archiveId`，即使后于排队消息落库，也按归属 result 的锚呈现在该轮结尾、下一条用户消息之前。验晚到顺序用消息 `seq` 和 `position_at` 两列，不要把写入顺序当呈现顺序。subagent 轮（Task 派活）卡片也有统计（hydration sidechain 兜底）；仅投影/封口失败/旧卡保留清单，不出「查看变更」。
4. **审查入口**：点本轮变更卡的「查看变更」，PC 进入审查 tab，移动端打开审查页；范围显示
   「第 N 轮」。保持旧轮面板挂载，在另一端批准新文件修改；新轮封口后，旧面板自动提示过期，新卡只显示新轮文件。直接请求当前 `turnIndex` + 不匹配的 `archiveId`：清单必须 `turnExpired: true`、空文件，patch / 全文必须拒绝。
   另测拒绝、待批时停止：没有写盘、没有 `+0 -0` 卡，工具组也不显示已写入；不覆盖最后成功归档。
5. 审查视图：`[data-testid="git-review-view"]` + `[data-testid="review-file-row"]`；
   从 inspector「Review」进入仍默认「上一轮」，范围菜单可切换未提交、暂存、提交等范围。
6. **diff 断言（pierre 渲染已换 shadow DOM）**：内容在 `<diffs-container>` 的 shadowRoot 里，
   `.cm-line`/`.cm-changedLine` 恒 0（过时断言）——断言用
   `document.querySelector('diffs-container').shadowRoot.textContent` 含期望行内容；
   file row 需展开后才渲染。**展开行必须用 CDP click（take_snapshot 拿 uid）**——evaluate
   `.click()` 对受控 Collapse（activeKey=expandedPaths）不触发 onChange
7. **oversized 行（2026-09-30 起）**：可展开（isDiffable 不再排除），照常拉 patch 渲染——API 出口
   截断前 `REVIEW_RENDER_MAX_LINES`(1500) 行 + `[data-testid="review-diff-truncated"]` footer
   （标注 shown/total + Open in file viewer 按钮跳 FileContentView，CM6 虚拟化看全文）；
   E2E 实证 6000 行 diff 展开 500ms / DOM 6073（截断前 14s+ / 24k）；
   `[data-testid="review-too-big"]` 只在旧归档无 ref 时出现
8. **归档落盘断言**（事实源直读，最可靠）：
   `~workspace/demo/.mobi/turn-diffs/<sessionId>/turn-archive.json` —— wire 形状
   `{turnIndex, archiveId, baseTurnIndex, sealedAt, files:[{path, kind, additions, deletions, writeCount, toolNames, patch, oversizedPatch, ref?}]}`；
   **滚动单条**（第二轮 seal 后旧 turn 目录被删）；hydration 后同目录有 `<turnIndex>/{a,b}/` 全文目录
   （turn 目录只留最新 1 个）；oversized 条目 `patch:''` + `oversizedPatch:true` + `ref:{after:'b/...'}`；
   patch 头必须无临时路径泄漏（`mobi-review-patch-` / `/var/folders/` / `/tmp/`）

## 实证坑

- **patch 头泄漏临时路径（2026-09-29 修复 ea14b5ae）**：`git diff --no-index` 目录模式下单侧 null
  时 git 把非缺侧路径指到对端目录（add: a 侧路径指 b 目录），剥前缀须按四 token 归位而非
  `a{TMP}/a/`→`a/` 单形态
- **审查 tab 常挂数据刷新**：`running→idle` 尽早刷新工作区档位，但可能早于封口；带 `archiveId` 的卡片消息到达后补失效总览。精确目标直接请求文件清单，不等总览猜测过期。
- **会话/runner CLI 进程持有旧代码**：同会话内修复不生效，重启环境 + 新会话才载新源码
- **页面 reload 后 inspector 收起**：review tab 状态不跨刷新，重新「Open file panel」→「Review」
- 主题切换：`localStorage['mobi-ui']` state.theme 改后 reload（prefers-color-scheme emulation 不影响手动主题）
- 窄屏 375px 已知小瑕疵：档位下拉文案截断，功能可用

## 同文件两次 Edit：区分单次差异与整轮净差异

- 用隔离回环模型按同轮 `Read → Edit → Edit` 串行发工具调用；同一行值从 30 改到 60，再从 60 改到 90。以模型桩收到各次回执时的磁盘快照独立对照，不用工具输入当实际落盘。比对两条原生 `tool_use_id` 各自的 `originalFile`、`structuredPatch` 与 SQLite；整轮归档 `writeCount=2`、patch 只见 30→90。
- 浏览器先展开「读取 1 个文件、编辑 1 个文件」工具组，再点两个 Edit 行本身（不要点文件链接）；检查 `diffs-container` 的 shadow DOM 中 `[data-line-type]` 的新增和删除行。桌面现跑、390px 刷新后历史均应分别为 30→60、60→90。2026-12-09 用 SDK 0.3.337 / CLI 2.1.337 验证；未覆盖结果改写 Mod 或并发写入。
