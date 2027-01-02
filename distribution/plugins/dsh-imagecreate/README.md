# @zerowall/dsh-imagecreate

English | [中文](README.zh.md)

## Summary

Image creation. Provides the `image-generation` skill (formerly `gpt-image-generator`), generate_image, edit_image and result presentation. This plugin owns the model, quality, aspect ratio and dimensions; missing required dimensions fail before generation is submitted.

## Use

Image settings use the active AI Cloud account and its shared catalog refresh. The model section shows the group, model, protocol and any unsaved changes. Use **Output settings** for image size, aspect ratio and supported quality options. Select **Cloud account** to check sign-in or retry failed groups. Unverified choices stay visible with Save disabled. Refreshing the catalog preserves edits to image parameters. Switching accounts or signing out stops pending submissions. When the status of a submitted request is unknown, check the platform history before retrying.

ZeroWall Desktop selects this package from its installation manifest. Open Plugins to inspect status and package-owned settings. ZeroWall Science 9.2 targets DSH 0.4.1-alpha.1 and Node.js 24.22.3. Preserve existing configuration and data when updating.

Desktop keeps bundled Skill resources outside ASAR and verifies required files before packaging. Skill loading uses the installed package directory without copying instructions into user folders.

Open Image generation settings or this plugin's detail page to choose the model, group, quality and protocol parameters. Image generation and editing share `zerowallImageSettings`. Settings are atomically stored under `DSH_HOME/zerowall/imagecreate/settings.json` (`home` overrides the DSH home). The first load backs up legacy environment/media image settings and marks existing selections as user-owned. The bundle declares `preferredGroupName` and `preferredModelId`; defaults are selected only from one real, available matching route. Manual saving protects the selection and parameters across login, synchronization and restart. Missing or ambiguous routes require a selection; unrelated models are never substituted.

## Development

Run `pnpm run zerowall:build` from the repository root to compile the plugins. The ZeroWall Science desktop workflow on GitHub Actions builds the archives and verifies installation in an isolated directory.

Keep the package LICENSE and any third-party notices with redistributions.
