---
name: drag-fluency-probe
description: 拖拽流畅度的受信采法——CDP 输入按帧对齐（连续拖拽不加 sleep）、ResizeObserver 取渲染真值、指针样本按派发序号配对（event.timeStamp 会错一格）、长帧归因（LoAF → CPU profile 时钟对齐）、页面周期性停顿的识别与帧节奏判据、SSE 抓包的仪器盲区
metadata:
  type: recipe
  last_verified: 2026-12-05
---

# 拖拽流畅度探针

先例：`.scratch/split-layout-migration/e2e/03/fluency.mjs`（清单 57 行 × 8 段连续慢拖）、诊断 `dbg-profile.mjs` + 离线分析 `dbg-profile-analyze.mjs`（`frames` / `before` / `deep` / `busy` 四种视图）、`dbg-profile-old.mjs`（旧底座对照）。断言三件事：每帧布局宽跟得上指针（1:1）、每帧位移与指针位移逐帧对得上（无跳变）、帧节奏不掉拍。

## 输入节奏

- headless Chrome 的 rAF 恒 16.7ms（about:blank、会话列表页、审查视图静止与拖拽期间都一样）。
- CDP `Input.dispatchMouseEvent` 鼠标移动**按帧对齐**，一次往返 ≈16.8ms（占一帧）。连续拖拽**不加 sleep 即「每帧一步」**；加 `sleep(16)` 会让指针隔帧才动（每步 ~33ms）——那是探针的输入节奏，不是页面的。
- `evalJs` 往返 0.4ms，可以在帧间读几何，但别在采样循环里读。

## 渲染真值

- 别拿 `style.flexGrow` 当几何真值（motion 的 Pane 用 `flexGrow`，与布局宽差亚像素，份额和也不等于可用宽）。
- `ResizeObserver` 观察面板，回调在布局之后、绘制之前触发，读 `entry.borderBoxSize[0].inlineSize`——不碰 DOM、不强制重排。
- 采样器用 `ctx.post('Runtime.evaluate')` 启动（不等回包，页内 rAF 循环持续到 `window.__e2eStopSampler()` 被调用）——`evalJs` 有 15s 超时，采不了长窗口。

## 指针 ↔ 渲染配对

- **`event.timeStamp` 不能用来配对**：CDP 合成事件的时间戳是浏览器进程创建事件的时刻，事件却按帧对齐延后派发——下一帧才派发的样本时间戳可能早于上一帧的布局回调，按时间配对恒错一格（偏差恰等于一步）。
- 正确做法：捕获阶段给指针样本编**派发序号** `seq`；ResizeObserver 回调记下「这次布局前已派发到第几步」；每帧布局宽应等于 `按下点宽 + (该 seq 的指针 x − 按下 x)`（同一帧内指针事件先于布局派发，之后的指针步下一帧才参与布局）。

## 帧节奏判据（分栏自身 vs 页面噪声）

- 会话页有一个与分栏无关的周期性停顿：daemon `sessionCache` 对脏会话**最快 10s 广播一次** `session-updated` → web `SSEProvider.patchSessionCache` → `setQueryData` → 会话页整棵树同步重渲（dev 下 ~60ms；有脏会话才出现，不是每次都有）。LoAF 的 `scripts[].sourceURL` 含 `@tanstack_react-query`、`invoker` 是 `setTimeout` 即它。
- 拖拽窗口内与这类长帧**时间重叠**的帧间隔记「页面停顿」单列、不计入分栏；其余 >25ms 的是「单帧掉拍」，每段至多 1 个且必须 ≤34ms（连掉两拍及以上即失败）。单帧掉拍的实测出处：拖拽起步第 2–3 帧（antd 虚拟列表量高，强制布局）与松手那一帧；旧底座同样有。

## 归因

- `PerformanceObserver({ type: 'long-animation-frame' })` 只给顶层脚本入口（`sourceURL` / `sourceCharPosition` / `invoker`），要调用栈用 `Profiler.enable` → `setSamplingInterval({ interval: 500 })` → `start` / `stop`。
- **profile 时间戳与页面 `performance.now()` 不同基**：开采后先在页内跑一个带名字的忙循环 `__e2eMarker()`（240ms），用它的首个采样对齐；之后 LoAF / rAF 的页面时刻都能折进 profile。
- React 的工作循环是迭代不是递归：采样链里只有 `performUnitOfWork → beginWork → 某组件`，看不到组件树的祖先。定位「谁在重渲」按**窗口内各函数的包含采样数**排，或按「出现该函数的帧数」逐帧数。
- 找长帧的触发源看**长帧之前几十毫秒的任务**：按 `(root)` 的直接子节点变化切任务，列出每个任务里有名字的函数链。触发任务本身可能不到一个采样周期而采不到——多看几次。
- `(program)` 采样是原生时间（样式 / 布局 / 绘制），`(idle)` 是空闲；逐帧忙时 = 帧间隔内非空闲采样数 × 采样间隔。

## 旧代码对照（不 stash）

备份两个文件到 `/tmp` → `git show HEAD:<path> > <path>` 临时换回 → 跑探针 → `cp` 还原 → `cmp` 逐字节校验。整段放进一条带 `trap … EXIT` 的命令里，中途失败也还原。旧 DOM 结构不同的消费方要另写一份按旧结构定位的探针。

## 仪器盲区

- mobi 的 SSE 走 `@microsoft/fetch-event-source`（fetch 流）：CDP `Network.eventSourceMessageReceived` **恒不触发**（只对原生 `EventSource` 生效），长连接也不会有新的 `requestWillBeSent`。「0 请求 0 SSE」是假阴性——看该流上的 `Network.dataReceived`，或直接看 profile 里 `onChunk → onLine → onmessage` 的任务链。
- 「采样里没有长帧」不等于「页面没有周期性停顿」：它取决于当时有没有脏会话。
