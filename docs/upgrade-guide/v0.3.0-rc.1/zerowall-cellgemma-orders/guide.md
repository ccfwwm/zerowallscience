---
kind: upgrade-guide
description: CellGemma replaces direct GPU sessions with account-bound orders.
---

# CellGemma orders

English | [中文](guide.zh.md)

## Change

ZeroWall Science users now access CellGemma through the desktop `cellgemma` tool. The previous session links and job tools are retired. New orders use the signed-in AI Cloud account. Existing downloads remain available locally.

## Migration

1. Save any pending results from old sessions before the service switches over. Keep the original files.
2. Update the desktop, AI Cloud and MCP plugins, and install `zerowall-cellgemma` 2.0.0.
3. Sign in to AI Cloud. Review automatic billing and spending alerts in the account settings.
4. Run `quote` to verify the price and authorization without launching a GPU. Keep the `order_id` of any subsequent order for `status` and `billing`.
