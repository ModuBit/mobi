---
name: hindsight-coding-agent
description: Use Mobi-managed Hindsight project memory when the user asks to retrieve, record, or correct durable findings. For configuration and diagnostics, use hindsight-coding-agent-setup.
---

<!-- 基于 @vectorize-io/hindsight-coding-agents 0.9.1 的日常使用技能，按 Mobi 托管语义改写。 -->

# Hindsight Coding-Agent Memory

Mobi selects the bank and project scope for each session from its memory settings. Multiple workspaces can share a bank without sharing the same recall scope. Recall injection and transcript write-back depend on those settings and the health of the Hindsight connection. For configuration and diagnostics, see `hindsight-coding-agent-setup`.

## Retrieving

- `hindsight_search_pages(query)` searches project memory for conventions, decisions, and prior work.
- `hindsight_read_page(page_id)` and `hindsight_list_pages` retrieve full pages or list what is available.
- `hindsight_reflect(query)` synthesizes observations across memory; it is slower than page search.
- When memory contributed to an answer, credit it with `🧠 From Hindsight memory (<page>): …`. Verify claims against current code or other primary evidence when available.

## Recording with the user's authorization

- If transcript write-back is enabled, the plugin handles the conversation at session end. Do not claim it succeeded unless verified.
- When the user asks to remember a durable finding, use `hindsight_ingest_document(title, content)` in the session's configured scope. Do not send credentials or unrelated private material.
- For an initiative the user asks to track, use `hindsight_capture_initiative(title, summary)`. On material changes, pass the existing `page_id` to update that page rather than creating a duplicate.
- For a verified correction the user wants recorded, describe the outdated claim, what is now true, and the supporting evidence.
- If write tools are unavailable, say so. Do not bypass that setting by calling the backing server directly.
