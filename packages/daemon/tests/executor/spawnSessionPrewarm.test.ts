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

import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { expect, test, vi } from 'vitest'
import { spawnSessionPrewarm } from '@/executor/spawnSessionPrewarm'

const fixture = vi.hoisted(() => ({ spawn: vi.fn(), warn: vi.fn() }))
vi.mock('@mobi/node-core/utils/spawnMobiCli', () => ({ spawnMobiCli: fixture.spawn }))
vi.mock('@/logger', () => ({ daemonLogger: { info: vi.fn(), warn: fixture.warn } }))

function start() {
    fixture.warn.mockClear()
    const child = Object.assign(new EventEmitter(), {
        pid: 1000, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    })
    fixture.spawn.mockReturnValueOnce(child)
    const handle = spawnSessionPrewarm('/fixture', {})
    const status = (obj: object) => child.stdout.write(`${JSON.stringify(obj)}\n`)
    const id = 'web-create:43c9fb54-c363-4602-99be-703faf2238a1:digest:attempt'
    const claim = () => handle.resource.claim({ type: 'claim', id, cwd: '/work', additionalDirectories: [] })
    return { child, handle, status, id, claim }
}

test('成功认领与正式移交是两条独立状态；分段写入也可识别', async () => {
    const { child, handle, status, id, claim } = start()
    child.stdout.write('{"type":"rea')
    child.stdout.write('dy"}\n')
    await handle.ready
    let settled = false
    const result = claim().then(() => { settled = true })
    const sent = child.stdin.read().toString()
    expect(JSON.parse(sent)).toMatchObject({ type: 'claim', id, cwd: '/work' })
    status({ type: 'claim_result', id, ok: true })
    status({ type: 'committed', id: 'different', sessionId: 'wrong' })
    await new Promise(resolve => setImmediate(resolve))
    expect(settled).toBe(false)
    expect(child.stdin.destroyed).toBe(false)
    status({ type: 'committed', id, sessionId: 'kept' })
    await result
    expect(settled).toBe(true)
    expect(child.stdin.destroyed).toBe(true)
    child.emit('exit', 0)
    await handle.exited
})

test('SDK 拒绝据实记录；管道中止先放行调用端，退出仍待宿主确认', async () => {
    const { child, handle, status, id, claim } = start()
    status({ type: 'ready' })
    await handle.ready
    const result = claim()
    status({ type: 'claim_result', id, ok: false, reason: 'project_settings_not_claimable' })
    await result
    expect(fixture.warn).toHaveBeenCalledWith(expect.stringContaining('creation=43c9fb54-c363-4602-99be-703faf2238a1, reason=project_settings_not_claimable'))
    let exited = false
    void handle.exited.then(() => { exited = true })
    handle.close()
    await Promise.resolve()
    expect(child.stdin.destroyed).toBe(true)
    expect(exited).toBe(false)
    child.emit('exit', 0)
    await handle.exited
    expect(exited).toBe(true)
})
