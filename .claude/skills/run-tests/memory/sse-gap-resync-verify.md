---
name: sse-gap-resync-verify
description: SSE 断连缺口补拉验证 — 双设备断网/恢复的最小 E2E（独立代理入口模拟断网、只读探针直读 messageWindowStore、网络序列与集合对照断言）
metadata:
  type: recipe
  last_verified: 2026-12-07
---

# 断连缺口补拉验证

验证「设备 A 停在会话页 → 断网期间设备 B 产生消息 → A 恢复后列表完整」。机制与根因见项目记忆 `sse-gap-resync`。

## 搭法（约 3 分钟）

1. 环境按 [[env-bootstrap]] 孤儿化起好；工作区/会话用 curl 直调（登录 cookie 放 jar）：
   - 建工作区响应是 `{"workspace":{"id":…}}`——**id 在 `workspace` 里**，取错层级 spawn 会报 `Workspace not found`
   - `POST /api/sessions/spawn` body `{directory, workspaceId, permissionMode}`；发消息 `POST /api/sessions/:id/messages` body `{text}`
2. **断网模拟 = 独立 HTTP 入口 + 按 PID 杀**：设备 A 走 `127.0.0.1:5176`（Node 转发到 5175，纯 HTTP 转发：不处理 WebSocket 升级、去掉 hop-by-hop 头），设备 B 走 `127.0.0.1:5175`。
   - 同 host 不同端口 → **cookie 共享**，A 页免登录直接进会话页
   - web 的 `/api/*` 经 vite proxy 同源 → 杀代理 = 页面 HTTP + SSE 全断；vite HMR 的 ws 直连 5175 不受影响
   - 代理绑 `127.0.0.1`；刚起立刻 curl 会得 `000`（时序），以 `curl http://127.0.0.1:5176/api/auth/status` 返回 401/200 为就绪
3. 缺口素材（A 断网后做）：发一条会调用工具的提示词（真实行）+ 直接写库 seed 行。**缺口要 > 100 行**（web 页大小 100）才走多页补齐路径；直接写库的行不产生 SSE。

## 观测点

- **只读探针**（断网**前**注入，断网后 import 不了）：
  `window.__mws = await import('/src/core/data/stores/messageWindowStore.ts')` —— vite dev 下与 app 是同一模块实例，可读 `isSubscriptionConfirmed()` / `isMessageGapPending(sid)` / `getMessageWindowState(sid)`。
- 断网后：`subscribed=false`、`gapPending=true`；网络里只有 `/api/events` 重连（`ERR_CONNECTION_REFUSED`），**不应有 messages 请求**。
- 恢复后（A 在前台 ≤30s 自行重连；退避 1s→30s）：`/api/events` 200 → `/api/snapshot-resync` → `GET …/messages`（gap 首页）→ `…/messages?beforeSeq=<页底行 seq>` 逐页向前，直到页底落在断连前沿之前。
- 终态断言：`gapPending=false`；窗口 seq 集合 == 页面内 `fetch` 两三页拿到的服务端真相（`missing=[]`、`extra=[]`）；`document.body.innerText` 里 seed 标记数 == seed 行数（Bubble.List 全量渲染，DOM 可直接数）。2026-12-07 实测：缺口 247 行 → 3 页请求（无 beforeSeq → 155 → 55），253/253 对齐。

## 坑

- 经代理的页面**首次**打开可能撞上 vite deps 重新优化（同一依赖两个 `?v=` 哈希 → React 双实例）落 ErrorBoundary（文案是 `errorBoundary.title` 这类未翻译键）→ reload 一次即可，环境噪声。
- `take_screenshot` 的 `filePath` 必须在 workspace roots 内（`/tmp` 被拒）→ 不传，用内联图。
- 给 `bun -e` / `bun -c` 传含 `\"` 的脚本容易被 shell 转义打错 → 探针写成 `.ts` 文件；curl 的 jar 里 `#HttpOnly_` 开头的行是有效 cookie，别手工按 `#` 过滤，直接 `curl -b jar`（页内 `fetch` 更省事）。
- 轮询循环里的解析报错不会让循环退出 → 先单跑一次解析再进循环（本次空等 2 分钟）。

## 收尾

关测试页 → `/bin/kill <代理 PID>` → `/bin/kill <bootstrap bash PID>`（`ps -axo pid,ppid,command | grep e2e-bootstrap` 只看杀按 PID）→ `bash .claude/skills/run-tests/scripts/e2e-cleanup.sh`；确认 2224/5175/5176 无监听、`~/.mobi-e2e` 已删、生产 daemon（2222）仍在。
