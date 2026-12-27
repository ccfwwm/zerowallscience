# @zerowall/dsh-videocreate

English | [中文](README.zh.md)

## Summary

Video creation. Preserves video, music, reference assets, durable jobs and local composition. Plugin settings save video and music models and JSON parameters while preserving other categories. Generation requires available models and account permissions; local composition requires FFmpeg in the managed runtime.

## Use

Image defaults for reference creation belong to the image plugin. This plugin resolves `zerowallImageSettings` lazily and does not choose the first image model when a saved route is unavailable. Existing jobs retain their recorded selections and parameters.

ZeroWall Desktop selects this package from its installation manifest. Open Plugins to inspect status and package-owned settings. ZeroWall Science 9.3.0 targets DSH 0.3.0-rc.4 and Node.js 24.22.3. Preserve existing configuration and data when updating.

Desktop keeps the bundled Skill and composition script outside ASAR and verifies required files before packaging. Composition uses the Python dependency service and resolves its script from the installed plugin directory.

See the [retained migration reference](migration-reference.md) for detailed workflows and historical platform requirements. The package manifest owns current dependency versions.

## Development

Run `pnpm run zerowall:build` from the repository root to compile the plugins. The ZeroWall Science desktop workflow on GitHub Actions builds the archives and verifies installation in an isolated directory.

Keep the package LICENSE and any third-party notices with redistributions.
