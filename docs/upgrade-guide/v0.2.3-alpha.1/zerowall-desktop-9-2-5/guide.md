---
kind: upgrade-guide
description: ZeroWall Desktop 9.2.5 removes the standalone Windows computer-use plugin and changes cloud defaults.
---

# ZeroWall Desktop 9.2.5

English | [中文](guide.zh.md)

## Change

ZeroWall Desktop 9.2.5 uses the DSH runtime's built-in Windows computer-use capability. The standalone `@zerowall/dsh-computer-use-win` package and migration profile are no longer installed. AI Cloud now prefers `gpt-6.3-astra` when an eligible group has a multiplier of at least 0.3×. The default conversation context budget is 500k tokens.

## Migration

1. Install Desktop 9.2.5 through the DSH Desktop installer. Do not add the retired computer-use package to a profile.
2. Open Settings → Models after signing in to AI Cloud and confirm the available groups and models are listed.
3. Open a new conversation and verify the context budget shows 500k. Existing sessions retain their saved budget until changed.