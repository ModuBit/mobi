/*
 * Copyright Maner·Fan
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * 会话执行器（executor）生命周期核心（ticket-16 拆分；无独立进程入口）。
 *
 * `startExecutor` 只负责「起一个执行器」：锁、control server、定时自检，返回
 * `ExecutorHandle`。运行时事实（controlPort / spawn 结果 / 关停状态）经注入的
 * {@link ExecutorCoreDeps.updateExecutorState} 直写同进程 server。**不含任何
 * 进程级职责**——exit logger、信号处理、崩溃检测由调用方承担（daemonEntry 同进程编排）。
 */

import fs from 'fs/promises';
import { mkdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

import { ExecutorState, Metadata } from '@mobi/node-core/api/types';
import type { SessionPrewarmCommand, SpawnSessionResult } from '@mobi/shared/hostProtocol';
import { encodeOtelHeaders } from '@mobi/shared';
import type { SpawnRequest } from './executorHost';
import { logger } from '@mobi/node-core/logger';
import { spawnMobiCli } from '@mobi/node-core/utils/spawnMobiCli';
import { acquireDaemonLock, releaseDaemonLock } from '@mobi/node-core/persistence';
import { getConfiguration } from '../configuration';
import { readSettings } from '../config/settings';
import { resolveSessionMemory, syncMemoryManagedConfig, resolveMemoryRule, neutralizedMemoryEnv } from '../config/memorySettings';
import { resolveGitProjectName } from '../config/gitProject';
import { DEFAULT_LISTEN_PORT, hostChannelUrl, resolveHostPort } from '@mobi/node-core/hostChannel';
import type { FileHandle } from 'node:fs/promises';
import { isProcessAlive, killProcess, killProcessByChildProcess } from '@mobi/node-core/utils/process';
import { startExecutorControlServer } from './controlServer';
import { createWorktree } from './worktree';
import { removeWorktreeIfClean } from '../worktree/cleanup';
import { SessionTrackingTable } from './sessionTrackingTable';
import { SessionGovernor } from './sessionGovernor';
import { spawnSession as runSpawnSession, type SpawnOutcome, type SpawnSessionDeps } from './spawnSession';
import type { SessionTrackingSignal } from './sessionTracking';
import { ShutdownLatch } from './shutdownLatch';
import { SessionPrewarmPool } from './sessionPrewarmPool';
import { spawnSessionPrewarm } from './spawnSessionPrewarm';
import { DEFAULT_NAMESPACE } from '../utils/accessToken';
import { daemonLogger } from '../logger';

export interface SessionPrewarmClaim {
    isEligible(): boolean
    claim(command: SessionPrewarmCommand): Promise<void>
    handoff(sessionId: string): void
    release(): void
}

/** 关停来源（三类，server 侧 executorState.shutdownSource 透传） */
export type ExecutorShutdownSource = 'mobi-cli' | 'os-signal' | 'exception';

/**
 * server → executor 核心的会话执行桥（ticket-18）：spawn/stop 直调 + 追踪表补登。
 * spawn 契约与 controlServer /spawn-session 曾完全同源（同一份 spawnSession
 * 闭包）；该端点已随 machine 通道删除（ticket-20），spawn 唯一入口是本桥。
 */
export interface ExecutorBridge {
    spawnSession: (options: SpawnRequest) => Promise<SpawnSessionResult>
    stopSession: (sessionId: string) => boolean
    /** 按会话行撤销未附着的启动；在线宿主仍须走休眠 RPC。 */
    revokeSessionStartup?: (sessionId: string) => void
    /** 追踪补登/刷新（Q8）：决策单源见 sessionTracking.applySessionTrackingSignal */
    registerSessionTracking: (signal: SessionTrackingSignal) => void
    takeSessionPrewarm?: (options: SpawnRequest) => Promise<SessionPrewarmClaim | null>
    /** 用户级 Plugin／MCP 定义变更成功后调用；同步撤销旧批次资格。 */
    clearSessionPrewarm?: () => void
}

/** executor 句柄：stop 只做组件级清理，不碰进程（不 process.exit、不挂信号） */
export interface ExecutorHandle {
    /** control server 端口（daemon.state.json 的 controlPort 记录用） */
    httpPort: number
    /**
     * 会话执行桥（ticket-18）：server 侧 LocalExecutor 直调本核心的
     * spawn/stop/追踪表，绕过 socket loopback。daemon 编排在 executor 就绪后
     * 经 ServerHandle.setExecutorBridge 注入。
     */
    bridge: ExecutorBridge
    /**
     * 预算闸（票 2.1）：会话进程数上限治理。spawn 编排经 bridge 自动过闸；
     * 逐出/内存分级（票 2.2）在 server 侧消费本句柄
     */
    governor: SessionGovernor
    /**
     * 优雅关停（幂等）。清理顺序沿用原 cleanupAndShutdown：停心跳 → 上报
     * shutting-down → 停 control server → 清 state → 释放锁。
     * **不杀 detached 会话子进程**（现状语义：executor 停止时会话存活）。
     */
    stop(source: ExecutorShutdownSource, errorMessage?: string): Promise<void>
    /**
     * 内部关停请求（control server 的 shutdown 指令 / 心跳自杀检查）完成时
     * resolve——薄壳据此退出进程。外部 stop() 触发的关停同样兑现此 promise。
     */
    exited: Promise<{ source: ExecutorShutdownSource; errorMessage?: string }>
}

/**
 * daemon 编排注入的 server 侧能力（ticket-20）：machine 通道删除后，executor 运行时
 * 事实直写同进程 server。
 */
export interface ExecutorCoreDeps {
    /** 本机 runnerState 直写（spawn 结果上报 / httpPort / 关停状态） */
    updateExecutorState: (handler: (state: ExecutorState | null) => ExecutorState) => void
    onTrustedHostSpawn?: SpawnSessionDeps['onTrustedHostSpawn']
}

/** 锁已被占用：另一 executor 实例在跑（daemonEntry 据此停服退出，非错误） */
export class ExecutorLockHeldError extends Error {
    constructor() {
        super('Executor lock file already held, another executor is running');
        this.name = 'ExecutorLockHeldError';
    }
}

/**
 * 会话子进程的宿主端口求值：daemon 进程内（startExecutor 经 daemonEntry 编排）用
 * daemon 配置（server 已初始化，含派生后的 hostPort）；直跑形态（配置未初始化）
 * 回退单源默认派生（@mobi/node-core/hostChannel）
 */
function resolveSpawnHostPort(): number {
    try {
        return getConfiguration().hostPort
    } catch {
        return resolveHostPort(DEFAULT_LISTEN_PORT)
    }
}

/**
 * 会话级记忆 env 求值（agent-memory 票 02；三档隔离票 05 加 workspaceId）：
 * 每次 spawn 现读设置文件——设置变更自然落到下一个新会话（「下会话生效」语义，无 watcher）。
 * **先裁决后副作用**：resolveSessionMemory 是纯内存判定（off/非法/排除零额外 I/O），
 * active 才付重活——解析隔离规则（路径规则 > workspace 规则 > 默认 normal）、
 * git 探测、同步 per-scope 管理配置文件（幂等——tag/bank 是 scope 级展开值，
 * hook 侧占位符不展开）；降级仅记诊断日志，不阻断 spawn（非法配置 fail-open 到无记忆）。
 */
function makeResolveMemoryEnv(): (workspaceDirectory: string, workspaceId: string | undefined) => Promise<Record<string, string>> {
    return async (workspaceDirectory, workspaceId) => {
        try {
            const config = getConfiguration();
            const memory = (await readSettings(config.settingsFile))?.memory;
            // 裁决先行（config 路径占位——active 分支内才生成并覆盖）
            const resolution = resolveSessionMemory(memory, workspaceDirectory, '');
            if (!memory || !resolution.active) {
                if ('reason' in resolution && resolution.reason !== 'off') {
                    logger.debug(`[EXECUTOR] Memory plugin not mounted (${resolution.reason}) for ${workspaceDirectory}`);
                }
                // 降级也回传 resolution.env（全键置空的中和值）：spawn 以 ...process.env 为底，
                // 返回 {} 挡不住宿主/shell 同名值经继承串入会话子进程（2026-10-28 E2E 实踩）
                return resolution.env;
            }
            const rule = resolveMemoryRule(memory.rules, workspaceDirectory, workspaceId);
            const gitProject = await resolveGitProjectName(workspaceDirectory);
            return {
                ...resolution.env,
                HINDSIGHT_CONFIG: await syncMemoryManagedConfig(config.dataDir, memory, gitProject, rule),
            };
        } catch (error) {
            // 设置读取失败等异常：记忆是增强能力，任何故障都不得阻断会话 spawn；
            // 同样回传中和 env（off 裁决不依赖设置内容），防继承值串入
            logger.debug('[EXECUTOR] Memory resolution failed; session continues without memory', error);
            return neutralizedMemoryEnv();
        }
    };
}

/**
 * 会话遥测 env 求值（OpenTelemetry 设置票）：每次 spawn 现读设置文件（「下个新会话
 * 生效」语义，与 makeResolveMemoryEnv 同款）。裁决先行：enabled 关 / endpoint 未配 /
 * 任何故障都返回空对象（零注入，不阻断 spawn）。v1 traces-only：beta 开关 + otlp
 * exporter + 固定 http/protobuf 协议；认证头经 encodeOtelHeaders 单源编码。
 */
export function makeResolveTelemetryEnv(): () => Promise<Record<string, string>> {
  return async () => {
    try {
      const config = getConfiguration();
      const telemetry = (await readSettings(config.settingsFile))?.telemetry;
      if (!telemetry?.enabled || !telemetry.endpoint?.trim()) {
        return {};
      }
      const otelHeaders = encodeOtelHeaders(telemetry.headers);
      const env: Record<string, string> = {
        CLAUDE_CODE_ENABLE_TELEMETRY: '1',
        // traces 是 beta 信号，必需这把钥匙；metrics 不导出
        CLAUDE_CODE_ENHANCED_TELEMETRY_BETA: '1',
        OTEL_TRACES_EXPORTER: 'otlp',
        OTEL_EXPORTER_OTLP_PROTOCOL: 'http/protobuf',
        OTEL_EXPORTER_OTLP_ENDPOINT: telemetry.endpoint.trim(),
      };
      // 档②隐含档①（raw API 请求体已含 prompt/回复/工具内容，事件面照样开门保 Langfuse 聚合）
      const withContent = telemetry.includeContent || telemetry.includeRawApiBodies;
      if (withContent) {
        // 内容走 logs 信号：四门全开（用户消息/助手回复/工具出入参/工具输出）
        env.OTEL_LOGS_EXPORTER = 'otlp';
        env.OTEL_LOG_USER_PROMPTS = '1';
        env.OTEL_LOG_ASSISTANT_RESPONSES = '1';
        env.OTEL_LOG_TOOL_DETAILS = '1';
        env.OTEL_LOG_TOOL_CONTENT = '1';
      }
      if (telemetry.includeRawApiBodies) {
        // 档②：完整 Messages API 请求/响应 JSON（含 system prompt 与全部对话历史，60KB 截断）
        env.OTEL_LOG_RAW_API_BODIES = '1';
      }
      if (telemetry.includeMetrics) {
        // 指标：token/cost/会话/工具决策计数器（纯数字无内容）
        env.OTEL_METRICS_EXPORTER = 'otlp';
      }
      if (otelHeaders) env.OTEL_EXPORTER_OTLP_HEADERS = otelHeaders;
      return env;
    } catch (error) {
      logger.debug('[EXECUTOR] Telemetry resolution failed; session continues without telemetry', error);
      return {};
    }
  };
}

export async function startExecutor(deps?: ExecutorCoreDeps): Promise<ExecutorHandle> {
  // Acquire exclusive lock (proves the executor is running)
  const daemonLockHandle: FileHandle | null = await acquireDaemonLock(5, 200);
  if (!daemonLockHandle) {
    throw new ExecutorLockHeldError();
  }

  // 追踪表（架构评审候选⑧票①）：会话行与 spawn 等待端的单一持有者
  const trackingTable = new SessionTrackingTable();
  // controlServer 起来后才接线（见下方赋值处），类型单源 spawnSession.ts
  let reportSpawnOutcomeToHub: ((outcome: SpawnOutcome) => void) | null = null;
  const getCurrentChildren = () => trackingTable.all();

  // 预算闸（票 2.1）：active 数经追踪表现读（进程退出/自检自愈，Governor 不缓存）；
  // cap 覆盖启动时读 settings（sessionGovernor.maxActive），getter 现读 = 未来
  // settings 通用 watcher 接上即热调。直跑形态（配置未初始化）回退公式默认值
  const config = (() => { try { return getConfiguration() } catch { return null } })();
  const settings = config ? await readSettings(config.settingsFile) : null;
  const governorCapOverride = settings?.sessionGovernor?.maxActive;
  const sessionGovernor = new SessionGovernor({
    getActiveCount: () => trackingTable.all().length,
    getCapOverride: () => governorCapOverride,
  });
  const configuredCapacity = settings?.sessionPrewarm?.capacity;
  const capacity = typeof configuredCapacity === 'number' && Number.isSafeInteger(configuredCapacity) && configuredCapacity >= 0
    ? Math.min(configuredCapacity, 16) : 1;
  const prewarmPool = new SessionPrewarmPool({
    capacity: config ? capacity : 0,
    start: () => {
      if (!config || sessionGovernor.memoryLevel === 'critical') return null;
      // 待命占用活进程预算，但不逐出正式会话；移交时由追踪表接管额度。
      const slot = sessionGovernor.acquireSlot('warm');
      if (!slot.granted) return null;
      try {
        const cwd = join(config.dataDir, 'session-prewarm');
        mkdirSync(cwd, { recursive: true, mode: 0o700 });
        const handle = spawnSessionPrewarm(cwd, {
          ...process.env,
          ...neutralizedMemoryEnv(),
          CLAUDE_CODE_ENTRYPOINT: 'claude-desktop-3p',
          MOBI_API_URL: hostChannelUrl(config.hostPort),
          MOBI_HOME: config.dataDir,
          MOBI_INVOKED_CWD: undefined,
          CLI_API_TOKEN: config.cliApiToken,
        });
        void handle.exited.then(slot.release);
        void handle.ready.catch(() => daemonLogger.warn('[PREWARM] Standby host did not become ready'));
        return {
          ...handle,
          resource: { ...handle.resource, releaseSlot: slot.release },
        };
      } catch {
        slot.release();
        daemonLogger.warn('[PREWARM] Unable to start standby host');
        return null;
      }
    },
  });
  const takeSessionPrewarm = async (options: SpawnRequest): Promise<SessionPrewarmClaim | null> => {
    if (!config || !prewarmPool.hasReady() || options.namespace !== DEFAULT_NAMESPACE
        || options.sessionType === 'worktree' || options.token || !isAbsolute(options.directory)) return null;
    // 这些模式需要 cold 注入启动期环境。不是逐项匹配，也不会因此淘汰待命批次。
    const current = await readSettings(config.settingsFile);
    if (!current || current.telemetry?.enabled || resolveSessionMemory(current.memory, options.directory, '').active) return null;
    const dir = await fs.stat(options.directory).catch(() => null);
    if (!dir?.isDirectory()) return null;
    const lease = prewarmPool.take();
    if (!lease) return null;
    return {
      isEligible: lease.isEligible,
      release: lease.release,
      claim: lease.resource.claim,
      handoff: (sessionId) => {
        if (!lease.commit()) return;
        const { child, releaseSlot } = lease.resource;
        const pid = child.pid;
        if (pid) {
          deps?.onTrustedHostSpawn?.(child);
          trackingTable.registerDaemon({ startedBy: 'daemon', pid, childProcess: child,
            registeredAt: Date.now(), MobiSessionId: sessionId });
          child.once('exit', () => trackingTable.remove(pid));
          daemonLogger.info(`[PREWARM] Session handed off (session=${sessionId}, pid=${pid})`);
        }
        releaseSlot();
        reportSpawnOutcomeToHub?.({ type: 'success' });
      },
    };
  };

  // Handle webhook from MOBI session reporting itself
  const onMobiSessionWebhook = (sessionId: string, sessionMetadata: Metadata) => {
    trackingTable.applyWebhook(sessionId, sessionMetadata);
  };

  // 会话 spawn 编排（架构评审候选⑧票②）：主体提升为模块级 spawnSession
  // （executor/spawnSession.ts，依赖注入可假件驱动）；reportOutcome 闭包引用后置
  // 装配的 reportSpawnOutcomeToHub（controlServer 起来前可空）
  const spawnDeps: SpawnSessionDeps = {
    trackingTable,
    governor: sessionGovernor,
    hostPort: resolveSpawnHostPort(),
    resolveMemoryEnv: makeResolveMemoryEnv(),
    resolveTelemetryEnv: makeResolveTelemetryEnv(),
    onTrustedHostSpawn: deps?.onTrustedHostSpawn,
    reportOutcome: (outcome: SpawnOutcome) => { reportSpawnOutcomeToHub?.(outcome); },
    fs,
    spawn: spawnMobiCli,
    createWorktree,
    disposeWorktree: removeWorktreeIfClean,
    isProcessAlive,
  };
  // 让位只用于走到冷启动的新建请求。Governor 在 spawn 查重后实际申请额度时同步转交，
  // 池仍等旧进程退出才补位；之后任何补位仍要走 warm 预算闸。
  const coldCreationDeps: SpawnSessionDeps = {
    ...spawnDeps,
    governor: {
      acquireSlot: (reason) => sessionGovernor.acquireSlot(reason,
        () => prewarmPool.yieldUnclaimed(resource => resource.releaseSlot())),
    },
  };
  const spawnSession = (options: SpawnRequest) =>
    runSpawnSession(options, options.sessionId || options.resumeSessionId ? spawnDeps : coldCreationDeps);
  // Stop a session by sessionId or PID fallback
  const stopSession = (sessionId: string): boolean => {
    logger.debug(`[EXECUTOR] Attempting to stop session ${sessionId}`);

    // Try to find by sessionId first
    for (const session of trackingTable.all()) {
      const pid = session.pid;
      if (session.MobiSessionId === sessionId ||
        (sessionId.startsWith('PID-') && pid === parseInt(sessionId.replace('PID-', '')))) {

        if (session.startedBy === 'daemon' && session.childProcess) {
          try {
            void killProcessByChildProcess(session.childProcess);
            logger.debug(`[EXECUTOR] Requested termination for executor-spawned session ${sessionId}`);
          } catch (error) {
            logger.debug(`[EXECUTOR] Failed to kill session ${sessionId}:`, error);
          }
        } else {
          // For externally started sessions, try to kill by PID
          try {
            void killProcess(pid);
            logger.debug(`[EXECUTOR] Requested termination for external session PID ${pid}`);
          } catch (error) {
            logger.debug(`[EXECUTOR] Failed to kill external session PID ${pid}`, error);
          }
        }

        trackingTable.remove(pid);
        logger.debug(`[EXECUTOR] Removed session ${sessionId} from tracking`);
        return true;
      }
    }

    logger.debug(`[EXECUTOR] Session ${sessionId} not found`);
    return false;
  };

  // 关停闩（架构评审候选⑧票①）：关停请求一次性汇聚（内部 control 指令与外部
  // handle.stop 同一份清理）；清理体经函数声明提升引用后置装配（controlServer/interval）
  const shutdownLatch = new ShutdownLatch<ExecutorShutdownSource>((source, errorMessage) => doCleanup(source, errorMessage));

  // Start control server
  const { port: controlPort, stop: stopControlServer } = await startExecutorControlServer({
    getChildren: getCurrentChildren,
    stopSession,
    requestShutdown: () => shutdownLatch.shutdown('mobi-cli'),
    onMobiSessionWebhook
  });

  // machine 通道删除后（ticket-20）executor 与 server 同进程；
  // 这里只补 control server 端口等运行时事实（server 装配时未知）
  deps?.updateExecutorState((state: ExecutorState | null) => ({
    ...(state ?? { status: 'running' }),
    status: 'running',
    pid: process.pid,
    httpPort: controlPort,
    startedAt: state?.startedAt ?? Date.now(),
  }));
  logger.debug('[EXECUTOR] Executor state reported (in-process direct write)');

  reportSpawnOutcomeToHub = (outcome) => {
    void deps?.updateExecutorState((state: ExecutorState | null) => {
      const baseState: ExecutorState = state
        ? { ...state }
        : { status: 'running' };

      if (typeof baseState.pid !== 'number') {
        baseState.pid = process.pid;
      }
      if (typeof baseState.httpPort !== 'number') {
        baseState.httpPort = controlPort;
      }
      if (typeof baseState.startedAt !== 'number') {
        baseState.startedAt = Date.now();
      }

      if (outcome.type === 'success') {
        return {
          ...baseState,
          lastSpawnError: null
        };
      }

      return {
        ...baseState,
        lastSpawnError: {
          message: outcome.details.message,
          pid: outcome.details.pid,
          exitCode: outcome.details.exitCode ?? null,
          signal: outcome.details.signal ?? null,
          at: Date.now()
        }
      };
    });
  };

  // 定时自检（间隔沿用 MOBI_RUNNER_HEARTBEAT_INTERVAL）：
  // 清理已死会话的追踪行（决策单源在 sessionTracking.pruneDeadTrackedSessions）。
  // 旧职责退役（ticket-22）：二进制 mtime 自重启删除（与 supervisor restart 重叠，
  // 升级路径由 upgrader/processRestarter 走 service restart 替换整个 daemon）；
  // 历史 runner.state.json 心跳停写（daemon.state.json 由 daemonEntry 维护，读取方已迁移）
  const heartbeatIntervalMs = parseInt(process.env.MOBI_RUNNER_HEARTBEAT_INTERVAL || '60000');
  const pruneStaleSessionsInterval = setInterval(() => {
    for (const pid of trackingTable.pruneDead()) {
      logger.debug(`[EXECUTOR] Removing stale session with PID ${pid} (process no longer exists)`);
    }
  }, heartbeatIntervalMs);

  // 优雅清理（幂等，由 ShutdownLatch 保证只跑一次）：清理顺序与原 cleanupAndShutdown 一致，
  // 只是不再 process.exit。必须是函数声明（提升）：ShutdownLatch 构造时即引用，
  // 而 stopControlServer / interval 在其后装配
  async function doCleanup(source: ExecutorShutdownSource, errorMessage?: string) {
    logger.debug(`[EXECUTOR] Starting proper cleanup (source: ${source}, errorMessage: ${errorMessage})...`);

    prewarmPool.stop();
    // Clear prune interval
    clearInterval(pruneStaleSessionsInterval);
    logger.debug('[EXECUTOR] Prune interval cleared');

    // Update executor state before shutting down（同步直写，无需等待发送窗口）
    deps?.updateExecutorState((state: ExecutorState | null) => ({
      ...state,
      status: 'shutting-down',
      shutdownRequestedAt: Date.now(),
      shutdownSource: source
    }));

    await stopControlServer();
    // 持锁必非空（获取失败在 startExecutor 顶部已 throw）；函数声明提升不继承
    // const 的控制流收窄，需显式收窄
    await releaseDaemonLock(daemonLockHandle as FileHandle);

    logger.debug('[EXECUTOR] Cleanup completed');
  }

  // server 直调桥（ticket-18）：spawn/stop 复用本闭包内实现；追踪补登单源在 sessionTracking
  const bridge: ExecutorBridge = {
    spawnSession,
    stopSession,
    revokeSessionStartup: (sessionId) => {
      for (const { childProcess } of trackingTable.revokeSessionStartup(sessionId)) {
        if (childProcess) void killProcessByChildProcess(childProcess);
      }
    },
    takeSessionPrewarm,
    clearSessionPrewarm: () => prewarmPool.clear(),
    registerSessionTracking: (signal) => {
      trackingTable.applySignal(signal);
    },
  };

  const handle: ExecutorHandle = {
    httpPort: controlPort,
    bridge,
    /** 预算闸暴露（票 2.2 逐出/内存分级经 server 侧消费；票 2.1 仅诊断可读） */
    governor: sessionGovernor,
    stop: (source, errorMessage) => shutdownLatch.shutdown(source, errorMessage),
    exited: shutdownLatch.exited,
  };

  prewarmPool.start();
  logger.debug('[EXECUTOR] Executor started successfully, waiting for shutdown request');

  return handle;
}
