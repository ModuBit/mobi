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

import { describe, it, expect, vi } from 'vitest';
import { join } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import {
    bundledPluginPath,
    buildBundledPluginOptions,
    buildMemoryPluginOptions,
    BUNDLED_PLUGINS,
    OPTIONAL_BUNDLED_PLUGINS,
    ALL_BUNDLED_PLUGIN_NAMES,
    BUNDLED_PLUGIN_MANIFEST_FILES,
    MOBI_PLUGIN_MANIFEST,
    MOBI_HOOKS_MANIFEST,
    MOBI_FORKED_TAP_PLUGIN_MANIFEST,
    MOBI_FORKED_TAP_HOOKS_MANIFEST,
    MEMORY_HINDSIGHT_PLUGIN_MANIFEST,
    MEMORY_HINDSIGHT_HOOKS,
    MEMORY_HINDSIGHT_MCP,
    BUNDLED_PLUGIN_ASSET_REL_PATHS,
    PLUGIN_ASSET_PREFIX,
    VISUALIZE_SKILL_REL_PATH,
    bundledPluginProbeRelPaths,
} from '@/runtime/bundledPlugins';
import { projectPath } from '@/projectPath';

describe('bundledPlugins（恒挂载 mobi 聚合 + forked tap + 按需 memory-hindsight）', () => {
    it('恒挂载清单为 mobi 与 mobi-forked-tap；按需清单只有 memory-hindsight（挂载裁决在 spawn 装配，票 02）', () => {
        expect([...BUNDLED_PLUGINS]).toEqual(['mobi', 'mobi-forked-tap']);
        expect([...OPTIONAL_BUNDLED_PLUGINS]).toEqual(['memory-hindsight']);
        expect([...ALL_BUNDLED_PLUGIN_NAMES]).toEqual(['mobi', 'mobi-forked-tap', 'memory-hindsight']);
    });

    it('mobi 插件清单文件与 TS 常量单源一致（repo 文件 dev 直挂、常量编译态写盘，双落点防漂移）', () => {
        const manifestPath = join(projectPath(), 'plugins', 'mobi', '.claude-plugin', 'plugin.json');
        expect(existsSync(manifestPath)).toBe(true);
        expect(readFileSync(manifestPath, 'utf-8').trim()).toBe(MOBI_PLUGIN_MANIFEST);
        expect(JSON.parse(MOBI_PLUGIN_MANIFEST).name).toBe('mobi');
    });

    it('mobi hooks/hooks.json 与 TS 常量单源一致（同上双落点；此文件即 mods modules 注册点，漂移 = tap 全哑）', () => {
        const hooksPath = join(projectPath(), 'plugins', 'mobi', 'hooks', 'hooks.json');
        expect(existsSync(hooksPath)).toBe(true);
        expect(readFileSync(hooksPath, 'utf-8').trim()).toBe(MOBI_HOOKS_MANIFEST);
    });

    it('mobi-forked-tap 清单与 hooks 声明和 TS 常量一致（独立 plugin：卸载即完全回退）', () => {
        const pluginDir = join(projectPath(), 'plugins', 'mobi-forked-tap');
        expect(readFileSync(join(pluginDir, '.claude-plugin', 'plugin.json'), 'utf-8').trim()).toBe(MOBI_FORKED_TAP_PLUGIN_MANIFEST);
        expect(readFileSync(join(pluginDir, 'hooks', 'hooks.json'), 'utf-8').trim()).toBe(MOBI_FORKED_TAP_HOOKS_MANIFEST);
        // 与 goal tap 同理：禁止 "hooks" 键（classic 通道会吞掉 mods 加载）
        expect(JSON.parse(MOBI_FORKED_TAP_PLUGIN_MANIFEST).hooks).toBeUndefined();
    });

    it('memory-hindsight 三份清单/接线文件与 TS 常量一致，且 name/harness 形状正确', () => {
        const pluginDir = join(projectPath(), 'plugins', 'memory-hindsight');
        expect(readFileSync(join(pluginDir, '.claude-plugin', 'plugin.json'), 'utf-8').trim()).toBe(MEMORY_HINDSIGHT_PLUGIN_MANIFEST);
        expect(readFileSync(join(pluginDir, 'hooks', 'hooks.json'), 'utf-8').trim()).toBe(MEMORY_HINDSIGHT_HOOKS);
        expect(readFileSync(join(pluginDir, '.mcp.json'), 'utf-8').trim()).toBe(MEMORY_HINDSIGHT_MCP);

        // 形状：CC 插件格式关键点——hooks 路径带 ./ 前缀；三 hook 事件齐全；MCP 用 ${CLAUDE_PLUGIN_ROOT}
        const manifest = JSON.parse(MEMORY_HINDSIGHT_PLUGIN_MANIFEST);
        expect(manifest.name).toBe('memory-hindsight');
        expect(manifest.hooks).toBe('./hooks/hooks.json');
        const hooks = JSON.parse(MEMORY_HINDSIGHT_HOOKS).hooks;
        expect(Object.keys(hooks).sort()).toEqual(['SessionStart', 'Stop', 'UserPromptSubmit']);
        const mcp = JSON.parse(MEMORY_HINDSIGHT_MCP).mcpServers.hindsight;
        expect(mcp.args[0]).toContain('${CLAUDE_PLUGIN_ROOT}/dist/mcp-server.js');
        expect(mcp.env.HINDSIGHT_MCP_HARNESS).toBe('claude-code');
    });

    it('memory-hindsight vendored 资产文件真实存在（防资产清单与源目录脱节）', () => {
        const rels = BUNDLED_PLUGIN_ASSET_REL_PATHS['memory-hindsight'];
        expect(rels).toContain('skills/hindsight/SKILL.md');
        expect(rels).toContain('skills/hindsight-setup/SKILL.md');
        for (const rel of rels ?? []) {
            expect(existsSync(join(projectPath(), PLUGIN_ASSET_PREFIX, 'memory-hindsight', rel))).toBe(true);
        }
    });

    it('开发模式（非编译）从仓库源目录解析插件路径（对齐 tools 的 dev 语义）', () => {
        const pluginPath = bundledPluginPath('mobi');
        // 源目录直挂，不落 {mobi_home}/runtime
        expect(pluginPath).toBe(join(projectPath(), 'plugins', 'mobi'));
        // 仓库源目录里的 SKILL.md 真实存在（防清单与源目录脱节）
        expect(existsSync(join(pluginPath, 'skills', 'visualize', 'SKILL.md'))).toBe(true);
        expect(bundledPluginPath('memory-hindsight')).toBe(join(projectPath(), 'plugins', 'memory-hindsight'));
        // forked tap 的 hooks 模块真实存在（防清单与源目录脱节）
        expect(existsSync(join(bundledPluginPath('mobi-forked-tap'), 'hooks', 'register.js'))).toBe(true);
    });

    it('SDK options 默认只携带恒挂载插件（无记忆 env 信号时不挂按需插件）', () => {
        // 隔离开发者 shell 可能导出的真实信号（hindsight 部署机器带 MOBI_MEMORY_ENGINE），
        // 默认态断言对环境敏感，先清掉再断言
        vi.stubEnv('MOBI_MEMORY_ENGINE', undefined)
        try {
            const options = buildBundledPluginOptions();
            expect(options).toEqual([
                { type: 'local', path: bundledPluginPath('mobi') },
                { type: 'local', path: bundledPluginPath('mobi-forked-tap') },
            ]);
            expect(options[0].path).toContain('plugins/mobi');
            expect(options[1].path).toContain('plugins/mobi-forked-tap');
        } finally {
            vi.unstubAllEnvs()
        }
    });

    it('记忆插件按 spawn 注入的 env 信号挂载（daemon 裁决的会话侧单点）', async () => {
        vi.stubEnv('MOBI_MEMORY_ENGINE', 'hindsight');
        try {
            // buildMemoryPluginOptions 单点裁决
            expect(buildMemoryPluginOptions()).toEqual([
                { type: 'local', path: bundledPluginPath('memory-hindsight') },
            ]);
            // 拼装面同源生效（三消费方不各自判断）
            const options = buildBundledPluginOptions();
            expect(options.map((o) => o.path)).toEqual([
                bundledPluginPath('mobi'),
                bundledPluginPath('mobi-forked-tap'),
                bundledPluginPath('memory-hindsight'),
            ]);
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it('记忆 env 信号非法值不挂载（fail-closed：仅认 hindsight）', () => {
        vi.stubEnv('MOBI_MEMORY_ENGINE', 'mem0');
        try {
            expect(buildMemoryPluginOptions()).toEqual([]);
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it('解包探针覆盖全部插件的全部清单文件（存在即上一轮全量释放完成）', () => {
        const probes = bundledPluginProbeRelPaths();
        expect(probes).toContain(`${PLUGIN_ASSET_PREFIX}mobi/.claude-plugin/plugin.json`);
        expect(probes).toContain(`${PLUGIN_ASSET_PREFIX}memory-hindsight/.claude-plugin/plugin.json`);
        expect(probes).toContain(`${PLUGIN_ASSET_PREFIX}memory-hindsight/hooks/hooks.json`);
        // mobi 内置资产集也进探针（增删自愈；2026-10-19 openui references 实锤）
        expect(probes).toContain(`${PLUGIN_ASSET_PREFIX}mobi/skills/openui/SKILL.md`);
        expect(probes).toContain(`${PLUGIN_ASSET_PREFIX}mobi/skills/openui/references/signatures.md`);
        expect(probes).toContain(`${PLUGIN_ASSET_PREFIX}memory-hindsight/.mcp.json`);
        // forked tap 的 hooks 资产也进探针（增删自愈）
        expect(probes).toContain(`${PLUGIN_ASSET_PREFIX}mobi-forked-tap/hooks/register.js`);
        expect(probes).toContain(`${PLUGIN_ASSET_PREFIX}mobi-forked-tap/hooks/config.mjs`);
        // 探针 = 全部清单文件 + 各插件内置资产集（增删自愈）
        expect(probes).toHaveLength(
            ALL_BUNDLED_PLUGIN_NAMES.reduce((n, name) => n + Object.keys(BUNDLED_PLUGIN_MANIFEST_FILES[name]).length, 0)
                + Object.values(BUNDLED_PLUGIN_ASSET_REL_PATHS).reduce((n, rels) => n + (rels?.length ?? 0), 0),
        );
    });

    it('runtime 相对路径常量与 embedded assets 清单、解包探针三方对齐', () => {
        // embedded assets 的 relativePath 前缀
        expect(VISUALIZE_SKILL_REL_PATH).toBe(`${PLUGIN_ASSET_PREFIX}mobi/skills/visualize/SKILL.md`);
        // 源目录下同名文件存在（ensureRuntimeAssets 释放到 runtime root 的同名相对路径）
        expect(existsSync(join(projectPath(), 'plugins', VISUALIZE_SKILL_REL_PATH.slice('plugins/'.length)))).toBe(true);
        expect(readFileSync(join(projectPath(), 'plugins', 'mobi', 'skills', 'visualize', 'SKILL.md'), 'utf-8'))
            .toContain('name: visualize');
    });
});
