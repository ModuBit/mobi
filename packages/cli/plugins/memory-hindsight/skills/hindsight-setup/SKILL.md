---
name: hindsight-coding-agent-setup
description: Configure and troubleshoot Mobi-managed Hindsight memory. Use when the user wants to enable, update or configure memory, change its workspaces or isolation, or diagnose missing recall and write-back.
---

# Mobi-managed Hindsight — Setup and troubleshooting

Mobi bundles and updates this plugin with its own releases. Configure the engine, endpoint, token, and workspace rules in **Mobi Settings → Memory**. Changes apply to new session processes. Do not run the standalone Hindsight installer or edit Mobi's generated configuration: it is an output of these settings, and replacing it can break workspace isolation.

If memory is missing:

1. Verify the engine is enabled, the endpoint is configured, and the workspace is not excluded. Check the isolation rule and the session's bank and project tag before judging search results. A session without a valid memory configuration can still chat normally.
2. Verify the session has the `hindsight` MCP server and check hook or daemon logs for errors. Hindsight hooks and the MCP server require `node` on the host. Do not print or copy the configured API token.
3. If the session predates a settings change, start a new session in the same workspace and recheck. A connected MCP server alone does not prove that transcript write-back succeeded.

For everyday use, see `hindsight-coding-agent`. Do not reset banks, delete memory, or send conversations to another endpoint as part of diagnosis.
