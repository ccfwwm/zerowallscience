---
kind: upgrade-guide
description: Use the current AI Cloud catalog for ZeroWall assistants and migrate managed delegation tools.
---

# Configure managed ZeroWall assistants

English | [中文](guide.zh.md)

## Change

The ZeroWall runner registers `zerowall-claude` and `zerowall-codex`. The experimental native-login bundles keep their own names. A managed delegation now returns the final answer in its tool result. The caller receives no second completion message. Managed assistants use the selected group and model from the current AI Cloud catalog.

## Migration

1. Update AI Cloud and the runner together. Choose any compatible synchronized model directly. Remove calls to `assistantAuthorize`. The old group list and model approvals no longer set defaults. Delegations follow the conversation. Only use `assistantSetChatDefault` when a user explicitly sets a new chat preference. Manual Messages routes no longer inherit local model overrides, fallback models or credential helpers. Use Claude Code 2.1.327 or later.
2. For managed calls, replace `claude-code` provider references with `zerowall-claude`. Use `claude_subagent` or `zerowall_codex_subagent` with `description` and `prompt`. Remove `claude_list_subagent_models` calls and per-call route overrides.
3. Read the tool result once. Disable collaboration to stop new delegations. Use the task panel to interrupt an active child.
4. Keep the original account, gateway and workspace. Use the mode or model menu to change managed assistants in the same chat.
