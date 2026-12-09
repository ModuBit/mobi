---
name: load-failure-verify
description: 加载失败态 E2E — 消息首拉失败（整屏失败态 / 实时行上的提示条 / 手动重试 / 慢速续试）、会话详情「连不上」与「不存在」的区分、断连提示落页头之下；两个混沌开关（消息接口 503 / 会话详情 503）+ 杀代理断网 + 只读探针
metadata:
  type: recipe
  last_verified: 2026-12-09
---

# 加载失败态验证

验证三件事：① 历史拉不下来时页面不说谎（欢迎语 → 失败态）；② 进会话页时「连不上」与「会话不存在」分开说；③ 断连提示不盖页头。环境、代理脚本与断网模拟沿用 [[sse-gap-resync-verify]]（独立代理 + 按 PID 杀），这里只记本主题的增量。

## 场景与断言

| 场景 | 造法 | 断言 |
|---|---|---|
| F1 消息接口失败、窗口为空 | 开 `FAIL_FLAG` → 冷启动直进会话页 | `[role="alert"]`「消息加载失败」+ 重试，无欢迎语；store `latestLoadFailed=true`、`serverBacked=false` |
| F2 同上但已有实时行 | F1 之上经 API 发一条消息（开关只拦消息 GET，SSE 不断） | 整屏态撤下，列表顶部 `role="status"` 胶囊「消息加载失败 / 重试」；实时行照常 |
| F3 手动重试 | F1 页面受信点「重试」 | XHR 多一发 `/messages`；仍失败则失败态保持、按钮不卡 loading |
| F4 慢速续试 | F1 之后不动页面 | 首拉后约 +1 / +3 / +10s 用尽，随后每 ~31s 一发；关开关后下一发 200，页面自动补齐（`latestLoadFailed=false`、`serverBacked=true`、`gap=false`） |
| F5 断网进会话页 | 在线时开过一次菜单（列表有缓存）→ 杀代理 → 菜单里点一个**本文档没打开过**的会话 | 同文档 SPA 跳转，会话详情 ×3 `status=0` → 卡片「无法连接到服务器」+ 重试 + 返回首页 |
| F6 服务端故障 | 开 `DETAIL_FAIL_FLAG` → 冷启动直进 | 同 F5 文案（5xx 归 unreachable） |
| F7 会话不存在 | 直进不存在的会话 id | 「加载会话失败 / 会话不存在或已被删除 / 返回首页」，无重试 |
| N1 断连提示落点 | 停在会话页 → 杀代理 | `.mobi-conn-notice` 矩形 top=64（页头 48 + 16）；手机居中、桌面靠右（右缘 24）；`elementFromPoint` 在菜单按钮中心与四角都命中按钮；受信点菜单能开，与菜单 sheet 不叠（sheet 顶 ~277） |
| 恢复 | 拉起代理 | SSE `onopen 重连` 后 ~0.4s 提示消失，卡片 / 失败态撤下，同文档（`__e2eMarker` 不变） |

2026-12-09 实测（F4）：首拉 +0 / +0.2 / +3.5 / +7.9 / +18.6s 全 503 → +49.4 / +80.7（503）→ 关开关 → +111.1s 200、+111.5s 页面补齐；期间无重连、无 visibilitychange。恢复后与接口真相对照 `missing=0`（`extra=1` 是只走 SSE 的回合小结行，不落库，属正常）。

## 混沌开关

代理脚本见 [[sse-gap-resync-verify]]，本主题多一个开关：`DETAIL_FAIL_FLAG` 指向的文件存在时，`GET /api/sessions/:id`（只匹配详情本身，不含子路径）一律 503。断网与「部分故障」是两套手段：

- 完全断网（杀代理）造得出「连不上」与断连提示，但页面文档本身加载不了——只能 SPA 内跳转
- 部分故障（开关）造得出「SSE 在、只有接口挂」，用来隔离消息窗口 / 会话详情各自的失败态

## 探针

- **store 探针要 import 应用真正加载的那个模块实例**：HMR 之后应用引用的 URL 带 `?t=`，裸 `import('/src/core/data/stores/messageWindowStore.ts')` 会拿到另一个实例，状态恒为初值（`hasFetchedLatest=false` 之类）。取法：

  ```js
  const url = performance.getEntriesByType('resource').map(e => e.name).find(n => /messageWindowStore\.ts/.test(n))
  const mws = await import(url)
  ```

- XHR 计时（`initScript` 里 patch `open/send`，axios 走 XHR）：只记 `/messages` 与会话详情的 GET，时间取 `performance.now()`，读数时换算成「相对首拉发的毫秒」。
- SSE 生命线：`initScript` 里包一层 `console.log` 收 `[SSE] …`（DEV 下客户端自己打）+ 包 `window.fetch` 记 `/api/events` 的发起与响应码，得到 `onerror → scheduleReconnect → onopen 重连` 的时间线。
- 断连提示出现 / 消失：`MutationObserver` 数 `.ant-notification-notice`，变化时记时间。

## 坑

- **工具调用会带来真实的 visibilitychange**：SSEProvider 回前台分支直接 `resyncMessageGaps()` 开新一轮，退避从 1s 重来——实测间隔对不上 1 / 3 / 10 不一定是 bug，判据看「用尽后 ~30s 一发」和最终是否补齐。要量干净的续试节奏，一次 `evaluate_script` 里轮询到底，中途别插别的工具调用（并用 `visibilitychange` 监听自查没有插入）。
- **`click` 点「重试」报 `did not become interactive`**：点击已派发、请求也发了，但会话详情卡在重取期间整体让位给加载占位（无数据的查询一重取就回 pending），元素被卸载所以工具判失败。按 XHR / console 判断，别当失败重试。
- **别的会话在同一工作区改代码 → 本页 HMR 风暴**（`Failed to reload … SSEProvider.tsx` 一串）之后，断连提示可能在重连后不消失：组件被重挂，新 SSEClient 走「首次连接」分支、不发 `reconnected`。只是 dev 现象——重开一个干净文档复验再下结论。
- **页头之下 64–158px 是通知的位置**：靠上贴边的整页状态卡（antd `Result` 缺省 `padding: 48px 32px`）会和断连提示叠在一起。会话详情的失败卡已套居中容器（`CenteredState`，与加载占位同一落点）；新增整页状态卡时同理。
- 断网进会话页：目标会话要在本文档里没打开过（查询无缓存），且会话页 chunk 已加载过；手机端先在线开一次菜单让列表有缓存，菜单里「工作区」分组默认折叠。
- **种子消息形状**：agent 行必须是真实落库形状 `{ role:'agent', content:{ type:'output', data:{ type:'assistant', uuid, message:{ content:[{ type:'text', text }] }, sessionId, timestamp, isSidechain:false } }, meta:{ sentFrom:'cli' } }`；把数组直接当 content 会按未知内容渲染成原始 JSON（截图很难看但不影响逻辑）。
- 发一条真实消息造实时行：`POST /api/sessions/:id/messages` body `{ text }`，会真调一次模型（3–4s 回复），提示词用「只回复 OK」。
- 主题切换（手机）：菜单里「浅色模式 / 深色模式」按钮，受信点击即切，设置落在 E2E 库里随环境销毁。

## 收尾

同 [[sse-gap-resync-verify]]：只按 PID 收自己的（页 → 代理 → bootstrap），禁跑 cleanup 脚本。
