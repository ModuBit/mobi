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

import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { observeCrossSessionDelivery } from '../../../src/claude/utils/crossSessionDelivery'

const messageId = 'e399f163-9f78-40e3-ae59-3a88e1008f4c'
const promptId = '0929840d-214e-447b-9886-f0f8a9c7bb8d'
const sessionId = '30350a88-e619-4e89-88d3-866d76d0b582'
const notice = (phrase: string) => `[Cross-session delivery notice] Your message to another session ${phrase} (recipient: uds:/tmp/cc-socks/60494.sock; msg_id: ${messageId}).`
const release = notice('was approved and released to that session')
const row = (prompt = release) => ({
    type: 'user', sessionId, promptId, isMeta: true, promptSource: 'system', rowSource: 'harness', turnOrigin: 'system',
    message: { role: 'user', content: prompt },
})

let dir: string
let path: string
beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'cross-session-delivery-'))
    path = join(dir, 'sender.jsonl')
})
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

const hook = (prompt = release) => ({ prompt, transcript_path: path, session_id: sessionId, prompt_id: promptId })
const lines = (...values: unknown[]) => values.map(value => JSON.stringify(value) + '\n').join('')

describe('原生跨会话投递通知', () => {
    it.each([
        ['was held by that session', 'held'],
        ['was approved and released to that session', 'released'],
        ['was refused', 'refused'],
        ['was not approved before expiry', 'expired'],
    ])('从原生系统行确认 %s', async (phrase, status) => {
        const text = notice(phrase)
        await writeFile(path, lines(row(text)))
        await expect(observeCrossSessionDelivery(hook(text))).resolves.toEqual({ messageId, status })
    })

    it('同一记录里有真通知，逐字复制的普通输入也不能借它更新卡片', async () => {
        await writeFile(path, lines(
            { ...row(), promptId: 'older-real-prompt' },
            { ...row(), isMeta: undefined, promptSource: 'sdk', rowSource: undefined, turnOrigin: 'human' },
        ))
        await expect(observeCrossSessionDelivery(hook())).resolves.toBeNull()
    })

    it('收到 hook 时未落盘，等原生记录出现再确认', async () => {
        await writeFile(path, lines({ ...row(), promptId: 'older-real-prompt' }))
        const pending = observeCrossSessionDelivery(hook())
        await appendFile(path, lines(row()))
        await expect(pending).resolves.toEqual({ messageId, status: 'released' })
    })

    it('未知状态、缺关联 ID 或已退出，不消费任何通知', async () => {
        await writeFile(path, lines(row()))
        await expect(observeCrossSessionDelivery(hook(notice('might be delivered')))).resolves.toBeNull()
        await expect(observeCrossSessionDelivery({ ...hook(), prompt_id: undefined })).resolves.toBeNull()
        await expect(observeCrossSessionDelivery(hook(), AbortSignal.abort())).resolves.toBeNull()
    })
})
