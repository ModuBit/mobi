---
name: run-tests
description: 代码变更完成后，检查并执行测试验证 — typecheck、单测、lint、E2E。当用户要求运行 E2E 测试、验证浏览器流程、测试 Web UI 时，也使用此 skill。
---

# run-tests

代码变更完成后，检查并执行测试验证。

## 触发时机

新增或修改源文件、变更模块接口或导出、修复 bug 后，执行测试验证。只改文档、注释等且不影响运行行为时，不必跑代码门禁。

在现有授权范围内，常规、可逆的本地验证直接执行，不另行询问。涉及生产环境、外部服务（含付费模型）或共享环境与资源时，仍按对应权限边界在执行前确认；本规则不扩大已有授权。

## 验收档位

- **轻量（`/run-tests light`）**：单处、低风险的展示改动默认用此档，如文案、间距、局部截断、单个容器的原生横滚。前提是不改变业务状态、数据流、公共组件契约或跨设备交互。用户没指定档位时，满足这些条件就自动选轻量，不用先问。
- **标准（`/run-tests standard`）**：其余改动默认用此档。涉及协议/API、会话状态、共享交互、响应式布局结构、键盘/触摸手势仲裁或动画时，不用轻量档；用户指定完整 E2E、全量回归或发布前验证时，按对应要求执行。显式指定轻量但不符合条件时，说明为何升档。

### 轻量档怎么验

1. **代码门禁不降级**：仍跑全仓 typecheck、lint、lint:deps。单测优先跑受影响组件及直接调用方的相关用例（例如 `bun run test:web tests/components/Foo.test.tsx`）；没有可靠的定向用例时，回到受影响包路由。CI 全量不变。
2. **浏览器只走一次主路径**：复用确认归属和代码版本的隔离 E2E 环境、已登录页面和夹具；没有合适环境才经本 skill 启动。选用户报问题的视口（不明确则选最容易暴露问题的视口），直达目标状态，做一次关键操作并验证结果。像素问题看截图或量关键几何；涉及输入就用受信浏览器输入。用户场景本身跨端时标准档验证，不为凑数打开旁路、重走入口、反复登录，也不默认做双视口截图、主题/状态矩阵或逐帧采样。
3. **遇环境阻塞就止损**：只用现成 recipe 做一次快速恢复；仍不能到达目标时，收尾并报告「浏览器未验」、阻塞原因及已完成门禁。没有跑通就不报通过；测试或浏览器确认是产品失败时，不把它当环境阻塞跳过。

## 执行流程

```
第 0 步：选验收档位，并确定受影响包
    轻量档选定向用例；标准档按下方规则决定第 2 步范围

第 1 步：typecheck
    bun run typecheck
    （增量缓存生效时 ~12s，始终全量跑）
    ↓ 失败 → 修复后重新执行

第 2 步：单元 & 集成测试
    轻量档：定向用例，从项目根目录给测试命令传文件路径
    标准档：按包路由运行 test:web / test:cli 等，必要时跑 bun run test
    注意：必须从项目根目录执行，不要 cd 到子目录后单独跑 bun test
    - daemon 双运行器（bun 内置 + vitest），shared/node-core/session/cli/web 用 vitest
    - 在 web 目录下直接 bun test 会忽略 vitest.config.ts 的 jsdom 配置
    ↓ 失败 → 分析失败原因，修复后重新执行

第 3 步：lint 检查
    bun run lint && bun run lint:deps
    （始终全量——eslint/depcruise 本身快）
    ↓ 失败 → 按提示修复

第 4 步：E2E 验证（按需）
    按档位验收：轻量档只验一次主路径；标准档按受影响的用户路径做 E2E。
    不仅 UI，任何影响用户通过 Web 使用 Mobi 的 daemon API、协议、会话宿主改动也需验证。
    不影响 Web 用户行为的内部变更可跳过 E2E，除非用户明确要求执行。
    环境、操作与清理见 references/e2e.md；操作前读 memory/MEMORY.md 和对应 recipe。
    标准档页面功能验收必须走查，见下方「标准档页面走查」。

输出测试摘要
```

## 受影响包路由规则

Web 单测在本机负载较高时容易拖长反馈时间，因此按改动范围选择单测。**路由只影响第 2 步的单测范围**，typecheck/lint 始终全量，CI 始终全量兜底。标准档及无法定向的轻量档按下表路由。

**计算改动文件**（两者取并集，不依赖「上次跑到哪」的状态）：

