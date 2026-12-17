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

export const TemporarySecretNameSchema = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/u)
export const TemporarySecretPurposeSchema = z.string().trim().min(1).max(500).refine(value => !value.includes('\0'))
export const TEMPORARY_SECRET_WAIT_MS = 10 * 60_000
export const TEMPORARY_SECRET_WAITING_RPC = 'temporary-secret:waiting'

/** 宿主通道只传元数据：入参严格拒绝多余字段，回执解析只保留协议内字段。 */
export const TemporarySecretActionSchema = z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('list') }),
    z.strictObject({ action: z.literal('begin'), id: z.uuid(), name: TemporarySecretNameSchema, purpose: TemporarySecretPurposeSchema }),
    z.strictObject({ action: z.literal('check'), id: z.uuid() }),
    z.strictObject({ action: z.literal('cancel'), id: z.uuid() }),
])
export type TemporarySecretAction = z.infer<typeof TemporarySecretActionSchema>
const entrySchema = z.object({ name: TemporarySecretNameSchema, expiresAt: z.number().int().positive() })
export const TemporarySecretListAckSchema = z.object({ status: z.literal('listed'), entries: z.array(entrySchema) })
export const TemporarySecretRequestAckSchema = z.discriminatedUnion('status', [
    z.object({ status: z.literal('pending'), deadline: z.number().int().positive() }),
    z.object({ status: z.literal('ready'), entry: entrySchema }),
    z.object({ status: z.enum(['denied', 'timed_out']) }),
    z.object({ status: z.literal('interrupted') }),
])
export type TemporarySecretRequestAck = z.infer<typeof TemporarySecretRequestAckSchema>
export type TemporarySecretListAck = z.infer<typeof TemporarySecretListAckSchema>
export const TEMPORARY_SECRET_BYTES = 16_384
export const TEMPORARY_SECRET_BATCH_BYTES = 256 * 1024
const encoder = new TextEncoder()
export const TemporarySecretValueSchema = z.string().min(1).max(TEMPORARY_SECRET_BYTES).refine(value =>
    !value.includes('\0') && !/[\uD800-\uDFFF]/u.test(value) && encoder.encode(value).byteLength <= TEMPORARY_SECRET_BYTES,
)
export const SecretNamesSchema = z.object({
    names: z.array(TemporarySecretNameSchema).min(1).max(256).refine(names => new Set(names).size === names.length),
}).strict()
export const SecretAcquireSchema = SecretNamesSchema.extend({ entry: z.enum(['run', 'producer']) })
export const SecretProducerRegistrationSchema = z.strictObject({ entry: z.literal('register-producer'), pid: z.number().int().positive().max(0x7fff_ffff) })
export const SecretGrantSchema = z.object({ grant: z.uuid() }).strict()
export const SecretDeliverySchema = z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('ready'), values: z.array(z.tuple([TemporarySecretNameSchema, TemporarySecretValueSchema])).max(256) }),
    z.strictObject({ status: z.literal('unavailable'), name: TemporarySecretNameSchema }),
    z.strictObject({ status: z.literal('denied') }),
    z.strictObject({ status: z.literal('failed') }),
])
export type SecretDelivery = z.infer<typeof SecretDeliverySchema>

export const SECRET_PIPE_COMMAND = '--internal-secrets-pipe'
export const SECRET_PRODUCER_COMMAND = '--internal-secrets-producer'
export const SECRET_REQUEST_FRAME_BYTES = 20_000
// JSON 允许控制字符转义；不能以编码后的传输长度代替批次值的字节限制。
export const SECRET_DELIVERY_FRAME_BYTES = TEMPORARY_SECRET_BATCH_BYTES * 6 + SECRET_REQUEST_FRAME_BYTES
