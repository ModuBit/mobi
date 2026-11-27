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

export const reviewTitle = '变更摘要'
export const reviewBody = '预览这次设置调整。保存以后，新开的会话将使用此配置；当前会话不会改变。'
export const reviewNote = '仅影响新会话 · Workspace / Settings'

// 使用内联静态素材，避免开发检阅台发出图片请求。
export const galleryImage = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="360" height="160" viewBox="0 0 360 160"><rect width="360" height="160" fill="#284e48"/><path d="M0 145 84 65l42 30L211 20l149 140H0" fill="#7bb4a2"/><circle cx="275" cy="44" r="24" fill="#f2d593"/></svg>')
const image = JSON.stringify(galleryImage)
export const galleryCode = "const workspace = 'demo'"
export const galleryDocument = '### 阅读现场\n\n一段 **正文**，含 `config.ts` 和列表。\n\n- 检查影响范围\n- 回到当前会话'
export const galleryTabs = ['变更概要', '改动细节', '原始配置', '影响范围', '兼容性检查', '验收记录', '后续操作']

export const openuiGalleryNonVisual = {
    Slice: '旧版饼图参数，组件自身不出画面；当前饼图签名使用标签和数值数组。',
} as const

export const openuiGalleryExamples = [
    {
        id: 'specimens',
        label: '正文、卡片与按钮',
        source: `root = Stack([title, body, note, card, actions, sunk, clear, sizes])
title = TextContent("${reviewTitle}", "large-heavy")
body = TextContent("${reviewBody}")
note = TextContent("${reviewNote}", "small")
card = Card([CardHeader("${reviewTitle}", "${reviewNote}"), TextContent("${reviewBody}")])
sunk = Card([TextContent("凹陷面 · 保存前可核对配置", "small-heavy")], "sunk")
clear = Card([TextContent("透明面 · 不额外强调")], "clear")
actions = Buttons([Button("保存", Action([@ToAssistant("保存配置")])), Button("预览", Action([@ToAssistant("预览配置")]), "secondary"), Button("取消", null, "tertiary"), Button("移除", null, "secondary", "destructive")])
sizes = Stack([Button("极小", null, "secondary", "normal", "extra-small"), Button("小", null, "secondary", "normal", "small"), Button("中", null, "secondary", "normal", "medium"), Button("大", null, "secondary", "normal", "large"), IconButton("更多", Icon("ellipsis"), null, "tertiary")], "row", "s", "center", "start", true)`,
    },
    {
        id: 'content',
        label: '内容、状态与媒体',
        source: `root = Stack([article, information, caution, media, items, entities, marks, tags])
article = MarkDownRenderer("### 阅读现场\\n\\n一段 **正文**，含 \\u0060config.ts\\u0060 和列表。\\n\\n- 检查影响范围\\n- 回到当前会话", "clear")
information = Callout("info", "等待同步", "同步完成后会自动更新。")
caution = TextCallout("warning", "需要确认", "此操作会覆盖当前草稿。")
media = Card([InlineHeader("工作区封面", "同一份固定图片素材"), Image("山形插图", ${image}), ImageBlock(${image}, "山形插图"), ImageGallery([{src: ${image}, alt: "山形插图"}]), Separator(), CodeBlock("typescript", "const workspace = 'demo'")])
items = ListBlock([ListItem("比对配置", "查看工作区设置"), ListItem("确认影响", "保留当前会话")])
entities = EntityList([{left: "文件", right: "config.ts"}, {left: "改动", right: "+12", rightVariant: "number"}])
marks = TagBlock(["工作区", "已保存"])
tags = Stack([Tag("通过", Icon("check"), "sm", "success"), Tag("待处理", Icon("clock"), "sm", "warning")], "row")`,
    },
    {
        id: 'content-adapters',
        label: '页签、正文、代码与图片',
        source: `root = Stack([tabs, article, code, image])
tabs = Tabs([${galleryTabs.map((label, index) => `TabItem("${index}", ${JSON.stringify(label)}, [TextContent(${JSON.stringify(`正在查看：${label}。`)})])`).join(', ')}])
article = MarkDownRenderer(${JSON.stringify(galleryDocument)}, "clear")
code = CodeBlock("typescript", ${JSON.stringify(galleryCode)})
image = Image("山形插图", ${image})`,
    },
    {
        id: 'forms',
        label: '表单与选择',
        source: `root = Stack([form, Label("必填项在提交时验证")])
form = Form("settings", Buttons([Button("保存配置", Action([@ToAssistant("保存配置")]))]), [nameField, note, route, radios, date, slider, cards])
nameField = FormControl("名称", Input("name", "例如：默认设置", "text", {required: true}), "这是必填项")
note = FormControl("说明", TextArea("note", "写下变更原因", 3))
route = FormControl("范围", Select("scope", [SelectItem("session", "会话"), SelectItem("workspace", "工作区")], "选择范围"))
date = FormControl("日期", DatePicker("date", "single"))
slider = FormControl("并发", Slider("limit", "discrete", 1, 5, 1, [3]))
radios = FormControl("审批", RadioGroup("approval", [RadioItem("手动", "每次询问", "manual"), RadioItem("自动", "按现有策略", "auto")], "manual"))
cards = FormControl("布局", OptionCards("layout", "single", [OptionCard("dense", "紧凑", "展示更多会话"), OptionCard("wide", "宽松", "保留更多留白")]))`,
    },
    {
        id: 'multi-choice',
        label: '开关与多选',
        source: `root = Stack([notifications, form])
notifications = SwitchGroup("notifications", [SwitchItem("完成提醒", "仅在后台时提醒", "done", true), SwitchItem("每日摘要", "汇总当天活动", "digest", false)], "card")
form = Form("preferences", Buttons([Button("保存偏好", Action([@ToAssistant("保存偏好")]))]), [checks, chips])
checks = FormControl("提醒渠道", CheckBoxGroup("channels", [CheckBoxItem("桌面", "浏览器内提醒", "desktop", true), CheckBoxItem("移动端", "在手机上接收提醒", "mobile", false)]), "可同时选择多个渠道")
chips = FormControl("关注主题", Chips("topics", "multiple", [ChipItem("ui", "界面"), ChipItem("api", "接口", Icon("code")), ChipItem("runtime", "运行时", null, true)], {required: true}, ["ui"]), "至少选一个主题")`,
    },
    {
        id: 'navigation',
        label: '切换、展开与弹层',
        source: `root = Stack([Stack([Button("打开确认面板", Action([@Set($show, true)])), Button("在面板里选范围", Action([@Set($showScope, true)]), "secondary")], "row", "s", "center", "start", true), tabs, accordion, steps, slider, modal, scopeModal])
$show = false
$showScope = false
tabs = Tabs([TabItem("summary", "概要", [TextContent("正在查看变更概要。")]), TabItem("detail", "详情", [TextContent("正在查看改动细节。")])])
accordion = Accordion([AccordionItem("review", "审查范围", [TextContent("只影响默认配置。")])])
steps = Steps([StepsItem("查看", "先阅读影响范围"), StepsItem("决策", "再确定是否保存")])
slider = Carousel([[Card([TextContent("第一张 · 会话")])], [Card([TextContent("第二张 · 工作区")])]])
modal = Modal("保存配置", $show, [TextContent("关闭后应能继续操作原页面。"), Buttons([Button("返回", Action([@Set($show, false)]), "secondary")])])
scopeModal = Modal("设置范围", $showScope, [scopeForm])
scopeForm = Form("scopePreview", Buttons([Button("完成选择", Action([@Set($showScope, false)]))]), [FormControl("面板内的范围", Select("scope", [SelectItem("session", "当前会话"), SelectItem("workspace", "整个工作区")], "选择范围"))])`,
    },
    {
        id: 'cards',
        label: '组合卡片',
        source: `root = Stack([snippets, overview, contexts, composite, visuals])
snippets = SnippetCardBlock([SnippetCardItem("s1", IconText(Icon("folder"), "neutral", "m", "工作区"), Text("text", "演示项目")), SnippetCardItem("s2", ImageText(${image}, "山形插图", "封面"), BoldText("text", "已更新"))])
overview = OverviewCardBlock([OverviewCardItem("o1", Text("text", "审查耗时"), MetricIndicatorInline("12 秒", "本轮")), OverviewCardItem("o2", Text("text", "修改文件"), MetricIndicatorInline("3", "本轮"))])
contexts = ContextCardBlock([ContextCardItem("x1", "未保存", "保留当前草稿。"), ContextCardItem("x2", Tag("待确认"), "核对范围后再选动作。")])
composite = CompositeCardBlock([CompositeCardItem("c1", ImageTextLarge(${image}, "山形插图", "变更详情"), [Text("text", "更新默认配置")], {price: MetricIndicatorWithStrikethrough("12 秒", "耗时", "16 秒"), button: Button("查看", null, "secondary")}), CompositeCardItem("c2", Text("text", "操作记录"), [BoldText("text", "已完成")])])
visuals = VisualCardBlock([VisualCardItem(BoldText("text", "工作区 A"), "v1", ${image}, Tag("示例"), "山形插图"), VisualCardItem(BoldText("text", "工作区 B"), "v2", ${image})])`,
    },
    {
        id: 'data',
        label: '数据表与图表',
        source: `root = Stack([table, editable, bars, horizontal, lines, area, radar, pie, radial, stacked, scatter, custom])
labels = ["一", "二", "三"]
values = [4, 7, 5]
series = [Series("会话", values)]
table = Table([Col("阶段", labels), Col("会话", values, "number")])
editable = EditableTable("settings", [{type: "text", key: "name", label: "名称"}, {type: "number", key: "count", label: "数量"}], [{id: "one", values: ["会话", 4]}])
bars = BarChart(labels, series)
horizontal = HorizontalBarChart(labels, series)
lines = LineChart(labels, series)
area = AreaChart(labels, series)
radar = RadarChart(labels, series)
pie = PieChart(labels, values, "donut")
radial = RadialChart(labels, values)
stacked = SingleStackedBarChart(labels, values)
scatter = ScatterChart([ScatterSeries("会话", [Point(1, 4), Point(2, 7), Point(3, 5)])])
custom = Chart("bar", [{phase: "一", count: 4}, {phase: "二", count: 7}], "phase", ["count"])`,
    },
    {
        id: 'extension',
        label: '地图、图元与沙箱',
        source: `root = Stack([map, drawing, html])
map = Map("104.066,30.573", 11, [{position: "104.066,30.573", label: "成都"}])
drawing = Svg([G([Rect(12, 12, 236, 90, "surface", "muted", 1, 1, 12), Circle(37, 38, 9, "ink"), Ellipse(72, 38, 13, 8, "muted"), Line(92, 38, 127, 38, "ink", 2), Path("M 144,46 Q 155,17 168,46", "none", "ink", 2), Polyline("180,46 191,30 204,46", "ink", 2), Polygon("215,46 225,25 235,46", "muted"), SvgText("组件检阅台", 130, 77, 16, "ink", "middle")])], "0 0 260 114")
html = HtmlView("<p style='text-align:center;font-family:system-ui'>沙箱预览 · 独立内容</p>", 80, "预览")`,
    },
    {
        id: 'message',
        label: '完整消息',
        before: `### ${reviewTitle}\n\n${reviewBody}`,
        after: '你可以先在这里预览，确认后再保存。',
        source: `root = Stack([Card([InlineHeader("${reviewTitle}", "${reviewNote}"), TextContent("${reviewBody}"), finish, Form("confirm", actions, [FormControl("备注", Input("comment", "留下一条说明", "text", {required: true}))])])])
$saveState = "idle"
actions = $saveState == "done" ? Buttons([]) : Buttons([submit, Button("取消", null, "tertiary")])
finish = $saveState == "done" ? TextContent("已保存 ✓", "small-heavy") : null
submit = Button($saveState == "running" ? "保存中…" : $saveState == "failed" ? "重试保存" : "保存", Action([@Set($saveState, "running"), @ToAssistant("保存配置")]))`,
    },
] as const
