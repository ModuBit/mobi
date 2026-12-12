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

export type AuthGeneration = number | null

let generation = 0
let activeGeneration: AuthGeneration = null
const listeners = new Set<() => void>()

/** 由认证 Store 同步投影；不等待 React 清理，也不因同一登录态重复写入而换代。 */
export function syncAuthGeneration(authenticated: boolean) {
    if (authenticated === (activeGeneration !== null)) return
    if (!authenticated) generation++
    activeGeneration = authenticated ? generation : null
    listeners.forEach(listener => listener())
}

export function subscribeAuthGeneration(listener: () => void) {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
}

/** 在启动操作时捕获；仅在同一段登录期内有效。 */
export const captureAuthGeneration = () => activeGeneration
export const isAuthGenerationCurrent = (captured: AuthGeneration) => captured !== null && captured === activeGeneration

/** 登录操作允许从未认证跨到已认证，但不能跨下一次登出。 */
export const captureLoginGeneration = () => generation