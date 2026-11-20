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

/**
 * 托管探针目录原语（安全级不变量单源）。
 *
 * 不变量：「需要临时目录作为子进程 cwd 的采集 / 拨测，perProcess 视角 → 按进程隔离
 * 的托管目录（创建与删除只经本原语）；userCwd/workspace 视角 → 用户目录直用，绝不
 * rm」。漂移失败模式 = 误删用户目录，故把「哪些路径可以创建、哪些路径可以删除」收
 * 进类型形状：托管形态（ManagedProbeDir）持 dispose；不托管形态（UnmanagedProbeDir）
 * 形状上没有删除入口——调用方对用户目录拿不到任何可调用的 rm 通道。
 *
 * perProcess 形态两种（按并发共存需求二选一，不以 mode 旗标合并）：
 * - 独占一次性目录（createRebuiltProbeDir）：$TMPDIR/<prefix>-<pid>，开辟即 rm+mkdir
 *   重建（清上次崩溃残留孤儿），用完 dispose 即删。适用于同进程同一时刻只有一个消费
 *   者的场景（重建会拆掉并行使用者的目录）。
 * - 共享托管区（openPerProcessProbeArea）：区根 $TMPDIR/<prefix>-<pid> 只 mkdir 不重建
 *   （并发流共存——重建会拆掉别的在途流正在用的子目录 / pidfile），流级子目录按 tag
 *   开辟、各自 dispose。区本身原语永不删除，归调用方的孤儿回收协议治理（如扫 owner
 *   pid 的陈旧区）。
 *
 * 前置约定（不变量的一部分）：tag / prefix 由调用方保证新鲜唯一（调用方现用 UUID /
 * pid）；dispose 只删本原语 mkdir 过的路径，但「mkdir 对已存在路径是 no-op」意味着
 * 撞上既有同名路径时删除会落到别人的数据上——唯一性是调用方义务。
 */
import { mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** 托管目录：开辟即受管——删除只能经 dispose（recursive + force，幂等） */
export interface ManagedProbeDir {
    readonly kind: 'managed'
    readonly path: string
    /** 用完即删（幂等）。只作用于本原语开辟的托管路径 */
    dispose(): void
}

/** 不托管：用户目录直用。形状上没有删除入口——「用户目录绝不 rm」由类型钉死 */
export interface UnmanagedProbeDir {
    readonly kind: 'unmanaged'
    readonly path: string
}

/** 探针 cwd 的两种视角（invariant：只有 managed 臂携带 dispose） */
export type ProbeDir = ManagedProbeDir | UnmanagedProbeDir

function removeDir(path: string): void {
    rmSync(path, { recursive: true, force: true })
}

function managedDir(path: string): ManagedProbeDir {
    return { kind: 'managed', path, dispose: () => removeDir(path) }
}

/** 进程私有托管路径命名：$TMPDIR/<prefix>-<pid>（同机多 daemon 并存互不踩） */
function perProcessPath(prefix: string): string {
    return join(tmpdir(), `${prefix}-${process.pid}`)
}

/**
 * 独占一次性托管目录：$TMPDIR/<prefix>-<pid>，开辟即 rm+mkdir 重建（清上次崩溃残留
 * 的孤儿目录），用完 dispose 即删。prefix 按域自带（如探测类各自的前缀），跨域不复用
 * 同一 prefix——两个采集器共用一个「重建」目录会互相拆台。
 */
export function createRebuiltProbeDir(prefix: string): ManagedProbeDir {
    const path = perProcessPath(prefix)
    removeDir(path)
    mkdirSync(path, { recursive: true })
    return managedDir(path)
}

/** 共享托管区：区根只 mkdir 不重建；流级子目录按 tag 开辟、各自 dispose */
export interface ProbeArea {
    /** 区根路径（$TMPDIR/<prefix>-<pid> 或显式注入根）。原语永不删除区根 */
    readonly root: string
    /** 在区下开辟一次性子目录（mkdir recursive；tag 须新鲜唯一，见文件头前置约定） */
    createDir(tag: string): ManagedProbeDir
}

/**
 * 共享托管区（生产形态）：区根 = $TMPDIR/<prefix>-<pid>。开辟是纯命名不落盘（构造
 * 保持无 fs 副作用，供服务对象构造期持有）；区根在首次 createDir 时惰性 mkdir。
 */
export function openPerProcessProbeArea(prefix: string): ProbeArea {
    return openProbeAreaAt(perProcessPath(prefix))
}

/**
 * 共享托管区（显式根）：测试注入 fixture 根 / 非常规挂载点用。区根的创建仍留给
 * createDir 惰性 mkdir；dispose 依旧只触及本原语开辟的子目录，绝不删区根本身。
 */
export function openProbeAreaAt(root: string): ProbeArea {
    return {
        root,
        createDir(tag: string): ManagedProbeDir {
            mkdirSync(root, { recursive: true })
            const path = join(root, tag)
            mkdirSync(path, { recursive: true })
            return managedDir(path)
        },
    }
}

/** 不托管（userCwd/workspace 视角）：用户目录直用，原语层无任何 fs 副作用与删除入口 */
export function openUnmanagedProbeDir(path: string): UnmanagedProbeDir {
    return { kind: 'unmanaged', path }
}
