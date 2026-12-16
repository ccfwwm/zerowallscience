# @zerowall/dsh-plugin-ai-cloud

English | [中文](README.zh.md)

## Summary

A confirmed insufficient balance on managed routes displays a recharge action on the failed turn. The user decides when to retry. Rate limits, authentication failures and custom providers keep their own error presentation.

On official Desktop 9.x, remembered credentials use an OS-encrypted Electron vault through private parent-process IPC. Child-process disconnects and timeouts reject the operation and release listeners. Other hosts retain the configured credential provider.

AI Cloud. Provides ZeroWall sign-in, model catalogs, chat and media calls. Credentials stay in Host secure storage. Sign in and synchronize the catalog before choosing models in each feature plugin.

Sign-in, registration and password recovery use one responsive branded dialog sequenced after first-run notices. Connection details stay collapsed by default. The Cloud account settings page has Overview, Recharge and orders, and Model services tabs with one content scroller. The plugin instance shares billing and model state across tabs; payment polling survives page closure. Passwords and verification codes remain local to the authentication form, while explicitly remembered credentials stay in Host secure storage.

Chat models in groups explicitly typed Gemini use Google's native Generative Language streaming protocol. Groups whose names contain 生图 are treated as image-generation groups and remain on the media routes.

Claude chat models expose Low, Medium and High thinking intensity. Adaptive Claude models also expose Max and, where supported, Xhigh; they send native adaptive thinking and output effort. Older thinking models use token budgets. Unsupported levels and the gateway-incompatible Off option stay hidden. After updating this plugin, restart Desktop to load the new model capabilities.

The grouped model menu moves focus into the panel after it is positioned, returns focus to its trigger after Escape, and completes a short exit animation before removal. Reduced-motion settings use an opacity-only exit.

## Use

AI Cloud initializes the default for new conversations from the available GPT group with the lowest known multiplier of at least 0.3×. At equal multipliers, it prefers `gpt-6.3-astra`. It applies the same rule when the saved managed GPT default lacks a reasoning effort, is unavailable, or has a multiplier below 0.3×. When no group qualifies, the saved default stays in place.

Managed requests with no explicit effort use the model's supported default, preferring Xhigh, High, Medium, Low, then Minimal. A model without reasoning options leaves the effort unset. Explicit supported efforts continue to apply to their selected routes.

In standard DSH conversations, managed Claude requests through Anthropic Messages default to `5m` prompt-cache retention. The plugin's `promptCacheTtl` setting accepts `5m` or `1h`, and an explicit value takes precedence.

Managed model context capacity and output capacity are independent. Catalog output capacity does not become a per-request cap. OpenAI Responses, Chat Completions and Gemini omit optional output limits unless the caller supplies one; Anthropic Messages requires `max_tokens` and uses the model's advertised output capacity. Model and gateway limits still apply. Empty upstream truncation responses without generated content or output usage are reported as retryable `EMPTY_RESPONSE` failures instead of successful output exhaustion.

The generated [models.dev capacity reference](src/account/host/models-dev-context.ts) records its source, fetch time and response SHA-256. Refresh it with `pnpm --filter @zerowall/dsh-plugin-ai-cloud run models:refresh`; gateway capacity remains authoritative, and model-owner limits take priority over third-party provider limits.

Each startup loads bundled or cached capacities immediately and refreshes models.dev asynchronously, with a 20-second network timeout. Failed refreshes retain the working snapshot. The validated cache is written atomically under the DSH home cache directory; disposal cancels refresh and waits for completion.

ZeroWall Desktop selects this package from its installation manifest. Open Plugins to inspect status and package-owned settings. ZeroWall Science 9.2 targets DSH 0.3.0-rc.1 and Node.js 24.22.3. Preserve existing configuration and data when updating.

See the [retained migration reference](migration-reference.md) for detailed workflows and historical platform requirements. The package manifest owns current dependency versions.

## Development

Run `pnpm run zerowall:build` from the repository root to compile the plugins. The ZeroWall Science desktop workflow on GitHub Actions builds the archives and verifies installation in an isolated directory.

Keep the package LICENSE and any third-party notices with redistributions.

The account header refreshes account details and models. Saved credentials reauthenticate first; sessions without a saved password refresh their token and model catalog. New profiles default to XYZ direct, followed by HK Hong Kong and CN backup. Explicit gateway selections remain stored.
