# @zerowall/dsh-claude-coderun

English | [中文](README.zh.md)

## Summary

The plugin bundles Anthropic Claude Agent SDK `0.3.330`. The CLI version is configured independently.

Claude Code runtime. Preserves the customized Claude CLI, native session recovery, permissions, Skills and MCP bridges, and usage statistics. Open the plugin configuration to manage its isolated runtime, account and model; the CLI is detected and prepared automatically in the background, independently of AI Cloud login.

## Use

ZeroWall Desktop selects this package from its installation manifest. Open Plugins → Claude Code runner to inspect the runtime status, install or update the CLI, or manage plugin settings. Choose Claude Code from the conversation mode picker to use it in a conversation. ZeroWall Science 9.2 targets DSH 0.4.1-alpha.1 and Node.js 24.22.3. Preserve existing configuration and data when updating.

See the [retained migration reference](migration-reference.md) for detailed workflows and historical platform requirements. The package manifest owns current dependency versions.

In Claude Code mode, AI Cloud models use the selected group's Sub2API Messages endpoint (`POST /v1/messages`), including models that use OpenAI or Gemini protocols in standard mode. The gateway decides whether the group supports Messages for the selected model. For manually configured providers, select an Anthropic Messages route.

New Claude Code sessions default to `5m` prompt-cache retention for both the main conversation and Claude subagents. Each setting accepts `5m`, `1h` or `auto`. A saved value applies to new sessions, and external TTL overrides retain precedence.

Runtime preparation uses the Desktop carrier's standalone Node and pnpm paths, never a personal Claude installation. Installer scripts receive the bundled Node directory first in PATH; a flat private dependency layout keeps Windows lifecycle-script directories short. Defaults are CLI `2.1.309`, HTTPS registry `https://registry.npmmirror.com` and `autoInstall: true`; these are plugin Config fields. Storage defaults to `DSH_HOME/zerowall/claude-code/runtime`, with `runtimeRoot` or `ZEROWALL_CLAUDE_RUNTIME_ROOT` overrides. Status refresh runs a bounded version probe without installing or moving the activation pointer. Install, automatic startup and session startup share preparation. Failed candidates preserve the active generation. Exit cancels the installer tree and awaits termination; explicit uninstall persists automatic-install suppression, and manual installation restores it.

## Development

Run `pnpm run zerowall:build` from the repository root to compile the plugins. The ZeroWall Science desktop workflow on GitHub Actions builds the archives and verifies installation in an isolated directory.

Keep the package LICENSE and any third-party notices with redistributions.

Claude uses the current conversation’s Host tool bridge for MCP, including on-demand capability discovery. The session plugin directory contains enabled Skills with relative resources intact, including resources copied from the Desktop ASAR archive for the native CLI. External MCP credentials and direct connection settings remain with the Host. Host tool NAME is called as mcp__zerowall__NAME; Skills rewrite MCP references to the same bridge names. Registry changes refresh scoped tool schemas; newly enabled Skills are projected after tool operations.
