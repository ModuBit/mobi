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

export const CROSS_SESSION_DELIVERY_SUBTYPE = 'mobi_cross_session_delivery'
export const CrossSessionDeliveryStatusSchema = z.enum(['held', 'released', 'refused', 'expired'])
export type CrossSessionDeliveryStatus = z.infer<typeof CrossSessionDeliveryStatusSchema>

const MessageIdSchema = z.uuid()
export const CrossSessionDeliverySchema = z.object({ messageId: MessageIdSchema, status: CrossSessionDeliveryStatusSchema })
export type CrossSessionDelivery = z.infer<typeof CrossSessionDeliverySchema>

const lineSchema = CrossSessionDeliverySchema.extend({
    type: z.literal('system'),
    subtype: z.literal(CROSS_SESSION_DELIVERY_SUBTYPE),
})
const nativeResultSchema = z.object({ success: z.literal(true), msg_id: MessageIdSchema })

/** 原生工具结果的收件箱回执，不表示对方 Claude 已读。调用方仍须核对工具名。 */
export function readNativeSendMessageId(result: unknown): string | undefined {
    const parsed = nativeResultSchema.safeParse(result)
    return parsed.success ? parsed.data.msg_id : undefined
}

export function buildCrossSessionDeliveryLine(receipt: CrossSessionDelivery) {
    return { type: 'system', subtype: CROSS_SESSION_DELIVERY_SUBTYPE, messageId: receipt.messageId, status: receipt.status } as const
}

export function parseCrossSessionDeliveryLine(row: unknown): CrossSessionDelivery | null {
    const parsed = lineSchema.safeParse(row)
    return parsed.success ? { messageId: parsed.data.messageId, status: parsed.data.status } : null
}
