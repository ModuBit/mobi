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
 * 产物声明协议的三方一致性锁：shared 常量 ↔ CLI 常驻契约 ↔ skill 散文。
 *
 * 模型读不了代码，协议知识不可避免有两份散文（常驻契约 + SKILL.md）；散文本身不是
 * 摩擦，摩擦是「改了代码常量、散文不红」。本测试把会漂移的常量类约束（wire 字面量、
 * 目录模板、HTML 大小上限、mode 枚举）钉在三方：改 shared 常量而漏改任何一份文本、
 * 或改文本而绕开常量，此处即红。措辞类差异（如何展开判据）不锁——细则展开归 skill。
 */

import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import {
  ARTIFACTS_DIR_MONTH_FORMAT,
  ARTIFACTS_DIR_REL,
  ARTIFACT_DIRECTIVE,
  ARTIFACT_TAG_NS,
  ARTIFACT_HTML_INLINE_LIMIT_MB,
  MOBI_THEME_VAR_LIST,
} from '@mobi/shared';
import { systemPrompt } from '@/claude/utils/systemPrompt';
import { projectPath } from '@mobi/node-core/projectPath';

/** skill 散文（与 bundledPlugins 解包同源的仓库文件） */
const SKILL_MD = readFileSync(
  join(projectPath(), 'plugins', 'mobi', 'skills', 'visualize', 'SKILL.md'),
  'utf-8',
);

describe('产物声明协议三方一致性（shared 常量 ↔ 常驻契约 ↔ SKILL.md）', () => {
  it('wire 字面量三方同源：契约与 skill 的声明句式都是 <mobi:artifact/> XML 形态（票 02 换形）', () => {
    // 契约：模板字面量逐字锁死（模型照抄输出 = web 端解析的 wire 格式）
    expect(systemPrompt).toContain(`<${ARTIFACT_TAG_NS} path="/absolute/path"/>`);
    // skill：声明句式同一字面量（模型无 skill 时靠契约、有 skill 时靠细则，两者不能分叉）
    expect(SKILL_MD).toContain(`<${ARTIFACT_TAG_NS} path="`);
    // 旧 DSL 字面量在两份教学文本中都不再作为出向形态出现（读兼容只在解析侧）
    expect(systemPrompt).not.toContain(`${ARTIFACT_DIRECTIVE}{`);
    expect(SKILL_MD).not.toContain(`${ARTIFACT_DIRECTIVE}{`);
  });

  it('只供下载或下游使用的交付物，两份指令都要求用文件链接而非内联声明', () => {
    for (const text of [systemPrompt, SKILL_MD]) {
      const deliveryRule = text.split('\n').find((line) => /only for download/i.test(line)) ?? '';
      expect(deliveryRule).toContain('mobi://file/open?path=');
      expect(deliveryRule).toMatch(/instead of declaring an inline artifact/i);
    }
  });

  it('产物目录模板两份文本同源：ARTIFACTS_DIR_REL + 月份段格式', () => {
    const segment = `${ARTIFACTS_DIR_REL}/<${ARTIFACTS_DIR_MONTH_FORMAT}>/`;
    expect(systemPrompt).toContain(segment);
    // skill 用散文写法（.mobi/artifacts/<YYYY-MM>/），路径模板同源
    expect(SKILL_MD).toContain(segment);
  });

  it(`HTML inline 上限 skill 散文与 shared 常量一致（under ${ARTIFACT_HTML_INLINE_LIMIT_MB} MB）`, () => {
    // skill §2 的 size target 是 web 裁决上限的模型侧镜像：改 shared 常量漏改 skill → 红
    expect(SKILL_MD).toMatch(new RegExp(`under ${ARTIFACT_HTML_INLINE_LIMIT_MB} MB`));
  });

  it('mode 枚举两份文本都在（card / wide / app）', () => {
    for (const text of [systemPrompt, SKILL_MD]) {
      expect(text).toContain('mode="card"');
      expect(text).toContain('mode="wide"');
      expect(text).toContain('mode="app"');
    }
  });

  it('mode=app 主题教学分流（票 09 漂移修复锁定）：app 段教 --mobi-* 变量、禁自写 prefers-color-scheme', () => {
    // skill §2 Both themes 分流：app 档用注入变量（票 05 宿主注入），普通产物才用 media query。
    // 若有人改回「一刀切 prefers-color-scheme」教学，本断言红——app 自写媒体查询会与注入变量打架
    const bothThemes = SKILL_MD.split('**Both themes.**')[1]?.split('**Full-width')[0] ?? '';
    expect(bothThemes).toContain('mode="app"');
    expect(bothThemes).toContain('var(--mobi-bg)');
    expect(bothThemes).toContain('var(--mobi-primary)');
    // app 分支明确禁自写主题媒体查询；prefers-color-scheme 只允许出现在普通产物分支
    const appBranch = bothThemes.split('`mode="app"`')[1]?.split('Any other HTML artifact')[0] ?? '';
    expect(appBranch).toMatch(/do NOT write your own `prefers-color-scheme`/i);
  });

  it('bridge 细则在 skill（票 06/09：issueNewTurn 仅显式动作 + 简洁摘要 + 不 dump JSON）', () => {
    expect(SKILL_MD).toContain('window.MobiApp.issueNewTurn(text)');
    expect(SKILL_MD).toMatch(/ONLY from explicit user actions/);
    expect(SKILL_MD).toMatch(/never call it automatically/i);
    expect(SKILL_MD).toMatch(/never expose raw JSON dumps/i);
  });

  it('skill 教学的 --mobi-* 变量 ⊆ shared 词表（与 openui skill 同 pivot，防散文虚构）', () => {
    const taught = new Set(SKILL_MD.match(/--mobi-[a-z-]+/g) ?? []);
    const known = new Set(MOBI_THEME_VAR_LIST);
    const invented = [...taught].filter((v) => !known.has(v));
    expect(invented).toEqual([]);
  });

  it('「<cwd> ≠ Mobi home」诫命两份文本都在（防措辞漂移无红灯）', () => {
    // 317ac9ba 落地：目录模板已有三方锁，但 NEVER ~/.mobi 诫命是两份手写散文
    for (const text of [systemPrompt, SKILL_MD]) {
      expect(text).toMatch(/NEVER (resolve it to the )?Mobi home|NEVER the Mobi home/i);
    }
  });
});
