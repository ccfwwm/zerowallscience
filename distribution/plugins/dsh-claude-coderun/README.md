# @zerowall/dsh-claude-coderun

English | [中文](README.zh.md)

## Summary

The plugin bundles Anthropic Claude Agent SDK `0.3.358`. The CLI version is configured independently.

Use available AI Cloud models directly and switch between Claude Code and Codex in one chat.

## Use

Choose a model and reasoning level from the composer or `/model`. All compatible synchronized groups are available immediately, including after an upgrade.

The model and reasoning effort follow the chat unless you set a preference under Settings → Claude Code or Settings → Codex. Delegations use the most recent request for that assistant in the current chat. On first use, an explicit new chat preference takes priority, followed by a compatible model from the same group or the available catalog. A pending switch does not change the running task. An explicit choice in the composer takes precedence. Signing out clears account-specific model preferences. Codex also offers default reasoning effort, automatic installation and updates, and a startup timeout from 15 to 180 seconds. The selected model must support the chosen effort.

After the first managed turn, switch between Codex and Claude Code in the mode menu or choose another available group on the same account and gateway in the model menu. Both preserve the conversation and draft. The menu shows the rate. A change during a run applies to the next new turn. Existing queued messages retain their selection. You can stop the current turn before sending. If a model is unavailable, the composer keeps the draft. The app never switches groups on failure.

Consecutive turns on one route reuse its native thread. Changing group or assistant starts a new native thread from the application history, including intervening replies, tool results and available attachments. This can increase input costs. Private reasoning and tool arguments are omitted. The current workspace and permission policy stay in effect. Check the original run if delivery is uncertain.

See the [retained migration reference](migration-reference.md) for detailed workflows and historical platform requirements. The package manifest owns current dependency versions.

Managed Claude Code uses Messages and Codex uses Responses. The catalog filters candidates. The gateway determines actual support. Claude Code also accepts manual Anthropic Messages routes. The SDK appends the Messages path. The selected model and credentials take precedence over local overrides, fallback models and key or header helpers. Local permission settings remain in effect. Use Claude Code 2.1.327 or later for settings delivery during initialization. Smart collaboration defaults to on. Each assistant may send the necessary task context to the other available group. Groups bill independently. Turning collaboration off blocks new delegations. Stop active tasks in the task panel.

Codex defaults to 0.180.0 in a private directory. Set `codexVersion` and `codexStartupMs` (default 45000 ms) in the plugin configuration. Each turn sends the selected model ID. If the runtime reports a different model, the turn stops without retrying. The native sandbox is read-only. Writes go through Host tools and session approvals. Main threads resume with their original route and directory. Child threads are ephemeral. If a submission has an unknown outcome, inspect the workspace and start a new chat.

New Claude Code sessions default to `5m` prompt-cache retention for both the main conversation and Claude subagents. Each setting accepts `5m`, `1h` or `auto`. A saved value applies to new sessions, and external TTL overrides retain precedence.

Runtime preparation uses the Desktop carrier's standalone Node and pnpm paths, never a personal Claude installation. Installer scripts receive the bundled Node directory first in PATH; a flat private dependency layout keeps Windows lifecycle-script directories short. Defaults are CLI `2.1.358`, HTTPS registry `https://registry.npmmirror.com` and `autoInstall: true`; these are plugin Config fields. Storage defaults to `DSH_HOME/zerowall/claude-code/runtime`, with `runtimeRoot` or `ZEROWALL_CLAUDE_RUNTIME_ROOT` overrides. Status refresh runs a bounded version probe without installing or moving the activation pointer. Install, automatic startup and session startup share preparation. Automatic preparation updates an older runtime to the configured version. An explicit rollback stays active until the target changes. A failed install preserves the active generation. Exit cancels the installer tree and awaits termination; explicit uninstall persists automatic-install suppression, and manual installation restores it.

## Development

Run `pnpm run zerowall:build` from the repository root to compile the plugins. The ZeroWall Science desktop workflow on GitHub Actions builds the archives and verifies installation in an isolated directory.

Keep the package LICENSE and any third-party notices with redistributions.

Claude uses the current conversation’s Host tool bridge for MCP, including on-demand capability discovery. The session plugin directory contains enabled Skills with relative resources intact, including resources copied from the Desktop ASAR archive for the native CLI. External MCP credentials and direct connection settings remain with the Host. Host tool NAME is called as mcp__zerowall__NAME; Skills rewrite MCP references to the same bridge names. Registry changes refresh scoped tool schemas; newly enabled Skills are projected after tool operations.
