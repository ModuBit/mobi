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

import { feature } from 'bun:bundle';

import difftasticArchiveLicense from '../../tools/archives/difftastic-LICENSE' with { type: 'file' };
import ripgrepArchiveLicense from '../../tools/archives/ripgrep-LICENSE' with { type: 'file' };
import difftasticLicense from '../../tools/licenses/difftastic-LICENSE' with { type: 'file' };
import ripgrepLicense from '../../tools/licenses/ripgrep-LICENSE' with { type: 'file' };

// 内置插件（恒挂载 `mobi` + 按需挂载 `memory-hindsight`，清单见 @/runtime/bundledPlugins）：
// 逐文件 import 纳入资源清单，relativePath 保持 `plugins/<name>/...` 布局，
// ensureRuntimeAssets 按同名相对路径释放到 runtime 目录；plugin.json 等清单/接线
// .json 不走嵌入（.json 被 resolveJsonModule 解析为对象），由 syncPluginAssets 从常量写盘
import visualizeSkillMd from '../../plugins/mobi/skills/visualize/SKILL.md' with { type: 'file' };
import openuiSkillMd from '../../plugins/mobi/skills/openui/SKILL.md' with { type: 'file' };
import openuiExamplesMd from '../../plugins/mobi/skills/openui/references/examples.md' with { type: 'file' };
import openuiSignaturesMd from '../../plugins/mobi/skills/openui/references/signatures.md' with { type: 'file' };
import openuiAppDetailsMd from '../../plugins/mobi/skills/openui/references/app-details.md' with { type: 'file' };
import mobiTapRegisterJs from '../../plugins/mobi/hooks/register.js' with { type: 'file' };
import mobiTapConfigMjs from '../../plugins/mobi/hooks/config.mjs' with { type: 'file' };
import forkedTapRegisterJs from '../../plugins/mobi-forked-tap/hooks/register.js' with { type: 'file' };
import forkedTapConfigMjs from '../../plugins/mobi-forked-tap/hooks/config.mjs' with { type: 'file' };
import hindsightClaudeHook from '../../plugins/memory-hindsight/dist/claude-hook.js' with { type: 'file' };
import hindsightClaudeSessionStartHook from '../../plugins/memory-hindsight/dist/claude-sessionstart-hook.js' with { type: 'file' };
import hindsightClaudeStopHook from '../../plugins/memory-hindsight/dist/claude-stop-hook.js' with { type: 'file' };
import hindsightMcpServer from '../../plugins/memory-hindsight/dist/mcp-server.js' with { type: 'file' };
import hindsightDaemonStart from '../../plugins/memory-hindsight/dist/daemon-start.js' with { type: 'file' };
import hindsightDeepen from '../../plugins/memory-hindsight/dist/deepen.js' with { type: 'file' };
import hindsightSurveySupervisor from '../../plugins/memory-hindsight/dist/survey-supervisor.js' with { type: 'file' };
import hindsightSkillMd from '../../plugins/memory-hindsight/skills/hindsight/SKILL.md' with { type: 'file' };
import hindsightSetupSkillMd from '../../plugins/memory-hindsight/skills/hindsight-setup/SKILL.md' with { type: 'file' };

export interface EmbeddedAsset {
    relativePath: string;
    sourcePath: string;
}

function asset(relativePath: string, sourcePath: string): EmbeddedAsset {
    return {
        relativePath,
        sourcePath
    };
}

const COMMON_ASSETS: EmbeddedAsset[] = [
    asset('tools/archives/difftastic-LICENSE', difftasticArchiveLicense),
    asset('tools/archives/ripgrep-LICENSE', ripgrepArchiveLicense),
    asset('tools/licenses/difftastic-LICENSE', difftasticLicense),
    asset('tools/licenses/ripgrep-LICENSE', ripgrepLicense),
    // 内置插件（各平台共用，故放 COMMON）；路径集与 BUNDLED_PLUGIN_ASSET_REL_PATHS 对齐。
    asset('plugins/mobi/skills/visualize/SKILL.md', visualizeSkillMd),
    // openui skill 索引+references（2026-10-19 拆分）；路径集与 BUNDLED_PLUGIN_ASSET_REL_PATHS.mobi 对齐
    asset('plugins/mobi/skills/openui/SKILL.md', openuiSkillMd),
    asset('plugins/mobi/skills/openui/references/examples.md', openuiExamplesMd),
    asset('plugins/mobi/skills/openui/references/signatures.md', openuiSignaturesMd),
    asset('plugins/mobi/skills/openui/references/app-details.md', openuiAppDetailsMd),
    // transcript tap hooks 模块（mods-goal-channel 基建①）；hooks.json/config.json
    // 是 .json，由 syncPluginAssets 从 BUNDLED_PLUGIN_MANIFEST_FILES 常量写盘
    asset('plugins/mobi/hooks/register.js', mobiTapRegisterJs),
    asset('plugins/mobi/hooks/config.mjs', mobiTapConfigMjs),
    // forked skill tap（独立 plugin，spec forked-code-review-tap）；路径集与
    // BUNDLED_PLUGIN_ASSET_REL_PATHS['mobi-forked-tap'] 对齐
    asset('plugins/mobi-forked-tap/hooks/register.js', forkedTapRegisterJs),
    asset('plugins/mobi-forked-tap/hooks/config.mjs', forkedTapConfigMjs),
    asset('plugins/memory-hindsight/dist/claude-hook.js', hindsightClaudeHook),
    asset('plugins/memory-hindsight/dist/claude-sessionstart-hook.js', hindsightClaudeSessionStartHook),
    asset('plugins/memory-hindsight/dist/claude-stop-hook.js', hindsightClaudeStopHook),
    asset('plugins/memory-hindsight/dist/mcp-server.js', hindsightMcpServer),
    asset('plugins/memory-hindsight/dist/daemon-start.js', hindsightDaemonStart),
    asset('plugins/memory-hindsight/dist/deepen.js', hindsightDeepen),
    asset('plugins/memory-hindsight/dist/survey-supervisor.js', hindsightSurveySupervisor),
    asset('plugins/memory-hindsight/skills/hindsight/SKILL.md', hindsightSkillMd),
    asset('plugins/memory-hindsight/skills/hindsight-setup/SKILL.md', hindsightSetupSkillMd),
];

