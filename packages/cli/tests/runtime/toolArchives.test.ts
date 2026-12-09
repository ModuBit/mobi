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

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { arch, platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import * as tar from 'tar';
import { areToolsUnpacked, unpackToolArchives } from '@/runtime/toolArchives';
import { unpackTools } from '../../scripts/unpack-tools';

type ArchiveName = 'difftastic' | 'ripgrep';

/** 归档按 `<工具>-<arch>-<platform>.tar.gz` 命名，独立于被测代码再算一遍作为对照 */
const platformDir = `${arch()}-${platform()}`;
const binaryNames = platform() === 'win32' ? ['difft.exe', 'rg.exe'] : ['difft', 'rg'];

/**
 * 造一份与 packages/cli/tools 同形的工具目录：archives/ 下放当前平台的两个小归档，
 * 归档里是冒充 difft / rg 的占位文件（解压逻辑只关心文件落盘与权限，不执行它们）。
 */
async function makeToolsDir(archives: readonly ArchiveName[] = ['difftastic', 'ripgrep']): Promise<string> {
    const root = mkdtempSync(join(tmpdir(), 'mobi-tool-archives-test-'));
    createdRoots.push(root);
    const toolsDir = join(root, 'tools');
    const staging = join(root, 'staging');
    mkdirSync(join(toolsDir, 'archives'), { recursive: true });
    mkdirSync(staging);
    const archiveFiles: ReadonlyArray<readonly [ArchiveName, string]> = [
        ['difftastic', binaryNames[0]!],
        ['ripgrep', binaryNames[1]!],
    ];
    for (const [tool, file] of archiveFiles) {
        if (!archives.includes(tool)) continue;
        writeFileSync(join(staging, file), `#!/bin/sh\necho ${tool}\n`);
        await tar.create({ gzip: true, file: join(toolsDir, 'archives', `${tool}-${platformDir}.tar.gz`), cwd: staging }, [file]);
    }
    rmSync(staging, { recursive: true, force: true });
    return toolsDir;
}

const createdRoots: string[] = [];

beforeAll(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
    for (const root of createdRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

afterAll(() => {
    vi.restoreAllMocks();
});

describe('unpackToolArchives（编译态与开发脚本共用的解压实现）', () => {
    it('返回时两个二进制已全部落盘并可执行', async () => {
        const toolsDir = await makeToolsDir();

        await unpackToolArchives(toolsDir);

        const unpacked = join(toolsDir, 'unpacked');
        expect(areToolsUnpacked(unpacked)).toBe(true);
        if (platform() !== 'win32') {
            for (const file of binaryNames) {
                expect(statSync(join(unpacked, file)).mode & 0o111, `${file} 缺执行位`).not.toBe(0);
            }
        }
    });

    it('先清空旧的 unpacked：上次中断留下的文件不会混进本次产物', async () => {
        const toolsDir = await makeToolsDir();
        const unpacked = join(toolsDir, 'unpacked');
        mkdirSync(unpacked);
        for (const file of binaryNames) writeFileSync(join(unpacked, file), 'stale');

        await unpackToolArchives(toolsDir);

        expect(readFileSync(join(unpacked, binaryNames[0]!), 'utf-8')).toContain('difftastic');
    });

    it.each<ArchiveName[]>([['difftastic'], ['ripgrep']])('缺归档 %s 时抛错（要不要跳过由调用方决定）', async (missing) => {
        const toolsDir = await makeToolsDir((['difftastic', 'ripgrep'] as const).filter(tool => tool !== missing));

        await expect(unpackToolArchives(toolsDir)).rejects.toThrow(`Archive not found:`);
        expect(areToolsUnpacked(join(toolsDir, 'unpacked'))).toBe(false);
    });

    it('归档损坏时抛错，且不留下「已解压」的假象', async () => {
        const toolsDir = await makeToolsDir();
        writeFileSync(join(toolsDir, 'archives', `ripgrep-${platformDir}.tar.gz`), 'not a gzip archive');

        await expect(unpackToolArchives(toolsDir)).rejects.toThrow();
        expect(areToolsUnpacked(join(toolsDir, 'unpacked'))).toBe(false);
    });
});

describe('scripts/unpack-tools（开发态解包入口）', () => {
    it('返回时两个二进制已全部落盘，平台标记与它们同时就位', async () => {
        const toolsDir = await makeToolsDir();
        const unpacked = join(toolsDir, 'unpacked');

        await unpackTools(toolsDir);

        expect(areToolsUnpacked(unpacked)).toBe(true);
        expect(readFileSync(join(unpacked, 'unpacked-platform'), 'utf-8').trim()).toBe(platformDir);
    });

    it.each([
        { where: '整个归档目录', missing: ['difftastic', 'ripgrep'] as ArchiveName[], removeDir: true },
        { where: '其中一个归档', missing: ['ripgrep'] as ArchiveName[], removeDir: false },
    ])('缺少「$where」时提示后跳过：不写平台标记，也不留下半解压状态', async ({ missing, removeDir }) => {
        const toolsDir = await makeToolsDir((['difftastic', 'ripgrep'] as const).filter(tool => !missing.includes(tool)));
        if (removeDir) rmSync(join(toolsDir, 'archives'), { recursive: true, force: true });

        await expect(unpackTools(toolsDir)).resolves.toBeUndefined();

        expect(console.warn).toHaveBeenCalled();
        expect(existsSync(join(toolsDir, 'unpacked', 'unpacked-platform'))).toBe(false);
        expect(areToolsUnpacked(join(toolsDir, 'unpacked'))).toBe(false);
    });

    it('两个二进制已在时不重复解压，也不补写平台标记', async () => {
        const toolsDir = await makeToolsDir();
        const unpacked = join(toolsDir, 'unpacked');
        mkdirSync(unpacked);
        for (const file of binaryNames) writeFileSync(join(unpacked, file), 'sentinel');

        await unpackTools(toolsDir);

        expect(readFileSync(join(unpacked, binaryNames[0]!), 'utf-8')).toBe('sentinel');
        expect(existsSync(join(unpacked, 'unpacked-platform'))).toBe(false);
    });
});
