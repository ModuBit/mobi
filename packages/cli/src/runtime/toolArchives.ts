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

import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { arch, platform } from 'node:os';
import { join } from 'node:path';
import * as tar from 'tar';

/** 当前平台的工具目录名（如 arm64-darwin）；没有预编译产物的平台直接抛错。 */
export function getPlatformDir(): string {
    const platformName = platform();
    const archName = arch();

    if (platformName === 'darwin') {
        if (archName === 'arm64') return 'arm64-darwin';
        if (archName === 'x64') return 'x64-darwin';
    } else if (platformName === 'linux') {
        if (archName === 'arm64') return 'arm64-linux';
        if (archName === 'x64') return 'x64-linux';
    } else if (platformName === 'win32') {
        if (archName === 'x64') return 'x64-win32';
    }

    throw new Error(`Unsupported platform: ${archName}-${platformName}`);
}

/** 当前平台的 ripgrep、difftastic 归档路径（`<toolsDir>/archives` 下）。 */
export function toolArchivePaths(toolsDir: string): string[] {
    const platformDir = getPlatformDir();
    return [
        join(toolsDir, 'archives', `difftastic-${platformDir}.tar.gz`),
        join(toolsDir, 'archives', `ripgrep-${platformDir}.tar.gz`),
    ];
}

/** 两个二进制是否都已解压到位；任一缺失即视为未解压。 */
export function areToolsUnpacked(unpackedPath: string): boolean {
    if (!existsSync(unpackedPath)) {
        return false;
    }

    const isWin = platform() === 'win32';
    const expectedFiles = [
        join(unpackedPath, isWin ? 'difft.exe' : 'difft'),
        join(unpackedPath, isWin ? 'rg.exe' : 'rg'),
    ];

    return expectedFiles.every(file => existsSync(file));
}

/**
 * 把 `<toolsDir>/archives` 下的 ripgrep、difftastic 解压到 `<toolsDir>/unpacked`，
 * 并给解出的可执行文件加执行权限。
 *
 * 编译态（ensureRuntimeAssets）与开发脚本（scripts/unpack-tools.ts）共用这一份实现。tar 8 的
 * extract 是异步的：后续的执行权限、平台标记和「解包成功」提示都必须等它完成。两处各写一份时，
 * 升级依赖漏改一处就会在文件落盘前写出标记并报告成功（2026-12-09 实锤）。
 *
 * 归档缺失或损坏直接抛错；要不要因此跳过整个步骤由调用方决定。
 */
export async function unpackToolArchives(toolsDir: string): Promise<void> {
    const unpackedPath = join(toolsDir, 'unpacked');

    // 先清空再解压：上次中断留下的半成品不能留下来，也不能让「已解压」探针误判
    rmSync(unpackedPath, { recursive: true, force: true });
    mkdirSync(unpackedPath, { recursive: true });

    for (const archivePath of toolArchivePaths(toolsDir)) {
        if (!existsSync(archivePath)) {
            throw new Error(`Archive not found: ${archivePath}`);
        }
        await tar.extract({
            file: archivePath,
            cwd: unpackedPath,
            preserveOwner: false,
        });
    }

    // Windows 靠扩展名识别可执行文件；.node 是被 rg / difft 加载的原生模块，不需要执行位
    if (platform() === 'win32') return;
    for (const file of readdirSync(unpackedPath)) {
        if (file.endsWith('.node')) {
            continue;
        }
        const filePath = join(unpackedPath, file);
        if (statSync(filePath).isFile()) {
            chmodSync(filePath, 0o755);
        }
    }
}
