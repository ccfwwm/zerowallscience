---
kind: upgrade-guide
description: "Upgrade ZeroWall Science with a full installer and preserve existing profiles."
---

# ZeroWall Science 9.2

English | [中文](guide.zh.md)

## Change

Use the full 9.2 installer to move to DSH 0.3.0-rc.1. An independent Host update cannot perform this upgrade. Windows x64 retains the application ID and executable. Linux x64 uses an AppImage. Both Mac builds are previews without Apple notarization or automatic upgrades.

## Migration

Close every instance and back up the active Harness home and external projects. On Windows the default home is `%APPDATA%/zerowall-science/harness`. A custom `DSH_HOME` takes precedence. Before opening the Host, Desktop saves settings, encrypted credentials, the Desktop profile and standard SQLite databases under `.migration/before-9.2` in that home. If backup fails, check storage and permissions, then restart. Keep the original database and its WAL together. Never open a migrated database in an older release.

The personal WeChat and Online Catalog bundles no longer load. Keep the original configuration and encrypted credentials. The optional WeCom connector requires separate sign-in. Use Plugins to manage research tools and enable Windows computer use if needed.
