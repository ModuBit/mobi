---
name: env-bootstrap
description: E2E 环境启动 / 清理 / 就绪判断 / profile 检查 / 端口隔离 / 故障恢复 / daemon 单独重启
metadata:
  type: recipe
  last_verified: 2026-10-29
---

# 环境启动

## 架构形态（2026-10-03 起：daemon 同进程直跑，不经 supervisor）

bootstrap 起 **daemon start-sync 单进程**（原 hub+runner 已合并，ticket-16 起），加 web dev server。
daemon 是 bootstrap 的**直接子进程**（PID 即 bun 本体，kill TERM 直达），PPID 看门狗保证
bootstrap 死亡时组件自杀。就绪判据 = `/health` + `daemon.state.json`（pid/runnerHttpPort）
写入且 pid 存活。日志落 `logs/daemon.log`（2026-10-04 起，原 hub.log）。会话 CLI 由
daemon 进程内 spawn（ppid=daemon）。
e2e 环境默认无 supervisor；但 R15 类验证用 supervisor 形态（见下方 supervisor 段）。
背景：supervisor 托管形态曾在 E2E 泄漏「幽灵 supervisor」（绕过强杀子进程 + rm -rf 后
failed 态常驻且 socket 失联不可发现），累积 10 个后才根治为直跑。

## supervisor 形态（R15 验证用，2026-10-03 实证）

直跑环境清掉后：
1. `setsid + run_in_background` 起 `bun run packages/cli/src/index.ts --profile e2e service supervise --sync`（日志 >> ~/.mobi-e2e/logs/supervisor.log）
2. `mobi --profile e2e service daemon start --host 127.0.0.1 --port 2224`（默认托管 daemon 组件）
3. `kill -TERM <daemon pid>` → supervisor 数秒内重拉（daemon.state.json pid 翻新）；会话进程 PID 不变（孤儿化 ppid→1）且重连后 active 恢复
4. `service stop` 收尾（scope=daemon）；空 `service shutdown` 报「顶层命令是别名」——直接 kill supervisor PID

## 步骤

1. 清理残留：`bash .claude/skills/run-tests/scripts/e2e-cleanup.sh`
2. 后台启动（脚本前台常驻，必须 nohup &）：`nohup bash .claude/skills/run-tests/scripts/e2e-bootstrap.sh >/dev/null 2>&1 &`
3. 轮询就绪（典型 10-20s，超时 ~60s 判失败）：
   ```bash
   for i in $(seq 1 30); do test -f ~/.mobi-e2e/ready.flag && echo READY && break; sleep 2; done
   ```
4. 确认 web 读对 profile（应含 `MOBI_API_URL=http://localhost:2224`）：
   ```bash
   grep "PROFILE" ~/.mobi-e2e/logs/web.log
   ```

**长验收（>10 分钟）环境自毁两条路（2026-10-26 / 2026-11-03 两次实踩）**：bootstrap 末尾 `wait`
常驻 + EXIT trap cleanup（按端口 kill + `rm -rf` 数据目录）——**bash 一死即清场**，无论托管方式：
① 挂 Claude 后台任务被 10 分钟超时 SIGTERM；② perl 孤儿化后 bash 本体中途死亡（沙箱回收，
原因不明）。孤儿化只解决「启动瞬间被组杀」，不免疫常驻期间的回收。

**数据自保护（2026-11-03 起必做）**：
- 素材建好后立即快照：`cp ~/.mobi-e2e/mobi.db /tmp/e2e-db-snapshot`（WAL 模式下 daemon 持有的
  已删 inode 副本仍可 checkpoint 读取——数据目录被 trap 删掉后能据此确认「数据曾写入」）
- 关键一次性断言（entrypoint、transcript 存在性）**尽早做**，别留到验收末尾
- daemon/web 持已删目录 inode 可继续正常服务（API/UI 全可用）——「数据目录消失」不阻塞
  进行中的验收，但重启后的环境是空库

孤儿化启动（官方脚本直接用，不必做禁自毁副本；**env -u 必须挂在 perl 调用上**——exec 链
每层都继承宿主 env，漏带则 vite proxy 指向宿主端口、web 一切 `/api/*` 404，2026-11-03 实踩）：

