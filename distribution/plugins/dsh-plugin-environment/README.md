# @zerowall/dsh-plugin-environment

English | [中文](README.zh.md)

## Summary

Open Environment in plugin details or Settings to adjust the context budget, check research service connections and manage environment variables. An unconfigured credential is distinct from an unavailable service. Image settings belong to the image creation plugin. Credentials stay in Host secure storage; opening or refreshing the page only reads configuration.

On Windows, the plugin appends missing system directories from `SystemRoot` or `windir` to the Host PATH so folder opening and default-application file actions can find Explorer and PowerShell. Existing tool precedence is preserved. Unloading removes only the entries it added; the system and user PATH stored by Windows are unchanged.

The service recovers local values at startup. A Mac desktop with no configured variables skips automatic synchronization and creates no Keychain item for cleanup records. Use **Fill missing official values** in environment settings to import defaults. Configured profiles and other platforms still verify the signed Qiniu configuration automatically. It fills missing names, preserving user overrides, inherited values and explicit deletions. The settings page shows synchronization status and offers missing-only retry; restoring official defaults remains an explicit replacement. Remote failures leave local values intact. `ready()` resolves after local recovery and any automatic synchronization attempt, including offline attempts. unavailable secure storage rejects it so dependent integrations cannot start with untrusted credentials.

Encrypted variable metadata owns the variable list and the retired-variable cleanup receipt; legacy profile names remain readable. Recovery and synchronization do not edit profile configuration, so immediate update restart can drain initialization without waiting for Loader reconciliation. Unloading aborts the official request and awaits admitted recovery before completing.

The conversation input exposes a 32k–1m context budget, defaulting to 500k. At 90%, the Host prunes tool results and compacts older conversation while reserving model output capacity. Per-session reads and saves require the live Agent registry; changes are persisted in the Session log. An unconfirmed save retains the last confirmed display value and asks the user to reopen the conversation to check the actual budget.

## Use

ZeroWall Desktop selects this package from its installation manifest. Open Plugins to inspect status and package-owned settings. ZeroWall Science 9.2 targets DSH 0.4.1-alpha.1 and Node.js 24.22.3. Preserve existing configuration and data when updating.

See the [retained migration reference](migration-reference.md) for detailed workflows and historical platform requirements. The package manifest owns current dependency versions.

## Development

Run `pnpm run zerowall:build` from the repository root to compile the plugins. The ZeroWall Science desktop workflow on GitHub Actions builds the archives and verifies installation in an isolated directory.

Keep the package LICENSE and any third-party notices with redistributions.

The MinerU status shows remote lightweight Agent availability without a token. Scientific Precision workflows require a token; both modes send documents to MinerU. Saved MinerU credentials take priority over MINERU_API_TOKEN.
