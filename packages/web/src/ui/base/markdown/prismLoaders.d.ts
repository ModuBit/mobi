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

// 上游未为此深导入发布类型，加载器只在语法模块就绪后调用传入的注册函数。
declare module 'react-syntax-highlighter/dist/esm/async-languages/prism' {
    type Syntax = {
        (engine: unknown): void
        displayName: string
        aliases: readonly string[]
    }
    const loaders: Readonly<Record<string, (register: (name: string, syntax: Syntax) => void) => Promise<void>>>
    export default loaders
}