```bash
env -u MOBI_API_URL -u MOBI_LISTEN_PORT -u MOBI_LISTEN_HOST -u MOBI_HOME -u MOBI_WEB_PORT \
  perl -e 'use POSIX qw(setsid); fork and exit; setsid; fork and exit; exec @ARGV or die' -- \
  bash .claude/skills/run-tests/scripts/e2e-bootstrap.sh &>/tmp/e2e-bootstrap-orphan.log &
```

收尾：`bash .claude/skills/run-tests/scripts/e2e-cleanup.sh`（孤儿 bash 仍在则先 kill 其 PID）。

**web dev 单独重启修 proxy（2026-11-03 实证）**：daemon 不动，杀 5175 的 bun 后孤儿化拉起，
显式覆盖而非依赖 profile：

```bash
perl -e 'use POSIX qw(setsid); fork and exit; setsid; fork and exit; delete $ENV{MOBI_API_URL}; exec @ARGV or die' -- \
  bash -c 'cd <repo>/packages/web && MOBI_API_URL=http://127.0.0.1:2224 bun run dev --profile e2e >> /tmp/e2e-web-restart.log 2>&1'
# 就绪判据：curl -X POST http://localhost:5175/api/auth -d '{"accessToken":"e2e-test-token-mobi"}' → 200
```

## 端口隔离

| 环境 | daemon | web |
|---|---|---|
| 默认 | 2222 | 5173 |
| dev | 2223 | 5174 |
| e2e | 2224 | 5175 |

default 与 e2e 端口隔离、互不冲突；冲突即环境异常。

**宿主 env 泄漏盖过 profile（2026-10-07 实踩；2026-10-12 扩至 bootstrap）**：在 mobi Web
会话里跑 E2E 组件，宿主导出的 MOBI_* 环境变量优先级高于 `--profile e2e`（profile 只填空位）。
两种症状：
- `smoke.sh`：`MOBI_LISTEN_PORT=2222` 把 daemon 拉去撞生产实例（`Is port 2222 in use?` 启动超时）
- `e2e-bootstrap.sh`：`MOBI_API_URL=http://127.0.0.1:12222`（宿主 web API）让 vite proxy 指向宿主
  daemon——web 一切 `/api/*` 404、登录卡死，**无端口报错，症状隐蔽**；看 `~/.mobi-e2e/logs/web.log`
  的 `[PROFILE] MOBI_API_URL` 是否为 `http://localhost:2224` 即可确诊。**注意 `VAR=` 空串赋值也是 set 不是 unset**（2026-10-19 实踩：
  `MOBI_API_URL= nohup ...` 让 profile 取到空串回退默认 2222）——清环境必须 `env -u VAR`

解法（凡在 mobi 宿主会话内起 e2e 组件，一律剥离后再跑）：
```bash
env -u MOBI_API_URL -u MOBI_LISTEN_PORT -u MOBI_LISTEN_HOST -u MOBI_HOME -u MOBI_WEB_PORT -u MOBI_PUBLIC_URL -u MOBI_PROXY_PORT \
  bash .claude/skills/run-tests/scripts/e2e-bootstrap.sh   # smoke.sh 同理
```

## 给用户起「亲眼看」用的观察环境（2026-12-06 实证）

用户要在自己的浏览器里看动效再裁决时：与长验收同款起法（禁自毁副本 + 孤儿化，副本在 `/tmp/mobi-e2e-view/`：`e2e-bootstrap.sh` 的 `cleanup()` 改成 `return 0`、`MOBI_ROOT` 改绝对路径，连同 `e2e-common.sh` 一起拷），实测跨多次工具调用存活。与验收不同的几点：

- **登录页不支持 URL 带 token**（`LoginPage` 没读 query）——把 token `e2e-test-token-mobi` 给用户手贴，按钮文案中文是「连接」。
- 全新浏览器里检查器默认收起，给用户的步骤是：会话页 → 头部「打开文件面板」→ 空态卡「终端」→ 键入命令。
- 素材放 `~/.mobi-e2e/e2e-material/<名>/repo`（homeDir 内、随清理一起删）：`POST /api/workspaces` 建工作区 → `POST /api/sessions/spawn`（带 `workspaceId`）。首启的空库里**没有**自带演示工作区（`workspaces: []`），要自己建。
- 交付前先按同一步骤在 headless 里走通（`view-smoke.mjs`），顺带把 vite 首次编译预热掉；用户看完后提醒清理（`e2e-cleanup.sh`，孤儿 bash 仍在则先按 PID 停）。

