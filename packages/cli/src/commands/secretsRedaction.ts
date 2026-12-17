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

type State = {
    depth: number
    edges: Map<number, State>
    fallback?: State
    match: number
}

type Range = { start: number; end: number }

function makeState(depth: number): State {
    return { depth, edges: new Map(), match: 0 }
}

function advance(state: State, byte: number, root: State): State {
    while (!state.edges.has(byte) && state.fallback) state = state.fallback
    return state.edges.get(byte) ?? root
}

/** 前缀树 + 失败指针：逐字节找出以该位置结尾的最长匹配，其余匹配已被它覆盖。 */
function buildMatcher(values: readonly string[]): State {
    const root = makeState(0)
    for (const value of values) {
        let state = root
        for (const byte of Buffer.from(value)) {
            let next = state.edges.get(byte)
            if (!next) {
                next = makeState(state.depth + 1)
                state.edges.set(byte, next)
            }
            state = next
        }
        state.match = state.depth
    }

    const queue = [...root.edges.values()]
    for (const state of queue) state.fallback = root
    for (let i = 0; i < queue.length; i++) {
        const state = queue[i]
        for (const [byte, next] of state.edges) {
            const fallback = advance(state.fallback ?? root, byte, root)
            next.fallback = fallback
            next.match = Math.max(next.match, fallback.match)
            queue.push(next)
        }
    }
    return root
}

function replacementFor(values: readonly string[]): Buffer {
    const label = '[REDACTED]'
    if (values.every(value => !value.includes('[') && !value.includes(']') && !label.includes(value))) {
        return Buffer.from(label)
    }
    // 标记本身不能是某个值，也不能与前后的正常输出拼成另一个值。
    const used = new Set<string>()
    for (const value of values) for (const char of value) used.add(char)
    for (let code = 0x2588; code <= 0x10ffff; code++) {
        if (code >= 0xd800 && code <= 0xdfff) continue
        const char = String.fromCodePoint(code)
        if (!used.has(char)) return Buffer.from(char)
    }
    throw new Error('No safe redaction marker')
}

/** 编译本次值快照；每个输出流持有独立状态，原样保留不匹配的字节。 */
export function createSecretRedactor(values: readonly string[]) {
    const root = buildMatcher(values)
    const marker = replacementFor(values)

    return () => {
        let state = root
        let pending = Buffer.alloc(0)
        const ranges: Range[] = []
        let masked = false

        function mark(start: number, end: number): void {
            // 最长匹配可能回溯到前一个匹配的内部甚至开头之前；合并才不会漏掉重叠尾部。
            while (ranges.length && ranges[ranges.length - 1].end >= start) {
                const previous = ranges.pop()!
                start = Math.min(start, previous.start)
            }
            ranges.push({ start, end })
        }

        function flush(input: Buffer, limit: number): Buffer {
            const output: Buffer[] = []
            let offset = 0
            const remaining: Range[] = []
            for (const { start, end } of ranges) {
                if (start < limit) {
                    if (offset < start) {
                        output.push(input.subarray(offset, start))
                        masked = false
                    }
                    if (!masked) output.push(marker)
                    masked = true
                    offset = Math.min(end, limit)
                }
                if (end > limit) remaining.push({ start: Math.max(0, start - limit), end: end - limit })
            }
            if (offset < limit) {
                output.push(input.subarray(offset, limit))
                masked = false
            }
            ranges.length = 0
            for (const range of remaining) ranges.push(range)
            // 只留下尚可能组成匹配的后缀；拷贝以免小后缀长期持有大块输出。
            pending = Buffer.from(input.subarray(limit))
            return Buffer.concat(output)
        }

        return {
            write(chunk: Uint8Array): Buffer {
                const input = pending.length === 0 && Buffer.isBuffer(chunk) ? chunk : Buffer.concat([pending, chunk])
                for (let i = pending.length; i < input.length; i++) {
                    state = advance(state, input[i], root)
                    if (state.match) mark(i + 1 - state.match, i + 1)
                }
                // 已走到叶子时，只有其仍可扩展的后缀能参与下一个匹配。
                while (!state.edges.size && state.fallback) state = state.fallback
                // 整块确认无匹配、无未决后缀时直接转发，不复制输出。
                if (pending.length === 0 && state === root && ranges.length === 0 && input.length > 0) {
                    masked = false
                    return input
                }
                return flush(input, input.length - state.depth)
            },
            end(): Buffer {
                // 只有正常 EOF 才能确认未匹配的剩余字节可以输出；读流出错时不调用。
                return flush(pending, pending.length)
            },
        }
    }
}
