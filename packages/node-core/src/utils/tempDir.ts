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
 * 临时目录原语（临时文件一律写进临时目录内，继承整目录清理，不提供裸文件形态）。
 *
 * 落点显式选 OS 自清位置而非 os.tmpdir()（2026-11-20 定因）：
 * - macOS：os.tmpdir() 指向 per-user /var/folders/…/T/，仅 dirhelper 重启时清；
 *   /tmp 才有 tmp_cleaner 每天 0 点清 3 天未动文件（残留文件先删、目录变空后删）
 * - Linux：os.tmpdir() 本就是 /tmp（systemd-tmpfiles 10 天清理，多为 tmpfs 重启即清）
 * - Windows：无 /tmp 约定，保持 os.tmpdir()（Storage Sense 兜底，本就不保证）
 *
 * 进程内正常路径由 dispose/withTempDir 收口清理；进程崩溃（SIGKILL）残留由上述
 * OS 定期回收兜底——pid 进前缀供残留归因，无需自建启动清扫。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** POSIX 落 /tmp（OS 定期清理覆盖内）；Windows 无此约定回落 os.tmpdir() */
const TMP_BASE = process.platform === 'win32' ? tmpdir() : '/tmp'

/** 临时目录句柄：path 使用、dispose 递归删除（幂等） */
export interface TempDirHandle {
    readonly path: string
    dispose: () => void
}

/**
 * 建临时目录（随机名 0700）：`mobi-<scope>-<pid>-XXXXXX`。
 * scope = 用途名（skills/mcp/plugin…），既做人读归因也预留分域排查。
 */
export function createTempDir(scope: string): TempDirHandle {
    const dir = mkdtempSync(join(TMP_BASE, `mobi-${scope}-${process.pid}-`))
    let disposed = false
    return {
        path: dir,
        dispose: () => {
            if (disposed) return
            disposed = true
            rmSync(dir, { recursive: true, force: true })
        },
    }
}

/**
 * 作用域型（首选）：fn 返回或抛错都清理，调用方零清理代码——
 * 只有进程崩溃才可能残留（由 OS 定期回收兜底）。
 * 生命周期需要跨作用域（如句柄随安装流程走）时才用 createTempDir。
 */
export async function withTempDir<T>(scope: string, fn: (dir: string) => Promise<T>): Promise<T> {
    const handle = createTempDir(scope)
    try {
        return await fn(handle.path)
    } finally {
        handle.dispose()
    }
}
