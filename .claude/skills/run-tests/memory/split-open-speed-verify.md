---
name: split-open-speed-verify
description: 分栏开合动画时长的量法——真实时钟 + 样式写入流水（rAF 时间戳在卡顿时不可信）、motion 14.7.1 弹簧事实（时长定义不继承速度、时长换算、stop 补帧）、负对照做法、dev 模式越线 / 松手处的 React 长任务、迁移期回归探针的素材依赖
metadata:
  type: recipe
  last_verified: 2026-12-06
---

# 分栏开合动画时长验证

探针 `.scratch/split-open-close-speed/e2e/anim-verify.mjs`（`--tag=<名>`，产物 `out/<tag>-report.json`，76 条断言）。同目录调试工具：`dump-writes.mjs`（打印某栏在标记附近的写入流水）、`profile-drag.mjs`（抓越线 / 松手处的 CPU profile）、`shots.mjs`（双主题 × 三态截图）。

## 先想清楚要做到哪一步

2026-12-06 的教训：票面是「换一个弹簧预设」，实际改动早就写完，却在一个边角场景（拖拽越线后松手）的量法上耗了一个多小时——判据定成「逐毫秒贴合理论曲线」，而环境本身有 50ms 的长任务，怎么调都不稳。**时长类验收的断言定到「落在推算值 ±2 帧、方向不回退、连稳后无台阶」就够**；改完先提交、先汇报，回归探针放到最后统一跑（用户明确要求）。

## 量法

- **时间基准用 `performance.now()`，数据源用样式写入流水**：MutationObserver 记 `style` 属性每次写入的时刻与内联 `flex-grow`（动画值，px）。
- **别拿 rAF 回调入参的时间戳当时间基准**：主线程忙时帧拖到 20ms 以上、随后补帧只隔 2~3ms，时间戳却仍是规整的 16.7ms 网格（实测 1.5ms 真实间隔对应 49.9ms 时间戳间隔），按它算弹簧时间会忽快忽慢。
- 弹簧起点取「各写入点的真实时刻 − 按值反推的弹簧内时间」的中位数；贴合偏差 = 写入点距起点的真实时长与按值反推的弹簧内时间之差，单条不间断的弹簧应接近 0（实测 ≤ 0.8ms）。
- 动作分界以页面实际收到的事件时刻为准（捕获阶段监听 pointerup、记 `clientX`），脚本标记与事件之间隔着一次 CDP 往返。
- 落点按「按下时的宽 − 指针水平位移」算，别按脚本发送的坐标推：分隔线矩形宽与动画值差 0.5px。
- 物理定义的弹簧（`stiffness` / `damping`）进 `restDelta`（0.5px）即停：位移不足 50px 时「剩 1%」落在停稳之后，量不到——小位移窗口只断言主体走完与停稳。
- **dev 模式下拖拽越线与松手时各有一次约 50–55ms 的 React 重渲染长任务**（调用栈里是整片树重渲染，`NotificationPermissionGate` 以下；生产构建没量）。落在这个窗口里的精密断言会被打乱：长任务结束那一帧弹簧时钟几乎没走（位移 2px、间隔 55ms）。速度类断言只累计「正常帧间隔（≤ 25ms）」的位移与时间；长任务本身只记录不断言。

## motion 14.7.1 的事实（读 `motion.dev.js` 核实）

- 时长定义的弹簧（`duration` / `bounce` / `visualDuration`）**不继承速度**：改目标、打断都按零速重新起跑。要速度衔接只能用 `stiffness` / `damping` 定义（项目的 `spring.uiFollow`）。
- 时长档换算：ω = u* / duration，u* ≈ 9.233（(1 + u)·e^(−u) = 0.001 的解）。0.35 秒档：到 50% 63.6ms、剩 10% 147.4ms、剩 1% 251.7ms、350ms 落终点。上游 `visualDuration: 0.4` 档：主体约 300ms、剩 1% 约 500ms、离终点 0.5px 内约 700ms。
- `animation.stop()` 会按真实时钟补最后一帧：同一动画被 stop 两次会出现间隔 0.2ms、位移约 1px 的「双写」，无害。
- `getVelocity()` 距上次更新超过 30ms 返回 0；取的是上一帧的平均速度。
- 主线程阻塞后动画时钟会落后真实时间约 40ms（`MAX_START_DELAY` 被「早到的 rAF 时间戳」绕过）。

## 负对照

把 `openCloseSpring` / `chaseSpring` 临时换回 `motionTokens.spring.smooth`（`cp` 备份 → 精确替换 → 跑 → `cp` 还原 → `diff -q`；禁 `git stash`）：时长、贴合、跟手滞后、松手速度衔接四类断言应判红（2026-12-06：76 条里 35 条）。

## 迁移期回归探针的素材

- `split-layout-migration/e2e/03`、`04` 的探针要先种素材：`03/setup-material.sh` → `04/setup-material.sh`（后者依赖前者的 `review-split/ids.json`），两个脚本各几十秒。
- `01/hit`、`01/tooltip`、`02/*` 的专用素材是另外的 seed（长标题会话行、折叠分组标题等），没种会直接报「素材未种」。
- `01/subtle.mjs` 要求先临时把 MainLayout 的 `dividerVisibility` 切到 `"subtle"`，否则 16 条全红（取到的是 `interactive`）。
- 动画提速后，按旧弹簧定的「过渡态」等待（如「等 ≥320ms 时仍在动画中」）可能不再成立，复跑前先看这类断言。
