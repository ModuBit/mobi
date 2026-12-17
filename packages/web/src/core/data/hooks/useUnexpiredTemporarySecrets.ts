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

import { useEffect, useState } from 'react'

/** 申请和设置共用到期移除；本机墙钟快慢或校时不会改变剩余时间。 */
export function useUnexpiredTemporarySecrets<T extends { localExpiry: number }>(items?: readonly T[]): T[] {
    const [, tick] = useState(0)
    const now = performance.now()
    const remaining = (items ?? []).filter(item => item.localExpiry > now)
    const nextExpiry = remaining.reduce((min, item) => Math.min(min, item.localExpiry), Infinity)

    useEffect(() => {
        if (!Number.isFinite(nextExpiry)) return
        let timer: number
        const schedule = () => {
            const delay = Math.min(2_147_483_647, Math.max(0, Math.ceil(nextExpiry - performance.now())))
            timer = window.setTimeout(() => {
                if (performance.now() < nextExpiry) schedule()
                else tick(previous => previous + 1)
            }, delay)
        }
        schedule()
        return () => window.clearTimeout(timer)
    }, [nextExpiry])

    return remaining
}