## 故障恢复

1. cleanup：`bash .claude/skills/run-tests/scripts/e2e-cleanup.sh`
2. 端口仍占：`kill $(lsof -ti :5175)` / `kill $(lsof -ti :2224)`
3. 重新 bootstrap

## 快速造测试数据（免真实对话）

不需要真实对话时，直接用 daemon Store 脚本往 e2e 库插数据（WAL 多进程共存，daemon 无需重启；
`getSessionsByNamespace` 每次调用都会从 DB 同步，新行即写即见）：

```ts
// /tmp/e2e-seed.ts（绝对路径导入 store）
import { Store } from '/Users/manerfan/workspace/github/modu/mobi/packages/daemon/src/store'
const store = new Store(process.env.HOME + '/.mobi-e2e/mobi.db')
const w = store.workspaces.createWorkspace({ namespace: 'default', name: 'X', folders: [{ path: '/tmp/x', primary: true }] })
store.sessions.getOrCreateSession('tag-a', { path: '/tmp/x', host: 'e2e', name: 'Session A' }, {}, 'default', undefined, w.id)
store.close()
```

`bun /tmp/e2e-seed.ts` 后浏览器刷新即见（machine 概念 2026-10-06 已彻底移除：工作区无 machineId、machines 表不存在，seed 不再需要机器在线）。

⚠️ **seed 工作区的 folder 路径必须在机器 homeDir 之内**（如 `~/workspace/demo`）——上传端点有
`validateHomeDirPath` 安全校验，home 外路径（如 `/tmp/x`）返回 403（2026-09-19 画板 E2E 实测，
根因是 seed 数据而非代码）；spawn 也会因 primary folder 不存在/越界失败（④门演练实测
`Primary folder does not exist: /tmp/x`）。session 内上传不受此限（走 session 通道）。

## 会话 CLI 代码新鲜度（2026-09-08）

daemon spawn 的会话 CLI 是 `bun packages/cli/src/index.ts` 源码直跑，但**进程启动即固化代码**——
改 CLI 源码后，已运行的 daemon / 会话 CLI 仍是旧代码。验证 CLI 侧行为变更（RPC handler、
边界校验等）前必须 cleanup + bootstrap 重启环境；否则表现为「修复无效」，极易误判为代码 bug。
判别手段：`ps -eo pid,ppid,command | grep "packages/cli/src/index.ts claude"` 看会话 CLI 启动时间。

**kill 会话 CLI = 会话被归档删除（2026-10-29 实踩）**：对会话 CLI 发 SIGTERM，daemon 视为
正常退出并把 sessions 行**归档删掉**——随后 `POST /messages` 404 `Session not found`，
DB `count(*)=0`，浏览器刷新会话消失。与 daemon 死亡不同（daemon 死时 CLI 断连，行保留，
发消息可复活）。验证 CLI 新代码需要新进程时：接受重建（重新 spawn + 造素材），
**不要指望 kill 后发消息复活**。kill 前先 `ps` 三条归属验证（禁全局 pkill）。

## daemon 单独重启（保留数据目录）

不 cleanup 整环境，只重启 daemon（触发 CLI socket 断连→重连，snapshot delta 场景实测 forceFull 重发）。
**改了 daemon / session 模块源码后验新逻辑走这条**——cleanup+bootstrap 会清空数据目录，项目/会话
全丢要重建；只重启 daemon 则数据目录保留，已有会话的 CLI 重连后依旧 active（2026-09-12 实测）。
（审查 RPC 曾在独立 runner 进程执行、需单独重启 runner——ticket-16 起 runner 并入 daemon，
重启 daemon 即可，原 runner 单独重启段已失效删除。）

⚠️ **前提：bootstrap 已退出（2026-10-09 实测）**。bootstrap 常驻（末尾 `wait`）期间 kill 它的
daemon 子进程 → `wait` 返回 → 脚本退出路径触发 trap 清理，**整个数据目录被 rm**（`~/.mobi-e2e/logs`
连同消失，重启后现起 daemon 会因日志重定向目录不存在直接退出 1）。bootstrap 还活着时没有
「只重启 daemon」——要么等/杀 bootstrap 后自管 daemon，要么接受清空走完整 bootstrap 重建素材。

