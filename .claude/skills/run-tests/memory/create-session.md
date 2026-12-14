---
name: create-session
description: 创建会话 — 项目即环境（可搜索下拉选项目 / 下拉底部新建项目 / 发消息即建 / 权限模式显式选 auto）
metadata:
  type: recipe
  last_verified: 2026-12-10
---

# 创建会话（项目即环境）

2026-08-14 起：新建会话**必须选项目**，机器与工作目录从项目派生（primary folder），
不再有机器选择器和目录输入框（PathCascader 已删除，web 暂不支持创建游离会话）。

## 步骤

1. 进入 `/sessions/new`（侧边栏 New Chat / 项目组「+」 / Logo 点击均可）
2. 项目下拉（placeholder "Search and select a project"）可搜索按名称过滤
3. 选中项目 → 下拉下方出现只读回显行（`机器名 · ~/主目录`），消息框从 disabled 变 enabled = gate 通过
4. **检查权限模式下拉（Sender 左下角），非 auto 则显式切回 Auto**——见下方「权限模式残留」
5. 有正文时发首条消息即创建；要验证空白创建，不输入正文，直接点右下角「创建会话」（`aria-label`）。

## 空白创建的首屏配置

选非默认模型、权限、推理档位和输出风格后直接创建，不发送消息。点击前订阅同源 `/api/events?all=true&visibility=visible`，等到 `connection-changed`；收集当前新会话的第一条 `session-added` 与首次详情响应，并在 rAF 记录详情页输入区首帧。三处与提交值对账，不能只等最终画面：模型 ID 和显示名指向同一模型即可；会话页权限、风格收起态仅显示图标（YOLO 为火箭，Concise 为左对齐文本），不能只断言文字。

## 权限模式残留（2026-09-06）

权限模式偏好存 Chrome profile 的 localStorage（`savePreferredPermissionMode`），
且**会被跨次 E2E 残留**：跑过 [[plan-mode-verify]] 类用例后（切到 plan 会 save），
之后每次创建会话都默认 plan——不是产品默认值问题（`loadPreferredPermissionMode`
无偏好时返回 auto）。所以创建会话前一律显式确认/选 Auto；需要弹审批/plan 的
用例（[[plan-mode-verify]]、审批链路验证）再显式切到对应模式。

操作：Sender 权限模式下拉（a11y snapshot 中 combobox，当前值文案如 "Plan Mode"）
→ snapshot 拿 uid click → listbox option 文本匹配 "Auto" → evaluate click 或 uid click。

## 无项目时

空白实例在 PC 和 Mobile 都直接显示「选择项目文件夹并开始」；点开表单，输入主目录后提交，即**自动选中**并显示消息框。已有工作区时仍可从下拉底部新建。见 [[create-project]]。

## URL 预选

`/sessions/new?workspaceId=<id>`（项目组「+」入口）：**2026-11-08 实测 `?projectId=` 已失效**（页面加载后 combobox 仍空，须手动点开下拉选项目；选中后 URL 翻转为 `?workspaceId=`），projects 缓存就绪后是否恢复自动选中未复验。`?cwd=` 已从路由移除。

## 坑

- 目录由项目 primary folder 决定，无手输；folders 真实性由 hub 校验
- 权限模式残留（见上）：会话进 plan 的第一嫌疑，先查下拉当前值再排查代码
- 输入操作通用规范见 [[input-box]]


## spawn API 直建（绕过 UI）

`POST /api/sessions/spawn`（cookie 认证）：`{"directory":"~/workspace/demo","permissionMode":"acceptEdits"}`。
**`workspaceId` 传 `null` 会 Invalid body**（schema 是 `z.string().optional()` 不收 null，2026-11-14 实踩）——不归属工作区就整个键省掉。就绪后等 ~6s 再发消息（CLI 未起时消息静默排队）。
