---
name: sse-gap-resync-verify
description: SSE 断连缺口补拉验证 — 四个场景的最小 E2E（停在会话页断网 / 不在会话页断网后进入 / 进入时消息接口失败 / 冷启动首拉跨过订阅确认）；独立代理入口 + 混沌开关模拟断网与部分故障、只读探针直读 messageWindowStore、initScript 时序探针
metadata:
  type: recipe
  last_verified: 2026-12-09
---

# 断连缺口补拉验证

验证「消息窗口在断连 / 拉取失败之后能自己补齐」。机制与根因见项目记忆 `sse-gap-resync`，设计见 `docs/architecture/web/README.md`「断连缺口补拉（消息窗口）」。四个场景共用一套搭法：

| 场景 | 造法 | 终态断言 |
|---|---|---|
| S0 停在会话页断网 | A 在会话页 → 杀代理 → 写库造缺口 → 恢复 | `gapPending=false`；窗口 seq 集合 == 服务端真相 |
| S1 不在会话页时断连，之后进入 | A 停在别页（窗口里只有 SSE 攒行）→ 杀代理 → 写库 → 恢复 → 点进该会话 | **只发 1 次首拉**；窗口 == 最新页；上滚拿回全部（`missing=[]`） |
| S2 进入时消息接口失败 | 代理开混沌开关 → 冷启动直进会话页 | 记欠账 + 退避重试，用尽后空窗口每 30s 慢速续试；页面是失败态而不是欢迎语（断言见 [[load-failure-verify]]） |
| S3 冷启动首拉跨过订阅确认 | `initScript` 延迟 SSE 与首拉各 5s | 首拉返回后紧跟一发自动补拉；`gapPending=false` |

## 搭法（约 3 分钟）

1. 环境按 [[env-bootstrap]] 孤儿化起好；工作区/会话用 curl 直调（登录 cookie 放 jar）：
   - 建工作区响应是 `{"workspace":{"id":…}}`——**id 在 `workspace` 里**，取错层级 spawn 会报 `Workspace not found`
   - `POST /api/sessions/spawn` body `{directory, workspaceId, permissionMode}`，**响应里会话 id 的键是 `sessionId`**；发消息 `POST /api/sessions/:id/messages` body `{text}`
2. **断网模拟 = 独立 HTTP 入口 + 按 PID 杀**：设备 A 走 `127.0.0.1:5176`（Node 转发到 5175），设备 B 走 `127.0.0.1:5175`。
   - 同 host 不同端口 → **cookie 共享**，A 页免登录直接进会话页
   - web 的 `/api/*` 经 vite proxy 同源 → 杀代理 = 页面 HTTP + SSE 全断；vite HMR 的 ws 直连 5175 不受影响
   - 代理绑 `127.0.0.1`；就绪以 `curl http://127.0.0.1:5176/api/auth/status` 返回 401/200 为准
   - **混沌开关**（S2 用）：`FAIL_FLAG` 指向的文件存在时，`/messages` 的 GET 一律 503，其余照常转发、**SSE 不断**——造「会话详情成功、只有消息接口失败」的部分故障。开关是文件，切模式不用重启代理（重启会多一次 SSE 重连，污染时序）

   ```js
   // node proxy.mjs（PORT / TARGET_PORT / FAIL_FLAG 环境变量）；杀掉本进程 = 设备 HTTP + SSE 全断
   import http from 'node:http'
   import { existsSync } from 'node:fs'
   const TARGET = { host: '127.0.0.1', port: Number(process.env.TARGET_PORT ?? 5175) }
   const PORT = Number(process.env.PORT ?? 5176)
   const FLAG = process.env.FAIL_FLAG ?? ''
   const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'host'])
   http.createServer((req, res) => {
       if (FLAG && existsSync(FLAG) && req.method === 'GET' && /\/messages(\?|$)/.test(req.url ?? '')) {
           res.writeHead(503, { 'content-type': 'application/json' })
           return res.end(JSON.stringify({ error: 'chaos: messages unavailable' }))
       }
       const headers = {}
       for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k.toLowerCase())) headers[k] = v
       headers.host = `localhost:${TARGET.port}`
       const up = http.request({ host: TARGET.host, port: TARGET.port, method: req.method, path: req.url, headers }, (ur) => {
           const rh = {}
           for (const [k, v] of Object.entries(ur.headers)) if (!HOP.has(k.toLowerCase())) rh[k] = v
           res.writeHead(ur.statusCode, rh)
           ur.pipe(res)
       })
       up.on('error', (e) => { if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' }); res.end(`proxy error: ${e.message}`) })
       req.pipe(up)
   }).listen(PORT, '127.0.0.1')
   ```