```bash
git diff --name-only HEAD                                  # 未提交改动
git diff --name-only @{u}..HEAD 2>/dev/null \
  || git diff --name-only origin/main..HEAD                # 未推送 commits
```

**路由决策**（自上而下第一条命中生效）：

| 条件 | 跑什么 |
|---|---|
| 用户明确要求全量 / 发布前验证 | 全量 `bun run test` |
| 改动文件集为空 | 全量（兜底：检测不到改动时不给假绿灯） |
| 命中根级/跨包文件（`tsconfig*.json`、根 `package.json`、`bun.lock`、eslint/depcruise 配置、`.github/`） | 全量 |
| 命中 `packages/shared/**` | 全量（协议底座，其余三包都依赖） |
| 命中 `packages/node-core/**` | 全量（node-core 被 daemon/session/cli 依赖） |
| 只命中 `packages/daemon/**` | `bun run test:daemon` |
| 只命中 `packages/session/**` | `bun run test:session` |
| 只命中 `packages/cli/**` | `bun run test:cli` |
| 只命中 `packages/web/**` | `bun run test:web` |
| 无法判断（如删除文件、rename 等） | 全量 |

输出摘要时**必须写明路由结果与依据**（改了什么 → 跑了哪些包），让用户能一眼发现路由错了。

## 输出格式

写明档位、测试范围和依据；浏览器只验了一个视口时写清哪个，未执行或未完成的检查分别标明原因。

```
## run-tests 检查结果

- 档位 — 轻量（单处文件路径展示）
- typecheck、lint、lint:deps — 通过
- 单测 — Web 文件路径组件及调用方定向用例通过
- 浏览器 — 桌面：首次打开默认露出文件名，可横滚，滚动条隐藏；移动端未覆盖
```

## E2E 学习记忆（自优化）

E2E 的具体**操作 recipe 与踩坑记录**存在 `memory/`（随 skill 提交，越用越熟）。`references/e2e.md` 只保留稳定的原则与命令参考；**真正「怎么做」的 know-how 在 memory**，每次 E2E 靠它避免重新探索。这是 skill 自我优化的核心机制——skill 不会自己学习，靠执行者按下面的纪律维护。

### E2E 前：先读（必做）

1. 读 `memory/MEMORY.md` 索引
2. 读本次要做的任务对应的 memory 文件，**照已知 recipe 走**，不要从头探索

### E2E 后：回写（debrief，三种情况才动）

- **新路径**：做了 memory 里没有的任务 → 新建对应文件，记下**能 work 的** recipe，并在 `MEMORY.md` 索引追加一行
- **路径变了**：已知 recipe 失败（选择器 / 按钮 / 端口 / 文案变了）→ 用新发现的能 work 的步骤**覆盖**旧条目
- **绕了弯路**：发现比 memory 里更短的走法 → 替换

三种情况都没发生 → **不动 memory**（不要为了写而写）。

### 标准档页面走查（硬性）

页面功能（Web 前端 UI / 布局 / 交互）的 E2E 验收，**功能断言通过 ≠ 验收通过**——必须补页面走查：

1. **PC + 移动端两个视口各截图目检**（Chrome DevTools `resize_page` / `emulate` 切视口，`take_screenshot` 看渲染）——改了哪个页面就看哪个页面，入口页也要顺带看一眼
2. **走查看什么**：标题/头部锚位是否在正确位置、布局是否遵循项目既有页面模式（不要发明新布局）、间距密度是否与全站一致、空态/加载态/长内容截断、hover 与触屏两端语义
3. **看到任何「不协调」就当场修**，修完重新截图复验——把「看起来不对劲」如实告诉用户比让用户发现强一万倍
4. 走查方法与判据参考 `memory/design-walkthrough.md`

跳过走查 = 验收没做完，不允许以「功能没问题」交差。

### 标准档交互/动效验收（硬性）

布局走查之上，凡改动涉及**交互或动画**（按钮按压反馈、morph/spring 动效、hover/active 态、手势），另须过四纪律——2026-11-17 ConfirmMorph「末端震一下」连续多轮修不好的教训：合成探针测不到 `:active` 系状态，每轮「验收过→用户发现问题」循环：

