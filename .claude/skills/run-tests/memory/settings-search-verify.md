---
name: settings-search-verify
description: PC 与移动设置搜索直达、重复聚焦及无副作用探针
metadata:
  type: recipe
last_verified: 2026-11-26
---

# 设置搜索直达

走隔离环境 [[env-bootstrap]]、[[login]]。PC 的搜索框在设置左栏；移动在 `/settings` 入口底部。深浅档用应用菜单切换，确认 `document.documentElement.dataset.theme`，不要只看 CDP 的色彩模拟值。

- 搜「震动」或「振动」，点结果后断言 `document.activeElement.id === 'notification-vibration'`，前后 `aria-checked` 不变。在移动子页返回，应恢复原搜索词。
- 搜 `API Key`，分别点 Tavily 和 DeepSeek；只有对应卡展开，焦点在 `#web-tools-key-${provider}` 的组而非输入。收起后从 PC 左栏再点同一个结果，应重开并聚焦，不多一条历史。用短移动视口复核滚动后输入与操作区可命中。
- 搜「重连」：个人视角落到 `mcp-refresh`；PC 切到没有可拨测条目的系统视角，再点结果应保留 `workspaceId=system`，聚焦 `mcp-list-refresh`。在同一 URL 再点结果仍应聚焦页头，而不是留在结果行。打开页面的 GET 是既有读取；确认没有发起强制检查或配置写请求。
- 慢配置防抢焦：PC 和移动分别拦截 `GET /api/web-tools`（Playwright route 只阻塞放行，保留真实响应），搜 `API Key` 进入 Tavily；放行前 PC 聚焦回搜索框并按方向键，移动点子页标题或空白。断言目标出现时没有 `focusin` 或 `scrollIntoView`；PC 同 URL 重选不增历史，移动返回保留 `API Key`，再选后目标可以正常聚焦。只读请求，不填密钥。
- 「地图」等仍走分区匹配；不存在词显示空态。窄屏确认底部搜索可命中，MCP 页头右缘与焦点环不出视口。焦点与点击命中分别查 `activeElement`、`elementFromPoint`，不只看 URL 或矩形。
