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

import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useLocation, useNavigate } from '@tanstack/react-router'
import type { SettingsSection } from '../sections/registry'

type SettingRequest = { target: string; pending: boolean }
type SettingNavigation = {
    pathname: string
    request: SettingRequest
    arrival?: { pathname: string; request: SettingRequest }
}

const Destination = createContext<{
    request: SettingRequest
    draft: RefObject<string>
    openItem: (section: SettingsSection['id'], target: string) => void
    locate: (request: SettingRequest, node: HTMLElement) => void
} | null>(null)

/** PC 与移动端共用的搜索导航：URL 决定目标，只有未被后续操作撤销的请求可以滚动、聚焦。 */
export function SettingsDestinationProvider({ children }: { children: ReactNode }) {
    const { pathname, hash } = useLocation()
    const navigate = useNavigate()
    const draft = useRef('')
    const [navigation, setNavigation] = useState<SettingNavigation>(() => ({
        pathname, request: { target: hash, pending: !!hash },
    }))
    let current = navigation
    if (navigation.pathname !== pathname || navigation.request.target !== hash) {
        // 路由抵达时须沿用点击时发出的请求，不能凭 hash 给已撤销的请求重新授权。
        const arrival = navigation.arrival
        const request = arrival?.pathname === pathname && arrival.request.target === hash
            ? arrival.request : { target: hash, pending: !!hash }
        current = { pathname, request }
        setNavigation(current)
    }

    const owner = current.arrival?.request ?? current.request
    const focusOwner = useRef(owner)
    useLayoutEffect(() => { focusOwner.current = owner }, [owner])
    useLayoutEffect(() => {
        // 捕获阶段先撤销旧请求；搜索结果的点击处理器可以再发新请求。监听 document 也覆盖 portal。
        const releaseFocus = () => { focusOwner.current.pending = false }
        const events = ['pointerdown', 'click', 'keydown', 'focusin', 'input', 'change', 'wheel']
        for (const event of events) document.addEventListener(event, releaseFocus, { capture: true, passive: true })
        return () => { for (const event of events) document.removeEventListener(event, releaseFocus, true) }
    }, [])

    const openItem = (section: SettingsSection['id'], target: string) => {
        const to = `/settings/${section}` as const
        focusOwner.current.pending = false
        const request = { target, pending: true }
        focusOwner.current = request
        // 同一 URL 上也可以再次定位，不需要另写一条历史。
        if (pathname === to && hash === target) {
            setNavigation({ pathname, request })
            return
        }
        setNavigation({ pathname, request: current.request, arrival: { pathname: to, request } })
        void navigate({ to, search: pathname === to ? true : {}, hash: target, hashScrollIntoView: false, resetScroll: false })
    }

    const locate = useCallback((request: SettingRequest, node: HTMLElement) => {
        if (!request.pending) return
        node.focus({ preventScroll: true })
        if (node === document.activeElement) {
            request.pending = false
            node.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
        }
    }, [])
    return <Destination.Provider value={{ request: current.request, draft, openItem, locate }}>{children}</Destination.Provider>
}

export function useSettingsDestination() {
    return useContext(Destination)
}

/** 由真实控件注册落点，兼容懒加载、远程配置就绪与头部 portal，不猜挂载时延。 */
export function useSettingTarget<T extends HTMLElement>(id: string, available = true) {
    const destination = useSettingsDestination()
    const request = destination?.request
    const locate = destination?.locate
    const selected = available && request?.target === id ? request : undefined
    const [node, setNode] = useState<T | null>(null)
    // 页头 Button 等封装组件并不保证随外部 ref 引用变化重新挂载 DOM；定位依赖请求和实际节点。
    useLayoutEffect(() => {
        if (selected && node?.isConnected && node.id === id) locate?.(selected, node)
    }, [node, selected, id, locate])
    return setNode
}
