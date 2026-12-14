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

import { accessSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Workspace } from '@mobi/shared'

export class PrimaryWorkspaceDirectoryUnavailableError extends Error {
    constructor(path: string) {
        super(`Primary folder does not exist: ${path}`)
    }
}

/** 使用宿主 cwd 解析工作区目录。主目录不在 cwd 时（如 worktree）仍要校验并附加。 */
export function resolveWorkspaceAdditionalDirectories(
    folders: Readonly<Workspace['folders']>,
    workingDirectory: string,
    onMissingAdditionalDirectory: (path: string) => void,
): string[] {
    const cwd = resolve(workingDirectory)
    const dirs: string[] = []
    for (const folder of folders) {
        const candidate = resolve(cwd, folder.path)
        if (candidate === cwd) continue
        try {
            accessSync(candidate)
        } catch {
            if (folder.primary) throw new PrimaryWorkspaceDirectoryUnavailableError(folder.path)
            onMissingAdditionalDirectory(folder.path)
            continue
        }
        dirs.push(folder.path)
    }
    return dirs
}
