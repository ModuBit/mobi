# OpenUI 暂未迁移的 48 个组件

本清单只列仍保留上游实现的组件。不含已复用 Mobi 基础件的 14 项、Mobi 专用实现的 13 项，也不含随父组件使用的 20 个子项或参数。记录现状，不代表待办或迁移承诺。

## 有相似控件，但不等价（18 项）

已有可参考的 Mobi 实现，但尺寸、值协议、交互或布局有差异，不能直接替换。例如，Mobi 的 `RadioCards` 只做单选，不能覆盖 `OptionCards` 的多选；Mobi 的 `Chart` 覆盖部分图形，但不等同于各上游组件的参数约定。

| 类型 | OpenUI 组件 | 数量 |
| --- | --- | ---: |
| 按钮 | `IconButton`、`Buttons` | 2 |
| 选择 | `OptionCards`、`Slider` | 2 |
| 展开与容器 | `Accordion`、`Card` | 2 |
| 图片与媒体 | `ImageBlock`、`ImageGallery` | 2 |
| 表格 | `Table` | 1 |
| 提示与标签 | `Callout`、`TextCallout`、`Tag`、`TagBlock` | 4 |
| 图表 | `BarChart`、`LineChart`、`AreaChart`、`PieChart`、`ScatterChart` | 5 |

## 没有现成的等价通用件（30 项）

Mobi 可能有某个页面专用的实现，但目前没有能接管这些组件完整语义的通用基础件。例如，OpenUI `Form` 同时负责运行时校验和提交上下文，不能只换成一个同名表单容器。

| 类型 | OpenUI 组件 | 数量 |
| --- | --- | ---: |
| 正文、标题与图标 | `CardHeader`、`TextContent`、`InlineHeader`、`Label`、`Text`、`BoldText`、`Icon` | 7 |
| 布局与导航 | `Stack`、`Steps`、`Carousel`、`Separator` | 4 |
| 表单与编辑 | `Form`、`DatePicker`、`EditableTable` | 3 |
| 图表 | `RadarChart`、`HorizontalBarChart`、`RadialChart`、`SingleStackedBarChart` | 4 |
| 列表、图文与指标 | `EntityList`、`ListBlock`、`IconText`、`ImageText`、`ImageTextLarge`、`MetricIndicatorInline`、`MetricIndicatorWithStrikethrough` | 7 |
| 组合卡片 | `SnippetCardBlock`、`OverviewCardBlock`、`ContextCardBlock`、`CompositeCardBlock`、`VisualCardBlock` | 5 |