1. **手势对齐**：验证必须用受信指针输入——`chrome-devtools__drag`（from_uid=to_uid = 带驻留的真实按压，能触发 `:active`）；`click` 工具是快速点击，触发不了按压中间态；合成 `.click()`/`dispatchEvent` 只许开面板等无手感语义的操作。**「合成探针复现不了」= 仪器盲区信号，不是「问题不存在」**，此时换受信输入或请用户录屏逐帧解码
2. **动效看时序**：动画验收逐帧采样（rAF 记值+时间戳），断言「稳定 ≥5 帧后单帧 |Δ| 超阈 = 跳变」；截图/端点值测不到动效缺陷
3. **明示验证范围**：交付报告列「验了什么（用什么手势/探针）、什么没验」，禁笼统「验收通过」——盲区让用户一眼可见
4. **bug→探针**：用户报的每个 UI 问题，修复后把复现手势+断言固化进 `memory/`（组件级 recipe，先例 `memory/confirm-morph-gesture-probe.md`）

### 维护纪律（防膨胀 / 防腐烂）

- **一主题一文件**，recipe **覆盖式更新**（不追加时间日志，避免膨胀）
- 每个文件 frontmatter 带 `last_verified`，回写时刷新日期；长期未验证的条目 = 可能陈旧，下次用到时优先核实
- **只记做出来的经验**，不臆测；不确定就标注「待验证」
- 新建 / 重命名 / 删除文件后，**同步更新 `memory/MEMORY.md` 索引**（索引是入口，失同步等于丢失）
- memory 与 `references/e2e.md` 职责分开：e2e.md = 稳定原则 / 命令；memory = 演进的 recipe / 坑。**同一 know-how 只存一处**，否则必然陈旧

## 注意事项

- 先执行 run-tests，后执行 /sync-docs（代码正确优先）
- 测试规范详见 docs/conventions/testing.md
- E2E 原则与命令参考详见 references/e2e.md；具体操作 recipe 与踩坑见 memory/（先读 MEMORY.md）

### 测试运行器差异

各包使用不同的测试运行器，**禁止在子目录下直接执行 `bun test`**：

| 包 | 运行器 | 正确命令 |
|---|---|---|
| shared | vitest | `bun run test:shared` |
| node-core | vitest | `bun run test:node-core` |
| daemon | bun 内置（tests/server/）+ vitest 串联 | `bun run test:daemon` |
| session | vitest | `bun run test:session` |
| cli | vitest | `bun run test:cli` |
| web | vitest (jsdom) | `bun run test:web` |

web 包的 `bun test` 会调用 bun 内置运行器，完全忽略 `vitest.config.ts` 中的 `environment: 'jsdom'` 和 `setupFiles` 配置，导致所有依赖 DOM API 的测试报 `document is not defined`。始终从根目录执行 `bun run test` 或 `bun run test:web`。

## 可用性门

可用性冒烟脚本 (`scripts/smoke.sh`) 是所有后续 personal-agent-rewrite ticket 的「可用性门」——验证构建产物是否还能正常使用。

### 何时跑

- personal-agent-rewrite 每张 ticket 合入后，在验收阶段执行
- 怀疑构建产物损坏时

### 用法

两种形态：

```bash
# 1. 测试二进制产物（默认使用 dist-exe/<平台>/mobi）
.claude/skills/run-tests/scripts/smoke.sh --binary

# 2. 指定二进制路径
.claude/skills/run-tests/scripts/smoke.sh --binary /path/to/mobi

# 3. 测试源码运行（bun run packages/cli/src/index.ts）
.claude/skills/run-tests/scripts/smoke.sh --source
```

### 流程

固定使用 `--profile e2e`（MOBI_HOME=~/.mobi-e2e，端口 2224，与生产/dev 隔离）：

1. 检查端口占用（被占用直接失败，打印占用 PID）
2. 启动 daemon（单进程，start-sync 前台形态）
3. 等待 `/health` 就绪
4. 使用 profile 的 `WEB_API_TOKEN` 登录
5. 获取工作区列表（无则创建指向 `~/workspace/demo`）
6. 创建会话
7. 发送消息「只回复 OK」
8. 轮询消息接口直到出现 assistant 回复（上限 180s）
9. 输出耗时
10. 按记录的 PID 优雅停止（SIGTERM，10s 后 SIGKILL）

### 退出码

- `0` — 通过
- `0` 以外 — 失败，打印失败阶段与 daemon 日志尾 50 行

### 失败时查看日志

脚本会在失败时自动打印日志尾部。如需完整日志：

```bash
tail -200 ~/.mobi-e2e/logs/daemon.log
```

