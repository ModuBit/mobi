---
name: openui-profile-verify
description: openui prompt 档位（名录/签名分层）E2E 对比——探针脚本 / regenerate 切档 / transcript 解析坑 / 浏览器告警抽样
metadata:
  type: recipe
  last_verified: 2026-12-09
---

# openui prompt 档位对比验证

验证「核心段形态」（组件签名常驻 vs 名录+检索）对生成质量的影响。2026-10-19 三档对比 + 四项瘦身裁决落定 c 档（详见 docs/architecture/web/openui.md「prompt 形态 v2」）。

## 切档与跑批

1. `bun run packages/session/scripts/generate-openui-prompt.ts --profile=c --stdout` 导出默认提示，`--profile=d --stdout` 或 `--profile=e --stdout` 导出候选。候选禁止覆盖默认产物。并行工作时用独立源码副本、独立 HOME 和端口走 bootstrap；不要在共享工作区切档。用 `git archive HEAD` 起副本，显式复制本票未提交对象；包内依赖复制保留 workspace 相对 symlink，根部链接包缓存，避免 session 实际加载主工作区源码。
2. 在同一隔离 Web/daemon 中，通过浏览器登录、创建空工作区，从「工作区 +」新建配对会话并发送同一题。先让 c 档所有会话的首请求启动，再在**副本**替换 OpenUI 段为导出文本，后续新会话即进候选档，不必重启 daemon。可在副本 `systemPrompt.ts` 从隔离文件读取实验段，只换该文件以免触发 Web HMR。每例对账 transcript 首个 `api-request-shape.shape.system[].text` 确认真实注入（不要通过 `customSystemPrompt` 追加候选，否则基线常驻段仍在）。
3. 最小题组：纯文字问题、带必填及状态的表单、含图与卡的组合周报、指定低频 `RadarChart`。首轮用量按原生 `assistant.message.id` 去重并区分输入、缓存读/写、输出；请求数数 `api-request`，工具按 `tool_use.id` 去重（区分 `Skill` 各技能、签名、ToolSearch、改名）。首可见内容从浏览器发送手势计时；不要与 `result.duration_ms` 或 SDK 首 token 混算，图表/表单懒加载与标签前后台会影响首可见时间。
4. **SDK 成功 ≠ 渲染成功；本地确认 ≠ 回传成功**：无效 `root` 可以让整块不显示，图仍显示也可能有参数被丢弃；只有 `Set` 的按钮可在本地显示「报名成功」，却没有后续消息。点击提交后，确认有 `sentFrom: 'openui'` 的用户消息，再对账 `meta.openuiFormState`、动作文本和模型回执，三者可不一致。先冻结首轮用量，再点表单；额外提交回合不计首轮。2026-12-09 的样本见 `.scratch/openui-prompt-ab-2026-12-09.md`（c/d）和 `.scratch/openui-prompt-ce-2026-12-09.md`（c/e）。

## transcript 解析坑

- **消息结构三层套**：`m.content.content.data.message.content[]`（外层 role/content/meta 信封 → output 信封 → CLI message）；
  user 行 `m.content` 直接是块数组——先判 `Array.isArray`。
- **Skill 注入文本带官方示例 fence**（`root = RootComp(...)` 骨架）：取 fence 必须取**最后一个** text block 的匹配，
  取第一个会把 skill 文档里的示例当成模型输出（fenceLen=101 / RootComp 假象就是这么来的）。
- `openui-lang` fence 用 ` /```openui-lang\n([\s\S]*?)```/ ` 提取。

## 浏览器告警抽样

封口渲染错误内联提示「交互 UI 有 N 处无效语句已被忽略」——SPA 路由切会话（pushState+popstate）后等 3-4s（openui chunk 懒加载），
扫 `main` innerText 含「无效语句」即有丢弃语句；逐条错误在其后列表。

## 已知环境坑（引用既有 memory）

- bootstrap 常驻期间被 kill → trap 清空 `~/.mobi-e2e`（含 map keys）——重启环境用 setsid 完全脱离，见 [[env-bootstrap]]
- 宿主 `MOBI_API_URL` 泄漏让 vite proxy 指错：重启 web dev 必须 `env -u` 清单，见 [[env-bootstrap]]
- 登录 token `e2e-test-token-mobi`（POST `/api/auth` body 字段名是 `accessToken`）
