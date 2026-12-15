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

import type { SpawnRequest } from './executorHost'

/**
 * 构造 executor spawn 会话子进程（默认 claude 命令）的 CLI 参数。
 * 从 run.ts 抽出为纯函数，便于单元测试。
 */
export function buildClaudeSpawnArgs(options: SpawnRequest): string[] {
    // Mobi 当前仅支持 Claude
    const args = ['claude']
    if (options.resumeSessionId) {
        args.push('--resume', options.resumeSessionId)
    }
    // local 模式已退场（tui-fork 票 06）：会话恒由 daemon/Web 经进程内 SDK 驱动
    args.push('--started-by', 'daemon')
    // 严格恢复在 socket 附着时读取配置，旧 --model/--effort 等不能再透传到原生启动层。
    if (!options.bindExistingSession) {
        if (options.model) {
            args.push('--model', options.model)
        }
        if (options.effort !== undefined) {
            args.push('--effort', options.effort)
        }
        if (options.fastMode !== undefined) {
            // mobi 自有 flag：经 Session opts 注入，不透传原生命令行。
            args.push('--fast-mode', options.fastMode ? 'true' : 'false')
        }
        if (options.outputStyle !== undefined) {
            args.push('--output-style', options.outputStyle)
        }
        if (options.permissionMode) {
            args.push('--permission-mode', options.permissionMode)
        }
    }
    if (options.workspaceId) {
        args.push('--workspace', options.workspaceId)
    }
    return args
}
