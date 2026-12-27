---
kind: upgrade-guide
description: ZeroWall Science 9.3.0 changes plugin recovery, AI Cloud synchronization, and CellGemma job submission.
---

# ZeroWall Science 9.3.0

English | [中文](guide.zh.md)

## Change

ZeroWall Science 9.3.0 uses the locally encrypted AI Cloud credential cache during normal startup and model selection. It contacts Sub2API when the user signs in, explicitly refreshes models, or the cached key is rejected or missing. Plugin updates on macOS use the same signed update path as other Desktop targets. A failed business-plugin generation remains recorded and the Plugins page can disable that generation and prepare a restart into bundled features. CellGemma batch jobs keep the original request id for safe retries, resume status from `.cellgemma-checkpoint.json`, and download verified result assets locally while computation remains remote.

## Migration

1. Update the Desktop to ZeroWall Science 9.3.0 and update the AI Cloud and MCP plugins to their 9.3.0-compatible releases.
2. Sign in once after upgrading. Existing encrypted credentials are reused afterward. Use the model refresh action when you intentionally want to contact Sub2API.
3. If the Desktop reports a failed feature activation, open Plugins, choose the recovery action, and restart. The failed generation is retained for diagnostics until the repair is prepared.
4. For CellGemma retries, reuse the original `request_id`. Keep the workspace containing `.cellgemma-checkpoint.json` and the `downloads/<order_id>` directory so status polling can resume without re-downloading verified files.
