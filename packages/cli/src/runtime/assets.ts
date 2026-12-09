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

import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import packageJson from '../../package.json';
import type { EmbeddedAsset } from '#embedded-assets';
import { isBunCompiled, runtimePath } from '@mobi/node-core/projectPath';
import { BUNDLED_PLUGIN_MANIFEST_FILES, PLUGIN_ASSET_PREFIX, bundledPluginProbeRelPaths } from '@mobi/node-core/runtime/bundledPlugins';
import { UNPACKED_PLATFORM_MARKER } from '@mobi/node-core/utils/resolveBinaryPath';
import { areToolsUnpacked, getPlatformDir, unpackToolArchives } from './toolArchives';

const RUNTIME_MARKER = '.runtime-version';

function ensureDirectory(path: string): void {
    mkdirSync(path, { recursive: true });
}

const bunRuntime = (globalThis as typeof globalThis & {
    Bun?: { file: (source: string | URL) => { arrayBuffer: () => Promise<ArrayBuffer> } };
}).Bun;

async function copyAssetFile(asset: EmbeddedAsset, targetPath: string): Promise<void> {
    ensureDirectory(dirname(targetPath));
    if (bunRuntime) {
        const data = await bunRuntime.file(asset.sourcePath).arrayBuffer();
        writeFileSync(targetPath, Buffer.from(data));
        return;
    }

    copyFileSync(asset.sourcePath, targetPath);
    try {
        const stats = statSync(asset.sourcePath);
        chmodSync(targetPath, stats.mode);
    } catch {
        // Best-effort; permission adjustments are not critical.
    }
}

async function unpackTools(runtimeRoot: string): Promise<void> {
    const toolsDir = join(runtimeRoot, 'tools');
    if (areToolsUnpacked(join(toolsDir, 'unpacked'))) {
        return;
    }

    await unpackToolArchives(toolsDir);
}

function runtimeAssetsReady(runtimeRoot: string): boolean {
    return areToolsUnpacked(join(runtimeRoot, 'tools', 'unpacked'))
        && arePluginsUnpacked(runtimeRoot);
}

/** 插件资源是否带 plugins/ 前缀（工具段归 unpackTools，插件段归 syncPluginAssets） */
function isPluginAsset(asset: EmbeddedAsset): boolean {
    return asset.relativePath.startsWith(PLUGIN_ASSET_PREFIX);
}

/**
 * 插件段解包完整性探针：清单文件 + mobi 内置资产集（见 bundledPluginProbeRelPaths
 * 注释——资产增删必须触发重释放）。与 areToolsUnpacked 同款语义。
 */
function arePluginsUnpacked(runtimeRoot: string): boolean {
    return bundledPluginProbeRelPaths().every((rel) => existsSync(join(runtimeRoot, rel)));
}

/**
 * 释放内置插件资源到 runtime root（embedded assets 中带 plugins/ 前缀的部分）。
 * 幂等：探针文件存在即跳过，不重写；缺失才按 relativePath 全量重释放。
 * 独立导出供测试直接驱动（vitest 非 compiled，走不进 ensureRuntimeAssets 的编译态入口）。
 */
export async function syncPluginAssets(runtimeRoot: string, embeddedAssets: EmbeddedAsset[]): Promise<void> {
    if (arePluginsUnpacked(runtimeRoot)) {
        return;
    }

    for (const asset of embeddedAssets.filter(isPluginAsset)) {
        await copyAssetFile(asset, join(runtimeRoot, asset.relativePath));
    }

    // 插件清单不走 embedded asset（.json 被 resolveJsonModule 解析为对象），从常量写盘
    for (const [name, files] of Object.entries(BUNDLED_PLUGIN_MANIFEST_FILES)) {
        for (const [rel, content] of Object.entries(files)) {
            const manifestTarget = join(runtimeRoot, PLUGIN_ASSET_PREFIX, name, rel);
            mkdirSync(dirname(manifestTarget), { recursive: true });
            writeFileSync(manifestTarget, content);
        }
    }
}

export async function ensureRuntimeAssets(): Promise<void> {
    if (!isBunCompiled()) {
        return;
    }

    const { loadEmbeddedAssets } = await import('#embedded-assets');
    const runtimeRoot = runtimePath();
    const markerPath = join(runtimeRoot, RUNTIME_MARKER);
    if (existsSync(markerPath)) {
        const markerVersion = readFileSync(markerPath, 'utf-8').trim();
        if (markerVersion === packageJson.version && runtimeAssetsReady(runtimeRoot)) {
            return;
        }
    }

    ensureDirectory(runtimeRoot);

    const embeddedAssets = await loadEmbeddedAssets();

    for (const asset of embeddedAssets) {
        // 插件段走 syncPluginAssets（自探针幂等），避免与工具段的无条件复制混流
        if (isPluginAsset(asset)) {
            continue;
        }
        const targetPath = join(runtimeRoot, asset.relativePath);
        await copyAssetFile(asset, targetPath);
    }

    await unpackTools(runtimeRoot);
    await syncPluginAssets(runtimeRoot, embeddedAssets);
    writeFileSync(join(runtimeRoot, 'tools', 'unpacked', UNPACKED_PLATFORM_MARKER), getPlatformDir(), 'utf-8');
    writeFileSync(markerPath, packageJson.version, 'utf-8');
}
