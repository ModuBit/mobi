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
 * 内联指令的 React 侧（模式同 FootnoteComponents）：MobiDirective 按指令名路由到
 * 注册的渲染组件（quote → QuoteDirectiveMarker）；Marker 组件渲染「引用 N」上标按钮
 * （与用户消息侧「N 条引用」同一词汇，编号与 <quote index> 同源）——Context 携带批注
 * 数据（触发本轮回复的 user 消息 quote blocks，按 index 对齐），hover 看引用原文与
 * 评论、点击定位跳转源消息。
 *
 * 无目标时展示静态编号，不弹空提示、不接受点击。完整回显和非批注场景仍保留原文。
 */

import { createContext, useContext, type FC, type ReactNode } from 'react'
import { theme } from 'antd'
import { useTranslation } from 'react-i18next'
import { Quote } from 'lucide-react'
import type { ComponentProps } from '@ant-design/x-markdown'
import type { UserQuoteBlock, XmlTagHit } from '@mobi/shared'
import {
    ARTIFACT_TAG_NS,
    parseQuoteIndexAttr,
    QUOTE_TAG_NS,
    scanXmlTagHits,
} from '@mobi/shared'
import { parseDirectiveHits, parseDirectiveParams, XML_DIRECTIVE_TAG_NAMES } from '@/domain/chat/directives'
import { QuoteLocateFn, quoteOffsetsOf } from '@/core/lib/quoteLocate'
import { QUOTE_DIRECTIVE_NAME, type QuoteAnnotationLookup } from '@/domain/chat/quoteDirectives'
import { ARTIFACT_DIRECTIVE_NAME } from '@/domain/chat/artifactDirectives'
import { ArtifactDirectiveView } from '@/ui/shared/artifactDirectiveComponents'
import { AppTooltip } from '@/ui/base/interactive/AppTooltip'

interface QuoteAnnotations {
    agentId?: string
    quotes?: readonly UserQuoteBlock[]
    onLocate: QuoteLocateFn
}

export const QuoteAnnotationsContext = createContext<QuoteAnnotations | undefined>(undefined)
/** 挂在列表外，缓存的消息气泡也能响应引用来源补齐。 */
export const QuoteAnnotationLookupContext = createContext<QuoteAnnotationLookup | undefined>(undefined)

/** tooltip 内容：引用原文 + 用户评论（有则显示）。antd Tooltip 恒深色浮层，评论
 *  色不能取主题 text token（light 主题下深灰落在深色浮层上不可读，2026-09-23 验收），
 *  用浮层前景的固定透明度分层 */
