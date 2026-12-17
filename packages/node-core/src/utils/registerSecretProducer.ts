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

import { createConnection } from 'node:net'
import { SECRET_REQUEST_FRAME_BYTES, SecretProducerRegistrationSchema } from '@mobi/shared/temporarySecrets'
import { configuration } from '../configuration'
import { readDaemonState } from '../persistence'
import { SecretFrames, temporarySecretSocketPath } from './secretFrames'

/** 仅会话宿主在固定中继 spawn 后调用；daemon 根据内核确认登记者和实际子进程。 */
export async function registerSecretProducer(pid: number, signal: AbortSignal): Promise<boolean> {
    const registration = SecretProducerRegistrationSchema.safeParse({ entry: 'register-producer', pid })
    if (!registration.success || signal.aborted) return false
    const daemon = await readDaemonState()
    if (!daemon || !Number.isSafeInteger(daemon.pid) || daemon.pid <= 1 || signal.aborted) return false
    const socket = createConnection(temporarySecretSocketPath(configuration.mobiHomeDir, daemon.pid))
    const timeout = setTimeout(() => socket.destroy(), 1_500).unref()
    socket.on('error', () => {})
    const abort = () => { socket.destroy() }
    signal.addEventListener('abort', abort, { once: true })
    try {
        socket.write(`${JSON.stringify(registration.data)}\n`)
        const response = await new SecretFrames(socket).read(SECRET_REQUEST_FRAME_BYTES)
        return typeof response === 'object' && response !== null && 'registered' in response && response.registered === true
    } catch {
        return false
    } finally {
        clearTimeout(timeout)
        signal.removeEventListener('abort', abort)
        socket.destroy()
    }
}
