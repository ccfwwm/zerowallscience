# @zerowall/research-store

English | [中文](README.zh.md)

## Summary

Research storage. Shares SQLite storage between research and MCP plugins. Consumers provide the database path and own closing the store. This package starts no application.

## Use

ZeroWall Desktop selects this package from its installation manifest. Open Plugins to inspect status and package-owned settings. ZeroWall Science 9.2 targets DSH 0.4.1-alpha.1 and Node.js 24.22.3. Preserve existing configuration and data when updating.

See the [retained migration reference](migration-reference.md) for detailed workflows and historical platform requirements. The package manifest owns current dependency versions.

## Development

Run `pnpm run zerowall:build` from the repository root to compile the plugins. The ZeroWall Science desktop workflow on GitHub Actions builds the archives and verifies installation in an isolated directory.

Keep the package LICENSE and any third-party notices with redistributions.
