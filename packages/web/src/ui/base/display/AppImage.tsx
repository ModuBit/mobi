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
 * antd Image 的 mobi 封装：全站展示决策「hover 不出灰色遮罩层」默认收口在
 * preview.cover=false（v6 把 cover 层挂在 preview 配置内，旧 mask prop 静默失效）。
 * 新的图片消费方经本组件即默认无遮罩；确需遮罩显式传 cover:true 覆写。
 * 配套：cover 层去除会丢掉挂在它上面的 pointer 光标，补偿规则在 antd.css
 * `.ant-image[role='button'] { cursor: pointer }`（与本决策同进退）。
 *
 * 预览的返回哨兵（图片 / mermaid 全屏预览的统一出口）：预览打开期间挂
 * useHistoryGuard，移动端手势返回 / 浏览器 back 关预览而非穿透到路由层退出页面
 * ——与 BottomSheet / 画板同一纪律（见 drawerHistoryGuard 头注释）。仅接管默认
 * （非受控）preview；消费方自带 open/onOpenChange 时尊重其控制权，哨兵职责随
 * 控制权走。
 */

import { useState } from 'react'
import { Image } from 'antd'
import type { ImageProps } from 'antd'
import { useHistoryGuard } from '@/core/hooks/useHistoryGuard'

export function AppImage({ preview, ...rest }: ImageProps) {
    // 受控开关：预览 open 期间为 true，驱动哨兵推/弹
    const [open, setOpen] = useState(false)
    const ownControl = typeof preview === 'object' && preview !== null
        && (preview.open !== undefined || preview.onOpenChange !== undefined)
    const merged = preview === false
        ? false
        : {
            cover: false as const,
            ...(typeof preview === 'object' && preview !== null ? preview : {}),
            // 未自带受控才接管（true/undefined/对象无受控字段都算）：open/onOpenChange 落
            // 本组件 state，antd 点击/遮罩/Esc 全经 onOpenChange
            ...(ownControl ? {} : { open, onOpenChange: setOpen }),
        }
    useHistoryGuard(preview !== false && !ownControl && open, () => setOpen(false))
    return <Image {...rest} preview={merged} />
}
