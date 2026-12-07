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

/** 字符串翻译的最小契约：只传键，或传键和参数对象；兼容实际 t 函数与测试桩。 */
export type Translate = (...args: [key: string] | [key: string, options: Record<string, unknown>]) => string

/** 翻译数据携带的文案；没有插值时省略第二个参数，而不是传 undefined。 */
export function translateMessage(t: Translate, { key, params }: { key: string; params?: Record<string, unknown> }): string {
    return params === undefined ? t(key) : t(key, params)
}
