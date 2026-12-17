---
last_verified: 2026-11-25
---

# 顶部 prepend 历史「加载完成后内容跳」验证与修复

BubbleListChat 加载更旧历史（fetch 分页 / window prepend / fill 补页 / 初次历史到位）后
视口内容跳动。用户症状：「内容被上移」/「加载前的内容找不到了」。

## 现行机制

- **视口内锚点快照**（`AnchorSnapshot`）：capture 视口内可见项（最多 8 个，按视口顺序）+ 末尾项。
  每次 items 变化的 layout effect 末尾重拍；**每次触发加载前重拍**；**滚动停止 80ms 后重拍**
  （连续滚动跨过大段内容时旧快照锚点全滑出视口）。
- **补偿**：`shift = 现 rect.top − 快照 rect.top`，`scrollTop += shift`（追加到当前值，浏览器
  原生 anchoring 已补偿时残差 0，天然不叠加）。
- **锚点选取三级兜底**：
  1. 此刻仍在视口内的锚点（首选，残差 0 即无操作）；
  2. **视口下方**的锚点——只受顶部 prepend 影响，位移等于上方插入量，只接受正位移。
     **这是 iOS/WebKit 上唯一生效的路径**（见坑 6）；
  3. 无原生 anchoring 的浏览器（`CSS.supports('overflow-anchor','auto')` = false）才用
     末尾项 / scrollHeight 高度差兜底。
- **RO 路径**：观测 `.ant-bubble-list-scroll-content` 高度变化（流式增量/图片/高亮撑高），
  rAF 合并后走同一 reconcile（`armPrefetch=false`，不设 scroll guard）。
- **fill 不钉底**：内容补满视口后不再 `scrollTop = scrollHeight`。

## 实踩的坑

1. **scrollHeight delta 重算 = 双重补偿**（桌面 Chrome 有原生 anchoring）：从捕获时的
   scrollTop 按 delta 重算覆盖 → 完成瞬间跳 ~219px。
2. **末尾渲染项不能当锚点**（视口外）：Chrome anchoring 只保证视口内节点；视口外项的位移
   混入窗口裁切/懒加载 → 一次 1639px 错误补偿。
3. **scroll 事件里的快照平移要加 scrollHeight 判据**：内容变化引发的 st 调整（anchoring /
   钉底）与锚点位移是同一笔账，平移会把已施加补偿二次计入（56px 补成 112px）。仅
   `scrollHeight === snapshot.scrollHeight`（纯用户滚动）时平移。
4. **guard 只在 armPrefetch 路径设置**：RO 路径若也设 `isRestoringScrollRef = true` 且无
   timer 复位 → scroll listener 永久失聪（滚动到顶不再加载）。
5. 触发点重拍快照是必须的：快照拍在底部（st=底）后用户滚到顶，平移出的锚点全在视口外。
6. **能力探测会骗人（2026-11-17 用户 iPhone 实测的最大坑）**：iOS WebKit 上
   `CSS.supports('overflow-anchor','auto')` 可能为 true，但浏览器实际不做 scroll anchoring。
   此时「只认视口内锚点 + 能力支持则跳过兜底」= **零补偿**，prepend 后 5000+px 内容整体漂移
   （用户截图症状：加载前 17:45 的内容，加载后视口在 17:35，原内容找不到）。
   **修法 = 坑 5 下方的「视口下方锚点」兜底**：浏览器没补偿时锚点被推到视口下方，位移仍
   等于上方插入量；Chrome 已补偿时锚点留在视口内，走首选路径，不叠加。

## 第五层根因（2026-11-17 桌面「有时候 OK 有时候跳」）

**messageWindowStore 的 turn 边界裁剪在用户读历史期间裁掉了刚加载的内容**：
`following=false` 上滚读历史时，新加载的旧消息贴在窗口头部；只要期间有流式 ingest
（`hasMore=true`），`trimAfterMerge` 就按 turn 边界从头部裁到 ≤1000 行——用户正在看
的内容整段消失。是否触发取决于加载期间有没有 SSE → 「有时候 OK，有时候往上跳/往下跳」。

修法：`setHistoryReading(sessionId, !following)` 暂停裁剪，回贴底（following=true 或
距底 ≤40px）立即收敛窗口并重算 oldestSeq，离开会话页复位。
实测：活会话连续 12 次触顶加载，渲染气泡数 `49→61→…→210` 持续增长（修复前 12 页
全部 200 但气泡数恒 186，即每次 ingest 都裁掉刚加载的历史）。

## 切会话后恢复被裁剪的历史

- 用隔离会话预置 >2000 条编号短消息。先聚焦 `.ant-bubble-list-scroll-box`，用受信 `Home` 进入阅读态（单改 `scrollTop` 不会停贴底），再循环触顶、等窗口结算。记录 store `messages.length / oldestSeq / hasMore` 和视口首个可见 `[data-bubble-key]` 的相对偏移。
- 同一标签页通过侧栏或移动菜单切到另一会话。要先证实窗口从 >1500 条裁到约 1000 条且首选锚点确实不在缓存，再切回。逐帧断言「历史占位 → 原锚点」，禁止闪现尾部或先跳到次选锚点；原锚点偏移差必须为 0。定位链接时每次查询当前 DOM；复用 HMR 前的脱离节点可能触发整页导航、丢掉内存锚点。
- 严格模式会挂载、取消、重启恢复；`AbortSignal` 必须当场归还该请求的分页锁，不能等 Axios 拒绝 promise。保存的锚点跨分页边界时，先补到首选锚点；无法继续时才退用次选。把真实 store 与 `<StrictMode>` 一起测，断言每页恢复请求用连续游标。

