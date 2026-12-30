# @zerowall/dsh-plugin-ai-cloud

English | [中文](README.zh.md)

## Summary

Choose Ciyuan PPT or Ciyuan Creative Studio on the Desktop right sidebar's Start page to open the project with your current cloud account. Custom ordering or row limits may put the cards under More. When you open a project and when its session needs renewal, Desktop sends a fresh single-use sign-in proof over HTTPS to the selected site, `ppt.aicodeme.xyz` or `canvas.aicodeme.xyz`. Switching accounts or signing out ends the previous account's project browser sessions. After a restart, choose Restore page on either project home tab to sign in again with the current cloud account.

On official Desktop 9.x, remembered credentials use an OS-encrypted Electron vault through private parent-process IPC. Child-process disconnects and timeouts reject the operation and release listeners. Other hosts retain the configured credential provider. Desktop credential requests allow up to 90 seconds for macOS authorization and 15 seconds elsewhere. A timeout means that completion is unknown.

AI Cloud. Provides ZeroWall sign-in, model catalogs, chat and image requests. Credentials stay in Host secure storage. Sign in and synchronize the catalog before choosing models in each feature plugin.

Sign-in, registration and password recovery use one responsive branded dialog sequenced after first-run notices. After a reconnect, the dialog ignores account checks from the previous connection. Connection details stay collapsed by default. The Cloud account settings page has Overview, Recharge and orders, and Model services tabs with one content scroller. The plugin instance shares billing and model state across tabs; payment polling survives page closure. Passwords and verification codes remain local to the authentication form, while explicitly remembered credentials stay in Host secure storage.

Chat models in groups explicitly typed Gemini use Google's native Generative Language streaming protocol. Groups whose names contain 生图 are treated as image-generation groups and remain on the media routes.

Claude chat models expose Low, Medium and High thinking intensity. Adaptive Claude models also expose Max and, where supported, Xhigh; they send native adaptive thinking and output effort. Older thinking models use token budgets. Unsupported levels and the gateway-incompatible Off option stay hidden. After updating this plugin, restart Desktop to load the new model capabilities.

## Use

Model requests and MCP tools resolve credentials only for registered account routes. Switching accounts, signing out or changing the gateway invalidates pending credential lookups. Concurrent lookups share one catalog refresh. The adapter reports rate limits and temporary server failures to DSH for retry. Authentication, exhausted balances and unsupported requests require user action.

After sign-in, balance and model groups refresh independently. New chats prefer `gpt-6.3-astra` at 0.3×, then the same model in the available group with the lowest known multiplier. If none qualifies, choose a chat model in Settings → Models. Existing conversations and explicit available defaults keep their selections. A confirmed nonpositive balance opens billing. A positive balance below CNY 5 triggers at most one reminder per account in 24 hours.

Managed requests with no explicit effort use the model's supported default, preferring Xhigh, High, Medium, then Low. Gateway declarations restrict the available levels. A saved unsupported Minimal setting is replaced with the supported default. A model without reasoning options leaves the effort unset. Explicit supported efforts continue to apply to their selected routes.

In standard DSH conversations, managed Claude requests through Anthropic Messages default to `5m` prompt-cache retention. The plugin's `promptCacheTtl` setting accepts `5m` or `1h`, and an explicit value takes precedence.

Managed model context capacity and output capacity are independent. Catalog output capacity does not become a per-request cap. OpenAI Responses, Chat Completions and Gemini omit optional output limits unless the caller supplies one; Anthropic Messages requires `max_tokens` and uses the model's advertised output capacity. Model and gateway limits still apply. Empty upstream truncation responses without generated content or output usage are reported as retryable `EMPTY_RESPONSE` failures instead of successful output exhaustion.

The generated [models.dev capacity reference](src/account/host/models-dev-context.ts) records its source, fetch time and response SHA-256. Refresh it with `pnpm --filter @zerowall/dsh-plugin-ai-cloud run models:refresh`; gateway capacity remains authoritative, and model-owner limits take priority over third-party provider limits.

Each startup loads bundled or cached capacities immediately and refreshes models.dev asynchronously, with a 20-second network timeout. Failed refreshes retain the working snapshot. The validated cache is written atomically under the DSH home cache directory; disposal cancels refresh and waits for completion.

ZeroWall Desktop selects this package from its installation manifest. Open Plugins to inspect status and package-owned settings. ZeroWall Science 9.2 targets DSH 0.4.1-alpha.1 and Node.js 24.22.3. Preserve existing configuration and data when updating.

See the [retained migration reference](migration-reference.md) for detailed workflows and historical platform requirements. The package manifest owns current dependency versions.

## Development

Run `pnpm run zerowall:build` from the repository root to compile the plugins. The ZeroWall Science desktop workflow on GitHub Actions builds the archives and verifies installation in an isolated directory.

Keep the package LICENSE and any third-party notices with redistributions.

The account header refreshes account details and models. Saved credentials reauthenticate first; sessions without a saved password refresh their token and model catalog. New profiles default to XYZ direct, followed by HK Hong Kong and CN backup. Explicit gateway selections remain stored.
