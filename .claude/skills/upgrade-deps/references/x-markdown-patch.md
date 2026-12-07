# @ant-design/x-markdown 流式渲染升级检查

## 当前状态

`@ant-design/x-markdown@2.10.0` 的 npm 正式包已包含块级 memo 与句级动画，2.9.0 的仓库级补丁已移除。Mobi 仍使用 `Markdown.tsx` 的 `MARKDOWN_STREAMING_CONFIG.incremental: true` 显式打开块级渲染：新版只在 `streaming={true}` 的布尔预设附加默认值，传对象时沿用调用方字段。不要把撤掉补丁等同于撤掉开关。

旧补丁的背景：2.9.0 正式包在流式更新时全量重建 React 树；临时使用包含块级 memo 的上游构建，6× CPU 节流、3000 字流式用例中 >100ms 长任务从 304 个降到 4–7 个。这是历史 A/B 数据，不是 2.10.0 的实测性能。

## 后续升级检查

1. 查 npm 最新版，核对正式包 `es/XMarkdown/hooks/useStreaming.js` 的块级实现、声明中的 `incremental` 和对象形态的选项合并。
2. 核对 `marked` major：Mobi 向 XMarkdown 注入自定义 Marked tokenizer 和 renderer，保持直接依赖与 XMarkdown 的扩展接口同代。
3. 跑 typecheck、Markdown 单测及 `/run-tests` 流式浏览器走查：段落与代码块持续输出、已有块不闪、代码高亮正常。要下性能结论，再用同一素材、同一节流条件对照采样。
