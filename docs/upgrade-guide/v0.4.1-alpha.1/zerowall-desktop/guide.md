---
kind: upgrade-guide
description: ZeroWall Science uses DSH 0.4.1-alpha.1, standalone Node.js and independently managed desktop components.
---

# Upgrade ZeroWall Science Desktop

English | [中文](guide.zh.md)

## Change

The full installer includes DSH 0.4.1-alpha.1 and the 0.3.0 ZeroWall packages. The Host runs under Node.js 24.22.3 with module ABI 137. Plugins with native code need a matching Node build. Desktop shell updates use the application installer. Host components use signed releases for the target operating system and CPU.

The plugin catalog moves to `dsh-0.4`. A plugin can request minimum versions of other managed plugins. Desktop keeps compatible installed versions and shows additional required upgrades before applying the group. Individual marketplace Skills and suites share a catalog. Local edits require an explicit decision.

## Migration

1. Back up the profile and session data. Export work from the [retired creation plugins](../retire-creation-plugins/guide.md) before replacing the application.
2. Install the complete build for Windows x64, Linux x64 or macOS arm64 or x64. Keep custom plugins separate from the installation directory. Rebuild native extensions for the Host ABI.
3. Open Settings and check the selected component in Updates. Review all version changes and restart after active work finishes. If activation fails, inspect the startup report before retrying. Restoring an application version does not downgrade session data.
4. Refresh the ZeroWall AI Cloud account catalog. Verify the selected model, reasoning effort and image model. Use Skills to review individual suite members and any local edits.
5. On macOS, a profile without environment variables starts with local settings. To import official values, open environment settings and choose **Fill missing official values**.
