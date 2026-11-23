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

/** Bubble.List role 配置 */
export const BUBBLE_ROLES = {
    assistant: {
        placement: 'start' as const,
        variant: 'borderless' as const,
        // assistant 气泡贯穿整列：清掉 antdx Bubble 对 start 行内置的 15% 对侧
        // 留白（库规则非 !important，root 语义槽位内联样式直接胜出，作用域精确到
        // 角色——不用全局 CSS !important，Drawer 经展开自动一致）。
        // 守卫测试：tests/assistant-bubble-fullwidth.test.ts
        styles: { root: { paddingInlineEnd: 0 } },
    },
    user: {
        placement: 'end' as const,
        // content 收缩到自身自然宽并靠右：body 是 flex column（cross 轴默认 stretch），
        // header 附件层（文件卡/图片组/引用 chip）比正文宽时会把 body 拉宽，content 被
        // 拉伸到 body 宽——短文字气泡右侧出现大片空白（2026-11-23 用户报，E2E 复现实锤：
        // 268px 文件卡把「先提交」气泡从 73px 拉到 268px）。align-self: flex-end 一并解除
        // stretch 并靠右；长文本 fit-content=min(max-content, body 宽) 占满 body，不受影响。
        // root 槽保持不设——库对 end 行内置的 15% 对侧留白保留（与 assistant 相反）。
        styles: { content: { alignSelf: 'flex-end' } },
    },
    system: {
        variant: 'borderless' as const,
        styles: { content: { paddingBlock: 0, minHeight: 'auto' } },
    },
    divider: {
        dividerProps: {
            variant: 'dashed' as const,
            style: { borderColor: 'var(--ant-color-border)' },
        },
    },
}