function AnnotationTooltipContent({ quote }: { quote: UserQuoteBlock }) {
    return (
        <div style={{ maxWidth: 320, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
            <div>{quote.excerpt}</div>
            {quote.comment && (
                <div style={{ marginTop: 4, color: 'rgba(255, 255, 255, 0.65)' }}>{quote.comment}</div>
            )}
        </div>
    )
}

/** 「引用 N」行内标记（默认色 tag + 引用 icon）：line-height:0 零行盒影响 + vertical-align
 *  middle 与正文垂直居中——tag 视觉溢出不参与行高，首行与其余行基线严格一致。参数由 MobiDirective
 *  从指令 attrs 解析后注入（index 缺省/非法按原文降级——伪造索引/越界/用户手打字面量） */
export const QuoteDirectiveMarker: FC<{
    index?: string; source?: string; children?: ReactNode; hasEchoBody?: boolean
}> = ({ index, source, children, hasEchoBody }) => {
    const { token } = theme.useToken()
    const { t } = useTranslation()
    const annotations = useContext(QuoteAnnotationsContext)
    const lookup = useContext(QuoteAnnotationLookupContext)
    const idx = parseQuoteIndexAttr(index)
    const quote = idx === null ? undefined
        : annotations?.agentId !== undefined ? lookup?.(annotations.agentId, idx, source)
            : source === undefined ? annotations?.quotes?.[idx - 1] : undefined
    const onLocate = annotations?.onLocate
    const linked = quote?.role === 'agent' && onLocate !== undefined

    if (!annotations || idx === null || (!linked && hasEchoBody)) {
        return <span style={{ fontSize: '0.85em', color: token.colorTextTertiary }}>{children}</span>
    }

    const marker = (
        <sup
            className="quote-directive"
            data-testid={linked ? `quote-annotation-${idx}` : undefined}
            data-quote-unavailable={linked ? undefined : ''}
            onClick={linked ? (e) => {
                e.stopPropagation()
                onLocate(quote.messageId, quoteOffsetsOf(quote))
            } : undefined}
            style={{
                // 零行盒影响方案（2026-09-23 三轮验收收敛）：整体纯 inline + line-height:0——
                // inline 非替换元素的行盒贡献只由 line-height 决定；仿 tag 的 border/background
                // 是纯视觉溢出、icon 绝对定位脱流，首行与其余行基线严格一致。
                // vertical-align 用负长度降锚：sup 默认 super 把 tag 抬到基线上方悬浮（超出
                // 段落顶 6.9px）；middle/baseline 仍偏心 -4px 且超出 2px（2026-11-08 真机
                // 对照实验，CJK 视觉中心高于 middle 锚点 baseline+x-height/2 所致）；
                // -0.35em（相对自身 0.72em 字号 ≈ 降 3.5px）tag 中心与首行视觉中心偏差
                // -0.1px、完整落在段落盒内，line-height:0 仍保证零行盒影响
                position: 'relative',
                verticalAlign: '-0.35em',
                lineHeight: 0,
                fontSize: '0.72em',
                margin: '0 2px',
                cursor: linked ? 'pointer' : 'default',
                opacity: linked ? 1 : 0.65,
                userSelect: 'none',
                whiteSpace: 'nowrap',
            }}
        >
            {/* 引用 icon 与用户消息侧「N 条引用」chip 同款（lucide Quote）；svg 是替换元素
                （高度参与行盒），必须绝对定位脱流。top:2 使 icon 与文字基线排版后的视觉
                中心对齐（top:0 时 icon 偏高 1.8px——inline 文字按基线落位，icon 锚盒顶，
                两者中心天然错位；真机实测每 +1px 下移 1px，2px 时差 +0.3px） */}
            <Quote size={10} style={{ position: 'absolute', left: 3, top: 2 }} />
            <span style={{
                display: 'inline',
                // 仿 antd 默认 Tag（border + 弱填充背景）；inline 元素的垂直 border/padding
                // 是纯视觉，不参与行盒。内距按 QuoteChip（3px 10px / gap 6px / 12px 字号）
                // 等比缩放：icon(10px, left 3) → 文字间隙 5px（padding-left 18）、右距 8px；
                // 垂直保持 1px——2px 会使 tag 高 19.5px、顶边距只剩 0.9px，行内显臃肿
                border: '1px solid var(--ant-color-border)',
                borderRadius: 'var(--radius-control-sm)',
                padding: '1px 8px 1px 18px',
                background: 'var(--ant-color-fill-quaternary)',
            }}>
                {t('chat.annotationMarker', { count: idx })}
            </span>
        </sup>
    )

    return linked ? (
        <AppTooltip title={<AnnotationTooltipContent quote={quote} />} mouseEnterDelay={0.4}>
            {marker}
        </AppTooltip>
    ) : marker
}

export function QuoteAnnotationsProvider({ agentId, quotes, onLocate, children }: {
    agentId?: string
    quotes?: readonly UserQuoteBlock[]
    onLocate: QuoteLocateFn
    children: ReactNode
}) {
    return (
        <QuoteAnnotationsContext.Provider value={{ agentId, quotes, onLocate }}>
            {children}
        </QuoteAnnotationsContext.Provider>
    )
}

/** 指令名 → 渲染组件路由表：新内联指令在此加一行（语法/去重管线单源 domain/chat/directives） */
const DIRECTIVE_COMPONENTS: Record<string, FC<Record<string, string> & { children?: ReactNode }>> = {
    [QUOTE_DIRECTIVE_NAME]: ({ index, children }) => <QuoteDirectiveMarker index={index}>{children}</QuoteDirectiveMarker>,
    [ARTIFACT_DIRECTIVE_NAME]: ArtifactDirectiveView,
}

/** XML 族 quote 标签视图：index 合法性单源 parseQuoteIndexAttr，非法按原文降级 */
const QuoteXmlView: FC<{ hit: XmlTagHit; raw: string }> = ({ hit, raw }) => {
    return <QuoteDirectiveMarker index={hit.attrs.index} source={hit.attrs.source} hasEchoBody={!hit.raw.endsWith('/>')}>{raw}</QuoteDirectiveMarker>
}

/** XML 族 artifact 标签视图：参数判定与非法降级（警示卡）单源 ArtifactDirectiveView——
 *  与 DSL 侧同语义错误同降级形态（缺 path 不再裸漏 XML 字面量进聊天流） */
const ArtifactXmlView: FC<{ hit: XmlTagHit; raw: string }> = ({ hit, raw }) => (
    <ArtifactDirectiveView path={hit.attrs.path} mode={hit.attrs.mode}>{raw}</ArtifactDirectiveView>
)

/** XML 族标签名 → 渲染组件路由表（DSL 侧 DIRECTIVE_COMPONENTS 的同构注册表）：
 *  标签清单单源 shared 族注册表，新成员在此加一行；未登记标签按原文诚实降级 */
const XML_DIRECTIVE_COMPONENTS: Record<string, FC<{ hit: XmlTagHit; raw: string }>> = {
    [QUOTE_TAG_NS]: QuoteXmlView,
    [ARTIFACT_TAG_NS]: ArtifactXmlView,
}

/**
 * 内联指令路由（XMarkdown components 映射 `mobi-directive`，该标签唯一生产方是
 * directivePlugin 的两个扩展：旧 directive DSL 形态 + XML 指令族通用形态，恒带
 * data-raw）：解码原文 → 首字符分流（DSL lead 必为冒号、XML 必为 `<`——tokenizer
 * 保证 raw 是完整 token，互不白付对方语法的扫描）→ DSL 按注册表路由、XML 按标签
 * 名路由；未注册指令与非法形态按原文诚实降级，不吞模型输出。
 */
export const MobiDirective: FC<ComponentProps<{ 'data-raw'?: string }>> = ({ 'data-raw': dataRaw }) => {
    const raw = decodeURIComponent(dataRaw ?? '')
    if (raw.startsWith('<')) {
        // tokenizer 保证标签在串首（XML_TOKEN_RE 锚定 ^），单次扫描取首个命中
        const hit = scanXmlTagHits(raw, XML_DIRECTIVE_TAG_NAMES)[0]
        const Component = hit === undefined ? undefined : XML_DIRECTIVE_COMPONENTS[hit.tagName]
        return hit !== undefined && Component !== undefined
            ? <Component hit={hit} raw={raw} />
            : <span>{raw}</span>
    }
    const hit = parseDirectiveHits(raw)[0]
    if (hit) {
        const Component = DIRECTIVE_COMPONENTS[hit.name]
        if (Component) {
            // 合法性单源：渲染与去重同走注册表 definition.parse（null = 非法，按原文
            // 诚实降级）——UI 路由零 per-directive 校验知识（review #4：parseInt 截断
            // 会把 index="1.5" 当合法 1 渲染引用钮）
            if (parseDirectiveParams(hit.name, hit.attrs) === null) return <span>{raw}</span>
            return <Component {...hit.attrs}>{raw}</Component>
        }
    }
    return <span>{raw}</span>
}
