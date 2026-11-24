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

import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readMcpProbePolicy } from '../../../src/mcp/mcpProbePolicy'

const root = mkdtempSync(join(tmpdir(), 'mobi-probe-policy-'))
const roots = { claudeJsonPath: join(root, 'claude.json'), claudeConfigDir: root, managedSettingsPath: join(root, 'managed-settings.json') }
const path = join(root, 'workspace')
const view = { kind: 'workspace', path } as const
const plugin = { name: 'plugin:fixture:remote', scope: 'project', pluginId: 'fixture@market' } as const
const sibling = { name: 'plugin:fixture:sibling', scope: 'project', pluginId: 'fixture@market' } as const
const plain = { name: 'plain', scope: 'project' } as const
const put = (file: string, data: unknown) => writeFileSync(file, JSON.stringify(data))
mkdirSync(path)
afterAll(() => rmSync(root, { recursive: true, force: true }))

afterEach(() => {
    for (const file of [roots.claudeJsonPath, roots.managedSettingsPath, join(path, '.claude')]) rmSync(file, { recursive: true, force: true })
})

function trust(accepted: boolean) {
    put(roots.claudeJsonPath, { projects: { [root]: { hasTrustDialogAccepted: true }, [path]: {
        hasTrustDialogAccepted: accepted, enabledMcpjsonServers: [plugin.name, plain.name],
    } } })
}

describe('拨测执行准入', () => {
    test('完整名批准只放行该服务；项目自己的拒绝和信任撤销优先', () => {
        trust(true)
        let policy = readMcpProbePolicy(roots, view)
        expect(policy.allows(plugin)).toBe(true)
        expect(policy.allows(plain)).toBe(true)
        expect(policy.allows(sibling)).toBe(false)
        mkdirSync(join(path, '.claude'), { recursive: true })
        put(join(path, '.claude', 'settings.local.json'), { disabledMcpjsonServers: [plugin.name] })
        policy = readMcpProbePolicy(roots, view)
        expect(policy.allows(plugin)).toBe(false)
        expect(policy.allows(plain)).toBe(true)
        trust(false)
        expect(readMcpProbePolicy(roots, view).allows(plain)).toBe(false)
    })

    test('组织策略拒绝、未知策略形态和坏文件不会被 flag 覆盖', () => {
        trust(true)
        put(roots.managedSettingsPath, { deniedMcpServers: [{ serverName: plugin.name }] })
        let policy = readMcpProbePolicy(roots, view)
        expect(policy.allows(plugin)).toBe(false)
        expect(policy.allows(plain)).toBe(true)
        put(roots.managedSettingsPath, { allowedMcpServers: [{ serverUrl: 'https://fixture.invalid/*' }] })
        policy = readMcpProbePolicy(roots, view)
        expect(policy.allows(plain)).toBe(false)
        writeFileSync(roots.managedSettingsPath, '{')
        expect(readMcpProbePolicy(roots, view).allows(plain)).toBe(false)
    })
})
