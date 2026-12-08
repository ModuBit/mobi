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

import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readMcpSkippedTools } from '../../../src/mcp/mcpProbeDiagnostics'

const keys = new Set(['alpha', 'beta'])
const rule = '/^[a-zA-Z0-9_.-]{1,64}$/'
const record = (server: string, tool: string, detail: string) =>
    `2026-12-08T11:10:29.734Z [ERROR] MCP server "${server}" Skipping tool "${tool}": its input schema would be rejected by the Anthropic API (${detail}). Other tools from this server remain available.`

async function withLog(run: (root: string, path: string) => Promise<void>) {
    const root = mkdtempSync(join(tmpdir(), 'mobi-mcp-diagnostics-test-'))
    try { await run(root, join(root, 'debug.log')) }
    finally { rmSync(root, { recursive: true, force: true }) }
}

test('只提取获准服务的完整跳过记录，按服务与工具去重，不透传原始诊断', async () => {
    await withLog(async (_root, path) => {
        const skipped = record('alpha', 'broken', `property key "bad field" does not match ${rule}`)
        writeFileSync(path, [
            skipped, skipped,
            record('beta', 'broken', 'schema is invalid: internal details https://fixture.invalid/?secret=synthetic'),
            record('alpha', 'other', `property key "https://fixture.invalid/?secret=synthetic" does not match ${rule}`),
            record('unrelated', 'alien', 'schema is invalid'),
            skipped.replace('Skipping tool', 'Tool'),
            skipped.replace('[ERROR]', '[DEBUG]'),
            record('alpha', 'partial', 'schema is invalid'), // 未写完的末行没有换行，不发布。
        ].join('\n'))
        expect(await readMcpSkippedTools(path, keys)).toEqual(new Map([
            ['alpha', [{ name: 'broken', reason: 'invalid-parameter-name', parameter: 'bad field' }, { name: 'other', reason: 'invalid-parameter-name' }]],
            ['beta', [{ name: 'broken', reason: 'invalid-input-schema' }]],
        ]))
    })
})

test('文件不存在、超出读取上限或为链接时不产生诊断', async () => {
    await withLog(async (root, path) => {
        expect(await readMcpSkippedTools(path, keys)).toEqual(new Map())
        const skipped = record('alpha', 'broken', 'schema is invalid')
        writeFileSync(path, `${'x'.repeat(256 * 1024)}\n${skipped}\n`)
        expect(await readMcpSkippedTools(path, keys)).toEqual(new Map())
        const other = join(root, 'other.log')
        writeFileSync(other, `${skipped}\n`)
        const link = join(root, 'linked.log')
        symlinkSync(other, link)
        expect(await readMcpSkippedTools(link, keys)).toEqual(new Map())
    })
})