## 截图验收的坑

加载行（`__loading-more__`）在内容顶部，触发阈值仍是 `scrollTop < 200`，前插补偿可能很快将加载行推到阅读区上方。要查顶部实际停放位置，隔离页可暂扣 `beforeSeq` 的 XHR，触发后再用受信 Home 把滚动盒拉到 0。记录 `__loading-more__` 的位置和一条稳定消息，放行原 XHR 后用同一个消息 key 对账 `rect.top`，零容差。

页头与输入栏浮在新增的绘制范围里，`boxRect.top` 不是原阅读区顶边。对照红框边界读 `.chat-scroll-container`，或 `boxRect.top + scrollPaddingTop`（含原 8px 内衬）。245 条编号消息夹具下，1200×800（原生锚定）和 390×820（`overflow-anchor:none`）都实测 100→200 条；滚到顶的加载行在原阅读区内，放行后该消息前后 `rect.top` 偏差均为 0。不要拿 tool 行／合并组 key 当锚点——window 变化时 key 会重组消失。

## 分页请求刚发出时继续上滚

停手等历史返回的验法会漏掉这一类回弹。用 245 条编号消息，隔离页在 `beforeSeq` XHR 发出时暂扣，第一次受信滚轮落在 `scrollTop` 约 140px；加载行入场后立即用第二次受信滚轮上滚 95px。**等第二段滚动已经反映在 `scrollTop` 上**，在结算窗口内记录同一条可见编号消息的 `rect.top`，再放行原请求并逐帧比较；不要按第一次滚动的位置对账。桌面原生锚定、手机视口关闭原生锚定均复现旧版 `−95px`、修后逐帧 `0px`（100→200 条）。分页结算窗口只挡再次触发加载，不挡锚点更新；补偿写入后已重拍，迟到的 `scroll` 事件没有剩余位移时无需再记。回归见 `useChatViewport.test.tsx`，浏览器探针见 `.scratch/prepend-reading-repro.mjs` 的 `PREPEND_MOTION=quick`。

## 验收 recipe

**必须两种条件都测**（只测桌面 Chrome 会漏掉 iOS 的真实行为——Chrome 有原生 anchoring，
走的根本不是同一条代码分支）：

1. **iOS 等价条件**：`emulate` 视口 `390x844x3,mobile,touch` + 在 scroll box 上
   `style.overflowAnchor = 'none'`（关掉真实 anchoring；**不要**改 `CSS.supports`，
   要的就是「探测 true 但实际不 anchoring」的组合）。
2. **桌面正常条件**：同上但不设 overflow-anchor，验证不双重补偿。

步骤：

```
initScript：延迟 /api/sessions/*/messages*beforeSeq* 的 XHR ~2.5s（axios 走 XHR）
box.dispatchEvent(new WheelEvent('wheel', {deltaY:-120, bubbles:true}))  // following=false
box.scrollTop = 0                                                          // 触发加载
等 500ms → scrollTop=0 拍 beforeMap（可见项 key → rect.top - boxTop）
等 ~3s  → 拍 afterMap，断言 common key 的 maxDiff === 0（零容差）
```

2026-11-17 实测基线（dev 5174 源码 / prod 2222 部署版，同一会话数据）：

| 条件 | 部署版（只有视口内锚点） | 修复版（+视口下方兜底） |
|---|---|---|
| iOS 等价（overflow-anchor:none，supports=true） | maxDiff **5088 / 6273px** | maxDiff **0 / 1 / 0px**（3 轮） |
| 桌面 Chrome（原生 anchoring） | — | maxDiff **0px** |

**注意**：会话正在流式输出时 scrollHeight 会持续增长（底部），不影响视口内容对比，但
「加载是否发生」要用 `document.body.innerText.includes('正在加载历史消息')` + 可见项 map
变化断言，不能只看 scrollHeight 变了就算加载。

### 聊天两侧留白滚轮

在隔离库预置超过一页的编号用户消息（260 条足够），用单个 1850px 桌面视口打开会话。用 `elementFromPoint` 确认左右采样点都直接命中 `[data-perf-region="chat"]` 而不是聊天列或浮层；各发一次 CDP `Input.dispatchMouseEvent` 的 `mouseWheel`，断言原列表 `scrollTop` 变化而矩形四边不动。再从留白滚到旧页触发区，按上方 recipe 只延迟分页请求，比较到页前后仍可见的同一批 `[data-bubble-key]` 的相对 top；差值必须为 0。不需要在线模型或复制真实会话。

## 单测

`tests/chat/BubbleListChat.test.tsx`：
- prepend 补偿：stub `Element.prototype.getBoundingClientRect` 按 key 查表（每项 100px），
  rerender 前插 3 条 → 断言 `box.scrollTop === 300`。
- fill 不钉底：可变 mockLayout（50→5000）+ `vi.spyOn(CSS, 'supports').mockReturnValue(true)`
  （jsdom 无 anchoring 会走兜底干扰断言）→ 断言 scrollTop 保持用户值。

## 相关

- 顶部加载行统一 `HistoryLoadingRow`（logo+文案，见 `loading-skeleton-verify.md`）。
- 用户实测设备：iPhone（1170×2532 截图），走 WebKit。