3. 缺口素材（A 断网后做）：发一条会调用工具的提示词（真实行）+ 直接写库 seed 行（`new Store($HOME+'/.mobi-e2e/mobi.db')` 后 `store.messages.addMessage(sid, { role:'user', content:[{type:'text', text}] }, null)`）。**缺口要 > 100 行**（web 页大小 100）才走多页路径；直接写库的行不产生 SSE。

## 观测点

- **只读探针**：`window.__mws = await import('/src/core/data/stores/messageWindowStore.ts')` —— vite dev 下与 app 是同一模块实例，读 `isSubscriptionConfirmed()` / `isMessageGapPending(sid)` / `getRenderedGapSessions()` / `getMessageWindowState(sid)`（**没有 `getState`**，内部的在 `_internal.getState`）。断网后探针若丢了就 `import` 不了 → 断网**前**注入。
- **`navigate_page` 的 `initScript` 装时序探针**（文档起点执行，早于一切页面脚本；页面整页重载后仍在）：
  - `window.__e2eMarker = '…'`：证明后续变化发生在同一文档（没整页刷新）
  - XHR 计时：patch `XMLHttpRequest.prototype.open/send`，只记 `/messages` 的 send / loadend + `performance.now()`（axios 走 XHR 不走 fetch）
  - 订阅确认时刻：`import('…/messageWindowStore.ts')` 后轮询 `isSubscriptionConfirmed()` 记下 `__subAt`
  - **造时序**：patch `window.fetch` 对 `/api/events` 延迟 N 秒（SSE 走 fetch-event-source）+ 首拉 XHR 的 `send` 延迟 N 秒 → 首拉「先于订阅确认发出、之后返回」
- **网络序列**：`list_network_requests` 过滤 `xhr,fetch,eventsource`；断网后只有 `/api/events` 重连（`ERR_CONNECTION_REFUSED`），不应有 messages 请求。
- **退避节奏实测**（S2，订阅一直有效）：首拉 → 紧跟一发补拉 → +1s → +3s → +10s，用尽之后窗口里还没有服务端内容的按 30s 慢速续试（2026-12-09 改，实测 +49.4 / +80.7 / +111.1s）。已有内容的窗口仍是「用尽即止」，要等重连 / 回前台 / 重进会话页。
- 终态断言：`gapPending=false`；窗口 seq 集合与页内 `fetch` 拿到的服务端真相对照（`missing=[]`、`extra=[]`）；DOM 里 seed 气泡数 == seed 行数。

2026-12-09 实测：
- S1（PC）：S1 窗口攒 seq 258..264 → 断网 → 写库 250 行（265..514）→ 恢复 → 侧栏点进：窗口 == 最新页（415..514，1 次首拉）→ 受信 `Home` 上滚到底：512 行，`missing 0 / extra 0`。
- S2（手机视口，12-09 上午首版）：冷启动直进 + 消息接口 503：5 发全败、退避用尽 → 断网期间零请求 → 恢复重连后 78s 处 1 发 200 → 30 行入窗、`gap=false`、`__e2eMarker` 仍在。当天下午加了慢速续试后同一场景不再依赖重连，实测见 [[load-failure-verify]]。
- S3（手机视口）：订阅确认 @7075ms，首拉 send @5436 / 返回 @11238 → **18ms 后自动补拉一发** → `gap=false`。
- S0 顺带复核：已完整加载的窗口断连 → 重连后 1 发补拉销账。