**例外（2026-10-16 实证）：`kill -9` bootstrap 全家可保数据目录**——SIGKILL 不执行 trap，
数据目录原样保留；daemon/web 由各自的 PPID 看门狗自杀（ppid 消失即退出）。随后手动拉起
daemon **和 web dev**（bootstrap 死则看门狗带走全家，web 不重启浏览器 5175 就空转），
logs 目录尚在无需 mkdir，即可带着既有 workspace/会话/消息继续验证。适用于
「改 daemon 代码要重启但舍不得重建模型对话素材」的场景（viz 档 E2E 实战）。

1. 找 PID：`ps -eo pid,ppid,command | grep -E "profile e2e|2224" | grep -v grep`
   （e2e 两件套：daemon / `bun run dev`；生产 daemon 是 `~/.local/bin/mobi`，**禁碰**）
2. `kill -TERM <daemon pid>` → 轮询 `lsof -nP -iTCP:2224 -sTCP:LISTEN` 直到端口释放（实测 1s）
3. `run_in_background` 套 **setsid** 拉起同命令，日志 `>> logs/daemon.log` 追加：
   `perl -e 'use POSIX qw(setsid); setsid(); exec @ARGV' bash -c 'exec bun run <repo>/packages/cli/src/index.ts --profile e2e daemon start-sync --host 127.0.0.1 --port 2224 >>"$HOME/.mobi-e2e/logs/daemon.log" 2>&1'`
   ⚠️ **30 分钟硬上限（2026-10-29 两次实踩）**：run_in_background 到点 SIGTERM 连 setsid
   会话一起杀（exits.log 见 uptime≈1799s），**`timeout: 7200000` 参数实测不生效**——
   长验收要么在 30 分钟窗口内完成，要么接受中途重拉（daemon+web 各自任务到点即死，
   任务通知会报 killed；重拉后 web 登录 cookie 仍有效，daemon 数据目录保留）
4. 轮询 `/health` 就绪

§ 重启后的 daemon 父进程不是 bootstrap，`ready.flag` 也早就在——**别拿 ready.flag 判断**，直接 `curl /health`。
§ cleanup 仍能找到它（pattern 兜底按 `--profile e2e` 匹配），不用手工收尾。

**坑**：Bash 工具里 `nohup ... &` 拉起的进程在**工具调用结束时被沙箱 SIGTERM 回收**（exits.log 见 signal-term、uptime ~5s）——必须用 `run_in_background: true` 且**套 setsid**（与 bootstrap 同理，见下方坑表）。

## curl 直调 daemon API（不走浏览器）

`POST /api/auth` body 字段是 **`accessToken`**（不是 token）：`curl -c jar -d '{"accessToken":"e2e-test-token-mobi"}'` 换 httpOnly cookie，后续 `-b jar`。SSE 直接 `curl -N -b jar "http://localhost:2224/api/events?all=1[&snapshotDelta=1]"`（后者协商 delta，模拟新 web；缺省模拟老 web）。

API 造工作区/会话（2026-10-29 实测；库文件 `~/.mobi-e2e/mobi.db`）：

```bash
# 建工作区：body 是 {name, folders:[{path, primary:true}]}——不是 {path}，缺 primary 报 400
curl -b jar -X POST .../api/workspaces -d '{"name":"E2E Demo","folders":[{"path":"'$HOME'/workspace/demo","primary":true}]}'
# spawn 会话：directory 须在 homeDir 内；缺 workspaceId 会产 loose session（禁）
curl -b jar -X POST .../api/sessions/spawn -d '{"directory":"'$HOME'/workspace/demo","workspaceId":"<ws-id>","permissionMode":"default"}'
# 发消息
curl -b jar -X POST .../api/sessions/<sid>/messages -d '{"content":"..."}'
```

## 坑（误判）

