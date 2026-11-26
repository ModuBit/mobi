---
name: openui-gallery-verify
description: OpenUI 检阅台同屏比较与历史消息验收，避免把宿主界面字体误当聊天正文字体
metadata:
  type: recipe
  last_verified: 2026-11-26
---

# OpenUI 检阅台验收

1. 按 [[env-bootstrap]] 启动并登录后，打开 `/__openui-gallery`。默认选项是原生／围栏同屏；用页内主题按钮切换浅色、深色，移动档用 `390x844x2,mobile,touch`，至少一轮打开减弱动效。
2. 读两侧同文案段落的 `fontFamily/fontSize/lineHeight/fontWeight`；卡片比 border、radius、background、padding；按钮读本体与 `[data-button-surface]` 两层，不能只读透明的按钮本体。按住原生复用按钮时，rAF 采样本体与底面宽，底面最小约 `0.96`，本体宽不变。
3. 「完整消息」用空表单预验证（不得出现回执）；填值 → Tab → Enter 应有可见焦点并进入「保存中…」。模拟失败后能重试，模拟完成后正文显示「已保存 ✓」且不留操作按钮。检阅台只走本地回执，不会请求对话。
4. 「表单与选择」比较同一对单行／多行字段，空提交应显示关联到输入框的错误，不产生回执。「切换、展开与弹层」选择 OpenUI 侧的打开按钮：桌面用 Esc，移动档点头部关闭钮或「返回」，等弹层离场后同时检查 `document.activeElement === opener` 和滚动容器的 `scrollTop` 不变。用 `elementFromPoint` 验证两个操作钮能命中，面板上边界外 2px 不命中面板；移动开合用 rAF 采样 `getBoundingClientRect().top`，区分动效进行中与稳定后突跳。
5. 检阅台不是聊天宽度和字体的权威：用 `Store` 向隔离库建有工作区的休眠会话，`db.messages.addMessage(id, {role:'agent', content:{type:'output', data:{type:'assistant', message:{content:[{type:'text', text}]}}}})` 写入完整 Markdown 与历史 `openui` 围栏，再打开 `/sessions/<id>`。普通消息继承 `--font-chat`，Mobi 操作控件应取 `--font-body`；围栏外层 `<pre>` 的继承则是另一套 `--font-mono`，不能用它作对照。把表单和按钮放进 `Card` 再验一次：上游 Card 会重新声明 `--font-chat`，控件不能随它切换。此路径验证历史视觉，不替代 [[generative-ui-verify]] 的在线消息回灌与落库恢复。
