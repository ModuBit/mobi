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

import { join } from 'node:path'
import type { Readable } from 'node:stream'

/** 仅作为本机监听的定位符，不是许可。PID 来自 daemon 状态文件而非命令参数。 */
export function temporarySecretSocketPath(dataDir: string, pid: number): string {
    return join(dataDir, 'secret-ipc', `${pid}.sock`)
}

/** 每端严格按序读取有限的 JSON 行。坏帧只报固定错误，不携带内容或底层解析异常。 */
export class SecretFrames {
    private readonly chunks: AsyncIterator<Uint8Array>
    private nextBytes = Buffer.alloc(0)

    constructor(input: Readable) {
        this.chunks = input[Symbol.asyncIterator]() as AsyncIterator<Uint8Array>
    }

    async read(limit: number): Promise<unknown> {
        let bytes = this.nextBytes
        this.nextBytes = Buffer.alloc(0)
        try {
            for (;;) {
                const end = bytes.indexOf(10)
                if (end >= 0) {
                    if (end > limit) break
                    this.nextBytes = bytes.subarray(end + 1)
                    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, end))) as unknown
                }
                if (bytes.length > limit) break
                const chunk = await this.chunks.next()
                if (chunk.done) break
                bytes = Buffer.concat([bytes, chunk.value])
            }
        } catch { /* 解析或连接异常不携带原始文本。 */ }
        throw new Error('Invalid secret IPC frame')
    }
}