- **web dev 先于 daemon state 就绪启动 → 登录 404（2026-10-11）** — web dev.ts 的 MOBI_API_URL 从 daemon.state.json 的 hostPort 派生，daemon 未就绪时 fallback 到默认 12222（生产宿主端口）→ e2e web 的 `POST /api/auth` 404。症状：登录页点 Connect 无反应，network 里 /api/auth 404。修法：等 daemon `/health` 就绪后杀掉 5175 的 bun，`env -u MOBI_LISTEN_PORT -u MOBI_API_URL bun run src/app/dev.ts --profile e2e` 重启 web dev（**路径是 `src/app/dev.ts`**，2026-10-29 实踩：`src/dev.ts` 已不存在报 Module not found；run_in_background 直跑即可，不必 setsid）。

- **bootstrap 依赖 shell PATH 里的 bun** — 脚本内部裸调 `bun`；Claude 会话的 shell 常无 `~/.bun/bin`，表现为「等待 Daemon 就绪超时 + 日志 `bun: command not found`」且静默失败。先 `export PATH="$HOME/.bun/bin:$PATH"` 再跑 bootstrap（2026-09-03）
- **bootstrap 被沙箱按进程组回收（2026-09-11）** — 工具调用结束时沙箱可能 SIGTERM 整个进程组：`nohup &` 内联跑和 `run_in_background` 跑都被回收过（脚本有 TERM trap → cleanup → exit 0，exits.log 见 signal-term，uptime 10-40s 不等；同形状调用存活与否不确定）。**稳定解法：`perl -e 'use POSIX qw(setsid); setsid(); exec @ARGV' bash …/e2e-bootstrap.sh`**——setsid 脱离进程组，组杀不可及；READY 后必须 `curl /health` 复核 daemon 真活
- **setsid 也必须配 run_in_background（2026-10-02 实证）** — daemon 单独重启时在普通 Bash 调用里 `perl setsid … &` 拉起，health 曾就绪、API 短暂可用，~1 分钟后仍被沙箱回收（页面报 Session not found → 接着连接拒绝）。**setsid + `run_in_background: true` 双保险缺一不可**；拉起后隔 20s 再 `curl /health` 复核一次才可信
- **直跑进程识别** — `ps -eo pid,ppid,command | grep start-sync`：e2e 组件 ppid 指向
  bootstrap 脚本；若 ppid 变 1 且环境应已清理，按 PID 精确 kill（禁全局 pkill）
- **bootstrap 不退出不是卡死** — 末尾 `wait` 常驻是设计（保持环境）；background 跑 + 轮询 `ready.flag`，ready 后直接用，**不等脚本退出 / stdout echo**（stdout 后台被缓冲看不到）
- **bootstrap 必须显式 `--host 127.0.0.1 --port ${DAEMON_PORT}`** — start-sync 直跑下参数直接生效；不带 --port 会落 profile env 兜底值，显式传作双保险
- **daemon 早期 banner 端口不可信** — banner 可能打默认 2222；以 bootstrap 输出的 `DAEMON_PORT`=2224 为准
- **default 共存时登录 REFUSED** — 确认 e2e web 进程 `MOBI_API_URL=2224`；若显 2222（fallback），vite proxy 会连错端口 → 登录 `ERR_CONNECTION_REFUSED`
- **旧 e2e 残留进程干扰** — cleanup 已有 doctor clean（识别 daemon/session/supervisor 等）+ 端口兜底 + `--profile e2e` pattern 兜底三道；仍异常手动按 PID kill
- **bootstrap 每次重启清空数据目录（2026-09-10）** — 脚本内 `rm -rf "${E2E_TMPDIR}"` 后重建：旧会话 / 项目 / 机器全丢（token 仍是 e2e-test-token-mobi），浏览器再开旧会话 URL 报 Session not found。重启环境后必须重建素材（建项目 → 建会话）；webApiToken/web 登录 cookie 也随 jwt-secret 重建失效，需重新 `/api/auth`
- **bun run 包装层 kill 后残留** — bootstrap 的 `bun run` 子进程 TERM 后可能不退出，需二段 `kill -9`（仍按精确 PID，先 grep `profile e2e|e2e-bootstrap`）
- **必须用脚本管环境** — 禁止手动 `nohup bun run dev` 或 `kill` + 手启；脚本已处理端口冲突 / profile / 进程管理
- **curl 直调生产 /api 需 JWT** — settings.json 的 webApiToken 不能直接当 Bearer 用；先 `POST /api/auth {token}` 换 cookie（`curl -c jar`）再带 jar 调用