## 上滚到底：用受信键盘，别用合成滚动

合成改 `scrollTop` 驱动不了 BubbleListChat 的 DOM 窗口状态机（卡在 500 行、`hasMore` 仍 true）。做法：`.ant-bubble-list-scroll-box` 设 `tabindex=0` 并 `focus()`，再按 `Home`（受信键）。**按一次只多加载一页 / 扩一档**（旧内容前插后锚点保位，滚动动画会被前插打断），要连续按到 `scrollTop==0` 且首条气泡可见才算到顶；`End` 回底。副作用：焦点环让列表多一圈描边，截图里是探针痕迹。

## 坑

- **切视口会整页重载**：`emulate` 设 mobile 视口后页面 `navigation.type === 'reload'`（时间点与调用一致，`web.log` 无 vite 重载记录）→ 注入的 `window.__*` 全丢。切完视口再注入，或用 `initScript`。
- 经代理的页面**首次**打开可能撞上 vite deps 重新优化（同一依赖两个 `?v=` 哈希 → React 双实例）落 ErrorBoundary（文案是 `errorBoundary.title` 这类未翻译键）→ reload 一次即可，环境噪声。
- 经代理的页面里 vite HMR 的 ws 握手必失败（`Unexpected response code: 200`，代理不转发升级）→ console 里周期性出现，属预期噪声；副作用是这个页面收不到热更新与整页重载通知，改了源码要手动 reload 才生效。
- **手机视口 + 断网时菜单里会话列表是空的**（列表查询离线失败、无缓存）：要进入会话页得先在线打开菜单把列表加载出来，再断网，再点会话行。菜单里「工作区」分组默认折叠，先点分组标题。
- 「连接已断开」通知固定在页头之下（`placement: 'top'` + `mobi-conn-notice`），不再盖住头部菜单按钮；落点断言见 [[load-failure-verify]] 的 N1。
- **完全断网时进会话页走不到消息窗口**：会话详情查询失败 → 「无法连接到服务器」卡（重连后自愈，见 [[load-failure-verify]] F5）。要验消息首拉失败必须用混沌开关造部分故障。
- 首拉失败时页面是整屏失败态（窗口为空）或列表顶部的提示条（已有实时行），见 [[load-failure-verify]] F1 / F2。
- `take_screenshot` / `take_snapshot` 的 `filePath` 必须在 workspace roots 内（`/tmp` 被拒）→ 存 `.scratch/e2e/`（gitignored）。快照大（长会话 50KB+）→ 存文件再 grep，别读全文。
- 给 `bun -e` / `bun -c` 传含 `\"` 的脚本容易被 shell 转义打错 → 探针写成 `.ts` 文件；curl 的 jar 里 `#HttpOnly_` 开头的行是有效 cookie，直接 `curl -b jar`（页内 `fetch` 更省事）。
- 轮询循环里的解析报错不会让循环退出 → 先单跑一次解析再进循环。

## 收尾

**多会话并行跑 E2E 时禁跑 `e2e-cleanup.sh` / `sweep-verify-browsers.sh`**（pattern 兜底会杀掉所有 `--profile e2e` 进程，别的会话的环境一起没）。只按 PID 收自己的：

1. 关自己的浏览器页。
2. `/bin/kill <代理 PID>`（`lsof -nP -iTCP:5176 -sTCP:LISTEN -t`，先 `ps -o command=` 核对是自己的代理脚本）。
3. 找到自己的 bootstrap bash：`ps -axo pid,ppid,command | grep e2e-bootstrap.sh`，**核对自己端口（如 2224）监听进程的 PPID 正是它**，再 `/bin/kill -TERM` 它——trap 会自清：TERM daemon / web、端口兜底只碰自己的端口、`rm -rf ~/.mobi-e2e`。
4. 确认自己的端口无监听、数据目录已删；dev web（5174）与生产 daemon（2222 / 12222）仍在。

后台 bootstrap 任务有超时上限，到点自毁并删数据目录（连 seed 一起没）→ 长验收先看剩余时间。
