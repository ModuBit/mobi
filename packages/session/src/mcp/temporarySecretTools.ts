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

import { z } from 'zod'
import { TemporarySecretNameSchema, TemporarySecretPurposeSchema } from '@mobi/shared/temporarySecrets'
import type { SessionTemporarySecrets } from '../api/temporarySecrets'
import { errorTextResult, textResult } from './toolResult'

export const REQUEST_SECRET_TOOL_NAME = 'request_secret'
export const LIST_SECRETS_TOOL_NAME = 'list_secrets'

type GetSecrets = () => Pick<SessionTemporarySecrets, 'request' | 'list'>
const requestInput = z.strictObject({
    name: TemporarySecretNameSchema.describe('Non-sensitive reference name: 1–64 lowercase ASCII letters, digits or hyphens, starting with a letter.'),
    purpose: TemporarySecretPurposeSchema.describe('Brief non-sensitive explanation shown to the user. Never include the value.'),
})
const listInput = z.strictObject({})

function interrupted(reason: string) {
    return textResult(JSON.stringify({ status: 'interrupted', reason }))
}

function getAvailableClient(getSecrets: GetSecrets) {
    try {
        return getSecrets()
    } catch {
        // 待命 SDK 先装配工具，正式会话移交前 getter 会拒绝；不能因一次工具调用提前激活会话。
        return undefined
    }
}

export function createRequestSecretTool(getSecrets: GetSecrets) {
    return {
        name: REQUEST_SECRET_TOOL_NAME,
        description: 'Request a temporary sensitive value by public reference name and purpose. Reuses an available value without prompting or extending its lifetime; otherwise waits for the user to respond in Mobi. Never send or ask for the value in chat or tool arguments. Only on ready, map the required environment variable to the returned mobi-secret:// reference in a reference file for `mobi secrets run`. Do not automatically re-request or run after denial, timeout or interruption.',
        inputSchema: requestInput,
        async execute(rawArgs: unknown, signal?: AbortSignal) {
            const parsed = requestInput.safeParse(rawArgs)
            if (!parsed.success) return errorTextResult('Invalid secret request', 'Provide only a non-sensitive reference name and purpose.')
            // 无 SDK 取消信号不能证明原调用仍活着；宁可不登记，也不留下可办理的孤儿申请。
            if (!signal || signal.aborted) return interrupted('The tool call is not active.')
            const client = getAvailableClient(getSecrets)
            if (!client) return interrupted('The Mobi session is not ready.')

            const result = await client.request(parsed.data, signal)
            if (result.status === 'ready') {
                return textResult(JSON.stringify({
                    status: 'ready',
                    reference: `mobi-secret://${result.entry.name}`,
                    expiresAt: result.entry.expiresAt,
                    usage: 'In a reference file, map the environment variable your command needs to this reference; use the file with `mobi secrets run`. Do not put the value in the file or chat.',
                }))
            }
            if (result.status === 'interrupted') {
                switch (result.reason) {
                    case 'connection': return interrupted('The connection to Mobi could not confirm the request outcome.')
                    case 'cancelled': return interrupted('The tool call was stopped.')
                    default: return interrupted('The request is no longer active in Mobi.')
                }
            }
            return textResult(JSON.stringify({ status: result.status }))
        },
    }
}

export function createListSecretsTool(getSecrets: GetSecrets) {
    return {
        name: LIST_SECRETS_TOOL_NAME,
        description: 'List available temporary sensitive value reference names and their expiration times without prompting the user. Does not read values or extend their lifetime. A reference name is used as `mobi-secret://<name>` in a reference file for `mobi secrets run`.',
        inputSchema: listInput,
        async execute(rawArgs: unknown, signal?: AbortSignal) {
            if (!listInput.safeParse(rawArgs).success) return errorTextResult('Invalid list request', 'This tool takes no arguments.')
            const client = getAvailableClient(getSecrets)
            if (!client) return interrupted('The Mobi session is not ready.')
            if (signal?.aborted) return interrupted('The tool call was stopped.')
            const result = await client.list()
            if (signal?.aborted) return interrupted('The tool call was stopped.')
            return result ? textResult(JSON.stringify(result)) : interrupted('The connection to Mobi could not list available references.')
        },
    }
}
