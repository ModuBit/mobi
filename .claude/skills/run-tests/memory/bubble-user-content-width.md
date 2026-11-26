---
name: bubble-user-content-width
description: 用户气泡 content 收缩语义（align-self flex-end）——header 附件层拉宽 body 时短文字不被拉伸；探针与回归断言
metadata:
  type: recipe
  last_verified: 2026-11-23
---

# 用户气泡 content 宽度（附件层拉宽问题）

## 机制（2026-11-23 定案）

antdx Bubble DOM：`.ant-bubble`（flex row-reverse, width 100%）> `.ant-bubble-body`（**flex column，cross 轴默认 stretch**）> header + content + footer。body 是 flex item（fit-content = max(header 自然宽, content 自然宽)）。

- header 槽附件层（文件卡 FileCard / 图片组 / 引用 chip）比正文宽 → body 被拉宽 → content 被 stretch 到 body 宽 → **短文字气泡右侧大空白**（实锤：268px 文件卡把「先提交」气泡从 73px 拉到 268px）
- 修复：`BUBBLE_ROLES.user.styles.content.alignSelf = 'flex-end'`（bubbleRoles.ts，antdx styles.content 内联到 `.ant-bubble-content`）——一并解除 stretch 并靠右；root 槽不设（保留库对 end 行的 15% 对侧留白）
- 长文本零影响：fit-content = min(max-content, body 宽)，长文本仍占满换行
- 用户报「有 min-width 么」——**没有 min-width**；antd.css 仅有的 `min-width:80%` 锚 bubble-has-tool（assistant 工具气泡）

## E2E 探针（造场景：纯文本 / 引用 chip / 文件卡三条短消息）

```js
const bubbles = [...document.querySelectorAll('.ant-bubble.user-msg-bubble')]
const cr = el => el?.getBoundingClientRect().width
bubbles.map(b => {
  const body = b.querySelector(':scope > .ant-bubble-body')
  const content = body?.querySelector(':scope > .ant-bubble-content')  // ⚠️ content 在 body 下，别从 bubble 直查
  return { bodyW: cr(body), contentW: cr(content), alignSelf: content?.style.alignSelf }
})
// 断言：三条 contentW 均 ≈ 73（文字宽）；alignSelf === 'flex-end'
// 长文本回归：往 content .x-markdown 注入长 <p> → contentW 占满可用宽 → 还原
```

## 坑

- **E2E 复现要带附件层 header**：纯文本短消息复现不了（content fit-content 正常收缩）——先 DOM 注入宽 header 验证机制，再走真实附件（AttachPanel upload_file）复现
- **会话 running 时 composer 提交不可靠**：发送按钮变停止键；Enter（type_text submitKey / press_key / 合成 keydown）多次静默不发也不落库——造素材改走 `POST /api/sessions/:id/messages`（落库 queued，下回合消费，UI 出排队悬浮条+线程气泡）
- API 直发的消息 lifecycle=queued 时 web 线程渲染时有时无（SSE 回显竞态），reload 后看 queued 悬浮条即可
- 附件探针文件要放 workspace roots 内（upload_file 沙箱限制 /tmp 与外部路径拒绝）
