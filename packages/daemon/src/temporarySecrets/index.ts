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

const AVAILABILITY_MS = 8 * 60 * 60 * 1_000

type SecretRef = Readonly<{ name: string; expiresAt: number }>
type StoredSecret = {
    value: string
    expiresAt: number
    timer?: ReturnType<typeof setTimeout>
}
type WriteResult =
    | { status: 'stored'; entry: SecretRef }
    | { status: 'exists' | 'missing' }
type ResolveResult =
    | { status: 'ready'; values: ReadonlyMap<string, string> }
    | { status: 'unavailable'; name: string }

/**
 * daemon 内存中的当前可用值，不保存历史，也不做持久化。
 * 范围必须由上层的认证/许可裁决传入；引用名本身不是许可。
 */
export class TemporarySecrets {
    private readonly scopes = new Map<string, Map<string, StoredSecret>>()

    constructor(private readonly now: () => number = Date.now) {}

    /** 单名查询只投影元数据，与清单和本机交付共用到期判断。 */
    getEntry(scope: string, name: string): SecretRef | undefined {
        const stored = this.findAvailable(scope, name, this.now())
        return stored && { name, expiresAt: stored.expiresAt }
    }

    list(scope: string): SecretRef[] {
        const bucket = this.scopes.get(scope)
        if (!bucket) return []
        const now = this.now()
        const entries: SecretRef[] = []
        for (const name of bucket.keys()) {
            const stored = this.findAvailable(scope, name, now)
            if (stored) entries.push({ name, expiresAt: stored.expiresAt })
        }
        return entries
    }

    write(scope: string, intent: 'create' | 'replace', name: string, value: string): WriteResult {
        const now = this.now()
        const previous = this.findAvailable(scope, name, now)
        if (intent === 'create' && previous) return { status: 'exists' }
        if (intent === 'replace' && !previous) return { status: 'missing' }
        clearTimeout(previous?.timer)
        const bucket = this.scopes.get(scope) ?? new Map<string, StoredSecret>()
        const stored: StoredSecret = { value, expiresAt: now + AVAILABILITY_MS }
        this.scopes.set(scope, bucket)
        bucket.set(name, stored)
        this.scheduleExpiry(scope, name, stored, now)
        return { status: 'stored', entry: { name, expiresAt: stored.expiresAt } }
    }

    remove(scope: string, name: string): boolean {
        if (!this.findAvailable(scope, name, this.now())) return false
        this.discard(scope, name)
        return true
    }

    /** 仅供已完成取值授权的内部调用方使用；缺一个就不返回任何原文。 */
    resolveBatch(scope: string, names: readonly string[]): ResolveResult {
        const now = this.now()
        const values = new Map<string, string>()
        for (const name of names) {
            const stored = this.findAvailable(scope, name, now)
            if (!stored) return { status: 'unavailable', name }
            values.set(name, stored.value)
        }
        return { status: 'ready', values }
    }

    private findAvailable(scope: string, name: string, now: number): StoredSecret | undefined {
        const stored = this.scopes.get(scope)?.get(name)
        if (stored && stored.expiresAt <= now) {
            // 不依赖定时器恰好先执行；阻塞或系统休眠后也不能交付过期值。
            this.discard(scope, name)
            return undefined
        }
        return stored
    }

    private scheduleExpiry(scope: string, name: string, stored: StoredSecret, now: number): void {
        stored.timer = setTimeout(() => {
            // 替换或移除后，旧定时器不能影响新条目。
            if (this.scopes.get(scope)?.get(name) !== stored) return
            const now = this.now()
            if (stored.expiresAt <= now) this.discard(scope, name)
            else this.scheduleExpiry(scope, name, stored, now)
        }, Math.min(AVAILABILITY_MS, stored.expiresAt - now)).unref()
    }

    private discard(scope: string, name: string): void {
        const bucket = this.scopes.get(scope)
        if (!bucket) return
        clearTimeout(bucket.get(name)?.timer)
        bucket.delete(name)
        if (bucket.size === 0) this.scopes.delete(scope)
    }
}
