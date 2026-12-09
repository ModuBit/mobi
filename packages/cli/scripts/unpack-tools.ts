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
 * 开发模式下解压平台特定的工具二进制文件（ripgrep、difftastic）。
 * 解压本身与编译态共用 src/runtime/toolArchives 的同一份实现；
 * 编译模式由 ensureRuntimeAssets() 自动处理。
 *
 * 用法: bun run scripts/unpack-tools.ts
 */

import { existsSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { UNPACKED_PLATFORM_MARKER } from '@mobi/node-core/utils/resolveBinaryPath';
import { areToolsUnpacked, getPlatformDir, toolArchivePaths, unpackToolArchives } from '../src/runtime/toolArchives';

const toolsDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'tools');

/**
 * 把当前平台的工具解压到 `<dir>/unpacked`，全部落盘后才写平台标记。
 * 预编译归档不一定随源码分发：归档不在时提示并跳过，运行时回退到系统 PATH 上的同名工具。
 */
export async function unpackTools(dir: string = toolsDir): Promise<void> {
    const unpackedPath = join(dir, 'unpacked');
    const platformDir = getPlatformDir();

    if (areToolsUnpacked(unpackedPath)) {
        console.log('Tools already unpacked for', platformDir);
        return;
    }

    console.log(`Unpacking tools for ${platformDir}...`);

    const archives = toolArchivePaths(dir);
    if (!existsSync(join(dir, 'archives'))) {
        console.warn(`Archives directory not found: ${join(dir, 'archives')}, skipping tools unpack`);
        return;
    }
    for (const archivePath of archives) {
        if (!existsSync(archivePath)) {
            console.warn(`Archive not found: ${archivePath}, skipping tools unpack`);
            return;
        }
    }

    await unpackToolArchives(dir);

    // 写入平台标记文件，标识已解压的二进制匹配当前平台
    writeFileSync(join(unpackedPath, UNPACKED_PLATFORM_MARKER), `${platformDir}\n`, 'utf-8');

    console.log(`Tools unpacked successfully to ${unpackedPath}`);
}

// ---- 入口（测试 import 本模块时不执行） ----
if (import.meta.main) {
    unpackTools().catch((error: unknown) => {
        // 解压失败要让 postinstall 失败，不能在没解出工具的情况下静默通过
        console.error('Failed to unpack tools:', error);
        process.exitCode = 1;
    });
}
