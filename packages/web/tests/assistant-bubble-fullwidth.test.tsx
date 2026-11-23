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

import { describe, it, expect, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import { ConfigProvider } from 'antd'
import { Bubble } from '@ant-design/x'
import { BUBBLE_ROLES } from '@/ui/base/display/bubbleRoles'

/**
 * 回归守卫：assistant 气泡贯穿整列（清 antdx Bubble 内置 15% 对侧留白）
 *
 * 背景：antdx Bubble 对 start 行内置 padding-inline-end: 15%（对侧留白），
 * assistant 气泡内容右侧因此始终空出 ~15% 宽的一条，看起来「不贯穿」。
 * d09f87ed 只删了本工作区自加的 5%，antdx 内置 15% 仍在——2026-09-20 实测
 * computed padding-right 169px 才定位到真根因。
 *
 * 修复在 BUBBLE_ROLES.assistant 的 styles.root。本测试渲染真实 Bubble 断言
 * 内联样式落到根元素——能捕获 antdx 升级后 slot 改名 / styles 不再落到
 * `.ant-bubble` 根元素等「配置还在但机制断了」的回归（复述配置的同义反复测不到）。
 */
describe('assistant 气泡贯穿守卫', () => {
    afterEach(cleanup)

    const wrapper = ({ children }: { children: React.ReactNode }) => <ConfigProvider>{children}</ConfigProvider>

    it('styles.root 的 paddingInlineEnd=0 落到气泡根元素（内联样式胜过库 15% 规则）', () => {
        const { container } = render(
            <Bubble {...BUBBLE_ROLES.assistant} content="hello" />,
            { wrapper },
        )
        const root = container.querySelector('.ant-bubble')
        expect(root).not.toBeNull()
        // jsdom 反映内联样式：若 antdx 改了 root slot 语义，这里会断
        expect(root!.style.paddingInlineEnd).toBe('0px')
    })

    it('user 的 styles.root 不覆盖对侧留白（库 end 行 15% 留白保留，维持右对齐视觉）', () => {
        // 断言语义而非「styles 不存在」：user 只收口 content 对齐（见下条），root 留白规则
        // 必须不动——若未来 root 被误设 0，库的 15% 对侧留白会消失、用户气泡不再与列右缘对齐
        expect(BUBBLE_ROLES.user.styles?.root).toBeUndefined()
    })

    it('user 的 styles.content alignSelf=flex-end 落到 content 元素（附件层拉宽 body 时短文字不被拉伸）', () => {
        // 机制：body 是 flex column（cross 轴默认 stretch），header 附件层（文件卡等）比正文
        // 宽时把 body 拉宽，content 被 stretch 到 body 宽——短文字气泡右侧大空白。
        // 渲染真实 Bubble 断言内联样式落到 content 元素（同 assistant 用例的机制级断言）。
        const { container } = render(
            <Bubble {...BUBBLE_ROLES.user} content="hi" />,
            { wrapper },
        )
        const content = container.querySelector('.ant-bubble-content')
        expect(content).not.toBeNull()
        expect(content!.style.alignSelf).toBe('flex-end')
    })
})
