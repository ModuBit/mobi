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

import { useEffect, useRef, useState } from 'react'
import { ensureRendered, loadMermaid, readMermaid } from './mermaidRender'

const PREVIEW_INTERVAL_MS = 120
const MAX_PREFIX_ATTEMPTS = 8

type PreviewImage = { code: string; dataUrl: string }

async function canParse(code: string): Promise<boolean> {
    try {
        const mermaid = await loadMermaid()
        return Boolean(await mermaid.parse(code, { suppressErrors: true }))
    } catch {
        // 加载错误也不打断临时预览；最终源码走正常错误路径。
        return false
    }
}

/** 只试实际出现的行边界；已探测过的前缀不重试，也不猜标签或语法闭合。 */
async function findPreview(source: string, checked: number, isCurrent: (code: string) => boolean): Promise<PreviewImage | undefined> {
    let code = source
    for (let i = 0; i < MAX_PREFIX_ATTEMPTS && code.length > checked && isCurrent(code); i++) {
        const body = code.trimEnd()
        // 单独的图类型声明不值得用空图替换占位；兼容分号分隔的单行图。
        if (!/[\n;]/.test(body)) return
        const cached = readMermaid(code)
        if (cached.status === 'ready' && cached.dataUrl) return { code, dataUrl: cached.dataUrl }
        if (cached.status === 'loading' && await canParse(code) && isCurrent(code)) {
            await ensureRendered(code)
            const result = readMermaid(code)
            if (result.status === 'ready' && result.dataUrl) return { code, dataUrl: result.dataUrl }
        }
        code = code.slice(0, body.lastIndexOf('\n') + 1)
    }
    return undefined
}

/** 每个围栏至多一个预览任务；忙时只合并最新前缀，不给 Mermaid 排队逐帧重画。 */
function createPreviewQueue(publish: (image: PreviewImage) => void) {
    let timer: ReturnType<typeof setTimeout> | undefined
    let latest = ''
    let scanned = ''
    let running = false
    let stopped = false
    const isCurrent = (code: string) => !stopped && latest.startsWith(code)

    function schedule() {
        if (stopped || running || timer !== undefined || !latest || latest === scanned) return
        timer = setTimeout(() => {
            timer = undefined
            running = true
            const source = latest
            const checked = source.startsWith(scanned) ? scanned.length : 0
            void findPreview(source, checked, isCurrent).then(image => {
                if (isCurrent(source)) scanned = source
                if (image && isCurrent(image.code)) publish(image)
            }).finally(() => {
                running = false
                schedule()
            })
        }, PREVIEW_INTERVAL_MS)
    }

    return {
        offer(source: string) {
            latest = source
            schedule()
        },
        stop() {
            stopped = true
            clearTimeout(timer)
        },
    }
}

/** 最后一次成功的图保留到最终渲染落定；不完整的候选从不发布状态。 */
export function useMermaidStreamPreview(source: string | undefined): PreviewImage | undefined {
    const [image, setImage] = useState<PreviewImage>()
    const queueRef = useRef<ReturnType<typeof createPreviewQueue> | null>(null)
    const active = source !== undefined
    useEffect(() => {
        if (!active) return
        const queue = createPreviewQueue(setImage)
        queueRef.current = queue
        return () => {
            queue.stop()
            queueRef.current = null
        }
    }, [active])
    useEffect(() => {
        if (source !== undefined) queueRef.current?.offer(source)
    }, [source])
    return image
}
