---
kind: upgrade-guide
description: Select an approved group for each ZeroWall assistant and migrate managed delegation tools.
---

# Configure managed ZeroWall assistants

English | [中文](guide.zh.md)

## Change

The ZeroWall runner registers `zerowall-claude` and `zerowall-codex`. The experimental native-login bundles keep their own names. A managed delegation now returns the final answer in its tool result. The caller receives no second completion message. Each managed assistant uses its own approved AI Cloud group and model.

## Migration

1. Update AI Cloud and the runner together. In Settings → Assistants and collaboration, review each group, model and rate before authorizing it on this device.
2. For managed calls, replace `claude-code` provider references with `zerowall-claude`. Use `claude_subagent` or `zerowall_codex_subagent` with `description` and `prompt`. Remove `claude_list_subagent_models` calls and per-call route overrides.
3. Read the tool result once. Disable collaboration to stop new delegations. Use the task panel to interrupt an active child.
4. To resume a bound conversation, restore its original account, group and model. Start a new chat when changing the route.
