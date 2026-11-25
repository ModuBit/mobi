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

/** 通知授权是浏览器站点级选择；跳过后，刷新或换会话不应再打扰。 */
const DISMISS_KEY = 'mobi:notification-onboarding-dismissed'
let dismissedInPage = false

export function resetPermissionPrompt() {
    // 登出只重置内存兜底，不能替用户撤销已经保存的浏览器选择。
    dismissedInPage = false
}

export function isPermissionPromptDismissed(): boolean {
    if (dismissedInPage) return true
    try { return localStorage.getItem(DISMISS_KEY) === '1' } catch { return false }
}

export function dismissPermissionPrompt() {
    dismissedInPage = true
    try { localStorage.setItem(DISMISS_KEY, '1') } catch { /* 浏览器禁用存储时仅记本页。 */ }
}