async function selectEmbeddedAssets(): Promise<EmbeddedAsset[]> {
    if (feature('MOBI_TARGET_DARWIN_ARM64')) {
        const [
            { default: difftasticArm64Darwin },
            { default: ripgrepArm64Darwin }
        ] = await Promise.all([
            import('../../tools/archives/difftastic-arm64-darwin.tar.gz', { with: { type: 'file' } }),
            import('../../tools/archives/ripgrep-arm64-darwin.tar.gz', { with: { type: 'file' } })
        ]);
        return [
            ...COMMON_ASSETS,
            asset('tools/archives/difftastic-arm64-darwin.tar.gz', difftasticArm64Darwin),
            asset('tools/archives/ripgrep-arm64-darwin.tar.gz', ripgrepArm64Darwin)
        ];
    }

    if (feature('MOBI_TARGET_DARWIN_X64')) {
        const [
            { default: difftasticX64Darwin },
            { default: ripgrepX64Darwin }
        ] = await Promise.all([
            import('../../tools/archives/difftastic-x64-darwin.tar.gz', { with: { type: 'file' } }),
            import('../../tools/archives/ripgrep-x64-darwin.tar.gz', { with: { type: 'file' } })
        ]);
        return [
            ...COMMON_ASSETS,
            asset('tools/archives/difftastic-x64-darwin.tar.gz', difftasticX64Darwin),
            asset('tools/archives/ripgrep-x64-darwin.tar.gz', ripgrepX64Darwin)
        ];
    }

    if (feature('MOBI_TARGET_LINUX_ARM64')) {
        const [
            { default: difftasticArm64Linux },
            { default: ripgrepArm64Linux }
        ] = await Promise.all([
            import('../../tools/archives/difftastic-arm64-linux.tar.gz', { with: { type: 'file' } }),
            import('../../tools/archives/ripgrep-arm64-linux.tar.gz', { with: { type: 'file' } })
        ]);
        return [
            ...COMMON_ASSETS,
            asset('tools/archives/difftastic-arm64-linux.tar.gz', difftasticArm64Linux),
            asset('tools/archives/ripgrep-arm64-linux.tar.gz', ripgrepArm64Linux)
        ];
    }

    if (feature('MOBI_TARGET_LINUX_X64')) {
        const [
            { default: difftasticX64Linux },
            { default: ripgrepX64Linux }
        ] = await Promise.all([
            import('../../tools/archives/difftastic-x64-linux.tar.gz', { with: { type: 'file' } }),
            import('../../tools/archives/ripgrep-x64-linux.tar.gz', { with: { type: 'file' } })
        ]);
        return [
            ...COMMON_ASSETS,
            asset('tools/archives/difftastic-x64-linux.tar.gz', difftasticX64Linux),
            asset('tools/archives/ripgrep-x64-linux.tar.gz', ripgrepX64Linux)
        ];
    }

    if (feature('MOBI_TARGET_WIN32_X64')) {
        const [
            { default: difftasticX64Win32 },
            { default: ripgrepX64Win32 }
        ] = await Promise.all([
            import('../../tools/archives/difftastic-x64-win32.tar.gz', { with: { type: 'file' } }),
            import('../../tools/archives/ripgrep-x64-win32.tar.gz', { with: { type: 'file' } })
        ]);
        return [
            ...COMMON_ASSETS,
            asset('tools/archives/difftastic-x64-win32.tar.gz', difftasticX64Win32),
            asset('tools/archives/ripgrep-x64-win32.tar.gz', ripgrepX64Win32)
        ];
    }

    throw new Error('No build target feature flag set. Build with --feature=MOBI_TARGET_*.');
}

export async function loadEmbeddedAssets(): Promise<EmbeddedAsset[]> {
    return selectEmbeddedAssets();
}
