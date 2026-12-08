---
name: plugin-compatibility-verify
description: 插件详情版本拒绝验收——同版真实 CLI、隔离市场缓存、正常对照，不启动聊天
metadata:
  type: recipe
  last_verified: 2026-12-09
---

# 插件详情版本拒绝

1. 用真实 Claude Code 和隔离 `HOME` / `CLAUDE_CONFIG_DIR` 准备已登记的 Git 市场缓存。先安装兼容插件，之后只把**已装缓存**的 `.claude-plugin/plugin.json` 中 `engines["claude-code"]` 改成 `>=99.0.0`，保留同市场正常对照。直接安装不兼容样本会被拒绝；`source: directory` 是豁免对照，不是拒绝样本。
2. 复制 fixture 到新隔离根时，同时改 `installed_plugins.json` 的 `installPath` 和 `known_marketplaces.json` 的 `installLocation`，用真实绝对路径（macOS `/private/tmp`）。预检 `claude plugin list --json`：目标同一行有 `enabled: true` 和 `errorDetails[].type=engine-range-unsatisfied`，正常对照无此类型。CLI 2.1.337 会在同 ID 的多个安装行复制错误，正例用唯一安装。
3. 用 [[env-bootstrap]] 的隔离 profile 起 daemon 和 Web；设置隔离 `CLAUDE_CONFIG_DIR`，不继承宿主 `MOBI_*`。源码模式默认使用 SDK 平台包里的 CLI，macOS arm64 和 SDK 0.3.337 已实测不需要 `MOBI_CLAUDE_PATH`。回环假 key，不创建会话、不请求模型。
4. 浏览器登录 → `/settings/plugins` → 个人。列表不应请求 `GET /api/plugins/compatibility`；点拒绝样本后，详情仍显示「已启用」，且提示含 `2.1.337` 与 `>=99.0.0`。点「返回插件列表」再点正常样本，确认该详情请求返回 200 后无告警（可核对 daemon HTTP 日志）。
5. 桌面和 390px 明暗两档截图：浅色必须在应用菜单（或登录页）实际切换；默认应用主题是暗色，只改 CDP `prefers-color-scheme` 不够。用 `document.documentElement.dataset.theme` 验证档位。窄屏提示允许换行，检查没有横向溢出。
