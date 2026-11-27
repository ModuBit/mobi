---
name: openui-gallery-verify
description: OpenUI 检阅台同屏比较与历史消息验收，避免把宿主界面字体误当聊天正文字体
metadata:
  type: recipe
  last_verified: 2026-11-27
---

# OpenUI 检阅台验收

1. 按 [[env-bootstrap]] 启动并登录后，打开 `/__openui-gallery`。默认选项是原生／围栏同屏；用页内主题按钮切换浅色、深色，移动档用 `390x844x2,mobile,touch`，至少一轮打开减弱动效。
2. 读两侧同文案段落的 `fontFamily/fontSize/lineHeight/fontWeight`；卡片比 border、radius、background、padding；按钮读本体与 `[data-button-surface]` 两层，不能只读透明的按钮本体。按住原生复用按钮时，rAF 采样本体与底面宽，底面最小约 `0.96`，本体宽不变。
3. 默认样例在 OpenUI 一侧依次点「保存」「预览」，本地回执应依次刷新，不出现结算按钮。「完整消息」用空表单预验证（不得出现回执）；填值 → Tab → Enter 应有可见焦点并进入「保存中…」。带未结算回执切到另一页签再回来，应清回执并显示「重试保存」；重试后模拟完成，正文显示「已保存 ✓」且不留操作按钮。检阅台只走本地回执，不请求对话。
4. 「表单与选择」比较同一对单行／多行字段，空提交应显示关联到输入框的错误，不产生回执。「切换、展开与弹层」选择 OpenUI 侧的打开按钮：桌面用 Esc，移动档点头部关闭钮或「返回」，等弹层离场后同时检查 `document.activeElement === opener` 和滚动容器的 `scrollTop` 不变。用 `elementFromPoint` 验证两个操作钮能命中，面板上边界外 2px 不命中面板；移动开合用 rAF 采样 `getBoundingClientRect().top`，区分动效进行中与稳定后突跳。
5. 检阅台不是聊天宽度和字体的权威：用 `Store` 向隔离库建有工作区的休眠会话，`db.messages.addMessage(id, {role:'agent', content:{type:'output', data:{type:'assistant', message:{content:[{type:'text', text}]}}}})` 写入完整 Markdown 与历史 `openui` 围栏，再打开 `/sessions/<id>`。普通消息继承 `--font-chat`，Mobi 操作控件应取 `--font-body`；交互围栏是 `.openui-fence` 而非 `<pre>`，嵌套文档的行内代码不能落在 `<pre>` 下。把表单和按钮放进 `Card` 再验一次：上游 Card 会重新声明 `--font-chat`，控件不能随它切换。此路径验证历史视觉，不替代 [[generative-ui-verify]] 的在线消息回灌与落库恢复。
6. 下拉／单选：在「表单与选择」比较两侧的 `[role=combobox]`、`[role=radiogroup] [role=radio]` 和选中指示器的计算样式。桌面用 Enter → ArrowDown → Enter 选下拉，再用 ArrowDown 检查单选的焦点跟随。移动档从「切换、展开与弹层」进入「在面板里选范围」：打开菜单后比 `[data-radix-popper-content-wrapper]` 与 `[role=dialog]` 的计算 `z-index`（比菜单节点本身不够），再用选项中心的 `elementFromPoint` 验证入口可点、面板边界外不命中；选完应只关菜单并聚焦下拉触发器，关闭面板再归焦最外层按钮。
7. 「开关与多选」：清掉唯一选中的标签再保存应显示错误、无回执。验证 `aria-describedby` 指向的文案容器 **实际高度 > 0**；非替换 inline 元素躲过 `ResizeObserver`，只看无障碍快照会漏提示被裁的问题。让焦点停在第一枚标签，按 End 应跳过禁用项、停在最后可用项，Space 再切换。回执核对布尔对象与标签数组。移动档检查 `(pointer: coarse)` 下控件至少 `44×44`、中心可命中；CDP click 实测上报受信 `pointerType=mouse`，不替代真机触摸。桌面同节点 drag 慢按，逐帧记录 Switch 拇指宽度/位置与按钮盒，拇指拉伸而命中盒不变；切到减弱动效档核实轨道与标签底面 transition 为 `none`，退出后恢复。
8. 「页签、正文、代码与图片」：每侧量页签视口、图框、图片和代码栏的边界，列本身的 `scrollWidth` 不应大于 `clientWidth`；检阅台的 grid 列和其内部网格都需要 `minmax(0, 1fr)`。在 OpenUI 的末项按 ArrowRight 回首项；再 Tab 到右箭头，Enter 滚到端点时焦点仍在按钮，再 Tab 进入面板，旧箭头才消隐。用 `elementFromPoint` 查按钮中心可命中、列外 2px 不命中轨道；减弱动效用受信按压和 rAF 确认首帧已到新滚动位置。比较两侧行内代码的字号/内衬及图片与 3:2 画框的上边界（XMarkdown 的 `img` 外边距会把图裁掉一截）；点复制后观察 `[data-copy-state]` 进入 `copied`，点单图不出现预览。
9. 历史消息夹具也用本地生产 Web 构建走查：大窗内打开小窗，在旧窗露出的地方以 `elementFromPoint` 确认命中新遮罩、中心命中新面板；Esc 后焦点回到旧窗的触发器。窄屏下用 `Range.getClientRects()` 数长中文与连续英文按钮的行数；带图标的长 Chips 应为单行、省略层 `scrollWidth > clientWidth`，围栏本身不得横向溢出。用 Haskell 的本名 `CodeBlock` 和别名 `hs` 的嵌套围栏检查真实 `.token`，长代码行只在自身 `pre` 里滚。**历史夹具用于按压的按钮都要显式写纯本地 `@Set`**：省略动作或传 `null` 时，旧协议默认发送按钮文案，不能拿来当无动作样本。
10. 点 OpenUI 一侧复选项「在手机上接收提醒」本身，提交确认布尔对象含 `mobile: true`；表单单选保留默认的「手动」直接提交，回执应含 `approval.value = "manual"`。单行 Input 检查 `autocomplete="off"`；不把该属性当成第三方密码管理器一定会服从的保证。
